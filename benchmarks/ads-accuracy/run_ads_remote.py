#!/usr/bin/env python3
"""Remote Keysight ADS 2024u2.1 Momentum (MW + RF) and 3D FEM benchmark runner.

Runs headless Keysight ADS on vlsipool-j20 via badwater jump host:
  ssh -o BatchMode=yes -o ConnectTimeout=15 \
      -J anhangli@badwater.eecs.umich.edu anhangli@vlsipool-j20

Reads generated 7-file Momentum packages from benchmarks/ads-accuracy/ads_inputs/<id>/
and writes Touchstone (.s2p/.s4p), raw CITIFILE (.afs/.cti), and canonical JSON
results into benchmarks/ads-accuracy/results/ads/.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
import math
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tarfile
import tempfile
import time
from typing import Any

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
BENCH_DIR = REPO_ROOT / "benchmarks" / "ads-accuracy"
ADS_INPUTS_DIR = BENCH_DIR / "ads_inputs"
CASES_JSON = BENCH_DIR / "cases.json"
RESULTS_DIR = BENCH_DIR / "results" / "ads"
RAW_DIR = RESULTS_DIR / "raw"

SSH_BASE = [
    "ssh",
    "-o", "BatchMode=yes",
    "-o", "ConnectTimeout=15",
    "-o", "ServerAliveInterval=30",
    "-o", "ServerAliveCountMax=4",
    "-J", "anhangli@badwater.eecs.umich.edu",
    "anhangli@vlsipool-j20",
]

DEFAULT_RF_CASES = ["T01", "T02", "T03", "T07", "T08", "T11", "T16", "T18"]
DEFAULT_FEM_CASES = ["T05"]


def ssh_run(
    remote_bash: str,
    *,
    timeout: int = 240,
    stdin_bytes: bytes | None = None,
    check: bool = True,
) -> subprocess.CompletedProcess:
    """Execute a bash -lc snippet on vlsipool-j20 with strict timeout and BatchMode."""
    cmd = SSH_BASE + [f"bash -lc {shlex.quote(remote_bash)}"]
    proc = subprocess.run(
        cmd,
        input=stdin_bytes,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
    )
    if check and proc.returncode != 0:
        out = proc.stdout.decode("utf-8", errors="replace")[-2000:]
        err = proc.stderr.decode("utf-8", errors="replace")[-2000:]
        raise RuntimeError(
            f"Remote SSH command failed (rc={proc.returncode}):\n"
            f"--- STDOUT ---\n{out}\n--- STDERR ---\n{err}"
        )
    return proc


def parse_citifile(text: str) -> dict[str, Any]:
    """Parse an N-port Keysight ADS Momentum/FEM CITIFILE (.afs / .cti)."""
    lines = [ln.strip() for ln in text.splitlines()]
    n_ports = None
    mode = None
    freqs: list[float] = []
    data_order: list[tuple[str, str]] = []
    data_blocks: dict[str, tuple[str, list[tuple[float, float]]]] = {}

    in_var = False
    in_data = False
    cur_data: list[tuple[float, float]] = []

    for line in lines:
        if not line:
            continue
        if line.startswith("#") and "mode:" in line:
            m = re.search(r"mode:\s*(\S+)", line)
            if m:
                mode = m.group(1)
            continue
        if line.startswith("#"):
            continue
        if line.startswith("CONSTANT NBR_OF_PORTS"):
            n_ports = int(line.split()[-1])
        elif line.startswith("DATA "):
            parts = line.split()
            data_order.append((parts[1], parts[2] if len(parts) > 2 else "RI"))
        elif line == "VAR_LIST_BEGIN":
            in_var = True
            freqs = []
        elif line == "VAR_LIST_END":
            in_var = False
        elif line == "BEGIN":
            in_data = True
            cur_data = []
        elif line == "END":
            in_data = False
            idx = len(data_blocks)
            if idx < len(data_order):
                name, fmt = data_order[idx]
                data_blocks[name] = (fmt, cur_data)
        elif in_var:
            freqs.append(float(line))
        elif in_data:
            a_str, b_str = line.split(",")
            cur_data.append((float(a_str), float(b_str)))

    if n_ports is None:
        # Infer from S[i,j] keys
        max_p = 0
        for k in data_blocks:
            m = re.match(r"S\[(\d+),(\d+)\]", k)
            if m:
                max_p = max(max_p, int(m.group(1)), int(m.group(2)))
        n_ports = max_p

    if not n_ports or not freqs:
        raise ValueError(f"Failed to parse CITIFILE (n_ports={n_ports}, n_freqs={len(freqs)})")

    npts = len(freqs)
    S = np.zeros((npts, n_ports, n_ports), dtype=np.complex128)
    for r in range(1, n_ports + 1):
        for c in range(1, n_ports + 1):
            key = f"S[{r},{c}]"
            if key not in data_blocks:
                raise KeyError(f"Missing {key} in CITIFILE")
            fmt, vals = data_blocks[key]
            if len(vals) != npts:
                raise ValueError(f"{key} length {len(vals)} != freq length {npts}")
            for k, (a, b) in enumerate(vals):
                if fmt == "RI":
                    S[k, r - 1, c - 1] = complex(a, b)
                elif fmt == "MA":
                    rad = math.radians(b)
                    S[k, r - 1, c - 1] = complex(a * math.cos(rad), a * math.sin(rad))
                elif fmt == "DB":
                    mag = 10.0 ** (a / 20.0)
                    rad = math.radians(b)
                    S[k, r - 1, c - 1] = complex(mag * math.cos(rad), mag * math.sin(rad))
                else:
                    raise ValueError(f"Unsupported CITIFILE format {fmt}")

    # Passivity & reciprocity diagnostics
    max_sv = 0.0
    max_recip = 0.0
    for k in range(npts):
        sv = float(np.linalg.svd(S[k], compute_uv=False)[0])
        if sv > max_sv:
            max_sv = sv
        if n_ports > 1:
            rec = float(np.linalg.norm(S[k] - S[k].T))
            if rec > max_recip:
                max_recip = rec

    return {
        "n_ports": n_ports,
        "citi_mode": mode,
        "freqs_hz": np.array(freqs, dtype=np.float64),
        "S": S,
        "max_singular_value": max_sv,
        "passive": bool(max_sv <= 1.0005),
        "max_reciprocity_err": max_recip,
    }


def write_touchstone(path: Path, freqs_hz: np.ndarray, S: np.ndarray, comment: str = "") -> None:
    """Write standard Touchstone v1.1 .sNp (GHz S RI R 50)."""
    npts, n_ports, _ = S.shape
    lines = [
        f"! Keysight ADS 2024u2.1 export ({comment})",
        "# GHz S RI R 50",
    ]
    for k in range(npts):
        f_ghz = freqs_hz[k] * 1e-9
        if n_ports == 1:
            s = S[k, 0, 0]
            lines.append(f"{f_ghz:.9f} {s.real:.12e} {s.imag:.12e}")
        elif n_ports == 2:
            # Touchstone 2-port order: S11 S21 S12 S22
            vals = [S[k, 0, 0], S[k, 1, 0], S[k, 0, 1], S[k, 1, 1]]
            s_str = " ".join(f"{v.real:.12e} {v.imag:.12e}" for v in vals)
            lines.append(f"{f_ghz:.9f} {s_str}")
        else:
            # Touchstone >=3 port: row-major, 1 row per line (4 pairs/line for 4-port)
            for r in range(n_ports):
                prefix = f"{f_ghz:.9f} " if r == 0 else "             "
                row_str = " ".join(f"{S[k, r, c].real:.12e} {S[k, r, c].imag:.12e}" for c in range(n_ports))
                lines.append(prefix + row_str)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n")


def parse_momentum_log(log_text: str) -> dict[str, Any]:
    """Extract solver metadata from MomEngine stdout/log."""
    info: dict[str, Any] = {}
    m = re.search(r"Matrix size:\s*(\d+)\s*\(reduced:\s*(\d+)\)", log_text)
    if m:
        info["matrix_size"] = int(m.group(1))
        info["matrix_size_reduced"] = int(m.group(2))
    else:
        m2 = re.search(r"Matrix size:\s*(\d+)", log_text)
        if m2:
            info["matrix_size"] = int(m2.group(1))
    m_thr = re.search(r"Using multi-threading \((\d+) threads\)", log_text)
    if m_thr:
        info["threads"] = int(m_thr.group(1))
    samples = re.findall(r"Simulation frequency \[(\d+)\] = ([^\n]+)", log_text)
    info["em_sample_count"] = len(samples)
    info["em_sample_freqs"] = [s[1].strip() for s in samples]
    info["adaptive_100pct"] = "Adaptive: 100.0 % of frequency range covered" in log_text
    info["substrate_reused"] = "Substrate valid" in log_text
    info["quasistatic_matrix"] = "loading quasi-static matrix" in log_text
    m_mode = re.search(r"Simulation Mode:\s*(\S+)", log_text)
    if m_mode:
        info["banner_mode"] = m_mode.group(1)
    lic_times = [float(x) for x in re.findall(r"License checkout took ([0-9.]+) sec", log_text)]
    if lic_times:
        info["license_checkout_sec"] = sum(lic_times)
    return info


def load_case_metadata(case_ids_filter: list[str] | None) -> list[dict[str, Any]]:
    """Load case specs from cases.json (falling back to ads_inputs/ discovery)."""
    cases: list[dict[str, Any]] = []
    if CASES_JSON.exists():
        raw = json.loads(CASES_JSON.read_text())
        if isinstance(raw, dict) and "cases" in raw:
            raw_list = raw["cases"]
        elif isinstance(raw, list):
            raw_list = raw
        else:
            raw_list = list(raw.values())
        for c in raw_list:
            cid = c["id"]
            short_id = c.get("short_id", cid.split("_")[0])
            if case_ids_filter and cid not in case_ids_filter and short_id not in case_ids_filter:
                continue
            inp_dir = ADS_INPUTS_DIR / cid
            if not inp_dir.exists():
                raise FileNotFoundError(f"Missing ADS input directory: {inp_dir}")
            f_max = c.get("freq_stop_ghz") or c.get("f_max_ghz") or c.get("stop_ghz")
            if f_max is None:
                sti = (inp_dir / "proj.sti").read_text()
                m = re.search(r"STOP\s+([0-9.]+)", sti)
                f_max = float(m.group(1)) if m else 40.0
            f_min = c.get("freq_start_ghz") or c.get("f_min_ghz") or c.get("start_ghz")
            if f_min is None:
                sti = (inp_dir / "proj.sti").read_text()
                m = re.search(r"START\s+([0-9.]+)", sti)
                f_min = float(m.group(1)) if m else 0.5
            ltd_hash = hashlib.sha1((inp_dir / "proj.ltd").read_bytes()).hexdigest()[:10]
            stack = c.get("tech") or c.get("stack") or ltd_hash
            cases.append({
                "id": cid,
                "short_id": short_id,
                "stack": stack,
                "ltd_hash": ltd_hash,
                "f_min_ghz": float(f_min),
                "f_max_ghz": float(f_max),
                "sub_key": f"{ltd_hash}_{float(f_min):.2f}_{float(f_max):.2f}",
                "ports": c.get("ports", 2),
                "run_ads_rf": bool(c.get("run_ads_rf", short_id in DEFAULT_RF_CASES)),
                "input_dir": inp_dir,
            })
    else:
        for inp_dir in sorted(ADS_INPUTS_DIR.glob("T*")):
            if not inp_dir.is_dir():
                continue
            cid = inp_dir.name
            if case_ids_filter and cid not in case_ids_filter:
                continue
            sti = (inp_dir / "proj.sti").read_text()
            m_min = re.search(r"START\s+([0-9.]+)", sti)
            m_max = re.search(r"STOP\s+([0-9.]+)", sti)
            f_min = float(m_min.group(1)) if m_min else 0.5
            f_max = float(m_max.group(1)) if m_max else 40.0
            ltd_hash = hashlib.sha1((inp_dir / "proj.ltd").read_bytes()).hexdigest()[:10]
            cases.append({
                "id": cid,
                "stack": ltd_hash,
                "ltd_hash": ltd_hash,
                "f_min_ghz": f_min,
                "f_max_ghz": f_max,
                "sub_key": f"{ltd_hash}_{f_min:.2f}_{f_max:.2f}",
                "ports": 2,
                "input_dir": inp_dir,
            })
    return cases


def upload_inputs(cases: list[dict[str, Any]], remote_dir: str) -> None:
    """Tar-stream all selected ads_inputs/<id>/ to remote_dir/inputs/."""
    with tempfile.SpooledTemporaryFile(max_size=32 * 1024 * 1024) as buf:
        with tarfile.open(fileobj=buf, mode="w:gz") as tf:
            for c in cases:
                inp_dir: Path = c["input_dir"]
                for fname in ("proj.ltd", "proj_a", "proj.pin", "proj.prt", "proj.opt", "proj.sti", "proj.cfg"):
                    fpath = inp_dir / fname
                    if not fpath.exists():
                        raise FileNotFoundError(f"Missing {fpath}")
                    tf.add(fpath, arcname=f"{c['id']}/{fname}")
        buf.seek(0)
        payload = buf.read()

    t0 = time.time()
    ssh_run(
        f"rm -rf {shlex.quote(remote_dir)}/inputs && mkdir -p {shlex.quote(remote_dir)}/inputs {shlex.quote(remote_dir)}/sub_cache && tar -xzf - -C {shlex.quote(remote_dir)}/inputs",
        stdin_bytes=payload,
        timeout=60,
    )
    print(f"[upload] Uploaded {len(cases)} ADS input packages ({len(payload)/1024:.1f} KiB) in {time.time()-t0:.2f}s", flush=True)


def run_remote_momentum_case(
    case: dict[str, Any],
    mode: str,
    remote_dir: str,
    *,
    save_sub_cache: bool = False,
    use_sub_cache: bool = False,
    timeout: int = 360,
) -> dict[str, Any]:
    """Run one Momentum MW or Momentum RF case on vlsipool-j20 and pull back CITIFILE."""
    assert mode in ("mw", "rf")
    cid = case["id"]
    f_max = case["f_max_ghz"]
    sub_key = case["sub_key"]
    work_dir = f"{remote_dir}/{mode}/{cid}"
    src_dir = f"{remote_dir}/inputs/{cid}"
    cache_dir = f"{remote_dir}/sub_cache/{mode}_{sub_key}"

    sim_mode_val = "1" if mode == "mw" else "0"
    rf_env = (
        "MOM3D_RF_MODE=1 MOM3D_USE_QUASISTATIC=1 MOM3D_USE_QSGREENFUNCTIONS=1 MOM3D_USE_QSCALIBRATION=1 "
        if mode == "rf"
        else ""
    )

    # Detect dense sub-micron via arrays (>60 via polygons, e.g. GF180 Via4 361/81 cuts)
    # and enable ADS Momentum's official Via Array Simplification (VAS ON) to avoid >10k via unknowns.
    proj_a_text = (case["input_dir"] / "proj_a").read_text()
    via_poly_count = len(re.findall(r"^ADD P10\d\b", proj_a_text, flags=re.MULTILINE))
    vas_enabled = via_poly_count > 60
    vas_line = "VAS ON;\\n" if vas_enabled else ""
    copy_cache_cmd = ""
    if use_sub_cache:
        copy_cache_cmd = f"if [ -d {shlex.quote(cache_dir)}/substrates ]; then cp -a {shlex.quote(cache_dir)}/substrates ./substrates; fi"

    save_cache_cmd = ""
    if save_sub_cache:
        save_cache_cmd = (
            f"if [ -d substrates ]; then mkdir -p {shlex.quote(cache_dir)} && "
            f"rm -rf {shlex.quote(cache_dir)}/substrates && cp -a substrates {shlex.quote(cache_dir)}/substrates; fi"
        )

    remote_script = f"""
set -e
module load ads/2024u2.1
rm -rf {shlex.quote(work_dir)} && mkdir -p {shlex.quote(work_dir)}
cp {shlex.quote(src_dir)}/* {shlex.quote(work_dir)}/
cd {shlex.quote(work_dir)}

# Patch proj.opt cleanly for remote work_dir & solver mode
python3 - <<'PY'
import re
p = open("proj.opt").read()
if re.search(r"simulationMode\\s+\\S+;", p):
    p = re.sub(r"simulationMode\\s+\\S+;", "simulationMode {sim_mode_val};", p)
else:
    p = "simulationMode {sim_mode_val};\\n" + p
if re.search(r'DS_DIR\\s+"[^"]*";', p):
    p = re.sub(r'DS_DIR\\s+"[^"]*";', 'DS_DIR "{work_dir}";', p)
else:
    p += '\\nDS_DIR "{work_dir}";\\n'
if re.search(r"REUSEPREVIOUSRESULTS\\s+\\S+;", p):
    p = re.sub(r"REUSEPREVIOUSRESULTS\\s+\\S+;", "REUSEPREVIOUSRESULTS OFF;", p)
if "SPARAM_OUTPUTFORMAT CITIFILE;" not in p:
    p += "\\nSPARAM_OUTPUTFORMAT CITIFILE;\\n"
if "{vas_line}".strip() and "VAS ON;" not in p:
    p += "\\n{vas_line}"
open("proj.opt", "w").write(p)
PY

{copy_cache_cmd}

T0=$(date +%s.%N)
adsMomWrapper -T --ltd2legacy --expand proj > step_T.log 2>&1
T1=$(date +%s.%N)
adsMomWrapper -M proj proj {f_max:g} > step_M.log 2>&1
T2=$(date +%s.%N)
{rf_env}nice -n 10 adsMomWrapper -O -3D proj proj > step_S.log 2>&1
T3=$(date +%s.%N)

{save_cache_cmd}

python3 -c 'import sys; a=[float(x) for x in sys.argv[1:]]; print("TIMING t_T=%.3f t_M=%.3f t_S=%.3f" % (a[1]-a[0], a[2]-a[1], a[3]-a[2]))' "$T0" "$T1" "$T2" "$T3"
echo "===STEP_S_LOG==="
cat step_S.log
echo "===CITI_BEGIN==="
if [ -f proj.afs ]; then
    echo "CITI_FILE=proj.afs"
    cat proj.afs
elif [ -f proj.cti ]; then
    echo "CITI_FILE=proj.cti"
    cat proj.cti
else
    echo "CITI_FILE=NONE"
    exit 3
fi
"""
    t_wall0 = time.time()
    proc = ssh_run(remote_script, timeout=timeout, check=True)
    wall_sec = time.time() - t_wall0
    stdout = proc.stdout.decode("utf-8", errors="replace")

    if "===CITI_BEGIN===" not in stdout:
        raise RuntimeError(f"{cid} ({mode}): missing ===CITI_BEGIN=== marker in output")

    pre, citi_section = stdout.split("===CITI_BEGIN===", 1)
    citi_lines = citi_section.strip().splitlines()
    citi_header = citi_lines[0]
    citi_fname = citi_header.split("=", 1)[1].strip() if "=" in citi_header else "proj.afs"
    citi_text = "\n".join(citi_lines[1:]) + "\n"

    step_s_log = pre.split("===STEP_S_LOG===", 1)[1] if "===STEP_S_LOG===" in pre else pre
    t_match = re.search(r"TIMING t_T=([0-9.]+) t_M=([0-9.]+) t_S=([0-9.]+)", pre)
    t_T = float(t_match.group(1)) if t_match else None
    t_M = float(t_match.group(2)) if t_match else None
    t_S = float(t_match.group(3)) if t_match else None

    parsed = parse_citifile(citi_text)
    log_info = parse_momentum_log(step_s_log)
    log_info["via_poly_count"] = via_poly_count
    log_info["vas_enabled"] = vas_enabled

    # Save raw CITIFILE and Touchstone .s2p/.s4p
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    ext_raw = "afs" if citi_fname.endswith(".afs") else "cti"
    raw_path = RAW_DIR / f"{cid}_{mode}.{ext_raw}"
    raw_path.write_text(citi_text)

    n_ports = parsed["n_ports"]
    ts_path = RESULTS_DIR / f"{cid}_{mode}.s{n_ports}p"
    write_touchstone(
        ts_path,
        parsed["freqs_hz"],
        parsed["S"],
        comment=f"{cid} {mode.upper()} ({citi_fname})",
    )

    result = {
        "case_id": cid,
        "mode": mode,
        "stack": case["stack"],
        "n_ports": n_ports,
        "citi_file": citi_fname,
        "citi_mode": parsed["citi_mode"],
        "touchstone": str(ts_path.relative_to(REPO_ROOT)),
        "raw_citi": str(raw_path.relative_to(REPO_ROOT)),
        "timing_sec": {
            "wall_total": round(wall_sec, 3),
            "t_ltd2legacy": t_T,
            "t_mesh": t_M,
            "t_solve": t_S,
        },
        "solver_meta": log_info,
        "diagnostics": {
            "n_freqs": int(len(parsed["freqs_hz"])),
            "f_min_ghz": float(parsed["freqs_hz"][0] * 1e-9),
            "f_max_ghz": float(parsed["freqs_hz"][-1] * 1e-9),
            "max_singular_value": parsed["max_singular_value"],
            "passive": parsed["passive"],
            "max_reciprocity_err": parsed["max_reciprocity_err"],
        },
        "freqs_ghz": [float(f * 1e-9) for f in parsed["freqs_hz"]],
        "s_params_ri": [
            [[[float(v.real), float(v.imag)] for v in row] for row in mat]
            for mat in parsed["S"]
        ],
    }

    print(
        f"  [{mode.upper():2s}] {cid} ({case['stack']}): "
        f"solve={t_S:.1f}s (wall={wall_sec:.1f}s), "
        f"mat={log_info.get('matrix_size')}->{log_info.get('matrix_size_reduced')}, "
        f"em_pts={log_info.get('em_sample_count')}, out_pts={len(parsed['freqs_hz'])}, "
        f"citi_mode={parsed['citi_mode']}, max_sv={parsed['max_singular_value']:.5f}, "
        f"sub_reused={log_info.get('substrate_reused')}",
        flush=True,
    )
    return result


def run_remote_fem_differential(
    case: dict[str, Any],
    remote_dir: str,
    *,
    timeout: int = 120,
) -> dict[str, Any]:
    """Run ADS 3D FEM cross-check on a symmetric coil using a 1-port horizontal differential feed.

    Uses a direct horizontal sheet port bridging P1 and P2 on the top metal (avoiding
    the 296 um vertical substrate-piercing return post of single-ended FEM ports).
    """
    cid = case["id"]
    work_dir = f"{remote_dir}/fem/{cid}"
    src_dir = f"{remote_dir}/inputs/{cid}"

    remote_script = f"""
set -e
module load ads/2024u2.1
export KEYSIGHT_LICENSE_FILE=$ADS_LICENSE_FILE
export EMPRO_LICENSE_FILE=$ADS_LICENSE_FILE
export AGILEESOFD_LICENSE_FILE=$ADS_LICENSE_FILE
rm -rf {shlex.quote(work_dir)} && mkdir -p {shlex.quote(work_dir)}
cp {shlex.quote(src_dir)}/* {shlex.quote(work_dir)}/
cd {shlex.quote(work_dir)}

adsMomWrapper -T --ltd2legacy --expand proj > step_T.log 2>&1
adsMomWrapper -M --mode=fem-preparation proj proj 20 > step_M.log 2>&1

cat > run_fem_diff.py <<'PY'
import os, sys, time, json, math
sys.path.insert(0, os.getcwd())
import empro
import empro.toolkit.simulation
import proj

t0 = time.time()
empro.activeProject.clear()
empro.activeProject.simulationSettings.simulator = "com.keysight.xxpro.simulator.fem"
warnings = proj.ads_import(suppressNotification=True)
proj.ads_simulation_settings()

# Extract P1 and P2 head positions from imported ports, then replace with 1 differential horizontal port
cc = empro.activeProject.circuitComponents
if len(cc) < 2:
    raise RuntimeError(f"Expected >=2 ports, got {{len(cc)}}")
p1_head = cc[0].head
p2_head = cc[1].head
print("P1_HEAD:", p1_head, flush=True)
print("P2_HEAD:", p2_head, flush=True)

# Remove single-ended ground-referenced ports
cc.clear()

# Create 1 differential 100-ohm horizontal port directly between P1 and P2
feed = empro.components.Feed()
feed.name = "Diff100"
feed.impedance.resistance = 100
feed.feedType = "Voltage"
empro.activeProject.circuitComponentDefinitions.append(feed)

port = empro.components.CircuitComponent()
port.name = "Pdiff"
port.definition = feed
port.head = p1_head
port.tail = p2_head
port.port = True
cc.append(port)

plist = empro.activeProject.parameters
plist.setFormula("lateralExtension", "200 um")
plist.setFormula("verticalExtension", "200 um")

sim = empro.activeProject.simulationSettings
sim.femMeshSettings.maximumNumberOfPasses = 5
sim.femMeshSettings.deltaError = 0.015
sim.femMeshSettings.minimumNumberOfPasses = 2
sim.femMeshSettings.refineAtSpecificFrequency = True
sim.femMeshSettings.refinementFrequency = "10 GHz"
fpl = sim.femFrequencyPlanList()
fpl.clear()
for f_ghz in [1.0, 2.0, 5.0, 10.0, 15.0, 20.0]:
    fp = empro.simulation.FrequencyPlan()
    fp.type = "Single"
    fp.startFrequency = f_ghz * 1e9
    fpl.append(fp)

empro.activeProject.saveActiveProjectTo("proj_fem.ep")
sims = empro.activeProject.simulations
empro.activeProject.createSimulation(False)
s = sims[-1]
sims.isQueueHeld = False
s.setQueued(True)
empro.toolkit.simulation.wait(s)
elapsed = time.time() - t0
print(f"FEM_DONE status={{s.status}} total_sec={{elapsed:.2f}}", flush=True)

# Extract S11 directly via empro.toolkit.portparam.getSMatrix
import empro.toolkit.portparam as pp
sm = pp.getSMatrix(s)
ds = list(sm.values())[0]
freqs = [float(x) for x in ds.dimension(0)]
vals = [complex(x) for x in ds]
out = []
for f, s11 in zip(freqs, vals):
    zd = 100.0 * (1.0 + s11) / (1.0 - s11)
    w = 2.0 * math.pi * f
    out.append({{"f_ghz": f * 1e-9, "s11_re": s11.real, "s11_im": s11.imag, "Ld_nh": zd.imag / w * 1e9, "Rd_ohm": zd.real, "Qd": zd.imag / zd.real}})
print("FEM_JSON=" + json.dumps(out), flush=True)
PY

adsEmproEnv python3 run_fem_diff.py
"""
    t_wall0 = time.time()
    proc = ssh_run(remote_script, timeout=timeout, check=False)
    wall_sec = time.time() - t_wall0
    stdout = proc.stdout.decode("utf-8", errors="replace")
    stderr = proc.stderr.decode("utf-8", errors="replace")

    m_json = re.search(r"FEM_JSON=(\[.*\])", stdout)
    if proc.returncode != 0 or not m_json:
        print(f"  [FEM] {cid}: skipped/failed (rc={proc.returncode}, wall={wall_sec:.1f}s)", flush=True)
        return {
            "case_id": cid,
            "mode": "fem_diff",
            "status": "failed",
            "wall_sec": round(wall_sec, 3),
            "stdout_tail": stdout[-1200:],
            "stderr_tail": stderr[-800:],
        }

    pts = json.loads(m_json.group(1))
    freqs_hz = np.array([p["f_ghz"] * 1e9 for p in pts], dtype=np.float64)
    S = np.array([[[complex(p["s11_re"], p["s11_im"])]] for p in pts], dtype=np.complex128)
    ts_path = RESULTS_DIR / f"{cid}_fem_diff.s1p"
    write_touchstone(ts_path, freqs_hz, S, comment=f"{cid} FEM differential 100-ohm")

    print(
        f"  [FEM] {cid}: completed in {wall_sec:.1f}s ({len(pts)} pts, Z0_diff=100 Ohm)",
        flush=True,
    )
    return {
        "case_id": cid,
        "mode": "fem_diff",
        "status": "ok",
        "z0_ohm": 100.0,
        "touchstone": str(ts_path.relative_to(REPO_ROOT)),
        "wall_sec": round(wall_sec, 3),
        "freqs_ghz": [float(p["f_ghz"]) for p in pts],
        "s_params_ri": [[[[p["s11_re"], p["s11_im"]]]] for p in pts],
        "diff_metrics": [
            {"f_ghz": p["f_ghz"], "Ld_nh": p["Ld_nh"], "Rd_ohm": p["Rd_ohm"], "Qd": p["Qd"]}
            for p in pts
        ],
    }


def save_case_json(cid: str, updates: dict[str, Any]) -> None:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    out_path = RESULTS_DIR / f"{cid}.json"
    data = json.loads(out_path.read_text()) if out_path.exists() else {"case_id": cid}
    data.update(updates)
    out_path.write_text(json.dumps(data, indent=2) + "\n")


def main() -> int:
    ap = argparse.ArgumentParser(description="Run Keysight ADS 2024u2.1 remotely on vlsipool-j20")
    ap.add_argument("--cases", default="all", help="Comma-separated case IDs or 'all'")
    ap.add_argument("--mode", choices=["all", "validate", "mw", "rf", "fem"], default="all")
    ap.add_argument("--rf-cases", default=",".join(DEFAULT_RF_CASES))
    ap.add_argument("--fem-cases", default=",".join(DEFAULT_FEM_CASES))
    ap.add_argument("--jobs", type=int, default=2, help="Max concurrent remote Momentum jobs (recommended 2-3)")
    ap.add_argument("--remote-dir", default="/tmp/reasitic-ads-bench")
    ap.add_argument("--keep-remote", action="store_true")
    args = ap.parse_args()

    case_filter = None if args.cases == "all" else [x.strip() for x in args.cases.split(",") if x.strip()]
    cases = load_case_metadata(case_filter)
    if not cases:
        print("No cases found.", file=sys.stderr)
        return 1

    print(f"[init] Loaded {len(cases)} cases: {[c['id'] for c in cases]}", flush=True)
    t_all0 = time.time()

    # 1. Verify SSH & upload inputs
    upload_inputs(cases, args.remote_dir)

    # Identify 1 pre-warm representative per unique (ltd_hash, f_min, f_max) substrate group
    sub_reps: dict[str, dict[str, Any]] = {}
    for c in cases:
        if c["sub_key"] not in sub_reps:
            sub_reps[c["sub_key"]] = c

    # 2. Pre-validate all unique .ltd stacks via -T and -M
    print(f"[validate] Validating {len(sub_reps)} unique (stack, f_range) groups: {[(k, v['id'], v['stack']) for k, v in sub_reps.items()]}", flush=True)
    if args.mode == "validate":
        for c in sub_reps.values():
            cid = c["id"]
            f_max = c["f_max_ghz"]
            ssh_run(
                f"module load ads/2024u2.1 && rm -rf {shlex.quote(args.remote_dir)}/val/{cid} && "
                f"mkdir -p {shlex.quote(args.remote_dir)}/val/{cid} && "
                f"cp {shlex.quote(args.remote_dir)}/inputs/{cid}/* {shlex.quote(args.remote_dir)}/val/{cid}/ && "
                f"cd {shlex.quote(args.remote_dir)}/val/{cid} && "
                f"adsMomWrapper -T --ltd2legacy --expand proj && adsMomWrapper -M proj proj {f_max:g}",
                timeout=60,
            )
            print(f"  [OK] {cid} ({c['stack']}): -T and -M passed", flush=True)
        return 0

    summary: dict[str, Any] = {"mw": {}, "rf": {}, "fem": {}}

    # 3. Momentum MW across all selected cases (pre-warm 1 rep per substrate group first!)
    if args.mode in ("all", "mw"):
        rep_cases = list(sub_reps.values())
        rep_ids = {c["id"] for c in rep_cases}
        rest_cases = [c for c in cases if c["id"] not in rep_ids]

        print(f"[mw] Phase 1: pre-warming {len(rep_cases)} substrate groups (jobs={args.jobs})...", flush=True)
        with ThreadPoolExecutor(max_workers=args.jobs) as ex:
            futs = {
                ex.submit(run_remote_momentum_case, c, "mw", args.remote_dir, save_sub_cache=True): c
                for c in rep_cases
            }
            for fut in as_completed(futs):
                c = futs[fut]
                try:
                    res = fut.result()
                    summary["mw"][res["case_id"]] = res
                    save_case_json(res["case_id"], {"stack": res["stack"], "mw": res})
                except Exception as exc:
                    print(f"  [MW FAIL] {c['id']}: {exc}", file=sys.stderr, flush=True)
                    summary["mw"][c["id"]] = {"case_id": c["id"], "status": "failed", "error": str(exc)}

        if rest_cases:
            print(f"[mw] Phase 2: running remaining {len(rest_cases)} warm-cache MW cases (jobs={args.jobs})...", flush=True)
            with ThreadPoolExecutor(max_workers=args.jobs) as ex:
                futs = {
                    ex.submit(run_remote_momentum_case, c, "mw", args.remote_dir, use_sub_cache=True): c
                    for c in rest_cases
                }
                for fut in as_completed(futs):
                    c = futs[fut]
                    try:
                        res = fut.result()
                        summary["mw"][res["case_id"]] = res
                        save_case_json(res["case_id"], {"stack": res["stack"], "mw": res})
                    except Exception as exc:
                        print(f"  [MW FAIL] {c['id']}: {exc}", file=sys.stderr, flush=True)
                        summary["mw"][c["id"]] = {"case_id": c["id"], "status": "failed", "error": str(exc)}

    # 4. Momentum RF on selected RF cases
    if args.mode in ("all", "rf"):
        rf_set = {x.strip() for x in args.rf_cases.split(",") if x.strip()}
        rf_cases = [c for c in cases if c.get("run_ads_rf") or c["id"] in rf_set or c.get("short_id") in rf_set]
        rf_reps: dict[str, dict[str, Any]] = {}
        for c in rf_cases:
            if c["sub_key"] not in rf_reps:
                rf_reps[c["sub_key"]] = c
        rf_rep_ids = {c["id"] for c in rf_reps.values()}
        rf_rest = [c for c in rf_cases if c["id"] not in rf_rep_ids]

        print(f"[rf] Running true quasi-static Momentum RF on {len(rf_cases)} cases: {[c['id'] for c in rf_cases]}", flush=True)
        with ThreadPoolExecutor(max_workers=args.jobs) as ex:
            futs = {
                ex.submit(run_remote_momentum_case, c, "rf", args.remote_dir, save_sub_cache=True): c
                for c in rf_reps.values()
            }
            for fut in as_completed(futs):
                c = futs[fut]
                try:
                    res = fut.result()
                    summary["rf"][res["case_id"]] = res
                    save_case_json(res["case_id"], {"stack": res["stack"], "rf": res})
                except Exception as exc:
                    print(f"  [RF FAIL] {c['id']}: {exc}", file=sys.stderr, flush=True)
                    summary["rf"][c["id"]] = {"case_id": c["id"], "status": "failed", "error": str(exc)}
        if rf_rest:
            with ThreadPoolExecutor(max_workers=args.jobs) as ex:
                futs = {
                    ex.submit(run_remote_momentum_case, c, "rf", args.remote_dir, use_sub_cache=True): c
                    for c in rf_rest
                }
                for fut in as_completed(futs):
                    c = futs[fut]
                    try:
                        res = fut.result()
                        summary["rf"][res["case_id"]] = res
                        save_case_json(res["case_id"], {"stack": res["stack"], "rf": res})
                    except Exception as exc:
                        print(f"  [RF FAIL] {c['id']}: {exc}", file=sys.stderr, flush=True)
                        summary["rf"][c["id"]] = {"case_id": c["id"], "status": "failed", "error": str(exc)}

    # 5. Optional ADS 3D FEM differential cross-check
    if args.mode in ("all", "fem"):
        fem_set = {x.strip() for x in args.fem_cases.split(",") if x.strip()}
        fem_cases = [c for c in cases if c["id"] in fem_set or c.get("short_id") in fem_set]
        for c in fem_cases:
            print(f"[fem] Running ADS 3D FEM differential cross-check on {c['id']}...", flush=True)
            res = run_remote_fem_differential(c, args.remote_dir, timeout=120)
            summary["fem"][c["id"]] = res
            save_case_json(c["id"], {"fem_diff": res})

    # 6. Cleanup remote temp dir unless --keep-remote
    if args.mode == "all" and not args.keep_remote:
        print(f"[cleanup] Removing {args.remote_dir} on vlsipool-j20...", flush=True)
        ssh_run(f"rm -rf {shlex.quote(args.remote_dir)}", timeout=30, check=False)

    # Save global summary aggregated from ALL results/ads/T*.json (compact, without full S arrays)
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    agg_mw, agg_rf, agg_fem = {}, {}, {}
    for jf in sorted(RESULTS_DIR.glob("T*.json")):
        rec = json.loads(jf.read_text())
        cid = rec.get("case_id", jf.stem)
        if "mw" in rec:
            agg_mw[cid] = {kk: vv for kk, vv in rec["mw"].items() if kk not in ("freqs_ghz", "s_params_ri")}
        if "rf" in rec:
            agg_rf[cid] = {kk: vv for kk, vv in rec["rf"].items() if kk not in ("freqs_ghz", "s_params_ri")}
        if "fem_diff" in rec:
            agg_fem[cid] = {kk: vv for kk, vv in rec["fem_diff"].items() if kk not in ("freqs_ghz", "s_params_ri")}
    compact = {
        "last_run_wall_sec": round(time.time() - t_all0, 2),
        "counts": {"mw": len(agg_mw), "rf": len(agg_rf), "fem": len(agg_fem)},
        "mw": agg_mw,
        "rf": agg_rf,
        "fem": agg_fem,
    }
    (RESULTS_DIR / "summary.json").write_text(json.dumps(compact, indent=2) + "\n")
    print(f"[done] Run finished in {compact['last_run_wall_sec']:.1f}s (totals: MW={len(agg_mw)}, RF={len(agg_rf)}, FEM={len(agg_fem)}) -> {RESULTS_DIR / 'summary.json'}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
