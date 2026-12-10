#!/usr/bin/env python3
"""Run reASITIC frequency sweeps for all 18 out-of-sample validation cases (V01-V18)
in BOTH Legacy mode (REASITIC_PHYSICS_MODE=0) and Enhanced 3D Physics mode (REASITIC_PHYSICS_MODE=1).

Reads:
  - benchmarks/ads-validation/cases.json
  - web/technology/*.tek (10 unseen PDKs)
  - build/all-geometry-modes-runner

Writes:
  - benchmarks/ads-validation/results/reasitic_legacy/{<id>.json, <id>_<run>.s2p, summary.json}
  - benchmarks/ads-validation/results/reasitic_physics/{<id>.json, <id>_<run>.s2p, summary.json}
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
import math
import os
import subprocess
import time
from pathlib import Path

from generate_validation_benches import parse_tek

ROOT = Path(__file__).resolve().parents[2]
BENCH_DIR = Path(__file__).resolve().parent
CASES_PATH = BENCH_DIR / "cases.json"
RESULTS_ROOT = BENCH_DIR / "results"
RUNNER_BIN = ROOT / "build/all-geometry-modes-runner"
Z0 = 50.0


def c_from_pair(p: list[float]) -> complex:
    return complex(float(p[0]), float(p[1]))


def c_to_pair(z: complex) -> list[float]:
    return [float(z.real), float(z.imag)]


def inv2x2(m: list[list[complex]]) -> list[list[complex]] | None:
    det = m[0][0] * m[1][1] - m[0][1] * m[1][0]
    if abs(det) < 1e-36 or not (math.isfinite(det.real) and math.isfinite(det.imag)):
        return None
    return [
        [m[1][1] / det, -m[0][1] / det],
        [-m[1][0] / det, m[0][0] / det],
    ]


def y_to_s_2x2(Y: list[list[complex]], z0: float = Z0) -> list[list[complex]]:
    """Exact S = (I - Z0*Y)(I + Z0*Y)^(-1)."""
    y11, y12 = Y[0][0], Y[0][1]
    y21, y22 = Y[1][0], Y[1][1]
    y0 = 1.0 / z0
    den = (y0 + y11) * (y0 + y22) - y12 * y21
    s11 = ((y0 - y11) * (y0 + y22) + y12 * y21) / den
    s12 = (-2.0 * y12 * y0) / den
    s21 = (-2.0 * y21 * y0) / den
    s22 = ((y0 + y11) * (y0 - y22) + y12 * y21) / den
    return [[s11, s12], [s21, s22]]


def max_singular_value_2x2(S: list[list[complex]]) -> float:
    """Largest singular value sigma_1(S) for passivity check (passive iff <= 1)."""
    a = abs(S[0][0]) ** 2 + abs(S[1][0]) ** 2
    d = abs(S[0][1]) ** 2 + abs(S[1][1]) ** 2
    b = S[0][0].conjugate() * S[0][1] + S[1][0].conjugate() * S[1][1]
    tr = a + d
    disc = math.sqrt(max(0.0, (a - d) ** 2 + 4.0 * (abs(b) ** 2)))
    return math.sqrt(max(0.0, 0.5 * (tr + disc)))


def extract_pi_metrics(Y: list[list[complex]], freq_hz: float) -> dict:
    """Single-ended + differential Pi extraction from canonical Y."""
    w = 2.0 * math.pi * freq_hz
    y11, y12 = Y[0][0], Y[0][1]
    y21, y22 = Y[1][0], Y[1][1]

    ys = -y21
    zs = 1.0 / ys if abs(ys) > 1e-30 else complex(float("nan"), float("nan"))
    l_eff = zs.imag / w
    r_eff = zs.real

    yp1 = y11 + y21
    yp2 = y22 + y12
    zp1 = 1.0 / yp1 if abs(yp1) > 1e-18 else None
    zp2 = 1.0 / yp2 if abs(yp2) > 1e-18 else None
    c_s1 = (-1.0 / (w * zp1.imag)) if (zp1 is not None and abs(zp1.imag) > 1e-30) else 0.0
    r_s1 = zp1.real if zp1 is not None else 1e15
    c_s2 = (-1.0 / (w * zp2.imag)) if (zp2 is not None and abs(zp2.imag) > 1e-30) else 0.0
    r_s2 = zp2.real if zp2 is not None else 1e15

    z_in1 = 1.0 / y11 if abs(y11) > 1e-30 else complex(float("nan"), float("nan"))
    q1 = -y11.imag / y11.real if abs(y11.real) > 1e-30 else float("nan")
    q2 = -y22.imag / y22.real if abs(y22.real) > 1e-30 else float("nan")
    l1_se = z_in1.imag / w

    det = y11 * y22 - y12 * y21
    z_d = (y11 + y22 + y12 + y21) / det if abs(det) > 1e-36 else complex(float("nan"), float("nan"))
    q_d = z_d.imag / z_d.real if abs(z_d.real) > 1e-30 else float("nan")
    l_d = z_d.imag / w

    return {
        "L_eff_h": l_eff,
        "R_eff_ohm": r_eff,
        "C_s1_f": c_s1,
        "R_s1_ohm": r_s1,
        "C_s2_f": c_s2,
        "R_s2_ohm": r_s2,
        "Q1": q1,
        "Q2": q2,
        "Qd": q_d,
        "L1_se_h": l1_se,
        "Ld_h": l_d,
        "Z_in1_ohm": c_to_pair(z_in1),
        "Z_d_ohm": c_to_pair(z_d),
    }


def extract_trans_metrics(Y: list[list[complex]], freq_hz: float) -> dict:
    """2-winding grounded-return transformer extraction from canonical Y."""
    w = 2.0 * math.pi * freq_hz
    Z = inv2x2(Y)
    assert Z is not None, "Singular 2x2 transformer Y matrix"
    z11, z12, z22 = Z[0][0], Z[0][1], Z[1][1]
    l1 = z11.imag / w
    l2 = z22.imag / w
    m = abs(z12.imag) / w
    m_signed = -z12.imag / w
    k = m / math.sqrt(l1 * l2) if (l1 > 0 and l2 > 0) else float("nan")
    r1 = z11.real
    r2 = z22.real
    q1 = z11.imag / z11.real if abs(z11.real) > 1e-30 else float("nan")
    q2 = z22.imag / z22.real if abs(z22.real) > 1e-30 else float("nan")
    return {
        "L1_h": l1,
        "L2_h": l2,
        "M_h": m,
        "M_signed_h": m_signed,
        "k": k,
        "R1_ohm": r1,
        "R2_ohm": r2,
        "Q1": q1,
        "Q2": q2,
        "R1_T_ohm": (z11 - z12).real,
        "R2_T_ohm": (z22 - z12).real,
        "Rg_ohm": z12.real,
        "Z_canonical": [[c_to_pair(Z[0][0]), c_to_pair(Z[0][1])], [c_to_pair(Z[1][0]), c_to_pair(Z[1][1])]],
    }


def find_zero_crossing_ghz(freqs_ghz: list[float], values: list[float]) -> float | None:
    """First positive-to-negative zero crossing (linearly interpolated) = true fSR."""
    for i in range(len(freqs_ghz) - 1):
        v0, v1 = values[i], values[i + 1]
        if not (math.isfinite(v0) and math.isfinite(v1)):
            continue
        if v0 > 0.0 and v1 <= 0.0:
            frac = v0 / (v0 - v1)
            return freqs_ghz[i] + frac * (freqs_ghz[i + 1] - freqs_ghz[i])
    return None


def build_s2p_text(samples: list[dict], comment: str) -> str:
    lines = [
        f"! {comment}",
        "# GHz S RI R 50",
    ]
    for s in samples:
        S = s["S_canonical"]
        f = s["freq_ghz"]
        vals = [S[0][0], S[1][0], S[0][1], S[1][1]]
        pairs = "  ".join(f"{z[0]:.9e} {z[1]:.9e}" for z in vals)
        lines.append(f"{f:.6f}  {pairs}")
    return "\n".join(lines) + "\n"


def freq_grid(case: dict, mesh: dict | None = None) -> list[float]:
    if mesh and "freqs_ghz" in mesh:
        return [float(f) for f in mesh["freqs_ghz"]]
    start = float(case["freq_start_ghz"])
    stop = float(case["freq_stop_ghz"])
    step = float(case["freq_step_ghz"])
    n = int(round((stop - start) / step)) + 1
    return [round(start + i * step, 6) for i in range(n)]


def run_single_sweep(
    case: dict,
    tech: dict,
    mesh: dict,
    eddy_cfg: dict,
    run_label: str,
    physics_mode: int,
) -> dict:
    """Execute one full frequency sweep for (case, mesh, eddy_cfg, physics_mode)."""
    t0 = time.perf_counter()
    env = dict(os.environ)
    env["REASITIC_PHYSICS_MODE"] = str(physics_mode)
    proc = subprocess.Popen(
        [str(RUNNER_BIN)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        env=env,
    )

    def send(cmd: str) -> str:
        assert proc.stdin and proc.stdout
        proc.stdin.write(cmd + "\n")
        proc.stdin.flush()
        return proc.stdout.readline().strip()

    try:
        assert send("SET_REF_NUM\t0") == "OK"
        assert send("SET_MEMO\t1") == "OK"
        assert send("RESET_TECH") == "OK"
        for i, lay in enumerate(tech["layers"]):
            assert send(f"SET_SUB\t{i}\t{lay['t']}") == "OK"
            assert send(f"SET_SUB_MAT\t{i}\t{lay['eps']}\t{lay['rho']}") == "OK"
        assert send("FIN_TECH") == "OK"
        for m in tech["metals"]:
            assert send(f"SET_METAL\t{m['index']}\t{m['d']}\t{m['t']}\t{m['rsh']}\t{m['layer']}") == "OK"
            assert send(f"SET_LAYER_NAME\t0\t{m['index']}\t{m['name'].upper()}") == "OK"
        for v in tech["vias"]:
            assert send(
                f"SET_VIA\t{v['index']}\t{v['bottom']}\t{v['top']}\t{v['width']}\t{v['spacing']}\t{v['over1']}\t{v['over2']}\t{v['r']}"
            ) == "OK"
            assert send(f"SET_LAYER_NAME\t1\t{v['index']}\t{v['name'].upper()}") == "OK"

        geo = None
        for idx, cr in enumerate(case["creators"]):
            append = 1 if idx > 0 else 0
            ans = cr.get("answers", "").replace("\n", "\\n")
            geo = json.loads(send(
                f"CREATE\t{cr['id']}\t{cr['keywords']}\t{ans}\t"
                f"{case['chip_x']}\t{case['chip_y']}\t{case['fft_x']}\t{case['fft_y']}\t0.1\t1\t{append}"
            ))
            if "error" in geo:
                raise RuntimeError(f"{case['id']}: CREATE failed: {geo['error']}")

        assert geo is not None
        shape_names = [sh["name"] for sh in geo["shapes"]]
        pri_idx = shape_names.index(case["primary_shape"])
        sec_idx = shape_names.index(case["secondary_shape"]) if case["analysis_type"] == "trans" else -1

        eddy_mode = int(eddy_cfg["mode"])
        eddy_layers = eddy_cfg["layers"]
        eddy_cnt = len(eddy_layers)
        e0 = int(eddy_layers[0]) if eddy_cnt >= 1 else 0
        e1 = int(eddy_layers[1]) if eddy_cnt >= 2 else 0

        freqs = freq_grid(case, mesh)
        samples = []
        max_sig1 = 0.0
        contacts_seen = 0
        filaments_seen = 0
        green_evals_total = 0

        for f_ghz in freqs:
            f_hz = f_ghz * 1e9
            if case["analysis_type"] == "pi2":
                cmd = (
                    f"PI2\t{pri_idx}\t-1\t{f_hz:.12g}\t"
                    f"{mesh['length']}\t{mesh['width']}\t{mesh['thickness']}\t"
                    f"{mesh['contact_length']}\t{mesh['contact_width']}\t"
                    f"{case['chip_x']}\t{case['chip_y']}\t{case['fft_x']}\t{case['fft_y']}\t"
                    f"1024\t4096\t{eddy_mode}\t{eddy_cnt}\t{e0}\t{e1}\t2000000"
                )
            else:
                cmd = (
                    f"TRANS\t{pri_idx}\t{sec_idx}\t-1\t{f_hz:.12g}\t"
                    f"{mesh['length']}\t{mesh['width']}\t{mesh['thickness']}\t"
                    f"{mesh['contact_length']}\t{mesh['contact_width']}\t"
                    f"{case['chip_x']}\t{case['chip_y']}\t{case['fft_x']}\t{case['fft_y']}\t"
                    f"1024\t4096\t{eddy_mode}\t{eddy_cnt}\t{e0}\t{e1}\t0\t2000000"
                )
            r = json.loads(send(cmd))
            if "error" in r:
                raise RuntimeError(f"{case['id']}[p{physics_mode}:{run_label}] @ {f_ghz} GHz: {r['error']}")

            raw_m = r["matrix"]
            # Canonical port order: P1 = node 0 (raw y22), P2 = node n (raw y11)
            Y = [
                [c_from_pair(raw_m[1][1]), c_from_pair(raw_m[1][0])],
                [c_from_pair(raw_m[0][1]), c_from_pair(raw_m[0][0])],
            ]
            for row in Y:
                for val in row:
                    if not (math.isfinite(val.real) and math.isfinite(val.imag)):
                        raise RuntimeError(f"Non-finite Y in {case['id']}[p{physics_mode}:{run_label}] @ {f_ghz} GHz")

            S = y_to_s_2x2(Y, Z0)
            sig1 = max_singular_value_2x2(S)
            max_sig1 = max(max_sig1, sig1)
            contacts_seen = max(contacts_seen, int(r.get("contacts", 0)))
            filaments_seen = max(filaments_seen, int(r.get("filaments", 0)))
            green_evals_total += int(r.get("eddy", {}).get("evaluations", 0))

            entry = {
                "freq_ghz": f_ghz,
                "freq_hz": f_hz,
                "Y_canonical": [[c_to_pair(Y[0][0]), c_to_pair(Y[0][1])], [c_to_pair(Y[1][0]), c_to_pair(Y[1][1])]],
                "S_canonical": [[c_to_pair(S[0][0]), c_to_pair(S[0][1])], [c_to_pair(S[1][0]), c_to_pair(S[1][1])]],
                "sigma1_S": sig1,
            }
            if case["analysis_type"] == "pi2":
                entry["metrics"] = extract_pi_metrics(Y, f_hz)
                entry["native_resonance_hz"] = r.get("resonance_hz")
            else:
                entry["metrics"] = extract_trans_metrics(Y, f_hz)
                entry["native_transformer"] = r.get("transformer")
            samples.append(entry)
    finally:
        assert proc.stdin
        proc.stdin.write("QUIT\n")
        proc.stdin.flush()
        proc.wait()

    elapsed = time.perf_counter() - t0
    summary = {
        "run_label": run_label,
        "physics_mode": physics_mode,
        "mesh": mesh,
        "eddy": eddy_cfg,
        "num_freqs": len(samples),
        "contacts": contacts_seen,
        "filaments": filaments_seen,
        "green_evaluations_total": green_evals_total,
        "wall_sec": round(elapsed, 3),
        "ms_per_freq": round(1000.0 * elapsed / len(samples), 2),
        "max_sigma1_S": max_sig1,
        "passive_ok": max_sig1 <= 1.0 + 1e-6,
    }
    if case["analysis_type"] == "pi2":
        fs = [s["freq_ghz"] for s in samples]
        im_z1 = [s["metrics"]["Z_in1_ohm"][1] for s in samples]
        im_zd = [s["metrics"]["Z_d_ohm"][1] for s in samples]
        q1s = [s["metrics"]["Q1"] for s in samples]
        qds = [s["metrics"]["Qd"] for s in samples]
        fsr1 = find_zero_crossing_ghz(fs, im_z1)
        fsrd = find_zero_crossing_ghz(fs, im_zd)
        pos_q1 = [(q, f) for q, f in zip(q1s, fs) if math.isfinite(q) and q > 0 and (fsr1 is None or f < fsr1)]
        pos_qd = [(q, f) for q, f in zip(qds, fs) if math.isfinite(q) and q > 0 and (fsrd is None or f < fsrd)]
        q1_max, fq1_max = max(pos_q1) if pos_q1 else (None, None)
        qd_max, fqd_max = max(pos_qd) if pos_qd else (None, None)
        ref = next((s for s in samples if abs(s["freq_ghz"] - 2.0) < 1e-6), samples[0])
        summary.update({
            "L_eff_2ghz_nh": ref["metrics"]["L_eff_h"] * 1e9,
            "R_eff_2ghz_ohm": ref["metrics"]["R_eff_ohm"],
            "C_s1_2ghz_ff": ref["metrics"]["C_s1_f"] * 1e15,
            "Q1_max": q1_max,
            "f_Q1_max_ghz": fq1_max,
            "Qd_max": qd_max,
            "f_Qd_max_ghz": fqd_max,
            "fSR1_ghz": fsr1,
            "fSRd_ghz": fsrd,
        })
    else:
        ref = next((s for s in samples if abs(s["freq_ghz"] - 5.0) < 1e-6), samples[0])
        m = ref["metrics"]
        summary.update({
            "L1_5ghz_nh": m["L1_h"] * 1e9,
            "L2_5ghz_nh": m["L2_h"] * 1e9,
            "M_5ghz_nh": m["M_h"] * 1e9,
            "k_5ghz": m["k"],
            "Q1_5ghz": m["Q1"],
            "Q2_5ghz": m["Q2"],
        })

    return {"summary": summary, "samples": samples}


def _sweep_worker(args: tuple[dict, dict, dict, dict, str, int]) -> tuple[int, str, str, dict]:
    case, tech, mesh, eddy_cfg, label, physics_mode = args
    return physics_mode, case["id"], label, run_single_sweep(case, tech, mesh, eddy_cfg, label, physics_mode)


def run_modes(
    modes: list[int],
    cases: list[dict],
    all_cases: list[dict],
    workers: int,
    skip_existing: bool,
) -> dict[int, dict]:
    mode_dirs = {
        0: RESULTS_ROOT / "reasitic_legacy",
        1: RESULTS_ROOT / "reasitic_physics",
    }
    for pm in modes:
        mode_dirs[pm].mkdir(parents=True, exist_ok=True)

    tech_cache = {
        tname: parse_tek(ROOT / "web/technology" / f"{tname}.tek")
        for tname in sorted({c["tech"] for c in cases})
    }
    case_by_id = {c["id"]: c for c in cases}

    jobs: list[tuple[dict, dict, dict, dict, str, int]] = []
    expected_runs: dict[tuple[int, str], set[str]] = {}
    runs_by_key: dict[tuple[int, str], dict[str, dict]] = {}
    reused = 0

    for pm in modes:
        out_dir = mode_dirs[pm]
        for case in cases:
            cid = case["id"]
            jp = out_dir / f"{cid}.json"
            if skip_existing and jp.exists():
                existing = json.loads(jp.read_text())
                if existing.get("id") == cid and existing.get("runs"):
                    reused += 1
                    continue
            tech = tech_cache[case["tech"]]
            expected_runs[(pm, cid)] = set()
            runs_by_key[(pm, cid)] = {}
            for eddy_cfg in case["eddy_runs"]:
                label = eddy_cfg["label"]
                expected_runs[(pm, cid)].add(label)
                jobs.append((case, tech, case["reasitic_mesh"], eddy_cfg, label, pm))

    t_all = time.perf_counter()
    print(
        f"Dispatching {len(jobs)} reASITIC validation sweeps across {min(workers, max(1, len(jobs)))} workers "
        f"(modes={modes}, reusing {reused} existing case JSONs)...",
        flush=True,
    )

    if jobs:
        with concurrent.futures.ProcessPoolExecutor(max_workers=min(workers, len(jobs))) as ex:
            futs = [ex.submit(_sweep_worker, j) for j in jobs]
            for fut in concurrent.futures.as_completed(futs):
                pm, cid, rlabel, rdata = fut.result()
                runs_by_key[(pm, cid)][rlabel] = rdata
                case = case_by_id[cid]
                s = rdata["summary"]
                tag = "PHYS" if pm == 1 else "LEG "
                p_ok = "PASS" if s["passive_ok"] else "FAIL!"
                if case["analysis_type"] == "pi2":
                    fsr1 = f"{s['fSR1_ghz']:.2f}" if s["fSR1_ghz"] else ">max"
                    q1m = f"{s['Q1_max']:.1f}" if s["Q1_max"] else "N/A"
                    qdm = f"{s['Qd_max']:.1f}" if s["Qd_max"] else "N/A"
                    print(
                        f"[{tag}] {cid:21s} {rlabel:10s} fil={s['filaments']:4d} con={s['contacts']:3d} "
                        f"t={s['wall_sec']:5.1f}s L2G={s['L_eff_2ghz_nh']:5.2f}nH R2G={s['R_eff_2ghz_ohm']:5.2f} "
                        f"Cs1={s['C_s1_2ghz_ff']:5.1f}fF Q1={q1m:>5s} Qd={qdm:>5s} fSR={fsr1:>5s} "
                        f"sig1={s['max_sigma1_S']:.5f}({p_ok})",
                        flush=True,
                    )
                else:
                    print(
                        f"[{tag}] {cid:21s} {rlabel:10s} fil={s['filaments']:4d} con={s['contacts']:3d} "
                        f"t={s['wall_sec']:5.1f}s L1={s['L1_5ghz_nh']:5.2f}nH L2={s['L2_5ghz_nh']:5.2f}nH "
                        f"M={s['M_5ghz_nh']:5.2f}nH k={s['k_5ghz']:.3f} sig1={s['max_sigma1_S']:.5f}({p_ok})",
                        flush=True,
                    )
                if set(runs_by_key[(pm, cid)].keys()) == expected_runs[(pm, cid)]:
                    out_dir = mode_dirs[pm]
                    payload = {
                        "id": cid,
                        "short_id": case["short_id"],
                        "tech": case["tech"],
                        "physics_mode": pm,
                        "analysis_type": case["analysis_type"],
                        "ports": case["ports"],
                        "reference_ohm": Z0,
                        "runs": runs_by_key[(pm, cid)],
                    }
                    (out_dir / f"{cid}.json").write_text(json.dumps(payload, indent=2) + "\n")
                    for lbl, rd in runs_by_key[(pm, cid)].items():
                        s2p = build_s2p_text(
                            rd["samples"],
                            f"reASITIC (physics_mode={pm}) canonical 2-port S-parameters: {cid} ({lbl})",
                        )
                        (out_dir / f"{cid}_{lbl}.s2p").write_text(s2p)

    total_wall = time.perf_counter() - t_all
    summaries: dict[int, dict] = {}
    for pm in modes:
        out_dir = mode_dirs[pm]
        results = []
        non_passive = []
        max_sig1_overall = 0.0
        total_sweeps = 0
        for case in all_cases:
            cid = case["id"]
            jp = out_dir / f"{cid}.json"
            if jp.exists():
                data = json.loads(jp.read_text())
                run_sums = {k: v["summary"] for k, v in data["runs"].items()}
                for lbl, rs in run_sums.items():
                    total_sweeps += 1
                    max_sig1_overall = max(max_sig1_overall, rs["max_sigma1_S"])
                    if not rs["passive_ok"]:
                        non_passive.append((cid, lbl, rs["max_sigma1_S"]))
                results.append({
                    "id": cid,
                    "short_id": case["short_id"],
                    "tech": case["tech"],
                    "analysis_type": case["analysis_type"],
                    "runs": run_sums,
                })
        summary_payload = {
            "physics_mode": pm,
            "total_cases": len(results),
            "total_sweeps": total_sweeps,
            "total_wall_sec": round(total_wall, 2),
            "max_sigma1_S_overall": max_sig1_overall,
            "all_passive": len(non_passive) == 0,
            "non_passive_runs": non_passive,
            "cases": results,
        }
        (out_dir / "summary.json").write_text(json.dumps(summary_payload, indent=2) + "\n")
        summaries[pm] = summary_payload
        print(
            f"\n[mode={pm}] Completed {len(results)}/{len(all_cases)} cases ({total_sweeps} sweeps) "
            f"-> {out_dir} | max_sigma1_S={max_sig1_overall:.6f} | all_passive={len(non_passive)==0}",
            flush=True,
        )
        if non_passive:
            print(f"  NON-PASSIVE RUNS: {non_passive}", flush=True)
    return summaries


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["legacy", "physics", "both"], default="both")
    parser.add_argument("--workers", type=int, default=16)
    parser.add_argument("--only", nargs="*", help="Optional subset of case IDs or short IDs")
    parser.add_argument("--skip-existing", action="store_true")
    args = parser.parse_args()

    spec = json.loads(CASES_PATH.read_text())
    all_cases = spec["cases"]
    cases = all_cases
    if args.only:
        want = set(args.only)
        cases = [c for c in all_cases if c["id"] in want or c["short_id"] in want]

    modes = [0, 1] if args.mode == "both" else ([0] if args.mode == "legacy" else [1])
    run_modes(modes, cases, all_cases, args.workers, args.skip_existing)


if __name__ == "__main__":
    main()
