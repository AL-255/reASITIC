#!/usr/bin/env python3
"""Spot-check reASITIC vs live original ASITIC (asitic.linux.2.2) on T01, T05, T14 at 5 GHz."""
from __future__ import annotations

import json
import os
import re
import resource
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BENCH_DIR = Path(__file__).resolve().parent
CASES_PATH = BENCH_DIR / "cases.json"
REASITIC_DIR = BENCH_DIR / "results/reasitic"
ORIG_BIN = Path.home() / "github/asitic-re/run/asitic.linux.2.2"
ORIG_LIBS = Path.home() / "github/asitic-re/run/libs"


def run_orig(tek_text: str, script: str) -> str:
    with tempfile.TemporaryDirectory() as td:
        td_p = Path(td)
        (td_p / "process.tek").write_text(tek_text)
        (td_p / "input.asit").write_text(script)
        env = dict(os.environ, TERM="dumb", INPUTRC="/dev/null", LD_LIBRARY_PATH=str(ORIG_LIBS))
        env.pop("LD_PRELOAD", None)
        def limits():
            resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        p = subprocess.run(
            [str(ORIG_BIN), "-g", "-t", str(td_p / "process.tek"), "-x", str(td_p / "input.asit")],
            cwd=td_p, env=env, input="EXIT\n", text=True, capture_output=True,
            start_new_session=True, preexec_fn=limits, timeout=120,
        )
        assert p.returncode == 0, f"Original ASITIC failed rc={p.returncode}: {p.stderr}"
        return p.stdout


def parse_pi(stdout: str) -> dict:
    pos = stdout.rfind("Pi Model at f=")
    txt = stdout[pos:] if pos >= 0 else stdout
    mq = re.search(r"Pi Model at f=.*?Q\s*=\s*([^,\s]+)\s*,\s*([^,\s]+)\s*,\s*([^\s]+)", txt)
    mlr = re.search(r"L\s*=\s*([0-9.eE+-]+)\s*nH\s+R\s*=\s*([0-9.eE+-]+)", txt)
    mc1 = re.search(r"Cs1=\s*([0-9.eE+-]+)\s*fF\s+Rs1=\s*([0-9.eE+-]+)", txt)
    mc2 = re.search(r"Cs2=\s*([0-9.eE+-]+)\s*fF\s+Rs2=\s*([0-9.eE+-]+)", txt)
    assert mq and mlr and mc1 and mc2, f"Could not parse PI2 output:\n{stdout}"
    return {
        "L_nh": float(mlr.group(1)),
        "R_ohm": float(mlr.group(2)),
        "Q1": float(mq.group(1)),
        "Q2": float(mq.group(2)),
        "Qd": float(mq.group(3)),
        "Cs1_ff": float(mc1.group(1)),
        "Rs1_ohm": float(mc1.group(2)),
        "Cs2_ff": float(mc2.group(1)),
        "Rs2_ohm": float(mc2.group(2)),
    }


def parse_trans(stdout: str) -> dict:
    m = re.search(
        r"L1=\s*([0-9.eE+-]+)\s+R1=\s*([0-9.eE+-]+)\s+L2=\s*([0-9.eE+-]+)\s+R2=\s*([0-9.eE+-]+)\s+M=\s*([0-9.eE+-]+)\s+\(k=\s*([0-9.eE+-]+)\)",
        stdout,
    )
    assert m, f"Could not parse CALCTRANS output:\n{stdout}"
    return {
        "L1_nh": float(m.group(1)),
        "R1_T_ohm": float(m.group(2)),
        "L2_nh": float(m.group(3)),
        "R2_T_ohm": float(m.group(4)),
        "M_nh": float(m.group(5)),
        "k": float(m.group(6)),
    }


def rel_err(a: float, b: float) -> float:
    return abs(a - b) / max(abs(b), 1e-12)


def main() -> None:
    assert ORIG_BIN.exists(), f"Original ASITIC binary not found: {ORIG_BIN}"
    spec = json.loads(CASES_PATH.read_text())
    by_short = {c["short_id"]: c for c in spec["cases"]}
    f_ghz = 5.0
    report = []

    for sid in ("T01", "T05", "T14"):
        case = by_short[sid]
        cid = case["id"]
        tek = (ROOT / "web/technology" / f"{case['tech']}.tek").read_text()
        tek = re.sub(r"(?mi)^\s*fftx\s*=.*$", f"fftx = {case['fft_x']}", tek)
        tek = re.sub(r"(?mi)^\s*ffty\s*=.*$", f"ffty = {case['fft_y']}", tek)
        m = case["reasitic_mesh"]
        lines = [
            f"CELL {m['length']} {m['width']} {m['thickness']}",
            f"CCELL {m['contact_length']} {m['contact_width']}",
            "MAXNW 500",
            "SAVEMAT FALSE",
            "TEKIO FALSE",
        ]
        for cr in case["creators"]:
            lines.append(f"{cr['cmd']} {cr['keywords']}")
        lines.append("EDDY FALSE")
        if case["analysis_type"] == "pi2":
            lines.append(f"PI2 {case['primary_shape']} {f_ghz}")
        else:
            lines.append(f"CALCTRANS {case['primary_shape']} {case['secondary_shape']} {f_ghz}")
        stdout = run_orig(tek, "\n".join(lines) + "\n")

        re_json = json.loads((REASITIC_DIR / f"{cid}.json").read_text())
        samp = next(s for s in re_json["runs"]["eddy_off"]["samples"] if abs(s["freq_ghz"] - f_ghz) < 1e-6)
        rm = samp["metrics"]

        if case["analysis_type"] == "pi2":
            orig = parse_pi(stdout)
            re_vals = {
                "L_nh": rm["L_eff_h"] * 1e9,
                "R_ohm": rm["R_eff_ohm"],
                "Q1": rm["Q1"],
                "Q2": rm["Q2"],
                "Qd": rm["Qd"],
                "Cs1_ff": rm["C_s1_f"] * 1e15,
                "Rs1_ohm": rm["R_s1_ohm"],
                "Cs2_ff": rm["C_s2_f"] * 1e15,
                "Rs2_ohm": rm["R_s2_ohm"],
            }
        else:
            orig = parse_trans(stdout)
            re_vals = {
                "L1_nh": rm["L1_h"] * 1e9,
                "R1_T_ohm": rm["R1_T_ohm"],
                "L2_nh": rm["L2_h"] * 1e9,
                "R2_T_ohm": rm["R2_T_ohm"],
                "M_nh": rm["M_h"] * 1e9,
                "k": rm["k"],
            }

        diffs = {k: rel_err(re_vals[k], orig[k]) for k in orig}
        max_diff = max(diffs.values())
        # Original ASITIC prints 2-4 decimal places (e.g. 1.61 nH, Q=17.1), so print-rounding tol ~1%
        row = {"id": cid, "freq_ghz": f_ghz, "original_asitic": orig, "reasitic": re_vals, "max_rel_diff_vs_printed": max_diff}
        report.append(row)
        print(f"[parity] {cid:20s} @ {f_ghz} GHz: max_rel_diff={max_diff*100:.3f}% (orig printed vs reASITIC exact)")
        for k in orig:
            print(f"    {k:10s}: orig={orig[k]:10.4g}  reASITIC={re_vals[k]:10.6g}  diff={diffs[k]*100:.3f}%")
        assert max_diff < 0.015, f"Parity mismatch on {cid}: {row}"

    (REASITIC_DIR / "parity_spotcheck.json").write_text(json.dumps(report, indent=2) + "\n")
    print("\nALL 3 LIVE PARITY SPOT-CHECKS PASSED (reASITIC == original ASITIC within printed precision)!")


if __name__ == "__main__":
    main()
