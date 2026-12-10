#!/usr/bin/env python3
"""Rigorous Out-of-Sample & Combined 36-Case Comparative Analysis:
reASITIC Legacy (physics_mode=0) vs Enhanced 3D Physics (physics_mode=1)
against Keysight ADS 2024u2.1 Momentum MW.

Reads:
  - benchmarks/ads-validation/cases.json
  - benchmarks/ads-validation/results/ads/<id>.json
  - benchmarks/ads-validation/results/reasitic_legacy/<id>.json
  - benchmarks/ads-validation/results/reasitic_physics/<id>.json
  - benchmarks/ads-accuracy/cases.json
  - benchmarks/ads-accuracy/results/ads/<id>.json
  - benchmarks/ads-accuracy/results/reasitic/<id>.json
  - benchmarks/ads-accuracy/results/reasitic_physics/<id>.json

Writes:
  - benchmarks/ads-validation/results/validation_comparison.json
  - benchmarks/ads-validation/figures/fig_val_win_loss.png
  - benchmarks/ads-validation/figures/fig_val_combined_36.png
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
VAL_DIR = REPO_ROOT / "benchmarks" / "ads-validation"
ACC_DIR = REPO_ROOT / "benchmarks" / "ads-accuracy"
FIG_DIR = VAL_DIR / "figures"
OUT_JSON = VAL_DIR / "results" / "validation_comparison.json"

Z0 = 50.0


# ---------------------------------------------------------------------------
# Exact RF Network Extractions (identical to benchmarks/ads-accuracy/analyze_and_plot.py)
# ---------------------------------------------------------------------------
def ri_to_complex_mat(mat_ri: list) -> np.ndarray:
    arr = np.asarray(mat_ri, dtype=float)
    return arr[..., 0] + 1j * arr[..., 1]


def s_to_y(S: np.ndarray, z0: float = Z0) -> np.ndarray:
    n = S.shape[0]
    I = np.eye(n, dtype=complex)
    return np.linalg.solve(I + S, I - S) / z0


def y_to_s(Y: np.ndarray, z0: float = Z0) -> np.ndarray:
    n = Y.shape[0]
    I = np.eye(n, dtype=complex)
    return np.linalg.solve(I + z0 * Y, I - z0 * Y)


def reduce_4p_to_calctrans_2p(S4: np.ndarray, z0: float = Z0) -> tuple[np.ndarray, np.ndarray]:
    Y4 = s_to_y(S4, z0)
    Y2 = Y4[np.ix_([0, 2], [0, 2])]
    S2 = y_to_s(Y2, z0)
    return Y2, S2


def extract_pi_from_y(Y: np.ndarray, f_hz: float) -> dict[str, float]:
    w = 2.0 * math.pi * f_hz
    y11, y12 = Y[0, 0], Y[0, 1]
    y21, y22 = Y[1, 0], Y[1, 1]

    ys = -y21
    zs = 1.0 / ys if abs(ys) > 1e-30 else complex(np.nan, np.nan)
    l_eff = zs.imag / w
    r_eff = zs.real

    yp1 = y11 + y21
    yp2 = y22 + y12
    zp1 = 1.0 / yp1 if abs(yp1) > 1e-18 else None
    zp2 = 1.0 / yp2 if abs(yp2) > 1e-18 else None
    cs1 = (-1.0 / (w * zp1.imag)) if (zp1 is not None and abs(zp1.imag) > 1e-30) else 0.0
    cs2 = (-1.0 / (w * zp2.imag)) if (zp2 is not None and abs(zp2.imag) > 1e-30) else 0.0

    zin1 = 1.0 / y11 if abs(y11) > 1e-30 else complex(np.nan, np.nan)
    q1 = -y11.imag / y11.real if abs(y11.real) > 1e-30 else np.nan
    q2 = -y22.imag / y22.real if abs(y22.real) > 1e-30 else np.nan

    det = y11 * y22 - y12 * y21
    zd = (y11 + y22 + y12 + y21) / det if abs(det) > 1e-36 else complex(np.nan, np.nan)
    qd = zd.imag / zd.real if abs(zd.real) > 1e-30 else np.nan

    return {
        "L_eff_nh": l_eff * 1e9,
        "R_eff_ohm": r_eff,
        "C_s1_ff": cs1 * 1e15,
        "C_s2_ff": cs2 * 1e15,
        "Q1": q1,
        "Q2": q2,
        "Qd": qd,
        "im_zin1": zin1.imag,
        "im_zd": zd.imag,
    }


def extract_trans_from_z(Z: np.ndarray, f_hz: float) -> dict[str, float]:
    w = 2.0 * math.pi * f_hz
    z11, z12, z22 = Z[0, 0], Z[0, 1], Z[1, 1]
    l1 = z11.imag / w
    l2 = z22.imag / w
    m = abs(z12.imag) / w
    k = m / math.sqrt(l1 * l2) if (l1 > 0 and l2 > 0) else np.nan
    r1 = z11.real
    r2 = z22.real
    q1 = z11.imag / z11.real if abs(z11.real) > 1e-30 else np.nan
    q2 = z22.imag / z22.real if abs(z22.real) > 1e-30 else np.nan
    return {
        "L1_nh": l1 * 1e9,
        "L2_nh": l2 * 1e9,
        "M_nh": m * 1e9,
        "k": k,
        "R1_ohm": r1,
        "R2_ohm": r2,
        "Q1": q1,
        "Q2": q2,
        "im_z11": z11.imag,
        "im_z22": z22.imag,
    }


def interp_s_stack(f_src: np.ndarray, S_src: np.ndarray, f_dst: np.ndarray) -> np.ndarray:
    n_p = S_src.shape[1]
    out = np.zeros((len(f_dst), n_p, n_p), dtype=complex)
    for i in range(n_p):
        for j in range(n_p):
            re = np.interp(f_dst, f_src, S_src[:, i, j].real)
            im = np.interp(f_dst, f_src, S_src[:, i, j].imag)
            out[:, i, j] = re + 1j * im
    return out


def first_zero_crossing(freqs: np.ndarray, vals: np.ndarray) -> float | None:
    for i in range(len(freqs) - 1):
        v0, v1 = float(vals[i]), float(vals[i + 1])
        if not (math.isfinite(v0) and math.isfinite(v1)):
            continue
        if v0 > 0.0 and v1 <= 0.0:
            return float(freqs[i] + (v0 / (v0 - v1)) * (freqs[i + 1] - freqs[i]))
    return None


def peak_below_fsr(freqs: np.ndarray, qvals: np.ndarray, fsr: float | None) -> tuple[float | None, float | None]:
    best_q, best_f = None, None
    for f, q in zip(freqs, qvals):
        if fsr is not None and f >= fsr:
            continue
        if math.isfinite(q) and q > 0:
            if best_q is None or q > best_q:
                best_q, best_f = float(q), float(f)
    return best_q, best_f


def signed_pct(val: float | None, ref: float | None) -> float | None:
    if val is None or ref is None or not (math.isfinite(val) and math.isfinite(ref)) or abs(ref) < 1e-12:
        return None
    return 100.0 * (val - ref) / ref


def max_sigma1_stack(S_stack: np.ndarray) -> float:
    return float(max(np.linalg.svd(S_stack[k], compute_uv=False)[0] for k in range(len(S_stack))))


def build_series_from_ads(ads_run: dict, analysis_type: str, target_freqs: np.ndarray) -> dict:
    f_raw = np.asarray(ads_run["freqs_ghz"], dtype=float)
    S_raw = ri_to_complex_mat(ads_run["s_params_ri"])
    S_interp = interp_s_stack(f_raw, S_raw, target_freqs)

    def eval_grid(freqs: np.ndarray, S_arr: np.ndarray) -> dict:
        S2_list, Y2_list, metrics = [], [], []
        for idx in range(len(freqs)):
            f_hz = float(freqs[idx]) * 1e9
            if analysis_type == "pi2":
                S2 = S_arr[idx]
                Y2 = s_to_y(S2, Z0)
                S2_list.append(S2)
                Y2_list.append(Y2)
                metrics.append(extract_pi_from_y(Y2, f_hz))
            else:
                Y2, S2 = reduce_4p_to_calctrans_2p(S_arr[idx], Z0)
                Z2 = np.linalg.inv(Y2)
                S2_list.append(S2)
                Y2_list.append(Y2)
                metrics.append(extract_trans_from_z(Z2, f_hz))
        return {"freqs_ghz": freqs, "S2": np.asarray(S2_list), "Y2": np.asarray(Y2_list), "metrics": metrics}

    dense = eval_grid(f_raw, S_raw)
    grid = eval_grid(target_freqs, S_interp)

    if analysis_type == "pi2":
        im_z1 = np.array([m["im_zin1"] for m in dense["metrics"]])
        im_zd = np.array([m["im_zd"] for m in dense["metrics"]])
        q1_d = np.array([m["Q1"] for m in dense["metrics"]])
        qd_d = np.array([m["Qd"] for m in dense["metrics"]])
        fsr1 = first_zero_crossing(f_raw, im_z1)
        fsrd = first_zero_crossing(f_raw, im_zd)
        q1max, fq1 = peak_below_fsr(f_raw, q1_d, fsr1)
        qdmax, fqd = peak_below_fsr(f_raw, qd_d, fsrd)
        summary = {"fSR1_ghz": fsr1, "fSRd_ghz": fsrd, "Q1_max": q1max, "f_Q1_max_ghz": fq1, "Qd_max": qdmax, "f_Qd_max_ghz": fqd}
    else:
        im_z11 = np.array([m["im_z11"] for m in dense["metrics"]])
        im_z22 = np.array([m["im_z22"] for m in dense["metrics"]])
        q1_d = np.array([m["Q1"] for m in dense["metrics"]])
        q2_d = np.array([m["Q2"] for m in dense["metrics"]])
        fsr1 = first_zero_crossing(f_raw, im_z11)
        fsr2 = first_zero_crossing(f_raw, im_z22)
        q1max, fq1 = peak_below_fsr(f_raw, q1_d, fsr1)
        q2max, fq2 = peak_below_fsr(f_raw, q2_d, fsr2)
        summary = {"fSR1_ghz": fsr1, "fSR2_ghz": fsr2, "Q1_max": q1max, "f_Q1_max_ghz": fq1, "Q2_max": q2max, "f_Q2_max_ghz": fq2}

    return {"dense": dense, "grid": grid, "summary": summary}


def build_series_from_reasitic(re_run: dict, analysis_type: str) -> dict:
    samples = re_run["samples"]
    freqs = np.array([s["freq_ghz"] for s in samples], dtype=float)
    S2 = np.array([ri_to_complex_mat(s["S_canonical"]) for s in samples])
    Y2 = np.array([ri_to_complex_mat(s["Y_canonical"]) for s in samples])
    metrics = []
    for idx, f_ghz in enumerate(freqs):
        f_hz = float(f_ghz) * 1e9
        if analysis_type == "pi2":
            metrics.append(extract_pi_from_y(Y2[idx], f_hz))
        else:
            Z2 = np.linalg.inv(Y2[idx])
            metrics.append(extract_trans_from_z(Z2, f_hz))

    if analysis_type == "pi2":
        im_z1 = np.array([m["im_zin1"] for m in metrics])
        im_zd = np.array([m["im_zd"] for m in metrics])
        q1_a = np.array([m["Q1"] for m in metrics])
        qd_a = np.array([m["Qd"] for m in metrics])
        fsr1 = first_zero_crossing(freqs, im_z1)
        fsrd = first_zero_crossing(freqs, im_zd)
        q1max, fq1 = peak_below_fsr(freqs, q1_a, fsr1)
        qdmax, fqd = peak_below_fsr(freqs, qd_a, fsrd)
        summary = {"fSR1_ghz": fsr1, "fSRd_ghz": fsrd, "Q1_max": q1max, "f_Q1_max_ghz": fq1, "Qd_max": qdmax, "f_Qd_max_ghz": fqd}
    else:
        im_z11 = np.array([m["im_z11"] for m in metrics])
        im_z22 = np.array([m["im_z22"] for m in metrics])
        q1_a = np.array([m["Q1"] for m in metrics])
        q2_a = np.array([m["Q2"] for m in metrics])
        fsr1 = first_zero_crossing(freqs, im_z11)
        fsr2 = first_zero_crossing(freqs, im_z22)
        q1max, fq1 = peak_below_fsr(freqs, q1_a, fsr1)
        q2max, fq2 = peak_below_fsr(freqs, q2_a, fsr2)
        summary = {"fSR1_ghz": fsr1, "fSR2_ghz": fsr2, "Q1_max": q1max, "f_Q1_max_ghz": fq1, "Q2_max": q2max, "f_Q2_max_ghz": fq2}

    return {
        "grid": {"freqs_ghz": freqs, "S2": S2, "Y2": Y2, "metrics": metrics},
        "summary": summary,
        "max_sigma1": max_sigma1_stack(S2),
    }


def compare_series(test_ser: dict, ref_ser: dict, analysis_type: str) -> dict[str, Any]:
    freqs = test_ser["grid"]["freqs_ghz"]
    S_t = test_ser["grid"]["S2"].copy()
    S_r = ref_ser["grid"]["S2"]
    Y_t = test_ser["grid"]["Y2"]
    Y_r = ref_ser["grid"]["Y2"]
    m_t = test_ser["grid"]["metrics"]
    m_r = ref_ser["grid"]["metrics"]
    ref_sum = ref_ser["summary"]
    test_sum = test_ser["summary"]

    if analysis_type == "trans":
        z_t0 = np.linalg.inv(Y_t[0])
        z_r0 = np.linalg.inv(Y_r[0])
        if (z_t0[0, 1].imag * z_r0[0, 1].imag) < 0:
            S_t[:, 0, 1] *= -1.0
            S_t[:, 1, 0] *= -1.0

    es_arr = np.array([
        100.0 * np.linalg.norm(S_t[k] - S_r[k], "fro") / max(np.linalg.norm(S_r[k], "fro"), 1e-12)
        for k in range(len(freqs))
    ])

    fsr_ref = ref_sum.get("fSR1_ghz")
    qs_cut = min(5.0, 0.25 * fsr_ref) if fsr_ref else 5.0
    qs_idx = [i for i, f in enumerate(freqs) if f <= qs_cut + 1e-6]
    if len(qs_idx) < 3:
        qs_idx = list(range(min(3, len(freqs))))
    below_fsr_idx = [i for i, f in enumerate(freqs) if fsr_ref is None or f <= fsr_ref]

    def band_bias(key: str, idxs: list[int]) -> float | None:
        errs = [e for i in idxs if (e := signed_pct(m_t[i][key], m_r[i][key])) is not None]
        return float(np.mean(errs)) if errs else None

    def band_ref_mean(key: str, idxs: list[int]) -> float | None:
        vals = [m_r[i][key] for i in idxs if math.isfinite(m_r[i][key])]
        return float(np.mean(vals)) if vals else None

    def band_test_mean(key: str, idxs: list[int]) -> float | None:
        vals = [m_t[i][key] for i in idxs if math.isfinite(m_t[i][key])]
        return float(np.mean(vals)) if vals else None

    if analysis_type == "pi2":
        l_err = band_bias("L_eff_nh", qs_idx)
        r_err = band_bias("R_eff_ohm", qs_idx)
        c_err = band_bias("C_s1_ff", qs_idx)
        q1_err = signed_pct(test_sum["Q1_max"], ref_sum["Q1_max"])
        qd_err = signed_pct(test_sum["Qd_max"], ref_sum["Qd_max"])
        fsr_err = signed_pct(test_sum["fSR1_ghz"], ref_sum["fSR1_ghz"])
        ref_vals = {
            "L_qs_nh": band_ref_mean("L_eff_nh", qs_idx),
            "R_qs_ohm": band_ref_mean("R_eff_ohm", qs_idx),
            "Cs1_qs_ff": band_ref_mean("C_s1_ff", qs_idx),
            "Q1_max": ref_sum["Q1_max"],
            "Qd_max": ref_sum["Qd_max"],
            "fSR1_ghz": ref_sum["fSR1_ghz"],
        }
        test_vals = {
            "L_qs_nh": band_test_mean("L_eff_nh", qs_idx),
            "R_qs_ohm": band_test_mean("R_eff_ohm", qs_idx),
            "Cs1_qs_ff": band_test_mean("C_s1_ff", qs_idx),
            "Q1_max": test_sum["Q1_max"],
            "Qd_max": test_sum["Qd_max"],
            "fSR1_ghz": test_sum["fSR1_ghz"],
        }
    else:
        l_err = band_bias("L1_nh", qs_idx)
        r_err = band_bias("R1_ohm", qs_idx)
        c_err = band_bias("k", qs_idx)
        q1_err = signed_pct(test_sum["Q1_max"], ref_sum["Q1_max"])
        qd_err = signed_pct(test_sum["Q2_max"], ref_sum["Q2_max"])
        fsr_err = signed_pct(test_sum["fSR1_ghz"], ref_sum["fSR1_ghz"])
        ref_vals = {
            "L_qs_nh": band_ref_mean("L1_nh", qs_idx),
            "R_qs_ohm": band_ref_mean("R1_ohm", qs_idx),
            "k_qs": band_ref_mean("k", qs_idx),
            "Q1_max": ref_sum["Q1_max"],
            "Qd_max": ref_sum["Q2_max"],
            "fSR1_ghz": ref_sum["fSR1_ghz"],
        }
        test_vals = {
            "L_qs_nh": band_test_mean("L1_nh", qs_idx),
            "R_qs_ohm": band_test_mean("R1_ohm", qs_idx),
            "k_qs": band_test_mean("k", qs_idx),
            "Q1_max": test_sum["Q1_max"],
            "Qd_max": test_sum["Q2_max"],
            "fSR1_ghz": test_sum["fSR1_ghz"],
        }

    return {
        "L_qs_pct": l_err,
        "R_qs_pct": r_err,
        "Cs1_or_k_pct": c_err,
        "Q1max_pct": q1_err,
        "Qdmax_pct": qd_err,
        "fSR1_pct": fsr_err,
        "E_S_below_fSR_pct": float(np.mean(es_arr[below_fsr_idx])) if below_fsr_idx else None,
        "E_S_full_pct": float(np.mean(es_arr)),
        "max_sigma1": test_ser["max_sigma1"],
        "ref_vals": ref_vals,
        "test_vals": test_vals,
    }


def evaluate_suite(
    suite_name: str,
    cases_path: Path,
    ads_dir: Path,
    legacy_dir: Path,
    physics_dir: Path,
) -> list[dict[str, Any]]:
    cases = json.loads(cases_path.read_text())["cases"]
    rows: list[dict[str, Any]] = []
    for c in cases:
        cid = c["id"]
        atype = c["analysis_type"]
        ads_json = json.loads((ads_dir / f"{cid}.json").read_text())
        leg_json = json.loads((legacy_dir / f"{cid}.json").read_text())
        phy_json = json.loads((physics_dir / f"{cid}.json").read_text())

        leg_ser = build_series_from_reasitic(leg_json["runs"]["eddy_off"], atype)
        phy_ser = build_series_from_reasitic(phy_json["runs"]["eddy_off"], atype)
        target_freqs = leg_ser["grid"]["freqs_ghz"]
        ads_ser = build_series_from_ads(ads_json["mw"], atype, target_freqs)

        m_leg = compare_series(leg_ser, ads_ser, atype)
        m_phy = compare_series(phy_ser, ads_ser, atype)

        # Also check eddy_on_m1 if present
        eddy_cmp = None
        if "eddy_on_m1" in leg_json["runs"] and "eddy_on_m1" in phy_json["runs"]:
            leg_m1_ser = build_series_from_reasitic(leg_json["runs"]["eddy_on_m1"], atype)
            phy_m1_ser = build_series_from_reasitic(phy_json["runs"]["eddy_on_m1"], atype)
            eddy_cmp = {
                "legacy_eddy_on_m1": compare_series(leg_m1_ser, ads_ser, atype),
                "physics_eddy_on_m1": compare_series(phy_m1_ser, ads_ser, atype),
            }

        rows.append({
            "suite": suite_name,
            "id": cid,
            "short_id": c["short_id"],
            "tech": c["tech"],
            "family": c["family"],
            "analysis_type": atype,
            "is_layout_short": c["short_id"] == "T06",
            "ads_diag": ads_json["mw"]["diagnostics"],
            "legacy": m_leg,
            "physics": m_phy,
            "eddy": eddy_cmp,
        })
    return rows


METRICS = [
    ("L_qs_pct", "|L_qs|", True),
    ("R_qs_pct", "|R_qs|", True),
    ("Cs1_or_k_pct", "|Cs1/k|", True),
    ("Q1max_pct", "|Q1max|", True),
    ("Qdmax_pct", "|Qdmax|", True),
    ("fSR1_pct", "|fSR1|", True),
    ("E_S_below_fSR_pct", "E_S<=fSR", False),
]


def summarize_cohort(rows: list[dict[str, Any]], label: str, tol_pp: float = 0.5) -> dict[str, Any]:
    out: dict[str, Any] = {"label": label, "n_cases": len(rows), "tol_pp": tol_pp, "metrics": {}}
    for key, title, signed in METRICS:
        olds, news = [], []
        w_tol, t_tol, l_tol = 0, 0, 0
        w_strict, l_strict = 0, 0
        worst_reg = None
        best_win = None
        for r in rows:
            vo = r["legacy"].get(key)
            vn = r["physics"].get(key)
            if vo is None or vn is None or not (math.isfinite(vo) and math.isfinite(vn)):
                continue
            ao = abs(vo) if signed else vo
            an = abs(vn) if signed else vn
            olds.append(ao)
            news.append(an)
            delta = an - ao  # negative = improvement (win), positive = regression
            if an < ao - tol_pp:
                w_tol += 1
            elif an > ao + tol_pp:
                l_tol += 1
            else:
                t_tol += 1
            if an < ao:
                w_strict += 1
            elif an > ao:
                l_strict += 1
            if worst_reg is None or delta > worst_reg[0]:
                worst_reg = (delta, r["short_id"], r["tech"], vo, vn)
            if best_win is None or delta < best_win[0]:
                best_win = (delta, r["short_id"], r["tech"], vo, vn)
        out["metrics"][key] = {
            "title": title,
            "n": len(olds),
            "old_median": float(np.median(olds)) if olds else None,
            "new_median": float(np.median(news)) if news else None,
            "old_mean": float(np.mean(olds)) if olds else None,
            "new_mean": float(np.mean(news)) if news else None,
            "old_p90": float(np.percentile(olds, 90)) if olds else None,
            "new_p90": float(np.percentile(news, 90)) if news else None,
            "win_tol": w_tol,
            "tie_tol": t_tol,
            "reg_tol": l_tol,
            "win_strict": w_strict,
            "reg_strict": l_strict,
            "worst_regression": None if worst_reg is None else {
                "delta_pp": round(worst_reg[0], 2), "short_id": worst_reg[1], "tech": worst_reg[2],
                "old": round(worst_reg[3], 2), "new": round(worst_reg[4], 2),
            },
            "best_win": None if best_win is None else {
                "delta_pp": round(best_win[0], 2), "short_id": best_win[1], "tech": best_win[2],
                "old": round(best_win[3], 2), "new": round(best_win[4], 2),
            },
        }
    return out


def fmt_pair(old_v: float | None, new_v: float | None, signed: bool = True) -> str:
    if old_v is None or new_v is None:
        return "    N/A->    N/A"
    if signed:
        return f"{old_v:+6.1f}%->{new_v:+6.1f}%"
    return f"{old_v:6.1f}%->{new_v:6.1f}%"


def print_table(rows: list[dict[str, Any]], title: str) -> None:
    print(f"\n=== {title} ({len(rows)} cases) ===")
    hdr = (
        f"{'ID':4s} {'Tech':17s} {'Lqs(old->new)':>16s} {'Rqs(old->new)':>16s} "
        f"{'Cs1/k(old->new)':>16s} {'Q1m(old->new)':>16s} {'Qdm(old->new)':>16s} "
        f"{'fSR1(old->new)':>16s} {'Es<=fSR(old->new)':>17s} {'sig1':>7s}"
    )
    print(hdr)
    print("-" * len(hdr))
    for r in rows:
        l, p = r["legacy"], r["physics"]
        mark = "*" if r["is_layout_short"] else " "
        print(
            f"{r['short_id']+mark:4s} {r['tech']:17s} "
            f"{fmt_pair(l['L_qs_pct'], p['L_qs_pct']):>16s} "
            f"{fmt_pair(l['R_qs_pct'], p['R_qs_pct']):>16s} "
            f"{fmt_pair(l['Cs1_or_k_pct'], p['Cs1_or_k_pct']):>16s} "
            f"{fmt_pair(l['Q1max_pct'], p['Q1max_pct']):>16s} "
            f"{fmt_pair(l['Qdmax_pct'], p['Qdmax_pct']):>16s} "
            f"{fmt_pair(l['fSR1_pct'], p['fSR1_pct']):>16s} "
            f"{fmt_pair(l['E_S_below_fSR_pct'], p['E_S_below_fSR_pct'], signed=False):>17s} "
            f"{p['max_sigma1']:7.5f}"
        )


def print_scorecard(sc: dict[str, Any]) -> None:
    print(f"\n--- Scorecard: {sc['label']} (n={sc['n_cases']}, tie band ±{sc['tol_pp']} pp) ---")
    print(f"{'Metric':10s} {'n':>3s} {'Med(old->new)':>17s} {'Mean(old->new)':>17s} {'P90(old->new)':>17s} {'W/T/R(±0.5)':>12s} {'W/R(strict)':>11s}  Worst Reg / Best Win")
    for key, _, _ in METRICS:
        m = sc["metrics"][key]
        wr = m["worst_regression"]
        bw = m["best_win"]
        wr_s = f"{wr['short_id']}({wr['old']:+.1f}->{wr['new']:+.1f}, {wr['delta_pp']:+.1f}pp)" if wr else "N/A"
        bw_s = f"{bw['short_id']}({bw['old']:+.1f}->{bw['new']:+.1f}, {bw['delta_pp']:+.1f}pp)" if bw else "N/A"
        print(
            f"{m['title']:10s} {m['n']:3d} "
            f"{m['old_median']:6.2f}%->{m['new_median']:6.2f}%   "
            f"{m['old_mean']:6.2f}%->{m['new_mean']:6.2f}%   "
            f"{m['old_p90']:6.2f}%->{m['new_p90']:6.2f}%   "
            f"{m['win_tol']:2d}/{m['tie_tol']:2d}/{m['reg_tol']:2d}      "
            f"{m['win_strict']:2d}/{m['reg_strict']:2d}      "
            f"Reg:{wr_s} | Win:{bw_s}"
        )


def setup_mpl() -> None:
    plt.rcParams.update({
        "font.family": "DejaVu Sans",
        "font.size": 9.0,
        "axes.titlesize": 10.0,
        "axes.titleweight": "bold",
        "axes.labelsize": 9.0,
        "legend.fontsize": 8.0,
        "xtick.labelsize": 8.0,
        "ytick.labelsize": 8.0,
        "axes.grid": True,
        "grid.alpha": 0.28,
        "grid.linestyle": "--",
        "axes.spines.top": False,
        "axes.spines.right": False,
        "figure.facecolor": "white",
        "savefig.dpi": 200,
        "savefig.bbox": "tight",
    })


def plot_fig_val_win_loss(val_rows: list[dict[str, Any]], val_sc: dict[str, Any]) -> None:
    setup_mpl()
    fig, axes = plt.subplots(3, 2, figsize=(14.5, 11.5))
    ids = [r["short_id"] for r in val_rows]
    x = np.arange(len(ids))
    w = 0.38

    panels = [
        ("Cs1_or_k_pct", "(a) Substrate Capacitance / Coupling Error |Cs1| or |k| (%)", True),
        ("fSR1_pct", "(b) Self-Resonant Frequency Error |fSR1| (%)", True),
        ("Q1max_pct", "(c) Peak Single-Ended Quality Factor Error |Q1,max| (%)", True),
        ("Qdmax_pct", "(d) Peak Differential / Secondary Q Error |Qd,max / Q2,max| (%)", True),
        ("L_qs_pct", "(e) Quasi-Static Inductance Error |L_qs| (%)", True),
        ("E_S_below_fSR_pct", "(f) Broadband S-Matrix Frobenius Error E_S (f <= fSR) (%)", False),
    ]

    for ax, (key, title, signed) in zip(axes.flat, panels):
        old_v, new_v, bar_colors = [], [], []
        for r in val_rows:
            vo = r["legacy"].get(key)
            vn = r["physics"].get(key)
            ao = (abs(vo) if signed else vo) if vo is not None else np.nan
            an = (abs(vn) if signed else vn) if vn is not None else np.nan
            old_v.append(ao)
            new_v.append(an)
            if math.isnan(ao) or math.isnan(an):
                bar_colors.append("#999999")
            elif an < ao - 0.5:
                bar_colors.append("#2ca02c")  # Win (green)
            elif an > ao + 0.5:
                bar_colors.append("#d62728")  # Regression (red)
            else:
                bar_colors.append("#1f77b4")  # Tie (blue)

        old_arr = np.array(old_v, dtype=float)
        new_arr = np.array(new_v, dtype=float)
        valid = np.isfinite(old_arr) & np.isfinite(new_arr)
        ymax = float(np.nanmax(np.concatenate([old_arr[valid], new_arr[valid]]))) if np.any(valid) else 10.0
        cap = min(ymax * 1.18, 85.0)

        ax.bar(x - w / 2, np.nan_to_num(np.minimum(old_arr, cap), nan=0.0), width=w, color="#8c96a0", edgecolor="black", lw=0.4, label="Legacy (physics=0)")
        ax.bar(x + w / 2, np.nan_to_num(np.minimum(new_arr, cap), nan=0.0), width=w, color=bar_colors, edgecolor="black", lw=0.4, label="Enhanced 3D (green=win, blue=tie, red=reg)")

        for xi, ao, an in zip(x, old_arr, new_arr):
            if math.isnan(ao) or math.isnan(an):
                ax.text(xi, 0.04 * cap, "N/A", ha="center", va="bottom", fontsize=6.5, color="#666666")
            elif ao > cap or an > cap:
                ax.text(xi, cap * 0.98, f"{ao:.0f}->{an:.0f}%", ha="center", va="top", fontsize=6.2, fontweight="bold", color="#222222", bbox=dict(boxstyle="round,pad=0.12", fc="white", alpha=0.8, lw=0))

        m = val_sc["metrics"][key]
        ax.set_title(
            f"{title}\nMed: {m['old_median']:.2f}% -> {m['new_median']:.2f}%  |  W/T/R (±0.5pp): {m['win_tol']}/{m['tie_tol']}/{m['reg_tol']}",
            fontsize=9.2,
        )
        ax.set_xticks(x)
        ax.set_xticklabels(ids, rotation=45, ha="right")
        ax.set_ylabel("Abs Error (%)")
        ax.set_ylim(0, cap * 1.15)
        leg_loc = "upper left" if key in ("Q1max_pct", "Qdmax_pct", "L_qs_pct", "E_S_below_fSR_pct") else "upper right"
        ax.legend(loc=leg_loc, fontsize=7.5)

    fig.suptitle("Out-of-Sample Validation (18 Brand-New Cases V01–V18 across 10 Unseen PDK Stackups)\nreASITIC Legacy vs Enhanced 3D Physics against Keysight ADS 2024u2.1 Momentum MW", fontsize=12.0, fontweight="bold", y=1.01)
    fig.tight_layout()
    FIG_DIR.mkdir(parents=True, exist_ok=True)
    fig.savefig(FIG_DIR / "fig_val_win_loss.png")
    plt.close(fig)


def plot_fig_val_combined_36(all_phys_rows: list[dict[str, Any]], sc_all: dict[str, Any]) -> None:
    setup_mpl()
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(14.5, 5.8), gridspec_kw={"width_ratios": [1.55, 1.0]})

    labels = [m[1] for m in METRICS]
    pos = np.arange(len(METRICS))
    offset = 0.19

    old_data, new_data = [], []
    for key, _, signed in METRICS:
        o_vals, n_vals = [], []
        for r in all_phys_rows:
            vo, vn = r["legacy"].get(key), r["physics"].get(key)
            if vo is None or vn is None or not (math.isfinite(vo) and math.isfinite(vn)):
                continue
            o_vals.append(abs(vo) if signed else vo)
            n_vals.append(abs(vn) if signed else vn)
        old_data.append(o_vals)
        new_data.append(n_vals)

    bp_old = ax1.boxplot(
        old_data, positions=pos - offset, widths=0.32, patch_artist=True, showfliers=False,
        medianprops=dict(color="black", lw=1.6),
    )
    bp_new = ax1.boxplot(
        new_data, positions=pos + offset, widths=0.32, patch_artist=True, showfliers=False,
        medianprops=dict(color="black", lw=1.6),
    )
    for b in bp_old["boxes"]:
        b.set_facecolor("#a8b2bc")
        b.set_alpha(0.85)
    for b in bp_new["boxes"]:
        b.set_facecolor("#2b8cbe")
        b.set_alpha(0.85)

    # Overlay clipped jittered scatter points (distinguishing T01-T18 vs V01-V18)
    rng = np.random.default_rng(42)
    ycap = 65.0
    for idx, (key, _, signed) in enumerate(METRICS):
        for r in all_phys_rows:
            vo, vn = r["legacy"].get(key), r["physics"].get(key)
            if vo is None or vn is None or not (math.isfinite(vo) and math.isfinite(vn)):
                continue
            ao = min(abs(vo) if signed else vo, ycap)
            an = min(abs(vn) if signed else vn, ycap)
            mk = "o" if r["suite"] == "val" else "^"
            ax1.scatter(idx - offset + rng.uniform(-0.07, 0.07), ao, s=14, marker=mk, color="#444444", alpha=0.55, zorder=4)
            ax1.scatter(idx + offset + rng.uniform(-0.07, 0.07), an, s=14, marker=mk, color="#084594", alpha=0.65, zorder=4)

    ax1.set_xticks(pos)
    ax1.set_xticklabels(labels, fontsize=9.0, fontweight="bold")
    ax1.set_ylabel("Absolute Error vs ADS Momentum MW (%, visual cap 65%)")
    ax1.set_ylim(-1, ycap + 4)
    ax1.set_title("(a) Combined 35 Physical Structures (14 PDK Stackups): Error Distributions")
    from matplotlib.patches import Patch
    from matplotlib.lines import Line2D
    ax1.legend(handles=[
        Patch(facecolor="#a8b2bc", edgecolor="black", label="Legacy (physics=0) IQR"),
        Patch(facecolor="#2b8cbe", edgecolor="black", label="Enhanced 3D (physics=1) IQR"),
        Line2D([0], [0], marker="o", color="w", markerfacecolor="#084594", markersize=6, label="Held-out V01–V18 (10 new stacks)"),
        Line2D([0], [0], marker="^", color="w", markerfacecolor="#084594", markersize=6, label="Original T01–T18 (excl. T06 short)"),
    ], loc="upper right", fontsize=7.8)

    # Right panel: stacked horizontal Win / Tie / Regression bar chart across the 35 physical cases
    y = np.arange(len(METRICS))
    wins = np.array([sc_all["metrics"][k]["win_tol"] for k, _, _ in METRICS])
    ties = np.array([sc_all["metrics"][k]["tie_tol"] for k, _, _ in METRICS])
    regs = np.array([sc_all["metrics"][k]["reg_tol"] for k, _, _ in METRICS])
    tots = wins + ties + regs

    ax2.barh(y, 100.0 * wins / tots, color="#2ca02c", edgecolor="black", lw=0.4, label="Win (improved > 0.5 pp)")
    ax2.barh(y, 100.0 * ties / tots, left=100.0 * wins / tots, color="#9ecae1", edgecolor="black", lw=0.4, label="Tie (within ±0.5 pp)")
    ax2.barh(y, 100.0 * regs / tots, left=100.0 * (wins + ties) / tots, color="#d62728", edgecolor="black", lw=0.4, label="Regression (worse > 0.5 pp)")
    for yi, wi, ti, ri, tot in zip(y, wins, ties, regs, tots):
        ax2.text(101.5, yi, f"{wi}W / {ti}T / {ri}R (n={tot})", va="center", ha="left", fontsize=8.0, fontweight="bold")
    ax2.set_yticks(y)
    ax2.set_yticklabels(labels, fontsize=9.0, fontweight="bold")
    ax2.invert_yaxis()
    ax2.set_xlim(0, 148)
    ax2.set_xlabel("Share of Structures (%)")
    ax2.set_title("(b) Win / Tie / Regression Breakdown (35 Physical Cases)", pad=24)
    ax2.legend(loc="upper center", bbox_to_anchor=(0.5, 1.07), ncol=3, fontsize=7.5, frameon=True)

    fig.suptitle("Combined 36-Case / 14-Stackup Generalization Audit (35 Physical Structures + T06 Short Excluded)\nLegacy ASITIC vs Enhanced 3D Physics against Keysight ADS 2024u2.1 Momentum MW", fontsize=11.5, fontweight="bold", y=1.02)
    fig.tight_layout()
    FIG_DIR.mkdir(parents=True, exist_ok=True)
    fig.savefig(FIG_DIR / "fig_val_combined_36.png")
    plt.close(fig)


def main() -> int:
    val_rows = evaluate_suite(
        "val",
        VAL_DIR / "cases.json",
        VAL_DIR / "results/ads",
        VAL_DIR / "results/reasitic_legacy",
        VAL_DIR / "results/reasitic_physics",
    )
    acc_rows = evaluate_suite(
        "orig",
        ACC_DIR / "cases.json",
        ACC_DIR / "results/ads",
        ACC_DIR / "results/reasitic",
        ACC_DIR / "results/reasitic_physics",
    )

    all_36 = acc_rows + val_rows
    all_35 = [r for r in all_36 if not r["is_layout_short"]]

    sc_val = summarize_cohort(val_rows, "Out-of-Sample Held-Out (V01-V18, 10 Unseen Stacks)")
    sc_orig17 = summarize_cohort([r for r in acc_rows if not r["is_layout_short"]], "Original 17 Physical (T01-T18 excl. T06)")
    sc_35 = summarize_cohort(all_35, "Combined 35 Physical (14 Stacks, T01-T18+V01-V18 excl. T06)")
    sc_36 = summarize_cohort(all_36, "Combined All 36 Cases (14 Stacks, incl. T06 short)")

    print_table(val_rows, "OUT-OF-SAMPLE HELD-OUT VALIDATION: V01-V18 across 10 Unseen PDK Stacks")
    print_scorecard(sc_val)
    print_scorecard(sc_orig17)
    print_scorecard(sc_35)
    print_scorecard(sc_36)

    # EDDY ON comparison on validation cases with eddy_on_m1
    print("\n=== EDDY ON Comparison on Validation Suite (vs ADS Momentum MW) ===")
    eddy_summary = []
    for r in val_rows:
        if not r["eddy"]:
            continue
        l_off = r["legacy"]
        l_m1 = r["eddy"]["legacy_eddy_on_m1"]
        p_off = r["physics"]
        p_m1 = r["eddy"]["physics_eddy_on_m1"]
        print(
            f"  {r['short_id']} ({r['tech']:14s}): "
            f"Lqs(L_off={l_off['L_qs_pct']:+.1f}%, L_m1={l_m1['L_qs_pct']:+.1f}%, Phy={p_off['L_qs_pct']:+.1f}%) | "
            f"Rqs(L_off={l_off['R_qs_pct']:+.1f}%, L_m1={l_m1['R_qs_pct']:+.1f}%, Phy={p_off['R_qs_pct']:+.1f}%) | "
            f"Q1m(L_off={l_off['Q1max_pct']:+.1f}%, L_m1={l_m1['Q1max_pct']:+.1f}%, Phy={p_off['Q1max_pct']:+.1f}%) | "
            f"Es<=fSR(L_off={l_off['E_S_below_fSR_pct']:.1f}%, L_m1={l_m1['E_S_below_fSR_pct']:.1f}%, Phy={p_off['E_S_below_fSR_pct']:.1f}%)"
        )
        eddy_summary.append({
            "short_id": r["short_id"], "tech": r["tech"],
            "legacy_off": l_off, "legacy_m1": l_m1, "physics_off": p_off, "physics_m1": p_m1,
        })

    # Stack-shift sensitivity check: V01 (sky130A) vs V04 (sky130B, +0.295 um, eps 4.0->4.1)
    by_sid = {r["short_id"]: r for r in val_rows}
    if "V01" in by_sid and "V04" in by_sid:
        v1, v4 = by_sid["V01"], by_sid["V04"]
        print("\n=== Stack-Shift Sensitivity Check: V01 (sky130A) -> V04 (sky130B, +0.295 um) ===")
        for label, src in [("ADS MW", "ref_vals"), ("Legacy", "test_vals"), ("Physics", "test_vals")]:
            d1 = v1["legacy"][src] if label != "Physics" else v1["physics"][src]
            d4 = v4["legacy"][src] if label != "Physics" else v4["physics"][src]
            dc = signed_pct(d4["Cs1_qs_ff"], d1["Cs1_qs_ff"])
            df = signed_pct(d4["fSR1_ghz"], d1["fSR1_ghz"])
            dl = signed_pct(d4["L_qs_nh"], d1["L_qs_nh"])
            print(f"  {label:8s}: Cs1 {d1['Cs1_qs_ff']:.2f}->{d4['Cs1_qs_ff']:.2f} fF ({dc:+.2f}%), fSR1 {d1['fSR1_ghz']:.2f}->{d4['fSR1_ghz']:.2f} GHz ({df:+.2f}%), Lqs {d1['L_qs_nh']:.3f}->{d4['L_qs_nh']:.3f} nH ({dl:+.2f}%)")

    # Passivity check
    max_sig_val = max(r["physics"]["max_sigma1"] for r in val_rows)
    max_sig_36 = max(r["physics"]["max_sigma1"] for r in all_36)
    print(f"\nPassivity check (physics_mode=1): max_sigma1 = {max_sig_val:.6f} (V01-V18), {max_sig_36:.6f} (all 36 cases)")

    # Save JSON + figures
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(json.dumps({
        "val_scorecard": sc_val,
        "orig17_scorecard": sc_orig17,
        "combined35_scorecard": sc_35,
        "combined36_scorecard": sc_36,
        "val_cases": val_rows,
        "orig_cases": acc_rows,
        "eddy_validation": eddy_summary,
    }, indent=2) + "\n")

    plot_fig_val_win_loss(val_rows, sc_val)
    plot_fig_val_combined_36(all_35, sc_35)
    print(f"\nSaved {OUT_JSON} and figures in {FIG_DIR}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
