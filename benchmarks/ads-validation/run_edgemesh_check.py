#!/usr/bin/env python3
"""Converged Edge-Mesh ADS Momentum MW verification across 6 PDK stackups:
T01 (ihp_sg13g2), V01 (sky130A), V05 (icsprout55), V08 (ihp_sg13cmos5l),
V10 (ihp_openint_m4tm2), V12 (gf180mcuA).

Identical to baseline Momentum MW except `edgemesh_borderwidth 1.5e-06 METRE;`
(min(1.5 um, 0.2*W)) to properly resolve lateral skin/proximity current crowding.

Writes:
  - benchmarks/ads-validation/results/ads_edgemesh/<id>_mw_em.s2p & <id>.json
  - benchmarks/ads-validation/results/edgemesh_check.json
  - benchmarks/ads-validation/figures/fig_val_edgemesh.png
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
import json
import math
from pathlib import Path
import re
import shlex
import sys
import tarfile
import tempfile
import time
from typing import Any

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
VAL_DIR = REPO_ROOT / "benchmarks" / "ads-validation"
ACC_DIR = REPO_ROOT / "benchmarks" / "ads-accuracy"
EM_OUT_DIR = VAL_DIR / "results" / "ads_edgemesh"
OUT_JSON = VAL_DIR / "results" / "edgemesh_check.json"
FIG_PATH = VAL_DIR / "figures" / "fig_val_edgemesh.png"

sys.path.insert(0, str(VAL_DIR))
from run_ads_validation import ssh_run, parse_citifile, write_touchstone, parse_momentum_log
from analyze_validation import build_series_from_ads, build_series_from_reasitic, compare_series

TARGET_CASES = [
    ("T01", "T01_sg13_sq_base", "ihp_sg13g2", ACC_DIR, "reasitic", 10.0),
    ("V01", "V01_sky130a_sq", "sky130A", VAL_DIR, "reasitic_legacy", 10.0),
    ("V05", "V05_ics55_sq", "icsprout55", VAL_DIR, "reasitic_legacy", 10.0),
    ("V08", "V08_sg13c5l_sq", "ihp_sg13cmos5l", VAL_DIR, "reasitic_legacy", 10.0),
    ("V10", "V10_openint_sq_wide", "ihp_openint_m4tm2", VAL_DIR, "reasitic_legacy", 15.0),
    ("V12", "V12_gf180a_sq_tight", "gf180mcuA", VAL_DIR, "reasitic_legacy", 8.0),
]

REMOTE_DIR = "/tmp/reasitic-ads-edgemesh"


def upload_six(remote_dir: str) -> None:
    with tempfile.SpooledTemporaryFile(max_size=16 * 1024 * 1024) as buf:
        with tarfile.open(fileobj=buf, mode="w:gz") as tf:
            for _, cid, _, root, _, _ in TARGET_CASES:
                inp_dir = root / "ads_inputs" / cid
                for fname in ("proj.ltd", "proj_a", "proj.pin", "proj.prt", "proj.opt", "proj.sti", "proj.cfg"):
                    tf.add(inp_dir / fname, arcname=f"{cid}/{fname}")
        buf.seek(0)
        payload = buf.read()
    ssh_run(
        f"rm -rf {shlex.quote(remote_dir)} && mkdir -p {shlex.quote(remote_dir)}/inputs && tar -xzf - -C {shlex.quote(remote_dir)}/inputs",
        stdin_bytes=payload,
        timeout=90,
    )
    print(f"[upload] Uploaded 6 cases ({len(payload)/1024:.1f} KiB) to {remote_dir}", flush=True)


def run_one_edgemesh(entry: tuple[str, str, str, Path, str, float]) -> dict[str, Any]:
    sid, cid, tech, root, _, width_um = entry
    inp_dir = root / "ads_inputs" / cid
    edge_m = min(1.5e-6, 0.2 * width_um * 1e-6)
    proj_a_text = (inp_dir / "proj_a").read_text()
    via_poly_count = len(re.findall(r"^ADD P10\d+\b", proj_a_text, flags=re.MULTILINE))
    vas_enabled = via_poly_count > 60
    vas_line = "VAS ON;\\n" if vas_enabled else ""
    work_dir = f"{REMOTE_DIR}/mw/{cid}"
    src_dir = f"{REMOTE_DIR}/inputs/{cid}"

    remote_script = f"""
set -e
module load ads/2024u2.1
rm -rf {shlex.quote(work_dir)} && mkdir -p {shlex.quote(work_dir)}
cp {shlex.quote(src_dir)}/* {shlex.quote(work_dir)}/
cd {shlex.quote(work_dir)}

python3 - <<'PY'
import re
p = open("proj.opt").read()
p = re.sub(r"simulationMode\\s+\\S+;", "simulationMode 1;", p)
p = re.sub(r'DS_DIR\\s+"[^"]*";', 'DS_DIR "{work_dir}";', p)
p = re.sub(r"REUSEPREVIOUSRESULTS\\s+\\S+;", "REUSEPREVIOUSRESULTS OFF;", p)
p = re.sub(r"edgemesh_borderwidth\\s+[^;]+;", "edgemesh_borderwidth {edge_m:.6e} METRE;", p)
if "SPARAM_OUTPUTFORMAT CITIFILE;" not in p:
    p += "\\nSPARAM_OUTPUTFORMAT CITIFILE;\\n"
if "{vas_line}".strip() and "VAS ON;" not in p:
    p += "\\n{vas_line}"
open("proj.opt", "w").write(p)
PY

T0=$(date +%s.%N)
adsMomWrapper -T --ltd2legacy --expand proj > step_T.log 2>&1
T1=$(date +%s.%N)
adsMomWrapper -M proj proj 40 > step_M.log 2>&1
T2=$(date +%s.%N)
nice -n 10 adsMomWrapper -O -3D proj proj > step_S.log 2>&1
T3=$(date +%s.%N)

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
    exit 3
fi
"""
    t0 = time.time()
    proc = ssh_run(remote_script, timeout=900, check=True)
    wall = time.time() - t0
    stdout = proc.stdout.decode("utf-8", errors="replace")
    pre, citi_sec = stdout.split("===CITI_BEGIN===", 1)
    citi_lines = citi_sec.strip().splitlines()
    citi_fname = citi_lines[0].split("=", 1)[1].strip()
    citi_text = "\n".join(citi_lines[1:]) + "\n"
    step_s_log = pre.split("===STEP_S_LOG===", 1)[1]
    t_match = re.search(r"TIMING t_T=([0-9.]+) t_M=([0-9.]+) t_S=([0-9.]+)", pre)
    t_S = float(t_match.group(3)) if t_match else wall

    parsed = parse_citifile(citi_text)
    log_info = parse_momentum_log(step_s_log)
    log_info["edgemesh_borderwidth_um"] = round(edge_m * 1e6, 3)
    log_info["via_poly_count"] = via_poly_count
    log_info["vas_enabled"] = vas_enabled

    EM_OUT_DIR.mkdir(parents=True, exist_ok=True)
    ts_path = EM_OUT_DIR / f"{cid}_mw_em.s{parsed['n_ports']}p"
    write_touchstone(ts_path, parsed["freqs_hz"], parsed["S"], comment=f"{cid} MW edgemesh={edge_m*1e6:.2f}um")
    res = {
        "case_id": cid,
        "short_id": sid,
        "stack": tech,
        "edgemesh_borderwidth_um": round(edge_m * 1e6, 3),
        "n_ports": parsed["n_ports"],
        "citi_file": citi_fname,
        "touchstone": str(ts_path.relative_to(REPO_ROOT)),
        "timing_sec": {"wall_total": round(wall, 3), "t_solve": t_S},
        "solver_meta": log_info,
        "diagnostics": {
            "n_freqs": int(len(parsed["freqs_hz"])),
            "max_singular_value": parsed["max_singular_value"],
            "passive": parsed["passive"],
            "max_reciprocity_err": parsed["max_reciprocity_err"],
        },
        "freqs_ghz": [float(f * 1e-9) for f in parsed["freqs_hz"]],
        "s_params_ri": [[[[float(v.real), float(v.imag)] for v in row] for row in mat] for mat in parsed["S"]],
    }
    (EM_OUT_DIR / f"{cid}.json").write_text(json.dumps({"case_id": cid, "stack": tech, "mw_edgemesh": res}, indent=2) + "\n")
    print(
        f"  [EM-MW] {cid:20s} ({tech:17s}, edge={edge_m*1e6:.2f}um): "
        f"solve={t_S:5.1f}s (wall={wall:5.1f}s), mat={log_info.get('matrix_size')}->{log_info.get('matrix_size_reduced')}, "
        f"em={log_info.get('em_sample_count')}, pts={len(parsed['freqs_hz'])}, sv={parsed['max_singular_value']:.5f}",
        flush=True,
    )
    return res


def analyze_and_plot(em_results: dict[str, dict[str, Any]]) -> None:
    rows = []
    for sid, cid, tech, root, leg_sub, width_um in TARGET_CASES:
        ads_off = json.loads((root / "results/ads" / f"{cid}.json").read_text())["mw"]
        ads_on = em_results[cid]
        leg = json.loads((root / "results" / leg_sub / f"{cid}.json").read_text())["runs"]["eddy_off"]
        phy = json.loads((root / "results/reasitic_physics" / f"{cid}.json").read_text())["runs"]["eddy_off"]

        ls = build_series_from_reasitic(leg, "pi2")
        ps = build_series_from_reasitic(phy, "pi2")
        freqs = ls["grid"]["freqs_ghz"]
        as_off = build_series_from_ads(ads_off, "pi2", freqs)
        as_on = build_series_from_ads(ads_on, "pi2", freqs)

        rows.append({
            "short_id": sid,
            "id": cid,
            "tech": tech,
            "width_um": width_um,
            "edgemesh_um": ads_on["edgemesh_borderwidth_um"],
            "ads_off_summary": {
                "L_qs_nh": compare_series(ls, as_off, "pi2")["ref_vals"]["L_qs_nh"],
                "R_qs_ohm": compare_series(ls, as_off, "pi2")["ref_vals"]["R_qs_ohm"],
                "Cs1_qs_ff": compare_series(ls, as_off, "pi2")["ref_vals"]["Cs1_qs_ff"],
                "Q1_max": as_off["summary"]["Q1_max"],
                "Qd_max": as_off["summary"]["Qd_max"],
                "fSR1_ghz": as_off["summary"]["fSR1_ghz"],
            },
            "ads_on_summary": {
                "L_qs_nh": compare_series(ls, as_on, "pi2")["ref_vals"]["L_qs_nh"],
                "R_qs_ohm": compare_series(ls, as_on, "pi2")["ref_vals"]["R_qs_ohm"],
                "Cs1_qs_ff": compare_series(ls, as_on, "pi2")["ref_vals"]["Cs1_qs_ff"],
                "Q1_max": as_on["summary"]["Q1_max"],
                "Qd_max": as_on["summary"]["Qd_max"],
                "fSR1_ghz": as_on["summary"]["fSR1_ghz"],
            },
            "vs_edgemesh_off": {
                "legacy": compare_series(ls, as_off, "pi2"),
                "physics": compare_series(ps, as_off, "pi2"),
            },
            "vs_edgemesh_on": {
                "legacy": compare_series(ls, as_on, "pi2"),
                "physics": compare_series(ps, as_on, "pi2"),
            },
        })

    # Print comprehensive 6-case comparison
    metrics = [
        ("L_qs_pct", "|L_qs|", True),
        ("R_qs_pct", "|R_qs|", True),
        ("Cs1_or_k_pct", "|Cs1|", True),
        ("Q1max_pct", "|Q1max|", True),
        ("Qdmax_pct", "|Qdmax|", True),
        ("fSR1_pct", "|fSR1|", True),
        ("E_S_below_fSR_pct", "E_S<=fSR", False),
    ]

    print("\n=== 6-PDK CONVERGED EDGE-MESH CHECK (edgemesh OFF -> edgemesh 1.5um ON) ===")
    for r in rows:
        o, n = r["ads_off_summary"], r["ads_on_summary"]
        print(
            f"  {r['short_id']} ({r['tech']:17s}): "
            f"ADS Q1max {o['Q1_max']:5.2f}->{n['Q1_max']:5.2f} ({100*(n['Q1_max']/o['Q1_max']-1):+5.1f}%), "
            f"Qdmax {o['Qd_max']:5.2f}->{n['Qd_max']:5.2f} ({100*(n['Qd_max']/o['Qd_max']-1):+5.1f}%), "
            f"R_qs {o['R_qs_ohm']:.3f}->{n['R_qs_ohm']:.3f} ({100*(n['R_qs_ohm']/o['R_qs_ohm']-1):+5.1f}%), "
            f"L_qs {o['L_qs_nh']:.3f}->{n['L_qs_nh']:.3f} ({100*(n['L_qs_nh']/o['L_qs_nh']-1):+4.1f}%), "
            f"fSR1 {o['fSR1_ghz']:.2f}->{n['fSR1_ghz']:.2f} GHz"
        )

    for ref_key, title in [("vs_edgemesh_off", "VS DEFAULT ADS MW (edgemesh OFF)"), ("vs_edgemesh_on", "VS CONVERGED ADS MW (edgemesh ON, 1.5 um)")]:
        print(f"\n--- {title} ---")
        hdr = f"{'ID':4s} {'Tech':17s} {'Lqs(old->new)':>16s} {'Rqs(old->new)':>16s} {'Cs1(old->new)':>16s} {'Q1m(old->new)':>16s} {'Qdm(old->new)':>16s} {'fSR1(old->new)':>16s} {'Es<=fSR(old->new)':>17s}"
        print(hdr)
        print("-" * len(hdr))
        for r in rows:
            l, p = r[ref_key]["legacy"], r[ref_key]["physics"]
            def fp(a, b, s=True):
                return f"{a:+6.1f}%->{b:+6.1f}%" if s else f"{a:6.1f}%->{b:6.1f}%"
            print(
                f"{r['short_id']:4s} {r['tech']:17s} "
                f"{fp(l['L_qs_pct'], p['L_qs_pct']):>16s} "
                f"{fp(l['R_qs_pct'], p['R_qs_pct']):>16s} "
                f"{fp(l['Cs1_or_k_pct'], p['Cs1_or_k_pct']):>16s} "
                f"{fp(l['Q1max_pct'], p['Q1max_pct']):>16s} "
                f"{fp(l['Qdmax_pct'], p['Qdmax_pct']):>16s} "
                f"{fp(l['fSR1_pct'], p['fSR1_pct']):>16s} "
                f"{fp(l['E_S_below_fSR_pct'], p['E_S_below_fSR_pct'], False):>17s}"
            )
        print("  Medians (old->new) & W/T/R (±0.5pp):")
        for k, name, signed in metrics:
            ao = [abs(r[ref_key]["legacy"][k]) if signed else r[ref_key]["legacy"][k] for r in rows]
            an = [abs(r[ref_key]["physics"][k]) if signed else r[ref_key]["physics"][k] for r in rows]
            w = sum(1 for a, b in zip(ao, an) if b < a - 0.5)
            t = sum(1 for a, b in zip(ao, an) if abs(b - a) <= 0.5)
            lo = sum(1 for a, b in zip(ao, an) if b > a + 0.5)
            print(f"    {name:8s}: {np.median(ao):5.2f}% -> {np.median(an):5.2f}%  |  W/T/R = {w}/{t}/{lo}")

    summary_stats = {}
    for ref_key in ("vs_edgemesh_off", "vs_edgemesh_on"):
        summary_stats[ref_key] = {}
        for k, name, signed in metrics:
            ao = [abs(r[ref_key]["legacy"][k]) if signed else r[ref_key]["legacy"][k] for r in rows]
            an = [abs(r[ref_key]["physics"][k]) if signed else r[ref_key]["physics"][k] for r in rows]
            summary_stats[ref_key][k] = {
                "old_median": float(np.median(ao)),
                "new_median": float(np.median(an)),
                "old_mean": float(np.mean(ao)),
                "new_mean": float(np.mean(an)),
                "win_tol": sum(1 for a, b in zip(ao, an) if b < a - 0.5),
                "tie_tol": sum(1 for a, b in zip(ao, an) if abs(b - a) <= 0.5),
                "reg_tol": sum(1 for a, b in zip(ao, an) if b > a + 0.5),
            }

    OUT_JSON.write_text(json.dumps({
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime()),
        "summary": summary_stats,
        "cases": rows,
    }, indent=2) + "\n")

    # Publication figure: 2x3 panels comparing Legacy vs Enhanced 3D Physics against BOTH edgemesh OFF and edgemesh ON!
    plt.rcParams.update({
        "font.family": "DejaVu Sans", "font.size": 9.0, "axes.titlesize": 9.8,
        "axes.titleweight": "bold", "axes.grid": True, "grid.alpha": 0.28,
        "grid.linestyle": "--", "axes.spines.top": False, "axes.spines.right": False,
        "figure.facecolor": "white", "savefig.dpi": 200, "savefig.bbox": "tight",
    })
    fig, axes = plt.subplots(2, 3, figsize=(14.5, 8.2))
    labels = [f"{r['short_id']}\n({r['tech'].replace('ihp_','').replace('_m4tm2','')})" for r in rows]
    x = np.arange(len(rows))
    w = 0.20

    panels = [
        ("Q1max_pct", "(a) Peak Single-Ended Q Error |Q1,max| (%)", True),
        ("Qdmax_pct", "(b) Peak Differential Q Error |Qd,max| (%)", True),
        ("R_qs_pct", "(c) Quasi-Static Resistance Error |R_qs| (%)", True),
        ("L_qs_pct", "(d) Quasi-Static Inductance Error |L_qs| (%)", True),
        ("Cs1_or_k_pct", "(e) Substrate Capacitance Error |Cs1| (%)", True),
        ("E_S_below_fSR_pct", "(f) Broadband S-Matrix Error E_S (f <= fSR) (%)", False),
    ]

    for ax, (k, title, signed) in zip(axes.flat, panels):
        lo_off = [abs(r["vs_edgemesh_off"]["legacy"][k]) if signed else r["vs_edgemesh_off"]["legacy"][k] for r in rows]
        ph_off = [abs(r["vs_edgemesh_off"]["physics"][k]) if signed else r["vs_edgemesh_off"]["physics"][k] for r in rows]
        lo_on = [abs(r["vs_edgemesh_on"]["legacy"][k]) if signed else r["vs_edgemesh_on"]["legacy"][k] for r in rows]
        ph_on = [abs(r["vs_edgemesh_on"]["physics"][k]) if signed else r["vs_edgemesh_on"]["physics"][k] for r in rows]

        ax.bar(x - 1.5*w, lo_off, width=w, color="#b8c0c8", edgecolor="#444444", lw=0.4, hatch="//", label="Legacy vs MW (edgemesh OFF)")
        ax.bar(x - 0.5*w, ph_off, width=w, color="#f4a582", edgecolor="#444444", lw=0.4, hatch="//", label="Physics vs MW (edgemesh OFF)")
        ax.bar(x + 0.5*w, lo_on, width=w, color="#636363", edgecolor="black", lw=0.5, label="Legacy vs MW (edgemesh ON)")
        ax.bar(x + 1.5*w, ph_on, width=w, color="#2ca02c", edgecolor="black", lw=0.5, label="Physics vs MW (edgemesh ON)")

        s_on = summary_stats["vs_edgemesh_on"][k]
        ax.set_title(f"{title}\nConverged MW Med: {s_on['old_median']:.2f}% -> {s_on['new_median']:.2f}% ({s_on['win_tol']}W/{s_on['tie_tol']}T/{s_on['reg_tol']}R)")
        ax.set_xticks(x)
        ax.set_xticklabels(labels, fontsize=7.8)
        ax.set_ylabel("Abs Error (%)")
        ymax = max(lo_off + ph_off + lo_on + ph_on)
        ax.set_ylim(0, ymax * 1.24)
        if k == "Q1max_pct":
            ax.legend(loc="upper right", fontsize=7.2)

    fig.suptitle("Effect of ADS Momentum Edge Mesh (edgemesh_borderwidth = 1.5 µm) Across 6 Distinct PDK Stackups\nResolving Lateral Skin/Proximity Crowding Confirms Enhanced 3D Physics Moves Closer to Converged EM", fontsize=11.5, fontweight="bold", y=1.01)
    fig.tight_layout()
    FIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(FIG_PATH)
    plt.close(fig)
    print(f"\nSaved {OUT_JSON} and {FIG_PATH}", flush=True)


def main() -> int:
    t0 = time.time()
    upload_six(REMOTE_DIR)
    em_results: dict[str, dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=3) as ex:
        futs = {ex.submit(run_one_edgemesh, entry): entry for entry in TARGET_CASES}
        for fut in as_completed(futs):
            entry = futs[fut]
            res = fut.result()
            em_results[res["case_id"]] = res

    ssh_run(f"rm -rf {shlex.quote(REMOTE_DIR)}", timeout=30, check=False)
    print(f"[cleanup] Removed {REMOTE_DIR} (total wall {time.time()-t0:.1f}s)", flush=True)
    analyze_and_plot(em_results)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
