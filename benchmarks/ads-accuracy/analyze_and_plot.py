#!/usr/bin/env python3
"""Comprehensive apples-to-apples analysis and publication-quality plotting:
ASITIC (reASITIC) vs Keysight ADS 2024u2.1 (Momentum MW, Momentum RF, 3D FEM).

Reads:
  - benchmarks/ads-accuracy/cases.json
  - benchmarks/ads-accuracy/results/reasitic/<id>.json
  - benchmarks/ads-accuracy/results/ads/<id>.json
  - benchmarks/ads-accuracy/results/ads/summary.json
  - benchmarks/ads-accuracy/results/reasitic/summary.json
  - benchmarks/ads-accuracy/ads_inputs/<id>/meta.json

Writes:
  - benchmarks/ads-accuracy/results/comparison_metrics.json
  - benchmarks/ads-accuracy/figures/fig1_summary_errors.png
  - benchmarks/ads-accuracy/figures/fig2_topology_overlays.png
  - benchmarks/ads-accuracy/figures/fig3_substrate_eddy_sweep.png
  - benchmarks/ads-accuracy/figures/fig4_transformers_balun.png
  - benchmarks/ads-accuracy/figures/fig5_quasistatic_breakdown.png
  - benchmarks/ads-accuracy/figures/fig6_sparam_and_speed.png
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

BENCH_DIR = Path(__file__).resolve().parent
CASES_PATH = BENCH_DIR / "cases.json"
RE_DIR = BENCH_DIR / "results/reasitic"
ADS_DIR = BENCH_DIR / "results/ads"
FIG_DIR = BENCH_DIR / "figures"
OUT_JSON = BENCH_DIR / "results/comparison_metrics.json"
Z0 = 50.0
C0 = 299792458.0


# ---------------------------------------------------------------------------
# Linear Algebra & RF Network Extractions (identical for ASITIC and ADS)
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


def reduce_4p_to_calctrans_2p(S4: np.ndarray, z0: float = Z0) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Exact #154 §5A reduction of ADS 4-port (P1+, P1-, P2+, P2-) to ASITIC CALCTRANS 2-port
    by grounding P1- (idx 1) and P2- (idx 3), plus floating differential 2-winding Z_diff."""
    Y4 = s_to_y(S4, z0)
    Y2 = Y4[np.ix_([0, 2], [0, 2])]
    S2 = y_to_s(Y2, z0)
    # Floating differential 2-winding Z matrix (I2 = -I1, I4 = -I3):
    Z4 = np.linalg.inv(Y4)
    T = np.array([[1.0, -1.0, 0.0, 0.0], [0.0, 0.0, 1.0, -1.0]], dtype=complex)
    Z_diff = T @ Z4 @ T.T
    return Y2, S2, Z_diff


def extract_pi_from_y(Y: np.ndarray, f_hz: float) -> dict:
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
    rs1 = zp1.real if zp1 is not None else 1e15
    cs2 = (-1.0 / (w * zp2.imag)) if (zp2 is not None and abs(zp2.imag) > 1e-30) else 0.0
    rs2 = zp2.real if zp2 is not None else 1e15

    zin1 = 1.0 / y11 if abs(y11) > 1e-30 else complex(np.nan, np.nan)
    zin2 = 1.0 / y22 if abs(y22) > 1e-30 else complex(np.nan, np.nan)
    q1 = -y11.imag / y11.real if abs(y11.real) > 1e-30 else np.nan
    q2 = -y22.imag / y22.real if abs(y22.real) > 1e-30 else np.nan
    l1_se = zin1.imag / w

    det = y11 * y22 - y12 * y21
    zd = (y11 + y22 + y12 + y21) / det if abs(det) > 1e-36 else complex(np.nan, np.nan)
    qd = zd.imag / zd.real if abs(zd.real) > 1e-30 else np.nan
    ld = zd.imag / w
    rd = zd.real

    return {
        "L_eff_nh": l_eff * 1e9,
        "R_eff_ohm": r_eff,
        "C_s1_ff": cs1 * 1e15,
        "R_s1_ohm": rs1,
        "C_s2_ff": cs2 * 1e15,
        "R_s2_ohm": rs2,
        "Q1": q1,
        "Q2": q2,
        "Qd": qd,
        "L1_se_nh": l1_se * 1e9,
        "Ld_nh": ld * 1e9,
        "Rd_ohm": rd,
        "im_zin1": zin1.imag,
        "im_zd": zd.imag,
    }


def extract_trans_from_z(Z: np.ndarray, f_hz: float) -> dict:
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
    """Smooth complex interpolation of S(f) from dense AFS grid onto target frequencies."""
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


def build_series_from_ads(ads_run: dict, analysis_type: str, target_freqs: np.ndarray) -> dict:
    """Extract dense-grid and target-grid S/Y/metrics from an ADS MW or RF JSON entry."""
    f_raw = np.asarray(ads_run["freqs_ghz"], dtype=float)
    S_raw = ri_to_complex_mat(ads_run["s_params_ri"])
    S_interp = interp_s_stack(f_raw, S_raw, target_freqs)

    def eval_grid(freqs: np.ndarray, S_arr: np.ndarray) -> dict:
        n = len(freqs)
        S2_list = []
        Y2_list = []
        metrics = []
        diff_metrics = []
        for idx in range(n):
            f_hz = float(freqs[idx]) * 1e9
            if analysis_type == "pi2":
                S2 = S_arr[idx]
                Y2 = s_to_y(S2, Z0)
                S2_list.append(S2)
                Y2_list.append(Y2)
                metrics.append(extract_pi_from_y(Y2, f_hz))
            else:
                Y2, S2, Zd = reduce_4p_to_calctrans_2p(S_arr[idx], Z0)
                Z2 = np.linalg.inv(Y2)
                S2_list.append(S2)
                Y2_list.append(Y2)
                metrics.append(extract_trans_from_z(Z2, f_hz))
                diff_metrics.append(extract_trans_from_z(Zd, f_hz))
        return {
            "freqs_ghz": freqs,
            "S2": np.asarray(S2_list),
            "Y2": np.asarray(Y2_list),
            "metrics": metrics,
            "diff_metrics": diff_metrics if diff_metrics else None,
        }

    dense = eval_grid(f_raw, S_raw)
    grid = eval_grid(target_freqs, S_interp)

    # Extract true resonances & peak Q on dense AFS grid (zero grid discretization bias!)
    summary = {}
    if analysis_type == "pi2":
        im_z1 = np.array([m["im_zin1"] for m in dense["metrics"]])
        im_zd = np.array([m["im_zd"] for m in dense["metrics"]])
        q1_d = np.array([m["Q1"] for m in dense["metrics"]])
        qd_d = np.array([m["Qd"] for m in dense["metrics"]])
        fsr1 = first_zero_crossing(f_raw, im_z1)
        fsrd = first_zero_crossing(f_raw, im_zd)
        q1max, fq1 = peak_below_fsr(f_raw, q1_d, fsr1)
        qdmax, fqd = peak_below_fsr(f_raw, qd_d, fsrd)
        summary = {
            "fSR1_ghz": fsr1,
            "fSRd_ghz": fsrd,
            "Q1_max": q1max,
            "f_Q1_max_ghz": fq1,
            "Qd_max": qdmax,
            "f_Qd_max_ghz": fqd,
        }
    else:
        im_z11 = np.array([m["im_z11"] for m in dense["metrics"]])
        im_z22 = np.array([m["im_z22"] for m in dense["metrics"]])
        q1_d = np.array([m["Q1"] for m in dense["metrics"]])
        q2_d = np.array([m["Q2"] for m in dense["metrics"]])
        fsr1 = first_zero_crossing(f_raw, im_z11)
        fsr2 = first_zero_crossing(f_raw, im_z22)
        q1max, fq1 = peak_below_fsr(f_raw, q1_d, fsr1)
        q2max, fq2 = peak_below_fsr(f_raw, q2_d, fsr2)
        summary = {
            "fSR1_ghz": fsr1,
            "fSR2_ghz": fsr2,
            "Q1_max": q1max,
            "f_Q1_max_ghz": fq1,
            "Q2_max": q2max,
            "f_Q2_max_ghz": fq2,
        }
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

    summary = {}
    if analysis_type == "pi2":
        im_z1 = np.array([m["im_zin1"] for m in metrics])
        im_zd = np.array([m["im_zd"] for m in metrics])
        q1_a = np.array([m["Q1"] for m in metrics])
        qd_a = np.array([m["Qd"] for m in metrics])
        fsr1 = first_zero_crossing(freqs, im_z1)
        fsrd = first_zero_crossing(freqs, im_zd)
        q1max, fq1 = peak_below_fsr(freqs, q1_a, fsr1)
        qdmax, fqd = peak_below_fsr(freqs, qd_a, fsrd)
        summary = {
            "fSR1_ghz": fsr1,
            "fSRd_ghz": fsrd,
            "Q1_max": q1max,
            "f_Q1_max_ghz": fq1,
            "Qd_max": qdmax,
            "f_Qd_max_ghz": fqd,
        }
    else:
        im_z11 = np.array([m["im_z11"] for m in metrics])
        im_z22 = np.array([m["im_z22"] for m in metrics])
        q1_a = np.array([m["Q1"] for m in metrics])
        q2_a = np.array([m["Q2"] for m in metrics])
        fsr1 = first_zero_crossing(freqs, im_z11)
        fsr2 = first_zero_crossing(freqs, im_z22)
        q1max, fq1 = peak_below_fsr(freqs, q1_a, fsr1)
        q2max, fq2 = peak_below_fsr(freqs, q2_a, fsr2)
        summary = {
            "fSR1_ghz": fsr1,
            "fSR2_ghz": fsr2,
            "Q1_max": q1max,
            "f_Q1_max_ghz": fq1,
            "Q2_max": q2max,
            "f_Q2_max_ghz": fq2,
        }
    return {"grid": {"freqs_ghz": freqs, "S2": S2, "Y2": Y2, "metrics": metrics}, "summary": summary}


def compare_two_series(
    test_ser: dict,
    ref_ser: dict,
    analysis_type: str,
) -> dict:
    """Compute #154 §5C quantitative error metrics of `test_ser` relative to `ref_ser`."""
    freqs = test_ser["grid"]["freqs_ghz"]
    S_t = test_ser["grid"]["S2"].copy()
    S_r = ref_ser["grid"]["S2"]
    Y_t = test_ser["grid"]["Y2"]
    Y_r = ref_ser["grid"]["Y2"]
    m_t = test_ser["grid"]["metrics"]
    m_r = ref_ser["grid"]["metrics"]
    ref_sum = ref_ser["summary"]
    test_sum = test_ser["summary"]

    # For 2-winding CALCTRANS, ASITIC reverses the secondary segment list (later_analysis.cpp:50),
    # flipping Port-2 current reference polarity (Im(Z12) opposite sign) on non-inverted secondaries
    # (T13, T14). Align Port-2 polarity (diag(1,-1) S diag(1,-1)) to compare in the same dot convention.
    port2_polarity_aligned = False
    if analysis_type == "trans":
        z_t0 = np.linalg.inv(Y_t[0])
        z_r0 = np.linalg.inv(Y_r[0])
        if (z_t0[0, 1].imag * z_r0[0, 1].imag) < 0:
            S_t[:, 0, 1] *= -1.0
            S_t[:, 1, 0] *= -1.0
            port2_polarity_aligned = True

    # Broadband S-parameter Frobenius vector error E_S(f)
    es_vec = []
    mag_db_diffs = []
    phase_deg_diffs = []
    for k in range(len(freqs)):
        num = np.linalg.norm(S_t[k] - S_r[k], "fro")
        den = np.linalg.norm(S_r[k], "fro")
        es_vec.append(100.0 * num / max(den, 1e-12))
        for i in range(2):
            for j in range(2):
                mt, mr = abs(S_t[k, i, j]), abs(S_r[k, i, j])
                if mt > 1e-6 and mr > 1e-6:
                    mag_db_diffs.append(20.0 * math.log10(mt) - 20.0 * math.log10(mr))
                    dphi = math.degrees(np.angle(S_t[k, i, j] / S_r[k, i, j]))
                    phase_deg_diffs.append(dphi)
    es_arr = np.asarray(es_vec)

    fsr_ref = ref_sum.get("fSR1_ghz")
    # Quasi-static band: f <= min(5.0, 0.25 * fSR1) (at least 3 lowest points)
    qs_cut = min(5.0, 0.25 * fsr_ref) if fsr_ref else 5.0
    qs_idx = [i for i, f in enumerate(freqs) if f <= qs_cut + 1e-6]
    if len(qs_idx) < 3:
        qs_idx = list(range(min(3, len(freqs))))

    below_fsr_idx = [i for i, f in enumerate(freqs) if fsr_ref is None or f <= fsr_ref]

    def band_stats(key: str, idxs: list[int]) -> dict:
        errs = []
        for i in idxs:
            e = signed_pct(m_t[i][key], m_r[i][key])
            if e is not None:
                errs.append(e)
        if not errs:
            return {"bias_pct": None, "mape_pct": None, "max_abs_pct": None}
        a = np.asarray(errs)
        return {
            "bias_pct": float(np.mean(a)),
            "mape_pct": float(np.mean(np.abs(a))),
            "max_abs_pct": float(np.max(np.abs(a))),
        }

    out = {
        "qs_band_max_ghz": float(freqs[qs_idx[-1]]),
        "port2_polarity_aligned": port2_polarity_aligned,
        "E_S_below_fSR_mean_pct": float(np.mean(es_arr[below_fsr_idx])) if below_fsr_idx else None,
        "E_S_below_fSR_max_pct": float(np.max(es_arr[below_fsr_idx])) if below_fsr_idx else None,
        "E_S_full_mean_pct": float(np.mean(es_arr)),
        "E_S_full_max_pct": float(np.max(es_arr)),
        "rms_dS_db": float(np.sqrt(np.mean(np.square(mag_db_diffs)))) if mag_db_diffs else None,
        "rms_dPhi_deg": float(np.sqrt(np.mean(np.square(phase_deg_diffs)))) if phase_deg_diffs else None,
        "E_S_curve_pct": [round(float(x), 4) for x in es_arr],
    }

    if analysis_type == "pi2":
        fq1 = ref_sum.get("f_Q1_max_ghz")
        fqd = ref_sum.get("f_Qd_max_ghz")
        q1_band = [i for i, f in enumerate(freqs) if fq1 and (0.5 * fq1 <= f <= 1.5 * fq1) and (fsr_ref is None or f < 0.95 * fsr_ref)]
        qd_band = [i for i, f in enumerate(freqs) if fqd and (0.5 * fqd <= f <= 1.5 * fqd) and (ref_sum.get("fSRd_ghz") is None or f < 0.95 * ref_sum["fSRd_ghz"])]

        # Spot values at 2 GHz & 5 GHz (or closest available)
        def at_freq(target_f: float) -> dict:
            idx = int(np.argmin(np.abs(freqs - target_f)))
            return {
                "f_ghz": float(freqs[idx]),
                "L_eff_test_nh": m_t[idx]["L_eff_nh"],
                "L_eff_ref_nh": m_r[idx]["L_eff_nh"],
                "L_eff_err_pct": signed_pct(m_t[idx]["L_eff_nh"], m_r[idx]["L_eff_nh"]),
                "R_eff_test_ohm": m_t[idx]["R_eff_ohm"],
                "R_eff_ref_ohm": m_r[idx]["R_eff_ohm"],
                "R_eff_err_pct": signed_pct(m_t[idx]["R_eff_ohm"], m_r[idx]["R_eff_ohm"]),
                "Q1_test": m_t[idx]["Q1"],
                "Q1_ref": m_r[idx]["Q1"],
                "Q1_err_pct": signed_pct(m_t[idx]["Q1"], m_r[idx]["Q1"]),
                "Qd_test": m_t[idx]["Qd"],
                "Qd_ref": m_r[idx]["Qd"],
                "Qd_err_pct": signed_pct(m_t[idx]["Qd"], m_r[idx]["Qd"]),
                "Cs1_test_ff": m_t[idx]["C_s1_ff"],
                "Cs1_ref_ff": m_r[idx]["C_s1_ff"],
                "Cs1_err_pct": signed_pct(m_t[idx]["C_s1_ff"], m_r[idx]["C_s1_ff"]),
            }

        out.update({
            "L_eff_qs": band_stats("L_eff_nh", qs_idx),
            "R_eff_qs": band_stats("R_eff_ohm", qs_idx),
            "C_s1_qs": band_stats("C_s1_ff", qs_idx),
            "Q1_peak_band": band_stats("Q1", q1_band),
            "Qd_peak_band": band_stats("Qd", qd_band),
            "Q1_max_test": test_sum["Q1_max"],
            "Q1_max_ref": ref_sum["Q1_max"],
            "Q1_max_err_pct": signed_pct(test_sum["Q1_max"], ref_sum["Q1_max"]),
            "f_Q1_max_test_ghz": test_sum["f_Q1_max_ghz"],
            "f_Q1_max_ref_ghz": ref_sum["f_Q1_max_ghz"],
            "Qd_max_test": test_sum["Qd_max"],
            "Qd_max_ref": ref_sum["Qd_max"],
            "Qd_max_err_pct": signed_pct(test_sum["Qd_max"], ref_sum["Qd_max"]),
            "f_Qd_max_test_ghz": test_sum["f_Qd_max_ghz"],
            "f_Qd_max_ref_ghz": ref_sum["f_Qd_max_ghz"],
            "fSR1_test_ghz": test_sum["fSR1_ghz"],
            "fSR1_ref_ghz": ref_sum["fSR1_ghz"],
            "fSR1_err_pct": signed_pct(test_sum["fSR1_ghz"], ref_sum["fSR1_ghz"]),
            "fSRd_test_ghz": test_sum["fSRd_ghz"],
            "fSRd_ref_ghz": ref_sum["fSRd_ghz"],
            "fSRd_err_pct": signed_pct(test_sum["fSRd_ghz"], ref_sum["fSRd_ghz"]),
            "spot_2ghz": at_freq(2.0),
            "spot_5ghz": at_freq(5.0),
            "spot_10ghz": at_freq(10.0),
        })
    else:
        def at_freq_tr(target_f: float) -> dict:
            idx = int(np.argmin(np.abs(freqs - target_f)))
            return {
                "f_ghz": float(freqs[idx]),
                "L1_test_nh": m_t[idx]["L1_nh"],
                "L1_ref_nh": m_r[idx]["L1_nh"],
                "L1_err_pct": signed_pct(m_t[idx]["L1_nh"], m_r[idx]["L1_nh"]),
                "L2_test_nh": m_t[idx]["L2_nh"],
                "L2_ref_nh": m_r[idx]["L2_nh"],
                "L2_err_pct": signed_pct(m_t[idx]["L2_nh"], m_r[idx]["L2_nh"]),
                "M_test_nh": m_t[idx]["M_nh"],
                "M_ref_nh": m_r[idx]["M_nh"],
                "M_err_pct": signed_pct(m_t[idx]["M_nh"], m_r[idx]["M_nh"]),
                "k_test": m_t[idx]["k"],
                "k_ref": m_r[idx]["k"],
                "k_err_pct": signed_pct(m_t[idx]["k"], m_r[idx]["k"]),
                "Q1_test": m_t[idx]["Q1"],
                "Q1_ref": m_r[idx]["Q1"],
                "Q1_err_pct": signed_pct(m_t[idx]["Q1"], m_r[idx]["Q1"]),
                "Q2_test": m_t[idx]["Q2"],
                "Q2_ref": m_r[idx]["Q2"],
                "Q2_err_pct": signed_pct(m_t[idx]["Q2"], m_r[idx]["Q2"]),
            }

        out.update({
            "L1_qs": band_stats("L1_nh", qs_idx),
            "L2_qs": band_stats("L2_nh", qs_idx),
            "M_qs": band_stats("M_nh", qs_idx),
            "k_qs": band_stats("k", qs_idx),
            "R1_qs": band_stats("R1_ohm", qs_idx),
            "R2_qs": band_stats("R2_ohm", qs_idx),
            "Q1_max_test": test_sum["Q1_max"],
            "Q1_max_ref": ref_sum["Q1_max"],
            "Q1_max_err_pct": signed_pct(test_sum["Q1_max"], ref_sum["Q1_max"]),
            "Q2_max_test": test_sum["Q2_max"],
            "Q2_max_ref": ref_sum["Q2_max"],
            "Q2_max_err_pct": signed_pct(test_sum["Q2_max"], ref_sum["Q2_max"]),
            "fSR1_test_ghz": test_sum["fSR1_ghz"],
            "fSR1_ref_ghz": ref_sum["fSR1_ghz"],
            "fSR1_err_pct": signed_pct(test_sum["fSR1_ghz"], ref_sum["fSR1_ghz"]),
            "spot_2ghz": at_freq_tr(2.0),
            "spot_5ghz": at_freq_tr(5.0),
            "spot_10ghz": at_freq_tr(10.0),
        })
    return out


# ---------------------------------------------------------------------------
# Publication-Quality Plotting Styling
# ---------------------------------------------------------------------------
def setup_mpl() -> None:
    plt.rcParams.update({
        "font.family": "DejaVu Sans",
        "font.size": 9.5,
        "axes.titlesize": 10.5,
        "axes.titleweight": "bold",
        "axes.labelsize": 9.5,
        "legend.fontsize": 8.0,
        "xtick.labelsize": 8.5,
        "ytick.labelsize": 8.5,
        "axes.grid": True,
        "grid.alpha": 0.28,
        "grid.linestyle": "--",
        "axes.spines.top": False,
        "axes.spines.right": False,
        "figure.facecolor": "white",
        "savefig.dpi": 200,
        "savefig.bbox": "tight",
    })


PAL = {
    "ads_mw": "#1f4e79",      # deep navy
    "ads_rf": "#2ca02c",      # emerald green
    "ads_fem": "#9467bd",     # purple
    "re_off": "#d62728",      # crimson
    "re_m1": "#ff7f0e",       # amber orange
    "re_m2": "#8c564b",       # sienna brown
    "gray": "#666666",
}


def plot_fig1_summary(comp: dict, cases: list[dict]) -> None:
    """Fig 1: 18-structure accuracy overview (L_eff/L1 QS bias, Qmax error, fSR1 error, E_S error)."""
    fig, axes = plt.subplots(2, 2, figsize=(13.5, 8.2))
    short_ids = [c["short_id"] for c in cases]
    x = np.arange(len(short_ids))

    # Panel A: Quasi-static L error (%)
    ax = axes[0, 0]
    l_errs = []
    colors = []
    for c in cases:
        m = comp[c["id"]]["re_off_vs_mw"]
        val = m["L_eff_qs"]["bias_pct"] if c["analysis_type"] == "pi2" else m["L1_qs"]["bias_pct"]
        l_errs.append(val if val is not None else 0.0)
        colors.append("#d62728" if abs(val or 0) > 10 else ("#ff7f0e" if abs(val or 0) > 3 else "#1f77b4"))
    # Clip visual height of T06 (+91.2% layout short) at +35% with explicit annotation so +/-3% band is legible
    l_plot = [max(-20.0, min(35.0, v)) for v in l_errs]
    ax.bar(x, l_plot, color=colors, width=0.68, edgecolor="black", linewidth=0.5)
    ax.axhline(0, color="black", lw=0.8)
    ax.axhspan(-3, 3, color="#2ca02c", alpha=0.12, label="±3% band")
    ax.set_xticks(x)
    ax.set_xticklabels([s + ("†" if s == "T03" else ("*" if s == "T06" else "")) for s in short_ids], rotation=45, ha="right")
    ax.set_ylabel("Signed Bias (%)")
    ax.set_title("(a) Quasi-Static Inductance Bias ($L_{\\mathrm{eff}}$ / $L_1$, ASITIC OFF vs ADS MW)")
    for xi, v, vp in zip(x, l_errs, l_plot):
        lbl = f"{v:+.1f}%" + ("↑" if v > 35 else "")
        ax.text(xi, vp + (0.9 if vp >= 0 else -1.2), lbl, ha="center", va="bottom" if vp >= 0 else "top", fontsize=6.4, fontweight="bold" if abs(v) > 10 else "normal")
    ax.set_ylim(-18, 42)
    ax.legend(loc="upper right")

    # Panel B: Peak Q1 / Qd error (%) — cap visual display at +140% so normal cases stay crisp
    ax = axes[0, 1]
    q1_errs = []
    qd_errs = []
    for c in cases:
        m = comp[c["id"]]["re_off_vs_mw"]
        q1_errs.append(m.get("Q1_max_err_pct") or 0.0)
        qd_errs.append(m.get("Qd_max_err_pct") if c["analysis_type"] == "pi2" else (m.get("Q2_max_err_pct") or 0.0))
    q1_plot = [max(-70.0, min(140.0, v)) for v in q1_errs]
    qd_plot = [max(-70.0, min(140.0, v if v is not None else 0.0)) for v in qd_errs]
    w = 0.38
    ax.bar(x - w / 2, q1_plot, width=w, color=PAL["ads_mw"], label="$Q_{1,\\max}$ err %", edgecolor="black", lw=0.4)
    ax.bar(x + w / 2, qd_plot, width=w, color=PAL["re_m1"], label="$Q_{d,\\max}$ / $Q_{2,\\max}$ err %", edgecolor="black", lw=0.4)
    ax.axhline(0, color="black", lw=0.8)
    ax.axhspan(-10, 10, color="#2ca02c", alpha=0.12, label="±10% band")
    ax.set_xticks(x)
    ax.set_xticklabels([s + ("†" if s == "T03" else ("*" if s == "T06" else "")) for s in short_ids], rotation=45, ha="right")
    ax.set_ylabel("Signed Error (%, capped at +140%)")
    ax.set_title("(b) Peak Quality Factor Error (ASITIC EDDY OFF vs ADS MW)")
    ax.set_ylim(-65, 165)
    # Annotate clipped bars (T03, T06)
    for xi, q1v, qdv in zip(x, q1_errs, qd_errs):
        if q1v > 140 or (qdv is not None and qdv > 140):
            ax.text(xi, 143, f"{q1v:+.0f}%/{qdv:+.0f}%", ha="center", va="bottom", fontsize=6.2, fontweight="bold", color="#b00020")
    ax.legend(loc="upper right", ncol=2)

    # Panel C: fSR1 error (%) for all cases with resonance in sweep
    ax = axes[1, 0]
    fsr_ids, fsr_errs = [], []
    for c in cases:
        m = comp[c["id"]]["re_off_vs_mw"]
        if m.get("fSR1_err_pct") is not None:
            fsr_ids.append(c["short_id"])
            fsr_errs.append(m["fSR1_err_pct"])
    xf = np.arange(len(fsr_ids))
    fc = ["#d62728" if abs(v) > 15 else ("#ff7f0e" if abs(v) > 8 else "#1f77b4") for v in fsr_errs]
    ax.bar(xf, fsr_errs, color=fc, width=0.62, edgecolor="black", lw=0.5)
    ax.axhline(0, color="black", lw=0.8)
    ax.axhspan(-10, 10, color="#2ca02c", alpha=0.09, label="±10% band")
    ax.set_xticks(xf)
    ax.set_xticklabels(fsr_ids, rotation=45, ha="right")
    ax.set_ylabel("Signed Error (%)")
    ax.set_title("(c) Self-Resonant Frequency $f_{SR,1}$ Error (Omitted 3D Sidewall $C$ Bias)")
    for xi, v in zip(xf, fsr_errs):
        ax.text(xi, v + (1.0 if v >= 0 else -1.8), f"{v:+.1f}%", ha="center", va="bottom" if v >= 0 else "top", fontsize=7.0)
    ax.set_ylim(min(min(fsr_errs) - 8, -48), max(max(fsr_errs) + 7, 32))
    ax.legend(loc="lower left")

    # Panel D: Broadband S-parameter Frobenius error E_S (below fSR vs full sweep)
    ax = axes[1, 1]
    es_sub = [comp[c["id"]]["re_off_vs_mw"]["E_S_below_fSR_mean_pct"] or 0.0 for c in cases]
    es_full = [comp[c["id"]]["re_off_vs_mw"]["E_S_full_mean_pct"] or 0.0 for c in cases]
    ax.bar(x - w / 2, es_sub, width=w, color="#1f77b4", label="Mean $E_S$ ($f \\leq f_{SR}$)", edgecolor="black", lw=0.4)
    ax.bar(x + w / 2, es_full, width=w, color="#d62728", alpha=0.8, label="Mean $E_S$ (full sweep)", edgecolor="black", lw=0.4)
    ax.set_xticks(x)
    ax.set_xticklabels([s + ("†" if s == "T03" else ("*" if s == "T06" else "")) for s in short_ids], rotation=45, ha="right")
    ax.set_ylabel("Mean Frobenius Error $E_S$ (%)")
    ax.set_title("(d) Broadband S-Matrix Vector Error $E_S$ (dot-polarity aligned for T13–T15)")
    ax.set_ylim(0, 96)
    ax.legend(loc="upper left")

    fig.text(0.01, -0.015, "† T03: 1 mΩ·cm p++ Si substrate (eddy screening omitted by EDDY OFF).   * T06: ASITIC SYMPOLY creator emits a TM2 diagonal crossover short (caught by ADS 2D layout merge, missed by ASITIC 1D chain).", fontsize=8.0, style="italic", color="#444444")
    fig.suptitle("ASITIC (reASITIC, EDDY OFF) vs Keysight ADS Momentum MW — 18-Structure Accuracy Summary", fontsize=12.5, fontweight="bold", y=1.01)
    fig.tight_layout()
    fig.savefig(FIG_DIR / "fig1_summary_errors.png")
    plt.close(fig)


def plot_fig2_topologies(series_store: dict, ads_raw: dict) -> None:
    """Fig 2: 6-panel Q(f) and L(f) overlays across diverse topologies (T01, T04, T05+FEM, T07, T08, T10)."""
    panels = [
        ("T01_sg13_sq_base", "T01: SG13G2 Baseline SQ (TM2/TM1)", "Q1", 32),
        ("T04_sg13_oct_sp", "T04: SG13G2 8-Sided Octagon (45°)", "Q1", 40),
        ("T05_sg13_symsq", "T05: SG13G2 Symmetric Diff SQ (+3D FEM)", "Qd", 35),
        ("T07_sg13_sq_wide", "T07: SG13G2 Wide-Trace SQ (W=18 µm)", "Q1", 26),
        ("T08_sg13_sq_tight", "T08: SG13G2 Tight-Gap SQ (S=2 µm, t/S=1.5)", "Q1", 18),
        ("T10_sg13_mmsq", "T10: SG13G2 2-Layer Stacked MMSQ", "Q1", 22),
    ]
    fig, axes = plt.subplots(2, 3, figsize=(14.5, 8.2))
    for ax, (cid, title, qkey, fmax_plot) in zip(axes.flat, panels):
        st = series_store[cid]
        mw = st["ads_mw"]["dense"]
        re = st["re"]["eddy_off"]["grid"]
        f_mw = mw["freqs_ghz"]
        f_re = re["freqs_ghz"]
        q_mw = np.array([m[qkey] for m in mw["metrics"]])
        q_re = np.array([m[qkey] for m in re["metrics"]])
        lkey = "Ld_nh" if qkey == "Qd" else "L_eff_nh"
        l_mw = np.array([m[lkey] for m in mw["metrics"]])
        l_re = np.array([m[lkey] for m in re["metrics"]])

        mask_mw = f_mw <= fmax_plot
        mask_re = f_re <= fmax_plot

        # Clip extreme pole spikes near fSR for visual clarity
        q_mw_p = np.where((q_mw > -5) & (q_mw < 60), q_mw, np.nan)
        q_re_p = np.where((q_re > -5) & (q_re < 60), q_re, np.nan)

        ln1 = ax.plot(f_mw[mask_mw], q_mw_p[mask_mw], color=PAL["ads_mw"], lw=2.0, label=f"ADS MW ({qkey})")
        ln2 = ax.plot(f_re[mask_re], q_re_p[mask_re], color=PAL["re_off"], lw=1.8, ls="--", label=f"reASITIC ({qkey})")
        lines = ln1 + ln2

        if "ads_rf" in st:
            rf = st["ads_rf"]["dense"]
            f_rf = rf["freqs_ghz"]
            q_rf = np.array([m[qkey] for m in rf["metrics"]])
            q_rf_p = np.where((q_rf > -5) & (q_rf < 60), q_rf, np.nan)
            lines += ax.plot(f_rf[f_rf <= fmax_plot], q_rf_p[f_rf <= fmax_plot], color=PAL["ads_rf"], lw=1.3, ls=":", label=f"ADS RF ({qkey})")

        if cid == "T05_sg13_symsq" and "fem_diff" in ads_raw[cid]:
            fem = ads_raw[cid]["fem_diff"]["diff_metrics"]
            ff = [d["f_ghz"] for d in fem]
            qf = [d["Qd"] for d in fem]
            lines += ax.plot(ff, qf, "o", color=PAL["ads_fem"], ms=5.5, label="ADS 3D FEM ($Q_d$)")

        ax.axhline(0, color="black", lw=0.7)
        ax.set_xlabel("Frequency (GHz)")
        ax.set_ylabel(f"Quality Factor ({qkey})", color=PAL["ads_mw"])
        ax.set_title(title)

        # Twin axis for Inductance below fSR
        ax2 = ax.twinx()
        ax2.spines["right"].set_visible(True)
        ax2.spines["right"].set_color("#555555")
        ax2.spines["top"].set_visible(False)
        ax2.grid(False)
        l_ref0 = float(l_mw[0])
        l_lim = max(l_ref0 * 2.4, 2.0)
        l_mw_p = np.where((l_mw > 0) & (l_mw < l_lim), l_mw, np.nan)
        l_re_p = np.where((l_re > 0) & (l_re < l_lim), l_re, np.nan)
        ln3 = ax2.plot(f_mw[mask_mw], l_mw_p[mask_mw], color="#4a90d9", lw=1.2, alpha=0.75, label="ADS MW ($L$)")
        ln4 = ax2.plot(f_re[mask_re], l_re_p[mask_re], color="#e67e22", lw=1.2, ls="-.", alpha=0.85, label="reASITIC ($L$)")
        lines += ln3 + ln4
        if cid == "T05_sg13_symsq" and "fem_diff" in ads_raw[cid]:
            fem = ads_raw[cid]["fem_diff"]["diff_metrics"]
            lines += ax2.plot([d["f_ghz"] for d in fem], [d["Ld_nh"] for d in fem], "s", color=PAL["ads_fem"], ms=4.2, alpha=0.8, label="ADS FEM ($L_d$)")
        ax2.set_ylabel("Inductance (nH)", color="#444444")
        ax2.set_ylim(0, l_lim)

        labels = [l.get_label() for l in lines]
        ax.legend(lines, labels, loc="upper right", fontsize=6.8, framealpha=0.88)

    fig.suptitle("Topology Accuracy Overlays: Quality Factor $Q(f)$ & Inductance $L(f)$ — reASITIC vs Keysight ADS", fontsize=12.5, fontweight="bold", y=1.01)
    fig.tight_layout()
    fig.savefig(FIG_DIR / "fig2_topology_overlays.png")
    plt.close(fig)


def plot_fig3_substrate_eddy(series_store: dict) -> None:
    """Fig 3: 4-decade substrate resistivity & eddy-current sweep (T01, T02, T16, T03)."""
    items = [
        ("T01_sg13_sq_base", "T01: IHP SG13G2 (50 / 20 Ω·cm)", 28),
        ("T02_gf180_sq_base", "T02: GF180MCU D (10 Ω·cm)", 28),
        ("T16_bicmos_sq_eddy", "T16: BiCMOS (10 + 0.1 Ω·cm p+)", 24),
        ("T03_cmos_sq_eddy", "T03: CMOS.tek (0.001 Ω·cm p++)", 20),
    ]
    fig, axes = plt.subplots(2, 4, figsize=(15.5, 7.6))
    for col, (cid, title, fmax) in enumerate(items):
        st = series_store[cid]
        mw = st["ads_mw"]["dense"]
        rf = st["ads_rf"]["dense"]
        re_off = st["re"]["eddy_off"]["grid"]
        re_m1 = st["re"]["eddy_on_m1"]["grid"]
        re_m2 = st["re"].get("eddy_on_m2", {}).get("grid")

        # Top row: Q1(f)
        ax = axes[0, col]
        for lbl, f, arr, c, ls, lw in [
            ("ADS MW", mw["freqs_ghz"], [m["Q1"] for m in mw["metrics"]], PAL["ads_mw"], "-", 2.1),
            ("ADS RF", rf["freqs_ghz"], [m["Q1"] for m in rf["metrics"]], PAL["ads_rf"], ":", 1.5),
            ("ASITIC EDDY OFF", re_off["freqs_ghz"], [m["Q1"] for m in re_off["metrics"]], PAL["re_off"], "--", 1.8),
            ("ASITIC EDDY ON (m1)", re_m1["freqs_ghz"], [m["Q1"] for m in re_m1["metrics"]], PAL["re_m1"], "-.", 1.6),
        ]:
            y = np.asarray(arr, dtype=float)
            y = np.where((y > -2) & (y < 35), y, np.nan)
            ax.plot(f[f <= fmax], y[f <= fmax], color=c, ls=ls, lw=lw, label=lbl)
        if re_m2 is not None:
            f = re_m2["freqs_ghz"]
            y = np.array([m["Q1"] for m in re_m2["metrics"]])
            y = np.where((y > -2) & (y < 35), y, np.nan)
            ax.plot(f[f <= fmax], y[f <= fmax], color=PAL["re_m2"], ls=(0, (3, 1, 1, 1)), lw=1.4, label="ASITIC EDDY ON (m2)")
        ax.axhline(0, color="black", lw=0.7)
        ax.set_title(title, fontsize=9.8)
        ax.set_ylabel("$Q_1(f)$" if col == 0 else "")
        if col == 3:
            ax.set_ylim(-2.5, 13.5)
        ax.legend(loc="upper right", fontsize=6.6, framealpha=0.90)

        # Bottom row: L_eff(f) AND R_eff(f) — show L_eff(f) on left, R_eff(f) on right
        ax = axes[1, col]
        f_mw = mw["freqs_ghz"]
        l_mw = np.array([m["L_eff_nh"] for m in mw["metrics"]])
        l_off = np.array([m["L_eff_nh"] for m in re_off["metrics"]])
        l_m1 = np.array([m["L_eff_nh"] for m in re_m1["metrics"]])
        f_cut = min(fmax * 0.7, 12.0)
        ln1 = ax.plot(f_mw[f_mw <= f_cut], l_mw[f_mw <= f_cut], color=PAL["ads_mw"], lw=2.0, label="ADS MW ($L_{\\mathrm{eff}}$)")
        ln2 = ax.plot(re_off["freqs_ghz"][re_off["freqs_ghz"] <= f_cut], l_off[re_off["freqs_ghz"] <= f_cut], color=PAL["re_off"], ls="--", lw=1.7, label="ASITIC OFF ($L_{\\mathrm{eff}}$)")
        ln3 = ax.plot(re_m1["freqs_ghz"][re_m1["freqs_ghz"] <= f_cut], l_m1[re_m1["freqs_ghz"] <= f_cut], color=PAL["re_m1"], ls="-.", lw=1.4, label="ASITIC ON m1 ($L_{\\mathrm{eff}}$)")
        ax.set_xlabel("Frequency (GHz)")
        ax.set_ylabel("$L_{\\mathrm{eff}}$ (nH)" if col == 0 else "", color=PAL["ads_mw"])
        ax.set_ylim(0.5, 2.3)

        ax2 = ax.twinx()
        ax2.spines["right"].set_visible(True)
        ax2.spines["top"].set_visible(False)
        ax2.grid(False)
        r_mw = np.array([m["R_eff_ohm"] for m in mw["metrics"]])
        r_off = np.array([m["R_eff_ohm"] for m in re_off["metrics"]])
        r_m1 = np.array([m["R_eff_ohm"] for m in re_m1["metrics"]])
        ln4 = ax2.plot(f_mw[f_mw <= f_cut], r_mw[f_mw <= f_cut], color="#17becf", lw=1.4, label="ADS MW ($R_{\\mathrm{eff}}$)")
        ln5 = ax2.plot(re_off["freqs_ghz"][re_off["freqs_ghz"] <= f_cut], r_off[re_off["freqs_ghz"] <= f_cut], color="#e377c2", ls=":", lw=1.5, label="ASITIC OFF ($R$)")
        ln6 = ax2.plot(re_m1["freqs_ghz"][re_m1["freqs_ghz"] <= f_cut], r_m1[re_m1["freqs_ghz"] <= f_cut], color="#7f7f7f", ls="--", lw=1.2, label="ASITIC ON ($R$)")
        ax2.set_ylabel("$R_{\\mathrm{eff}}$ ($\\Omega$)" if col == 3 else "", color="#555555")
        ax2.set_ylim(0, max(25.0 if col == 3 else 15.0, float(np.nanpercentile(r_mw[f_mw <= f_cut], 95)) * 1.3))
        if col == 0 or col == 3:
            lns = ln1 + ln2 + ln4 + ln5 + ln6
            ax.legend(lns, [l.get_label() for l in lns], loc="upper left" if col == 0 else "lower left", fontsize=6.2, framealpha=0.90)

    fig.suptitle("4-Decade Substrate Resistivity & Eddy-Current Sweep (Identical 160×160 µm 3T SQ: 50 → 10 → 0.1 → 0.001 Ω·cm)", fontsize=12.0, fontweight="bold", y=1.01)
    fig.tight_layout()
    fig.savefig(FIG_DIR / "fig3_substrate_eddy_sweep.png")
    plt.close(fig)


def plot_fig4_transformers(series_store: dict) -> None:
    """Fig 4: 2-winding Coupled Wires (T13), Planar Transformer (T14), and Balun N=5 (T15)."""
    items = [
        ("T13_sg13_coupled", "T13: Parallel Coupled Wires (200 µm, gap=4 µm)", 30),
        ("T14_sg13_trans", "T14: Interleaved 1:1 Planar Transformer (TM2/TM1)", 20),
        ("T15_sg13_balun_n5", "T15: Symmetric Balun N=5 (3T Pri / 2T Sec)", 18),
    ]
    fig, axes = plt.subplots(2, 3, figsize=(14.5, 7.8))
    for col, (cid, title, fmax) in enumerate(items):
        st = series_store[cid]
        mw = st["ads_mw"]["dense"]
        re = st["re"]["eddy_off"]["grid"]
        f_mw = mw["freqs_ghz"]
        f_re = re["freqs_ghz"]
        m_mw = f_mw <= fmax
        m_re = f_re <= fmax

        # Top row: L1, L2, M (nH) + k on twin axis
        ax = axes[0, col]
        l1_mw = np.array([m["L1_nh"] for m in mw["metrics"]])
        l2_mw = np.array([m["L2_nh"] for m in mw["metrics"]])
        M_mw = np.array([m["M_nh"] for m in mw["metrics"]])
        k_mw = np.array([m["k"] for m in mw["metrics"]])
        l1_re = np.array([m["L1_nh"] for m in re["metrics"]])
        l2_re = np.array([m["L2_nh"] for m in re["metrics"]])
        M_re = np.array([m["M_nh"] for m in re["metrics"]])
        k_re = np.array([m["k"] for m in re["metrics"]])

        ln = []
        ln += ax.plot(f_mw[m_mw], l1_mw[m_mw], color=PAL["ads_mw"], lw=2.0, label="ADS $L_1$")
        ln += ax.plot(f_re[m_re], l1_re[m_re], color=PAL["re_off"], ls="--", lw=1.7, label="ASITIC $L_1$")
        if cid == "T15_sg13_balun_n5":
            ln += ax.plot(f_mw[m_mw], l2_mw[m_mw], color="#17becf", lw=1.8, label="ADS $L_2$")
            ln += ax.plot(f_re[m_re], l2_re[m_re], color=PAL["re_m1"], ls="--", lw=1.5, label="ASITIC $L_2$")
        ln += ax.plot(f_mw[m_mw], M_mw[m_mw], color=PAL["ads_rf"], lw=1.7, label="ADS $M$")
        ln += ax.plot(f_re[m_re], M_re[m_re], color="#8c564b", ls=":", lw=1.8, label="ASITIC $M$")
        ax.set_title(title, fontsize=9.8)
        ax.set_ylabel("Inductance $L_1, L_2, M$ (nH)" if col == 0 else "")
        ymax = max(float(l1_mw[0]), float(l2_mw[0])) * 2.2
        ax.set_ylim(0, ymax)

        ax2 = ax.twinx()
        ax2.spines["right"].set_visible(True)
        ax2.spines["top"].set_visible(False)
        ax2.grid(False)
        ln += ax2.plot(f_mw[m_mw], k_mw[m_mw], color="#9467bd", lw=1.5, alpha=0.85, label="ADS $k$")
        ln += ax2.plot(f_re[m_re], k_re[m_re], color="#e377c2", ls="-.", lw=1.5, label="ASITIC $k$")
        ax2.set_ylabel("Coupling $k$" if col == 2 else "", color="#9467bd")
        ax2.set_ylim(0.4, 1.0)
        ax.legend(ln, [l.get_label() for l in ln], loc="upper left", fontsize=6.6, ncol=2, framealpha=0.88)

        # Bottom row: Q1, Q2 (+ ADS floating diff k comparison)
        ax = axes[1, col]
        q1_mw = np.array([m["Q1"] for m in mw["metrics"]])
        q2_mw = np.array([m["Q2"] for m in mw["metrics"]])
        q1_re = np.array([m["Q1"] for m in re["metrics"]])
        q2_re = np.array([m["Q2"] for m in re["metrics"]])
        qcap = 80 if col == 0 else 30
        ax.plot(f_mw[m_mw], np.where((q1_mw > -2) & (q1_mw < qcap), q1_mw, np.nan)[m_mw], color=PAL["ads_mw"], lw=2.0, label="ADS MW $Q_1$ (2P gnd)")
        ax.plot(f_re[m_re], np.where((q1_re > -2) & (q1_re < qcap), q1_re, np.nan)[m_re], color=PAL["re_off"], ls="--", lw=1.8, label="ASITIC $Q_1$")
        if cid == "T15_sg13_balun_n5":
            ax.plot(f_mw[m_mw], np.where((q2_mw > -2) & (q2_mw < qcap), q2_mw, np.nan)[m_mw], color="#17becf", lw=1.7, label="ADS MW $Q_2$ (2P gnd)")
            ax.plot(f_re[m_re], np.where((q2_re > -2) & (q2_re < qcap), q2_re, np.nan)[m_re], color=PAL["re_m1"], ls="--", lw=1.5, label="ASITIC $Q_2$")
        # Also plot ADS 4P floating differential Q1 for physical comparison!
        if mw["diff_metrics"]:
            q1_fd = np.array([m["Q1"] for m in mw["diff_metrics"]])
            ax.plot(f_mw[m_mw], np.where((q1_fd > -2) & (q1_fd < qcap), q1_fd, np.nan)[m_mw], color=PAL["ads_fem"], ls=":", lw=1.5, label="ADS 4P Floating $Q_{1,d}$")
        ax.axhline(0, color="black", lw=0.7)
        ax.set_xlabel("Frequency (GHz)")
        ax.set_ylabel("Winding Quality Factor $Q$" if col == 0 else "")
        ax.legend(loc="upper right", fontsize=6.8, framealpha=0.88)

    fig.suptitle("Multi-Winding Coupled Wires, Planar Transformer & Balun (4P ADS → Grounded 2P CALCTRANS Reduction)", fontsize=12.0, fontweight="bold", y=1.01)
    fig.tight_layout()
    fig.savefig(FIG_DIR / "fig4_transformers_balun.png")
    plt.close(fig)


def plot_fig5_qs_breakdown(series_store: dict, comp: dict) -> None:
    """Fig 5: 3-way ADS MW vs ADS RF vs ASITIC decomposition on T11 (mmWave Ring) & T18 (300 um Large Coil) + error vs l/lambda_eff."""
    fig, axes = plt.subplots(2, 2, figsize=(13.5, 8.2))

    # Approximate total trace lengths (m) and effective dielectric constant in SG13G2 BEOL/Si
    # T11: 16-sided ring RAD=60 (center R~55 um), perimeter ~ 2*pi*55 = 345 um -> 0.345 mm
    # T18: 2-turn 300x300 SQ (W=12, S=6), total length ~ 2.09 mm
    eps_eff = 3.2  # effective modal eps_r for TM2 over SiO2 (4.1) / Air (1.0) + Si

    # Panel A: T11 mmWave Ring (1-60 GHz) Q1(f) and R_eff(f)
    ax = axes[0, 0]
    st11 = series_store["T11_sg13_ring_mmw"]
    for lbl, ser, c, ls, lw in [
        ("ADS MW (Full-Wave)", st11["ads_mw"]["dense"], PAL["ads_mw"], "-", 2.0),
        ("ADS RF (Quasi-Static)", st11["ads_rf"]["dense"], PAL["ads_rf"], ":", 1.8),
        ("reASITIC (PEEC)", st11["re"]["eddy_off"]["grid"], PAL["re_off"], "--", 1.8),
    ]:
        f = ser["freqs_ghz"]
        q1 = np.array([m["Q1"] for m in ser["metrics"]])
        ax.plot(f, q1, color=c, ls=ls, lw=lw, label=lbl)
    ax.set_title("(a) T11: 1-Turn mmWave Ring (1–60 GHz) — $Q_1(f)$")
    ax.set_xlabel("Frequency (GHz)")
    ax.set_ylabel("$Q_1$")
    ax.legend(loc="upper left")

    # Panel B: T18 Large 300 um Coil (0.5-40 GHz) — |S21| dB & Q1(f)
    ax = axes[0, 1]
    st18 = series_store["T18_sg13_large_40g"]
    for lbl, ser, c, ls, lw in [
        ("ADS MW (Full-Wave)", st18["ads_mw"]["dense"], PAL["ads_mw"], "-", 2.0),
        ("ADS RF (Quasi-Static)", st18["ads_rf"]["dense"], PAL["ads_rf"], ":", 1.8),
        ("reASITIC (PEEC)", st18["re"]["eddy_off"]["grid"], PAL["re_off"], "--", 1.8),
    ]:
        f = ser["freqs_ghz"]
        s21_db = 20.0 * np.log10(np.maximum(np.abs(ser["S2"][:, 1, 0]), 1e-6))
        ax.plot(f, s21_db, color=c, ls=ls, lw=lw, label=lbl)
    ax.set_title("(b) T18: Large 300 µm Coil (0.5–40 GHz) — $|S_{21}|$ (dB)")
    ax.set_xlabel("Frequency (GHz)")
    ax.set_ylabel("$|S_{21}|$ (dB)")
    ax.legend(loc="lower left")

    # Panel C: Error vs electrical length l / lambda_eff for T11 & T18 (Full-Wave E_S vs QS E_S)
    ax = axes[1, 0]
    for cid, length_m, lbl_prefix, col_fw, col_qs in [
        ("T18_sg13_large_40g", 2.09e-3, "T18 (300µm, $\\ell=2.09$mm)", PAL["ads_mw"], PAL["re_off"]),
        ("T11_sg13_ring_mmw", 0.345e-3, "T11 (Ring, $\\ell=0.35$mm)", PAL["ads_rf"], PAL["re_m1"]),
    ]:
        f = series_store[cid]["re"]["eddy_off"]["grid"]["freqs_ghz"]
        lam_eff = C0 / (f * 1e9 * math.sqrt(eps_eff))
        el_len = length_m / lam_eff
        es_re_mw = np.array(comp[cid]["re_off_vs_mw"]["E_S_curve_pct"])
        es_rf_mw = np.array(comp[cid]["rf_vs_mw"]["E_S_curve_pct"])
        ax.plot(el_len, es_rf_mw, color=col_fw, lw=2.0, label=f"{lbl_prefix}: ADS RF vs MW (retardation)")
        ax.plot(el_len, es_re_mw, color=col_qs, ls="--", lw=1.7, label=f"{lbl_prefix}: reASITIC vs MW (total)")
    ax.axvline(0.1, color="black", ls=":", lw=1.2, label="$\\ell = \\lambda_{\\mathrm{eff}}/10$ quasi-static limit")
    ax.set_title("(c) S-Matrix Error $E_S$ vs Electrical Length $\\ell / \\lambda_{\\mathrm{eff}}$")
    ax.set_xlabel("Electrical Length $\\ell / \\lambda_{\\mathrm{eff}}$ ($\\varepsilon_{\\mathrm{eff}} \\approx 3.2$)")
    ax.set_ylabel("Frobenius S-Matrix Error $E_S$ (%)")
    ax.set_xlim(0, 0.55)
    ax.set_ylim(0, 100)
    ax.legend(loc="upper left", fontsize=7.0)

    # Panel D: 3-Way Decomposition Bar Chart across all 8 ADS-RF cases (Full-Wave vs QS-Model error)
    ax = axes[1, 1]
    rf_ids = ["T01_sg13_sq_base", "T02_gf180_sq_base", "T03_cmos_sq_eddy", "T07_sg13_sq_wide",
              "T08_sg13_sq_tight", "T11_sg13_ring_mmw", "T16_bicmos_sq_eddy", "T18_sg13_large_40g"]
    labels = [cid.split("_")[0] for cid in rf_ids]
    x = np.arange(len(rf_ids))
    fw_err = [comp[cid]["rf_vs_mw"]["E_S_below_fSR_mean_pct"] for cid in rf_ids]
    qs_err = [comp[cid]["re_off_vs_rf"]["E_S_below_fSR_mean_pct"] for cid in rf_ids]
    tot_err = [comp[cid]["re_off_vs_mw"]["E_S_below_fSR_mean_pct"] for cid in rf_ids]
    w = 0.27
    ax.bar(x - w, fw_err, width=w, color=PAL["ads_rf"], label="Full-Wave Gap (ADS RF vs MW)", edgecolor="black", lw=0.4)
    ax.bar(x, qs_err, width=w, color=PAL["re_m1"], label="QS Model Gap (ASITIC vs ADS RF)", edgecolor="black", lw=0.4)
    ax.bar(x + w, tot_err, width=w, color=PAL["re_off"], label="Total Gap (ASITIC vs ADS MW)", edgecolor="black", lw=0.4)
    ax.set_xticks(x)
    ax.set_xticklabels(labels)
    ax.set_ylabel("Mean $E_S$ ($f \\leq f_{SR}$) (%)")
    ax.set_ylim(0, 34)
    ax.set_title("(d) 3-Way Error Decomposition: Full-Wave vs Quasi-Static Modeling")
    ax.legend(loc="upper right", fontsize=7.2)

    fig.suptitle("Quasi-Static Breakdown & 3-Way Solver Decomposition (ADS MW Full-Wave vs ADS RF Quasi-Static vs reASITIC)", fontsize=12.0, fontweight="bold", y=1.01)
    fig.tight_layout()
    fig.savefig(FIG_DIR / "fig5_quasistatic_breakdown.png")
    plt.close(fig)


def plot_fig6_sparam_and_speed(series_store: dict, comp: dict, cases: list[dict], ads_sum: dict, re_sum: dict) -> None:
    """Fig 6: Broadband |S21|/|S11| overlays + Speed vs Accuracy Pareto plot."""
    fig, axes = plt.subplots(1, 3, figsize=(15.0, 4.8))

    # Panel A: |S11| and |S21| on T01 (good match) & T08 (tight gap fSR shift)
    for ax, cid, title in [
        (axes[0], "T01_sg13_sq_base", "(a) T01 Baseline SQ: $|S_{11}|, |S_{21}|$ (0.5–40 GHz)"),
        (axes[1], "T08_sg13_sq_tight", "(b) T08 Tight-Gap SQ ($t/S=1.5$): $|S_{11}|, |S_{21}|$"),
    ]:
        mw = series_store[cid]["ads_mw"]["dense"]
        re = series_store[cid]["re"]["eddy_off"]["grid"]
        f_mw, f_re = mw["freqs_ghz"], re["freqs_ghz"]
        ax.plot(f_mw, 20*np.log10(np.maximum(np.abs(mw["S2"][:, 0, 0]), 1e-6)), color=PAL["ads_mw"], lw=2.0, label="ADS MW $|S_{11}|$")
        ax.plot(f_re, 20*np.log10(np.maximum(np.abs(re["S2"][:, 0, 0]), 1e-6)), color=PAL["re_off"], ls="--", lw=1.7, label="reASITIC $|S_{11}|$")
        ax.plot(f_mw, 20*np.log10(np.maximum(np.abs(mw["S2"][:, 1, 0]), 1e-6)), color="#17becf", lw=2.0, label="ADS MW $|S_{21}|$")
        ax.plot(f_re, 20*np.log10(np.maximum(np.abs(re["S2"][:, 1, 0]), 1e-6)), color=PAL["re_m1"], ls="-.", lw=1.7, label="reASITIC $|S_{21}|$")
        ax.set_xlabel("Frequency (GHz)")
        ax.set_ylabel("Magnitude (dB)")
        ax.set_ylim(-35, 2)
        ax.set_title(title)
        ax.legend(loc="lower left", fontsize=7.5)

    # Panel C: Runtime vs Accuracy scatter (single-frequency solve time vs quasi-static L/Q accuracy)
    ax = axes[2]
    re_map = {c["id"]: c for c in re_sum["cases"]}
    t_re_single = []
    t_ads_mw = []
    err_es = []
    labels = []
    for c in cases:
        cid = c["id"]
        # reASITIC time for 1 frequency point (typical synthesis evaluation) vs full 10-pt sweep
        ms_f = re_map[cid]["runs"]["eddy_off"]["ms_per_freq"]
        t_re_single.append(ms_f / 1000.0)  # seconds per freq point
        t_ads_mw.append(ads_sum["mw"][cid]["timing_sec"]["t_solve"])
        err_es.append(comp[cid]["re_off_vs_mw"]["E_S_below_fSR_mean_pct"])
        labels.append(c["short_id"])

    # Plot speedup ratio (ADS MW sweep / reASITIC 1-freq & 10-freq synthesis eval) vs mean E_S
    sc = ax.scatter(t_re_single, err_es, c=t_ads_mw, cmap="viridis", s=65, edgecolor="black", lw=0.6, zorder=3)
    offsets = {
        "T01": (5, -8), "T18": (5, 3), "T10": (5, 4), "T16": (5, -7),
        "T13": (-24, 5), "T11": (-22, -6), "T14": (-24, -4), "T06": (5, -3),
    }
    for x0, y0, lbl in zip(t_re_single, err_es, labels):
        dx, dy = offsets.get(lbl, (5, 3))
        ax.annotate(lbl, (x0, y0), textcoords="offset points", xytext=(dx, dy), fontsize=7.2)
    cbar = fig.colorbar(sc, ax=ax, pad=0.02)
    cbar.set_label("ADS MW AFS Solve Time (s)")
    ax.set_xscale("log")
    ax.set_xlim(min(t_re_single) * 0.78, max(t_re_single) * 1.35)
    ax.set_ylim(-1.5, 53)
    ax.set_xlabel("reASITIC Runtime per Frequency Point (s, log scale)")
    ax.set_ylabel("Mean $E_S$ ($f \\leq f_{SR}$) vs ADS MW (%)")
    ax.set_title("(c) reASITIC Per-Frequency Speed vs Accuracy")

    fig.suptitle("Broadband S-Parameter Correlation & Solver Speed-vs-Accuracy Profile", fontsize=12.0, fontweight="bold", y=1.02)
    fig.tight_layout()
    fig.savefig(FIG_DIR / "fig6_sparam_and_speed.png")
    plt.close(fig)


def main() -> None:
    setup_mpl()
    FIG_DIR.mkdir(parents=True, exist_ok=True)
    spec = json.loads(CASES_PATH.read_text())
    cases = spec["cases"]
    ads_sum = json.loads((ADS_DIR / "summary.json").read_text())
    re_sum = json.loads((RE_DIR / "summary.json").read_text())

    series_store: dict[str, dict] = {}
    ads_raw_store: dict[str, dict] = {}
    comparison: dict[str, dict] = {}

    for c in cases:
        cid = c["id"]
        atype = c["analysis_type"]
        re_data = json.loads((RE_DIR / f"{cid}.json").read_text())
        ads_data = json.loads((ADS_DIR / f"{cid}.json").read_text())
        ads_raw_store[cid] = ads_data

        # Build reASITIC series for every run variant
        re_ser = {rl: build_series_from_reasitic(rd, atype) for rl, rd in re_data["runs"].items()}
        target_freqs = re_ser["eddy_off"]["grid"]["freqs_ghz"]

        ads_mw_ser = build_series_from_ads(ads_data["mw"], atype, target_freqs)
        st = {"re": re_ser, "ads_mw": ads_mw_ser}
        comp_entry = {
            "id": cid,
            "short_id": c["short_id"],
            "tech": c["tech"],
            "family": c["family"],
            "analysis_type": atype,
            "ports": c["ports"],
            "re_off_vs_mw": compare_two_series(re_ser["eddy_off"], ads_mw_ser, atype),
            "ads_mw_timing_s": ads_data["mw"]["timing_sec"]["t_solve"],
            "ads_mw_sub_reused": ads_data["mw"]["solver_meta"]["substrate_reused"],
            "ads_mw_vas": ads_data["mw"]["solver_meta"]["vas_enabled"],
            "ads_mw_max_sv": ads_data["mw"]["diagnostics"]["max_singular_value"],
            "re_off_ms_per_freq": re_data["runs"]["eddy_off"]["summary"]["ms_per_freq"],
            "re_off_wall_s": re_data["runs"]["eddy_off"]["summary"]["wall_sec"],
            "re_off_filaments": re_data["runs"]["eddy_off"]["summary"]["filaments"],
        }

        # Additional reASITIC variants (EDDY ON m1/m2, mesh sensitivity) vs ADS MW
        for rl, rser in re_ser.items():
            if rl == "eddy_off":
                continue
            # If mesh variant has a strided frequency grid, interpolate ADS MW onto its exact frequencies
            f_var = rser["grid"]["freqs_ghz"]
            ads_mw_var = build_series_from_ads(ads_data["mw"], atype, f_var)
            comp_entry[f"re_{rl}_vs_mw"] = compare_two_series(rser, ads_mw_var, atype)

        # ADS RF quasi-static 3-way decomposition
        if "rf" in ads_data:
            ads_rf_ser = build_series_from_ads(ads_data["rf"], atype, target_freqs)
            st["ads_rf"] = ads_rf_ser
            comp_entry["rf_vs_mw"] = compare_two_series(ads_rf_ser, ads_mw_ser, atype)
            comp_entry["re_off_vs_rf"] = compare_two_series(re_ser["eddy_off"], ads_rf_ser, atype)
            comp_entry["ads_rf_timing_s"] = ads_data["rf"]["timing_sec"]["t_solve"]

        # ADS 3D FEM differential cross-check (T05)
        if "fem_diff" in ads_data:
            fem_pts = ads_data["fem_diff"]["diff_metrics"]
            f_fem = np.array([d["f_ghz"] for d in fem_pts])
            mw_f = build_series_from_ads(ads_data["mw"], atype, f_fem)["grid"]["metrics"]
            re_f_grid = re_ser["eddy_off"]["grid"]["freqs_ghz"]
            re_m = re_ser["eddy_off"]["grid"]["metrics"]
            fem_rows = []
            for idx, d in enumerate(fem_pts):
                ri = int(np.argmin(np.abs(re_f_grid - d["f_ghz"])))
                fem_rows.append({
                    "f_ghz": d["f_ghz"],
                    "fem_Ld_nh": d["Ld_nh"],
                    "mw_Ld_nh": mw_f[idx]["Ld_nh"],
                    "re_Ld_nh": re_m[ri]["Ld_nh"],
                    "fem_Rd_ohm": d["Rd_ohm"],
                    "mw_Rd_ohm": mw_f[idx]["Rd_ohm"],
                    "re_Rd_ohm": re_m[ri]["Rd_ohm"],
                    "fem_Qd": d["Qd"],
                    "mw_Qd": mw_f[idx]["Qd"],
                    "re_Qd": re_m[ri]["Qd"],
                })
            comp_entry["fem_diff_crosscheck"] = fem_rows

        # ADS 4P floating differential comparison for transformers (T13-T15)
        if atype == "trans" and ads_mw_ser["grid"]["diff_metrics"]:
            f_g = target_freqs
            idx5 = int(np.argmin(np.abs(f_g - 5.0)))
            fd = ads_mw_ser["grid"]["diff_metrics"][idx5]
            g2 = ads_mw_ser["grid"]["metrics"][idx5]
            comp_entry["ads_4p_floating_vs_gnd_5ghz"] = {
                "f_ghz": float(f_g[idx5]),
                "gnd_L1_nh": g2["L1_nh"], "float_L1_nh": fd["L1_nh"],
                "gnd_L2_nh": g2["L2_nh"], "float_L2_nh": fd["L2_nh"],
                "gnd_M_nh": g2["M_nh"],   "float_M_nh": fd["M_nh"],
                "gnd_k": g2["k"],         "float_k": fd["k"],
                "gnd_Q1": g2["Q1"],       "float_Q1": fd["Q1"],
                "gnd_Q2": g2["Q2"],       "float_Q2": fd["Q2"],
            }

        series_store[cid] = st
        comparison[cid] = comp_entry

    # Compute aggregate headline statistics (excluding extreme 1 mOhm-cm T03 for RF-substrate subset too)
    def agg_stats(case_subset: list[dict]) -> dict:
        l_abs = []
        r_abs = []
        q1_abs = []
        qd_abs = []
        fsr_signed = []
        es_sub = []
        for c in case_subset:
            m = comparison[c["id"]]["re_off_vs_mw"]
            lv = m["L_eff_qs"]["bias_pct"] if c["analysis_type"] == "pi2" else m["L1_qs"]["bias_pct"]
            rv = m["R_eff_qs"]["bias_pct"] if c["analysis_type"] == "pi2" else m["R1_qs"]["bias_pct"]
            if lv is not None: l_abs.append(abs(lv))
            if rv is not None: r_abs.append(abs(rv))
            if m.get("Q1_max_err_pct") is not None: q1_abs.append(abs(m["Q1_max_err_pct"]))
            if c["analysis_type"] == "pi2" and m.get("Qd_max_err_pct") is not None: qd_abs.append(abs(m["Qd_max_err_pct"]))
            if m.get("fSR1_err_pct") is not None: fsr_signed.append(m["fSR1_err_pct"])
            if m.get("E_S_below_fSR_mean_pct") is not None: es_sub.append(m["E_S_below_fSR_mean_pct"])
        return {
            "n": len(case_subset),
            "median_abs_L_qs_pct": float(np.median(l_abs)),
            "median_abs_R_qs_pct": float(np.median(r_abs)),
            "median_abs_Q1max_pct": float(np.median(q1_abs)),
            "median_abs_Qdmax_pct": float(np.median(qd_abs)) if qd_abs else None,
            "median_signed_fSR1_pct": float(np.median(fsr_signed)) if fsr_signed else None,
            "median_E_S_below_fSR_pct": float(np.median(es_sub)),
        }

    rf_sub_cases = [c for c in cases if c["tech"] in ("ihp_sg13g2", "gf180mcuD") and c["short_id"] != "T06"]
    clean_16_cases = [c for c in cases if c["short_id"] not in ("T03", "T06")]
    payload = {
        "headline_all_18": agg_stats(cases),
        "headline_clean_16": agg_stats(clean_16_cases),
        "headline_clean_rf_foundry_14": agg_stats(rf_sub_cases),
        "cases": comparison,
    }
    OUT_JSON.write_text(json.dumps(payload, indent=2) + "\n")

    # Generate all 6 publication figures
    plot_fig1_summary(comparison, cases)
    plot_fig2_topologies(series_store, ads_raw_store)
    plot_fig3_substrate_eddy(series_store)
    plot_fig4_transformers(series_store)
    plot_fig5_qs_breakdown(series_store, comparison)
    plot_fig6_sparam_and_speed(series_store, comparison, cases, ads_sum, re_sum)

    # Print comprehensive tables for inspection
    print("=== HEADLINE STATS ===")
    print("All 18 cases:", json.dumps(payload["headline_all_18"], indent=2))
    print("16 Clean non-shorted standard-rho cases (excl T03, T06):", json.dumps(payload["headline_clean_16"], indent=2))
    print("14 Clean RF/Foundry cases (SG13G2 + GF180, excl T06):", json.dumps(payload["headline_clean_rf_foundry_14"], indent=2))

    print("\n=== MASTER 18-STRUCTURE TABLE (reASITIC EDDY OFF vs ADS MW) ===")
    print(f"{'ID':4s} {'Tech':10s} {'L_qs%':>7s} {'R_qs%':>7s} {'Cs1%':>7s} {'Q1m_re':>6s} {'Q1m_mw':>6s} {'Q1m%':>7s} {'Qdm%':>7s} {'fSR_re':>6s} {'fSR_mw':>6s} {'fSR%':>7s} {'ES<fSR':>7s} {'ESfull':>7s}")
    for c in cases:
        m = comparison[c["id"]]["re_off_vs_mw"]
        if c["analysis_type"] == "pi2":
            lqs = m["L_eff_qs"]["bias_pct"]
            rqs = m["R_eff_qs"]["bias_pct"]
            cs1 = m["C_s1_qs"]["bias_pct"]
            q1r, q1a, q1e = m["Q1_max_test"], m["Q1_max_ref"], m["Q1_max_err_pct"]
            qde = m["Qd_max_err_pct"]
        else:
            lqs = m["L1_qs"]["bias_pct"]
            rqs = m["R1_qs"]["bias_pct"]
            cs1 = m["k_qs"]["bias_pct"]
            q1r, q1a, q1e = m["Q1_max_test"], m["Q1_max_ref"], m["Q1_max_err_pct"]
            qde = m["Q2_max_err_pct"]
        def fmt(v, w=7, p=1): return f"{v:{w}.{p}f}" if v is not None else f"{'—':>{w}s}"
        print(
            f"{c['short_id']:4s} {c['tech']:10s} {fmt(lqs)} {fmt(rqs)} {fmt(cs1)} "
            f"{fmt(q1r,6)} {fmt(q1a,6)} {fmt(q1e)} {fmt(qde)} "
            f"{fmt(m.get('fSR1_test_ghz'),6,2)} {fmt(m.get('fSR1_ref_ghz'),6,2)} {fmt(m.get('fSR1_err_pct'))} "
            f"{fmt(m['E_S_below_fSR_mean_pct'])} {fmt(m['E_S_full_mean_pct'])}"
        )

    print("\n=== 4-DECADE SUBSTRATE EDDY TABLE (OFF vs ON m1 vs ON m2 vs ADS MW) ===")
    for cid in ("T01_sg13_sq_base", "T02_gf180_sq_base", "T16_bicmos_sq_eddy", "T17_bicmos_symsq_eddy", "T03_cmos_sq_eddy"):
        ce = comparison[cid]
        for key in ("re_off_vs_mw", "re_eddy_on_m1_vs_mw", "re_eddy_on_m2_vs_mw"):
            if key not in ce:
                continue
            m = ce[key]
            s5 = m["spot_5ghz"]
            print(
                f"{cid:22s} {key:20s} | 5G: L_re={s5['L_eff_test_nh']:.3f} L_mw={s5['L_eff_ref_nh']:.3f} ({s5['L_eff_err_pct']:+5.1f}%) "
                f"R_re={s5['R_eff_test_ohm']:5.2f} R_mw={s5['R_eff_ref_ohm']:5.2f} ({s5['R_eff_err_pct']:+6.1f}%) "
                f"Q1_re={s5['Q1_test']:5.2f} Q1_mw={s5['Q1_ref']:5.2f} ({s5['Q1_err_pct']:+6.1f}%) | "
                f"Q1max_err={m['Q1_max_err_pct']:+6.1f}% ES<fSR={m['E_S_below_fSR_mean_pct']:5.2f}%"
            )

    print("\n=== TRANSFORMER / COUPLED LINES (5 GHz, 2P Grounded CALCTRANS vs ADS 4P->2P & ADS 4P Floating) ===")
    for cid in ("T13_sg13_coupled", "T14_sg13_trans", "T15_sg13_balun_n5"):
        m = comparison[cid]["re_off_vs_mw"]["spot_5ghz"]
        fl = comparison[cid].get("ads_4p_floating_vs_gnd_5ghz", {})
        print(
            f"{cid:18s} L1={m['L1_test_nh']:.3f}/{m['L1_ref_nh']:.3f}({m['L1_err_pct']:+.1f}%) "
            f"L2={m['L2_test_nh']:.3f}/{m['L2_ref_nh']:.3f}({m['L2_err_pct']:+.1f}%) "
            f"M={m['M_test_nh']:.3f}/{m['M_ref_nh']:.3f}({m['M_err_pct']:+.1f}%) "
            f"k={m['k_test']:.3f}/{m['k_ref']:.3f}({m['k_err_pct']:+.1f}%) "
            f"Q1={m['Q1_test']:.1f}/{m['Q1_ref']:.1f}({m['Q1_err_pct']:+.1f}%) | ADS_float k={fl.get('float_k',0):.3f}"
        )

    print("\n=== 3-WAY DECOMPOSITION (8 RF CASES: ADS RF vs MW | ASITIC vs ADS RF | ASITIC vs ADS MW) ===")
    for cid in ("T01_sg13_sq_base", "T02_gf180_sq_base", "T03_cmos_sq_eddy", "T07_sg13_sq_wide",
                "T08_sg13_sq_tight", "T11_sg13_ring_mmw", "T16_bicmos_sq_eddy", "T18_sg13_large_40g"):
        ce = comparison[cid]
        print(
            f"{cid:20s} ES(<fSR): RF-MW={ce['rf_vs_mw']['E_S_below_fSR_mean_pct']:5.2f}%  "
            f"RE-RF={ce['re_off_vs_rf']['E_S_below_fSR_mean_pct']:5.2f}%  "
            f"RE-MW={ce['re_off_vs_mw']['E_S_below_fSR_mean_pct']:5.2f}% | "
            f"ES(full): RF-MW={ce['rf_vs_mw']['E_S_full_mean_pct']:5.2f}%  "
            f"RE-RF={ce['re_off_vs_rf']['E_S_full_mean_pct']:5.2f}%  "
            f"RE-MW={ce['re_off_vs_mw']['E_S_full_mean_pct']:5.2f}%"
        )

    print("\n=== T01 MESH CONVERGENCE vs ADS MW ===")
    for key in ("re_coarse_w2p5_t1_vs_mw", "re_off_vs_mw", "re_ultra_w1p5_t0p5_vs_mw"):
        m = comparison["T01_sg13_sq_base"][key]
        s5 = m["spot_5ghz"]
        print(
            f"{key:26s} L_qs={m['L_eff_qs']['bias_pct']:+.2f}% R_qs={m['R_eff_qs']['bias_pct']:+.2f}% "
            f"5G Q1={s5['Q1_test']:.2f}/{s5['Q1_ref']:.2f}({s5['Q1_err_pct']:+.1f}%) "
            f"Q1max={m['Q1_max_err_pct']:+.1f}% fSR1={m['fSR1_err_pct']:+.1f}% ES<fSR={m['E_S_below_fSR_mean_pct']:.2f}%"
        )

    print("\n=== T05 3D FEM DIFFERENTIAL CROSS-CHECK ===")
    for row in comparison["T05_sg13_symsq"]["fem_diff_crosscheck"]:
        print(
            f"f={row['f_ghz']:4.1f}GHz | Ld: FEM={row['fem_Ld_nh']:.3f} MW={row['mw_Ld_nh']:.3f} RE={row['re_Ld_nh']:.3f} nH | "
            f"Rd: FEM={row['fem_Rd_ohm']:5.2f} MW={row['mw_Rd_ohm']:5.2f} RE={row['re_Rd_ohm']:5.2f} O | "
            f"Qd: FEM={row['fem_Qd']:5.2f} MW={row['mw_Qd']:5.2f} RE={row['re_Qd']:5.2f}"
        )

    print(f"\nSaved metrics -> {OUT_JSON} and 6 figures -> {FIG_DIR}/")


if __name__ == "__main__":
    main()
