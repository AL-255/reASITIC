#!/usr/bin/env python3
"""Remote Keysight ADS 2024u2.1 Momentum MW out-of-sample validation runner.

Runs headless Keysight ADS on vlsipool-j20 via badwater jump host:
  ssh -o BatchMode=yes -o ConnectTimeout=15 \
      -J anhangli@badwater.eecs.umich.edu anhangli@vlsipool-j20

Reads generated 7-file Momentum packages from benchmarks/ads-validation/ads_inputs/<id>/
and writes Touchstone (.s2p/.s4p), raw CITIFILE (.afs/.cti), and canonical JSON
results into benchmarks/ads-validation/results/ads/.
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
BENCH_DIR = REPO_ROOT / "benchmarks" / "ads-validation"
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


def ssh_run(
    remote_bash: str,
    *,
    timeout: int = 360,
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
        out = proc.stdout.decode("utf-8", errors="replace")[-2500:]
        err = proc.stderr.decode("utf-8", errors="replace")[-2500:]
        raise RuntimeError(
            f"Remote SSH command failed (rc={proc.returncode}):\n"
            f"--- STDOUT ---\n{out}\n--- STDERR ---\n{err}"
        )
    return proc


def parse_citifile(text: str) -> dict[str, Any]:
    """Parse an N-port Keysight ADS Momentum CITIFILE (.afs / .cti)."""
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
            vals = [S[k, 0, 0], S[k, 1, 0], S[k, 0, 1], S[k, 1, 1]]
            s_str = " ".join(f"{v.real:.12e} {v.imag:.12e}" for v in vals)
            lines.append(f"{f_ghz:.9f} {s_str}")
        else:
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
    m_mode = re.search(r"Simulation Mode:\s*(\S+)", log_text)
    if m_mode:
        info["banner_mode"] = m_mode.group(1)
    lic_times = [float(x) for x in re.findall(r"License checkout took ([0-9.]+) sec", log_text)]
    if lic_times:
        info["license_checkout_sec"] = sum(lic_times)
    return info


def load_case_metadata(case_ids_filter: list[str] | None) -> list[dict[str, Any]]:
    raw = json.loads(CASES_JSON.read_text())
    cases: list[dict[str, Any]] = []
    for c in raw["cases"]:
        cid = c["id"]
        short_id = c.get("short_id", cid.split("_")[0])
        if case_ids_filter and cid not in case_ids_filter and short_id not in case_ids_filter:
            continue
        inp_dir = ADS_INPUTS_DIR / cid
        if not inp_dir.exists():
            raise FileNotFoundError(f"Missing ADS input directory: {inp_dir}")
        f_min = float(c["freq_start_ghz"])
        f_max = float(c["freq_stop_ghz"])
        ltd_hash = hashlib.sha1((inp_dir / "proj.ltd").read_bytes()).hexdigest()[:10]
        stack = c["tech"]
        cases.append({
            "id": cid,
            "short_id": short_id,
            "stack": stack,
            "ltd_hash": ltd_hash,
            "f_min_ghz": f_min,
            "f_max_ghz": f_max,
            "sub_key": f"{stack}_{ltd_hash}_{f_min:.2f}_{f_max:.2f}",
            "ports": int(c.get("ports", 2)),
            "input_dir": inp_dir,
        })
    return cases


def upload_inputs(cases: list[dict[str, Any]], remote_dir: str) -> None:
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
        timeout=90,
    )
    print(f"[upload] Uploaded {len(cases)} ADS input packages ({len(payload)/1024:.1f} KiB) in {time.time()-t0:.2f}s", flush=True)


def run_remote_momentum_case(
    case: dict[str, Any],
    remote_dir: str,
    *,
    save_sub_cache: bool = False,
    use_sub_cache: bool = False,
    timeout: int = 480,
) -> dict[str, Any]:
    cid = case["id"]
    f_max = case["f_max_ghz"]
    sub_key = case["sub_key"]
    work_dir = f"{remote_dir}/mw/{cid}"
    src_dir = f"{remote_dir}/inputs/{cid}"
    cache_dir = f"{remote_dir}/sub_cache/mw_{sub_key}"

    proj_a_text = (case["input_dir"] / "proj_a").read_text()
    via_poly_count = len(re.findall(r"^ADD P10\d+\b", proj_a_text, flags=re.MULTILINE))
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

python3 - <<'PY'
import re
p = open("proj.opt").read()
if re.search(r"simulationMode\\s+\\S+;", p):
    p = re.sub(r"simulationMode\\s+\\S+;", "simulationMode 1;", p)
else:
    p = "simulationMode 1;\\n" + p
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
nice -n 10 adsMomWrapper -O -3D proj proj > step_S.log 2>&1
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
        raise RuntimeError(f"{cid}: missing ===CITI_BEGIN=== marker in output")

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

    RAW_DIR.mkdir(parents=True, exist_ok=True)
    ext_raw = "afs" if citi_fname.endswith(".afs") else "cti"
    raw_path = RAW_DIR / f"{cid}_mw.{ext_raw}"
    raw_path.write_text(citi_text)

    n_ports = parsed["n_ports"]
    ts_path = RESULTS_DIR / f"{cid}_mw.s{n_ports}p"
    write_touchstone(
        ts_path,
        parsed["freqs_hz"],
        parsed["S"],
        comment=f"{cid} MW ({citi_fname})",
    )

    result = {
        "case_id": cid,
        "mode": "mw",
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
        f"  [MW] {cid:22s} ({case['stack']:16s}): "
        f"solve={t_S:5.1f}s (wall={wall_sec:5.1f}s), "
        f"mat={log_info.get('matrix_size')}->{log_info.get('matrix_size_reduced')}, "
        f"vias={via_poly_count:4d}(VAS={'Y' if vas_enabled else 'N'}), "
        f"em={log_info.get('em_sample_count')}, pts={len(parsed['freqs_hz'])}, "
        f"sv={parsed['max_singular_value']:.5f}, recip={parsed['max_reciprocity_err']:.2e}, "
        f"sub_reused={log_info.get('substrate_reused')}",
        flush=True,
    )
    return result


def save_case_json(cid: str, updates: dict[str, Any]) -> None:
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    out_path = RESULTS_DIR / f"{cid}.json"
    data = json.loads(out_path.read_text()) if out_path.exists() else {"case_id": cid}
    data.update(updates)
    out_path.write_text(json.dumps(data, indent=2) + "\n")


def main() -> int:
    ap = argparse.ArgumentParser(description="Run Keysight ADS 2024u2.1 Momentum MW validation on vlsipool-j20")
    ap.add_argument("--cases", default="all", help="Comma-separated case IDs or 'all'")
    ap.add_argument("--mode", choices=["validate", "mw"], default="mw")
    ap.add_argument("--jobs", type=int, default=3, help="Max concurrent remote Momentum jobs (recommended 2-3)")
    ap.add_argument("--remote-dir", default="/tmp/reasitic-ads-val")
    ap.add_argument("--keep-remote", action="store_true")
    args = ap.parse_args()

    case_filter = None if args.cases == "all" else [x.strip() for x in args.cases.split(",") if x.strip()]
    cases = load_case_metadata(case_filter)
    if not cases:
        print("No cases found.", file=sys.stderr)
        return 1

    print(f"[init] Loaded {len(cases)} validation cases across {len({c['stack'] for c in cases})} unseen stacks", flush=True)
    t_all0 = time.time()

    upload_inputs(cases, args.remote_dir)

    # Identify 1 representative per unique (stack, ltd_hash, f_min, f_max) substrate group
    sub_reps: dict[str, dict[str, Any]] = {}
    for c in cases:
        if c["sub_key"] not in sub_reps:
            sub_reps[c["sub_key"]] = c

    rep_desc = [(v["short_id"], v["stack"], f"{v['f_min_ghz']}-{v['f_max_ghz']}G") for v in sub_reps.values()]
    print(f"[validate] {len(sub_reps)} unique (stack, f_range) substrate groups: {rep_desc}", flush=True)

    if args.mode == "validate":
        # Validate all selected cases with -T and -M (applying VAS ON; for >60 via cuts)
        def _val_one(c: dict[str, Any]) -> tuple[str, str]:
            cid = c["id"]
            f_max = c["f_max_ghz"]
            proj_a_text = (c["input_dir"] / "proj_a").read_text()
            via_poly_count = len(re.findall(r"^ADD P10\d+\b", proj_a_text, flags=re.MULTILINE))
            vas_cmd = "grep -q 'VAS ON;' proj.opt || printf '\\nVAS ON;\\n' >> proj.opt" if via_poly_count > 60 else "true"
            ssh_run(
                f"module load ads/2024u2.1 && rm -rf {shlex.quote(args.remote_dir)}/val/{cid} && "
                f"mkdir -p {shlex.quote(args.remote_dir)}/val/{cid} && "
                f"cp {shlex.quote(args.remote_dir)}/inputs/{cid}/* {shlex.quote(args.remote_dir)}/val/{cid}/ && "
                f"cd {shlex.quote(args.remote_dir)}/val/{cid} && {vas_cmd} && "
                f"adsMomWrapper -T --ltd2legacy --expand proj && adsMomWrapper -M proj proj {f_max:g}",
                timeout=120,
            )
            return cid, c["stack"]

        with ThreadPoolExecutor(max_workers=min(4, args.jobs + 1)) as ex:
            futs = [ex.submit(_val_one, c) for c in cases]
            for fut in as_completed(futs):
                cid, stack = fut.result()
                print(f"  [VAL OK] {cid:22s} ({stack})", flush=True)
        print(f"[validate] All {len(cases)} cases / {len({c['stack'] for c in cases})} stacks passed -T & -M in {time.time()-t_all0:.1f}s", flush=True)
        return 0

    summary: dict[str, Any] = {"mw": {}}
    rep_cases = list(sub_reps.values())
    rep_ids = {c["id"] for c in rep_cases}
    rest_cases = [c for c in cases if c["id"] not in rep_ids]

    print(f"[mw] Phase 1: pre-warming {len(rep_cases)} substrate groups (jobs={args.jobs})...", flush=True)
    with ThreadPoolExecutor(max_workers=args.jobs) as ex:
        futs = {
            ex.submit(run_remote_momentum_case, c, args.remote_dir, save_sub_cache=True): c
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
                ex.submit(run_remote_momentum_case, c, args.remote_dir, use_sub_cache=True): c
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

    # Write compact summary
    RESULTS_DIR.mkdir(parents=True, exist_ok=True)
    compact = {}
    failed = []
    for cid, r in sorted(summary["mw"].items()):
        if r.get("status") == "failed":
            failed.append(cid)
            compact[cid] = r
        else:
            compact[cid] = {
                "case_id": cid,
                "stack": r["stack"],
                "n_ports": r["n_ports"],
                "citi_mode": r["citi_mode"],
                "timing_sec": r["timing_sec"],
                "solver_meta": {
                    k: r["solver_meta"].get(k)
                    for k in ("matrix_size", "matrix_size_reduced", "em_sample_count", "adaptive_100pct", "substrate_reused", "via_poly_count", "vas_enabled")
                },
                "diagnostics": r["diagnostics"],
                "touchstone": r["touchstone"],
            }

    summary_path = RESULTS_DIR / "summary.json"
    summary_path.write_text(json.dumps({
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime()),
        "total_wall_sec": round(time.time() - t_all0, 2),
        "n_cases": len(cases),
        "n_passed": len(cases) - len(failed),
        "failed": failed,
        "mw": compact,
    }, indent=2) + "\n")

    if not args.keep_remote:
        try:
            ssh_run(f"rm -rf {shlex.quote(args.remote_dir)}", timeout=30, check=False)
            print(f"[cleanup] Removed remote {args.remote_dir}", flush=True)
        except Exception as exc:
            print(f"[cleanup] Warning: failed to remove {args.remote_dir}: {exc}", file=sys.stderr)

    print(f"[done] Finished {len(cases) - len(failed)}/{len(cases)} MW cases in {time.time()-t_all0:.1f}s (failed={failed})", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
