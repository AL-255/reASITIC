# Accuracy Evaluation of the ASITIC Method (`reASITIC`) vs. Keysight ADS Momentum & 3D FEM

**Scope**: Rigorous, apples-to-apples electromagnetic accuracy benchmark comparing the quasi-static PEEC/FFT ASITIC formulation (`reASITIC`, bit-verified against live original `asitic.linux.2.2`) against licensed **Keysight ADS 2024 Update 2.1** (**18 Momentum MW full-wave**, **8 Momentum RF true quasi-static**, and **1 ADS 3D FEM differential** simulations = **27 live ADS EM runs** vs. **25 `reASITIC` sweeps** across **18 diverse RFIC passive structures** and **4 IC process stacks**).

---

## 1. Executive Summary & Headline Findings

| Benchmark Cohort | $N$ | Median $\|L_{\text{qs}}\|$ Err | Median $\|R_{\text{qs}}\|$ Err | Median $\|Q_{1,\max}\|$ Err | Median $\|Q_{d,\max}\|$ Err | Median Signed $f_{SR,1}$ Bias | Median Mean $E_S$ ($f \le f_{SR}$) |
|---|---:|---:|---:|---:|---:|---:|---:|
| **All 18 stress-test structures** (`T01`–`T18`) | 18 | **1.34%** | **5.48%** | **15.9%** | **24.3%** | **+16.4%** | **6.87%** |
| **16 clean standard-$\rho$ structures** (excl. `T03` 1 mΩ·cm & `T06` layout short) | 16 | **1.16%** | **5.01%** | **14.4%** | **16.8%** | **+17.2%** | **5.58%** |
| **14 clean foundry RFIC structures** (`ihp_sg13g2` + `gf180mcuD`, excl. `T06`) | 14 | **1.34%** | **5.01%** | **15.9%** | **24.3%** | **+17.2%** | **4.79%** |

### Five Landmark Technical Findings

1. **Planar Quasi-Static Inductance Is Exceptionally Accurate (~1%)**: Across all clean planar spirals on RF/CMOS substrates (`50–0.1 Ω·cm`: `T01, T02, T04, T05, T07–T09, T11, T14–T18`), ASITIC (`EDDY OFF`) reproduces Keysight ADS Momentum MW low-frequency inductance to **`-2.7%` to `+1.2%`** (typically within **±1%** on standard Manhattan spirals `T01: -0.3%`, `T02: +0.6%`, `T08: +0.2%`, `T09: +0.3%`, `T18: +0.1%`). Live spot-checks against original `asitic.linux.2.2` (`T01, T05, T14` at 5 GHz) confirm `reASITIC` reproduces every printed digit of original ASITIC (`0.22%–0.36%` print-rounding floor).
2. **Systematic `+10%` to `+26%` Self-Resonant Frequency ($f_{SR}$) Overprediction**: Because ASITIC treats same-layer metal segments as **zero-thickness 2D sheets** (`vendor/asitic/src/potential.cpp:81`), it completely omits vertical sidewall-to-sidewall capacitance between adjacent turns. On thick top metals (`3 µm` `TM2` in IHP SG13G2 and `1.19 µm` `TM` in GF180MCU D), this produces a **`-6%` to `-18%` shunt capacitance deficit** and a **systematic `+10.1%` to `+26.1%` overprediction of $f_{SR,1}$** (median **`+17.2%`**).
3. **3-Way Solver Decomposition (`ADS MW` vs. `ADS RF` vs. `ASITIC`) Exposes True Error Sources**:
   - On `50–0.1 Ω·cm` substrates below $f_{SR}$, **full-wave retardation (`ADS RF` vs. `ADS MW`) is only `0.23%–1.44%`** in Frobenius S-matrix error $E_S$; **>80% of ASITIC's error below $f_{SR}$ is quasi-static geometry/capacitance/skin-effect modeling** (`reASITIC` vs. `ADS RF`: `1.8%–13.5%`), NOT missing wave retardation!
   - Full-wave retardation and radiation loss emerge cleanly above $\ell/\lambda_{\text{eff}} \approx 0.1$ (`T18` 300 µm coil: `ADS RF` vs. `ADS MW` climbs from `0.81%` below $f_{SR}$ to `39%` at 40 GHz / $\ell = 0.5\lambda_{\text{eff}}$; `T11` 1–60 GHz mmWave ring: `ADS RF` vs. `ADS MW` diverges steeply above 40 GHz due to radiation & high-$f$ loss).
   - On ultra-heavily-doped `1 mΩ·cm` p++ silicon (`T03`, $\sigma = 10^5\text{ S/m}$), **BOTH `reASITIC EDDY OFF` AND `ADS Momentum RF` miss substrate magnetic eddy-current screening**, agreeing with each other to **`2.96%`** while both miss `ADS Momentum MW` by **`~29%`** (`L_eff +40%`, `R_eff -59%`, `Q1max +295%` at 5 GHz)!
4. **ASITIC's `EDDY ON` Hurts Accuracy on Standard RF/CMOS/BiCMOS Substrates (`50, 10, 0.1 Ω·cm`)**:
   - Original ASITIC contains a severe **1-layer eddy kernel bug** (`vendor/asitic/src/green.cpp:83`, `technology.cpp:24`): when a `.tek` defines a single `eddy = 0` layer (`GF180`, `CMOS`), `green_reflection_kernel` drops the reflection factor and evaluates $\int e^{-kh}\,dk = 1/h$, yielding unphysical negative $L = -261\text{ nH}, R = -2188\;\Omega$.
   - Even with the 2-layer `oscillating` kernel (`eddy = 0, 1` or duplicated `[0, 0]`), `EDDY ON` Mode 1 **severely overpredicts resistive loss** on `50 Ω·cm` (`T01` 5 GHz: `R +68%`, `Q1 -36%`), `10 Ω·cm` (`T02`: `R +41%`, `Q1 -20%`), and `0.1 Ω·cm` p+ (`T16`: `R +109%`, `Q1 -25%`), while Mode 2 (`fold_eddy_segments`) explodes by `+348%` to `+707%` (`Q1 -74%`). Only at `1 mΩ·cm` (`T03`) does `EDDY ON` Mode 1 improve resistance (`-59% → -29%`), while **still missing the `-29%` inductive image screening ($-\Delta L$)** because `eddy.cpp:158` only modifies `Z.real` and sets `Z.imag += 0`.
5. **Layout-Blindness & Stacked-Coil Pitfalls**:
   - **Native `SYMPOLY` Crossover Short (`T06`)**: ASITIC's `SYMPOLY` generator (`ILEN=20, W=10, S=5, N=3`) places a `TM2` 45° diagonal crossover bridge directly overlapping an adjacent turn's `TM2` via-enclosure pad. ASITIC's 1D segment-chain nodal solver ignores 2D polygon intersections and reports `L = 1.64 nH, Q1max = 22.9`, whereas ADS Momentum's layout merge shorts the turn physically (`L = 0.85 nH, Q1max = 11.9`, `-48%` inductance).
   - **Multi-Metal Stacked Coil (`T10`, `MMSQUARE`)**: `MMSQUARE` emits **zero via polygons** in GDS (`via=0`), relying on an implicit 1D nodal short between `TM2` and `TM1`. Even with a DRC-clean `4×4` `TopVia2` bridge inserted in ADS (matching `R_DC` to `0.5%`: `3.66` vs. `3.64 Ω`), ASITIC's thickness-filament z-spacing quirk (`filaments.cpp:63`) and 1D segment-current constraint inflate 5 GHz proximity resistance (`10.70` vs. `5.91 Ω`, `Q1max -48.7%`) and underpredict stacked inductance (`-11.5%`).

![18-Structure Accuracy Overview](../benchmarks/ads-accuracy/figures/fig1_summary_errors.png)
*Figure 1: Summary accuracy of ASITIC (`reASITIC`, `EDDY OFF`) against Keysight ADS Momentum MW across all 18 test structures: (a) quasi-static inductance bias, (b) peak $Q_1$ and $Q_d$/$Q_2$ error, (c) self-resonant frequency $f_{SR,1}$ error, and (d) broadband S-matrix Frobenius vector error $E_S$ (with Port-2 dot-polarity aligned for `T13`–`T15`).*

---

## 2. Methodology & Apples-to-Apples Verification Protocol

### 2.1 Process Stackups & Exact `.tek` → ADS `.ltd` Conversion

All four ASITIC `.tek` technologies (`web/technology/{ihp_sg13g2,gf180mcuD,CMOS,BiCMOS}.tek`) were translated programmatically (`benchmarks/ads-accuracy/generate_testbenches.py`) into Keysight ADS `TECHFORMAT=V2` `.ltd` files with **exact physical correspondence**:

- **Bottom & top boundaries**: `BOTTOM COVERED MATERIAL=PERFECT_CONDUCTOR` at $z = 0$ (matching ASITIC's Dirichlet $\Phi = 0$ bottom ground in `vendor/asitic/src/potential_tables.cpp:81`) and `TOP OPEN MATERIAL=AIR` above passivation/oxide.
- **Semiconductor & dielectric layers**: Exact thickness $t_k$, permittivity $\varepsilon_{r,k}$, $\tan\delta = 0$, and bulk resistivity $\rho_k\text{ [}\Omega\cdot\text{cm]}$ (conductivity $\sigma_k = 100/\rho_k\text{ [S/m]}$).
- **3D thick metal strips**: All four `.tek` files specify metal elevation `d` as **bottom-of-metal** above the enclosing oxide bottom. Each active metal spans $[z_{\text{bot}},\, z_{\text{bot}} + t_m]$ via `INTRUDE=<t_m> UP` (`PRECEDENCE=1`, `modelTypeStrip 2`, `mask <id> expand ON`) with bulk conductivity:
  $$\sigma_m = \frac{10^9}{R_{\square,[\text{m}\Omega/\square]} \cdot t_{m,[\mu\text{m}]}}\;\text{[S/m]}$$
- **3D vertical vias**: Via layer `v` spans the exact dielectric gap $h_v = z_{\text{bot,top}} - (z_{\text{bot,bot}} + t_{\text{bot}})$ via `OPERATION DRILL` (`PRECEDENCE=0`, strictly obeying ADS's `INTRUDE < LAYER HEIGHT` rule) with cut bulk conductivity matching ASITIC's per-via resistance $R_{\text{via}}$ across square cut width $w_v$:
  $$\sigma_v = \frac{h_{v,[\mu\text{m}]} \cdot 10^6}{R_{\text{via},[\Omega]} \cdot w_{v,[\mu\text{m}]}^2}\;\text{[S/m]}$$

| Process Stack (`.tek`) | Substrate Layers (Bottom → Top) | Active Metals (GDS/ADS Mask, $d$, $t$, $R_\square$, $\sigma$) | Active Via (Mask, $h_v$, $w_v$, $R$, $\sigma_v$) |
|---|---|---|---|
| **`ihp_sg13g2`** (IHP 130nm SiGe BiCMOS) | Bulk Si `280.12 µm` (`50 Ω·cm`, $\sigma=2\text{ S/m}$), EPI `3.75 µm` (`20 Ω·cm`, $5\text{ S/m}$), SiO₂ `15.7303 µm` ($\varepsilon_r=4.1$), SiN `0.40 µm` ($6.6$) | `TM1` (M6: $d=6.4303, t=2.0\;\mu\text{m}, 18\text{ m}\Omega/\square, 2.778\times 10^7\text{ S/m}$)<br>`TM2` (M7: $d=11.2303, t=3.0\;\mu\text{m}, 11\text{ m}\Omega/\square, 3.030\times 10^7\text{ S/m}$) | `TopVia2` (V105: $h=2.80, w=0.90\;\mu\text{m}, 1.1\;\Omega, 3.143\times 10^6\text{ S/m}$) |
| **`gf180mcuD`** (GF 180nm 5LM 11kÅ) | Bulk Si `725 µm` (`10 Ω·cm`, $\sigma=10\text{ S/m}$), SiO₂ `8.5225 µm` ($\varepsilon_r=4.0$), SiN `0.30 µm` ($7.0$) | `M4` (M4: $d=4.68, t=0.55\;\mu\text{m}, 90\text{ m}\Omega/\square, 2.020\times 10^7\text{ S/m}$)<br>`TM` (M5: $d=6.13, t=1.1925\;\mu\text{m}, 40\text{ m}\Omega/\square, 2.096\times 10^7\text{ S/m}$) | `Via4` (V103: $h=0.90, w=0.26\;\mu\text{m}, 4.5\;\Omega, 2.959\times 10^6\text{ S/m}$) |
| **`BiCMOS`** (Classic 2-layer eddy) | Bulk p⁻ Si `800 µm` (`10 Ω·cm`, $10\text{ S/m}$), p⁺ Si `2.0 µm` (`0.1 Ω·cm`, $1000\text{ S/m}$), SiO₂ `50.0 µm` ($\varepsilon_r=4.0$) | `M2` (M2: $d=3.0, t=0.8\;\mu\text{m}, 50\text{ m}\Omega/\square, 2.500\times 10^7\text{ S/m}$)<br>`M3` (M3: $d=5.0, t=2.0\;\mu\text{m}, 20\text{ m}\Omega/\square, 2.500\times 10^7\text{ S/m}$) | `Via3` (V100*: $h=1.20, w=0.75\;\mu\text{m}, 2.0\;\Omega, 1.067\times 10^6\text{ S/m}$) |
| **`CMOS`** (p++ digital CMOS) | Bulk p⁺⁺ Si `700 µm` (**`0.001 Ω·cm`**, $\sigma=10^5\text{ S/m}$), SiO₂ `50.0 µm` ($\varepsilon_r=3.9$) | `M4` (M4: $d=4.5, t=0.5\;\mu\text{m}, 55\text{ m}\Omega/\square, 3.636\times 10^7\text{ S/m}$)<br>`M5` (M5: $d=6.0, t=1.0\;\mu\text{m}, 30\text{ m}\Omega/\square, 3.333\times 10^7\text{ S/m}$) | `Via4` (V103: $h=1.00, w=0.40\;\mu\text{m}, 4.0\;\Omega, 1.563\times 10^6\text{ S/m}$) |

*\*Note: `BiCMOS.tek` defines `<via> 0` as `VIA3` (M2–M3, GDS layer 100) and `<via> 1` as `VIA2` (MSUB–M2, GDS layer 101).*

### 2.2 Identical Geometry, Port Alignment & Canonical Extraction Equations

1. **Bit-Exact Shared Geometry**: Every structure was created by `reASITIC`'s native C++ kernel (`build/all-geometry-modes-runner`), then exported simultaneously to GDSII (`benchmarks/ads-accuracy/gds/<id>.gds`) and ADS Momentum EGS polygons (`proj_a`) via `web/gds.mjs` (`polygons` + `shapePortEndpoints`). All **42 port pins** across the 18 structures were programmatically verified to lie within **`0.000 nm`** of their terminal segment edge midpoints. For `T10` (`MMSQUARE`), where `reASITIC` emits `via=0`, a DRC-clean `4×4` `TopVia2` array was placed inside the exact `[240, 248] × [252, 260]` µm overlap square of `TM2` segment 15 and `TM1` segment 16.
2. **Canonical 2-Port Y-Matrix & Avoidance of Native ASITIC `s11` Bug**:
   - ASITIC internally swaps Port 1 (`node 0`) into `y22` and Port 2 (`node n`) into `y11` (`vendor/asitic/src/node_equations.cpp:106–112`). Worse, native ASITIC's built-in `convert_two_port_scattering` (`vendor/asitic/src/two_port_output.cpp:76`) has a legacy bug using $(Y_0 + y_{22})$ instead of $(Y_0 + y_{11})$ in `s11`'s numerator for asymmetric coils!
   - Therefore, we construct the canonical physical admittance matrix directly from `reASITIC`'s `result.matrix`:
     $$Y_{\text{ASITIC}} = \begin{pmatrix} y_{22,\text{raw}} & y_{21,\text{raw}} \\ y_{12,\text{raw}} & y_{11,\text{raw}} \end{pmatrix}, \qquad S_{\text{ASITIC}} = (I_2 - Z_0 Y_{\text{ASITIC}})(I_2 + Z_0 Y_{\text{ASITIC}})^{-1} \quad (Z_0 = 50\;\Omega)$$
   - From Keysight ADS dense AFS Touchstone/CITIFILE S-parameters (75–325 adaptive samples, verified `<0.04%` max Frobenius error vs. discrete frequency sweeps), we compute $Y_{\text{ADS}} = Z_0^{-1}(I + S)^{-1}(I - S)$ and apply **identical closed-form extraction** to both solvers:
     - **Series Pi**: $Z_s = -1/Y_{21} \implies L_{\text{eff}} = \operatorname{Im}(Z_s)/\omega,\; R_{\text{eff}} = \operatorname{Re}(Z_s)$
     - **Shunts**: $Y_{p1} = Y_{11}+Y_{21},\; Y_{p2} = Y_{22}+Y_{12} \implies C_{s1} = -1/(\omega \operatorname{Im}(1/Y_{p1})),\; R_{s1} = \operatorname{Re}(1/Y_{p1})$
     - **Single-ended & Differential $Q$**: $Q_1 = -\operatorname{Im}(Y_{11})/\operatorname{Re}(Y_{11})$, $Z_d = (Y_{11}+Y_{22}+Y_{12}+Y_{21})/(Y_{11}Y_{22}-Y_{12}Y_{21})$, $Q_d = \operatorname{Im}(Z_d)/\operatorname{Re}(Z_d)$, $L_d = \operatorname{Im}(Z_d)/\omega$
     - **True $f_{SR}$**: Linearly interpolated first positive-to-negative zero crossing of $\operatorname{Im}(1/Y_{11})$ ($f_{SR,1}$) and $\operatorname{Im}(Z_d)$ ($f_{SR,d}$).
   - **4-Port to Grounded 2-Port `CALCTRANS` Reduction (`T13`–`T15`)**: ADS simulates the full 4-port structure (`1=P1+, 2=P1-, 3=P2+, 4=P2-`). Grounding `P1-` and `P2-` to match ASITIC `CALCTRANS (termination=0)` takes the exact principal submatrix $Y^{(2)}_{\text{trans}} = \begin{pmatrix} Y^{(4)}_{11} & Y^{(4)}_{13} \\ Y^{(4)}_{31} & Y^{(4)}_{33} \end{pmatrix}$ and $Z^{(2)} = (Y^{(2)})^{-1}$, yielding $L_1 = \operatorname{Im}(Z_{11})/\omega$, $L_2 = \operatorname{Im}(Z_{22})/\omega$, $M = |\operatorname{Im}(Z_{12})|/\omega$, $k = M/\sqrt{L_1 L_2}$, $Q_i = \operatorname{Im}(Z_{ii})/\operatorname{Re}(Z_{ii})$. For `E_S` on `T13`–`T14`, ASITIC's `CALCTRANS` secondary segment-list reversal (`later_analysis.cpp:50`) flips Port-2's current reference polarity (`Im(Z12)` opposite sign); we align Port-2 dot polarity ($\operatorname{diag}(1,-1) S \operatorname{diag}(1,-1)$) so $E_S$ measures true EM fidelity rather than a 180° port-sign convention.
3. **Solver Hygiene, Passivity & VAS Disclosure**:
   - **Via Array Simplification (`VAS ON`)**: Enabled automatically in ADS Momentum on the 6 dense `>60`-cut via layouts (`T02`: 361 cuts, `T05`: 100, `T06`: 100, `T07`: 81, `T09`: 81, `T15`: 96; exact 3D individual via cuts retained on the other 12 cases). On `T01`, `VAS ON` vs. exact 25-cut 3D vias shifts $L$ by `<0.2%` and $Q$ by `<1.8%`, while reducing `T02` from 15,372 unknowns to 205 unknowns (`6.0 s` warm solve).
   - **Passivity**: All **25/25 `reASITIC` sweeps**, **8/8 `ADS RF` runs**, and **17/18 `ADS MW` runs** are strictly passive ($\sigma_{\max}(S) \le 1.0000$). `T10_sg13_mmsq` (`ADS MW`) is strictly passive over `0.5–26.0 GHz` (well beyond its `12.33 GHz` primary resonance), with a minor stacked-port TML calibration overshoot ($\sigma_{\max} = 1.068$) near its secondary resonance (`26–33 GHz`).
4. **Live Parity Verification (`reASITIC` vs. Original `asitic.linux.2.2`)**:

| Case (`5.0 GHz`, `EDDY OFF`) | Metric | Original `asitic.linux.2.2` (Printed) | `reASITIC` (Exact) | Rel. Diff (Print Rounding) |
|---|---|---:|---:|---:|
| **`T01_sg13_sq_base`** (`PI2`) | $L$ / $R$ / $Q_1$ / $Q_d$ / $C_{s1}$ | `1.61 nH` / `2.45 Ω` / `16.79` / `18.62` / `20.9 fF` | `1.6129 nH` / `2.4466 Ω` / `16.7929` / `18.6211` / `20.88 fF` | **0.001%–0.218%** |
| **`T05_sg13_symsq`** (`PI2`) | $L$ / $R$ / $Q_1$ / $Q_2$ / $Q_d$ | `1.92 nH` / `2.67 Ω` / `16.95` / `17.14` / `19.5` | `1.9212 nH` / `2.6670 Ω` / `16.9542` / `17.1430` / `19.498` | **0.000%–0.219%** |
| **`T14_sg13_trans`** (`CALCTRANS`) | $L_1$ / $L_2$ / $M$ / $k$ | `1.23 nH` / `1.24 nH` / `0.863 nH` / `0.699` | `1.2328 nH` / `1.2356 nH` / `0.8628 nH` / `0.6991` | **0.012%–0.358%** |

---

## 3. Master 18-Structure Quantitative Benchmark Results

### 3.1 Master Table: `reASITIC` (`EDDY OFF`) vs. Keysight ADS Momentum MW (Full-Wave)

*Quasi-static band = $f \le \min(5.0\text{ GHz},\, 0.25 f_{SR,1})$. For 2-winding cases `T13`–`T15`, $L_{\text{qs}}$, $R_{\text{qs}}$, $C_{s1}$/k, and $Q_{d,\max}$ columns report $L_1$, $R_1$, $k$, and $Q_{2,\max}$ respectively.*

| ID | Stack | Topology / Stress Regime | $L_{\text{qs}}$ Bias | $R_{\text{qs}}$ Bias | $C_{s1}$ / $k$ Bias | $Q_{1,\max}$ (RE / MW) | $Q_{1,\max}$ Err | $Q_{d,\max}$ / $Q_2$ Err | $f_{SR,1}$ (RE / MW, GHz) | $f_{SR,1}$ Err | Mean $E_S$ ($f \le f_{SR}$) | Mean $E_S$ (Full) |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **T01** | SG13G2 | Baseline 3T SQ (`TM2`/`TM1`) | **-0.3%** | +6.6% | -9.7% | 20.1 / 19.0 | **+5.8%** | +24.3% | 26.31 / 23.89 | +10.1% | **3.4%** | 6.5% |
| **T02** | GF180D | Foundry 3T SQ (`TM`/`M4`, 10 Ω·cm) | **+0.6%** | +5.6% | -8.0% | 6.4 / 6.6 | **-4.0%** | -11.0% | 27.00 / 21.99 | +22.8% | **7.5%** | 14.3% |
| **T03†** | CMOS | 3T SQ on **1 mΩ·cm p++ Si** | +25.4% | -38.9% | -3.6% | 9.6 / 2.4 | +294.7% | +464.4% | 15.60 / 18.78 | -16.9% | 28.9% | 30.8% |
| **T04** | SG13G2 | 8-sided Octagon (`SP`, 45° edges) | **-2.7%** | +5.4% | -10.3% | 27.9 / 23.4 | +19.2% | +61.2% | 35.98 / 31.77 | +13.3% | **4.9%** | 6.3% |
| **T05** | SG13G2 | Symmetric Diff. Square (`SYMSQ`) | **-1.5%** | **-1.0%** | -11.3% | 19.5 / 17.3 | +13.0% | +40.7% | 22.54 / 19.23 | +17.2% | **6.2%** | 16.7% |
| **T06\*** | SG13G2 | Symmetric Octagon (`SYMPOLY` short) | +91.2% | -12.0% | -9.3% | 22.9 / 11.9 | +92.0% | +159.7% | 25.12 / 37.14 | -32.4% | 48.7% | 49.4% |
| **T07** | SG13G2 | Wide-Trace SQ (`W=18 µm`, crowding) | **-2.2%** | +31.9% | -12.0% | 18.0 / 21.4 | -15.7% | -10.2% | 19.79 / 16.29 | +21.5% | **8.1%** | 24.6% |
| **T08** | SG13G2 | Tight-Gap SQ (`S=2 µm`, $t/S=1.5$, $N=5$) | **+0.2%** | **+0.2%** | -9.1% | 12.5 / 12.5 | **-0.1%** | **+6.1%** | 12.90 / 11.08 | +16.4% | **3.4%** | 22.1% |
| **T09** | GF180D | Tight-Gap CMOS (`S=1.5 µm`, $N=5$) | **+0.3%** | **-0.3%** | -6.2% | 4.5 / 4.3 | **+3.4%** | **+1.6%** | 15.70 / 12.54 | +25.2% | **4.4%** | 16.0% |
| **T10** | SG13G2 | 2-Layer Stacked `MMSQ` (`TM2`+`TM1`) | -11.5% | +29.9% | -18.0% | 8.0 / 15.6 | -48.7% | -50.9% | 15.09 / 12.33 | +22.4% | 14.8% | 38.3% |
| **T11** | SG13G2 | 1-Turn mmWave Ring (`1–60 GHz`) | **-1.2%** | -6.1% | -5.6% | 50.9 / 24.0 | +111.7% | +96.8% | >60 / >60 | — | **2.6%** | **2.6%** |
| **T12** | SG13G2 | Straight 200 µm Wire (canonical) | +3.7% | -4.7% | +1.9% | 68.8 / 32.0 | +114.9% | +122.7% | >40 / >40 | — | **1.2%** | **1.2%** |
| **T13** | SG13G2 | Coupled 200 µm Wires (`gap=4 µm`, 4P) | **+2.4%** | **+2.4%** | +5.9% ($k$) | 64.4 / 31.8 | +102.3% | +106.5% | >40 / >40 | — | **4.6%** | **4.6%** |
| **T14** | SG13G2 | Planar Interleaved 1:1 Trans (`TRANS`) | **+1.2%** | **-0.5%** | +4.3% ($k$) | 17.6 / 15.1 | +16.2% | +22.0% | 15.64 / 27.07 | -42.2% | 46.8% | 82.8% |
| **T15** | SG13G2 | Symmetric Balun `N=5` (3T/2T, 6 vias) | **-1.9%** | -8.6% | +2.7% ($k$) | 14.7 / 12.0 | +22.3% | +20.2% | 12.27 / 9.73 | +26.1% | **9.6%** | 60.8% |
| **T16** | BiCMOS | 3T SQ on `10 + 0.1 Ω·cm` p+ Si | **+0.7%** | +9.3% | -14.9% | 8.7 / 8.9 | **-2.4%** | **-5.8%** | 22.73 / 18.21 | +24.8% | 13.4% | 23.6% |
| **T17** | BiCMOS | Diff. `SYMSQ` on `0.1 Ω·cm` p+ Si | **-0.8%** | **+0.4%** | -13.2% | 10.0 / 9.6 | **+4.1%** | +10.9% | 31.95 / 27.57 | +15.9% | 13.1% | 16.5% |
| **T18** | SG13G2 | Large 300 µm Coil (`0.5–40 GHz`) | **+0.1%** | +3.3% | -2.5% | 16.6 / 16.5 | **+0.8%** | +16.8% | 16.03 / 14.37 | +11.6% | **4.4%** | 21.0% |

*† `T03`: 1 mΩ·cm substrate eddy screening omitted by `EDDY OFF`. \* `T06`: ASITIC `SYMPOLY` creator emits an overlapping `TM2` diagonal crossover short (see §4.6).*

![Topology Q(f) and L(f) Overlays](../benchmarks/ads-accuracy/figures/fig2_topology_overlays.png)
*Figure 2: Frequency-domain $Q(f)$ and $L(f)$ overlays across 6 key topologies (`T01, T04, T05` with ADS 3D FEM, `T07, T08, T10`). Notice the near-perfect inductance tracking below $f_{SR}$ on `T01, T04, T05, T07, T08`, the systematic rightward $f_{SR}$ shift, and the stacked proximity degradation on `T10`.*

---

### 3.2 Four-Decade Substrate Resistivity & Eddy-Current Study (`50 → 10 → 0.1 → 0.001 Ω·cm`)

Using the **exact same `160×160 µm, W=10, S=5, N=3` square spiral footprint** across all four process stacks (plus `T17` differential `SYMSQ` on `BiCMOS`), we directly benchmark `EDDY OFF`, `EDDY ON Mode 1` (`add_eddy_square`), and `EDDY ON Mode 2` (`fold_eddy_segments`) against ADS Momentum MW at 5 GHz and across the full sweep:

| Case & Substrate $\rho$ | ASITIC Mode | $L_{\text{eff}}$ @ 5G (RE / MW) | $R_{\text{eff}}$ @ 5G (RE / MW) | $Q_1$ @ 5G (RE / MW) | $Q_{1,\max}$ Err | Mean $E_S$ ($f \le f_{SR}$) | Verdict |
|---|---|---:|---:|---:|---:|---:|---|
| **`T01`** SG13G2 (`50/20 Ω·cm`) | `EDDY OFF` | 1.613 / 1.634 (-1.3%) | 2.45 / 2.32 (**+5.7%**) | 16.79 / 17.67 (**-5.0%**) | **+5.8%** | **3.35%** | **Winner** |
| | `EDDY ON m1 [0,1]` | 1.613 / 1.634 (-1.3%) | 3.89 / 2.32 (+68.2%) | 11.36 / 17.67 (-35.7%) | -30.2% | 3.63% | Severe over-loss |
| **`T02`** GF180D (`10 Ω·cm`) | `EDDY OFF` | 1.670 / 1.672 (**-0.1%**) | 6.71 / 5.82 (+15.3%) | 5.80 / 6.19 (**-6.3%**) | **-4.0%** | **7.53%** | **Winner** |
| | `EDDY ON m1 [0,0]`* | 1.672 / 1.672 (-0.0%) | 8.19 / 5.82 (+40.8%) | 4.98 / 6.19 (-19.6%) | -18.4% | 7.72% | Over-loss |
| **`T16`** BiCMOS (`10 + 0.1 Ω·cm`) | `EDDY OFF` | 1.650 / 1.627 (+1.4%) | 3.32 / 2.42 (+37.0%) | 8.53 / 8.81 (**-3.2%**) | **-2.4%** | **13.41%** | **Winner** |
| | `EDDY ON m1 [0,1]` | 1.653 / 1.627 (+1.6%) | 5.06 / 2.42 (+108.9%) | 6.62 / 8.81 (-24.8%) | -24.6% | 13.53% | Over-loss |
| | `EDDY ON m2 [0,1]` | 1.668 / 1.627 (+2.5%) | 19.55 / 2.42 (+706.6%) | 2.22 / 8.81 (-74.7%) | -74.7% | 22.75% | Broken (7× R) |
| **`T17`** BiCMOS `SYMSQ` (`0.1 Ω·cm`) | `EDDY OFF` | 1.000 / 1.007 (**-0.7%**) | 2.70 / 2.54 (**+6.5%**) | 8.73 / 9.18 (**-4.9%**) | **+4.1%** | **13.05%** | **Winner** |
| | `EDDY ON m2 [0,1]` | 1.006 / 1.007 (-0.1%) | 11.37 / 2.54 (+348.2%) | 2.49 / 9.18 (-72.9%) | -74.0% | 20.95% | Broken (4.5× R) |
| **`T03`** CMOS (`0.001 Ω·cm` p++) | `EDDY OFF` | 1.600 / 1.142 (+40.0%) | 5.47 / 13.19 (-58.6%) | 8.03 / 2.44 (+229.3%) | +294.7% | 28.90% | Misses eddy & $-\Delta L$ |
| | `EDDY ON m1 [0,0]`* | 1.601 / 1.142 (+40.1%) | 9.43 / 13.19 (-28.5%) | 4.82 / 2.44 (+97.6%) | +130.8% | **26.59%** | Partial $R$; misses $-\Delta L$ |

*\*1-layer `eddy = 0` (`count=1`) in original ASITIC triggers the `green_reflection_kernel` bug (`L = -261 nH, R = -2188 Ω` on `T02` and `L = -411 nH, R = -699 Ω` on `T03`); duplicating `[0, 0]` invokes the 2-layer `oscillating` kernel.*

![4-Decade Substrate Resistivity & Eddy-Current Sweep](../benchmarks/ads-accuracy/figures/fig3_substrate_eddy_sweep.png)
*Figure 3: Four-decade substrate resistivity sweep (`50 → 10 → 0.1 → 0.001 Ω·cm`) on identical `160×160 µm` 3T spirals. On `T01`, `T02`, and `T16`, `EDDY OFF` tracks ADS MW closely while `EDDY ON` over-damps $Q$. On `T03` (`1 mΩ·cm`), ADS MW exhibits dramatic inductive image screening ($L_{\text{eff}}: 1.56 \to 0.93\text{ nH}$) and eddy resistance ($R_{\text{eff}} \to 20\;\Omega$) that neither `ASITIC` nor `ADS RF` captures.*

---

### 3.3 Multi-Winding Coupled Wires, Planar Transformer & Balun (`T13`–`T15`)

All three 2-winding structures were simulated as full 4-ports in ADS Momentum MW and reduced via the exact grounded-return `CALCTRANS` formula (§2.2), alongside ADS's true floating differential 4-port extraction at `5.0 GHz`:

| Case (5.0 GHz) | $L_1$ (nH) RE / MW (Err) | $L_2$ (nH) RE / MW (Err) | $M$ (nH) RE / MW (Err) | $k$ RE / MW (Err) | $Q_1$ RE / MW (Err) | ADS 4P Floating $k$ |
|---|---:|---:|---:|---:|---:|---:|
| **`T13`** Coupled Wires (200 µm, $S=4\;\mu\text{m}$) | 0.158 / 0.156 (**+1.7%**) | 0.158 / 0.156 (**+1.7%**) | 0.100 / 0.092 (+9.0%) | 0.630 / 0.588 (+7.2%) | 16.1 / 15.7 (**+2.5%**) | 0.588 |
| **`T14`** Interleaved 1:1 Transformer (`TRANS`) | 1.233 / 1.188 (**+3.8%**) | 1.236 / 1.188 (**+4.0%**) | 0.863 / 0.776 (+11.2%) | 0.699 / 0.653 (+7.0%) | 13.5 / 12.9 (**+5.0%**) | 0.656 |
| **`T15`** Symmetric Balun `N=5` (3T / 2T) | 2.079 / 2.366 (-12.1%) | 1.124 / 1.293 (-13.1%) | 1.153 / 1.328 (-13.2%) | 0.754 / 0.759 (**-0.7%**) | 13.5 / 11.9 (+12.9%) | 0.707 |

**Key multi-winding insights**:
- Below 5–7 GHz, `reASITIC` `CALCTRANS` predicts self-inductances (`+1.7%` to `+4.0%` on `T13`/`T14`), coupling coefficient $k$ (`-0.7%` on `T15` Balun, `+7%` on `T13`/`T14`), and winding $Q_1$ (`+2.5%` to `+12.9%`) reliably for rapid synthesis.
- Above 8 GHz on `T14`, ASITIC's lumped zero-inductance ground junction (`later_analysis.cpp:58–64`) shorts physically distant terminals `(206, 374)` and `(318, 166)` directly together in the capacitance matrix, pulling `CALCTRANS` resonance down to `15.64 GHz` vs. ADS `27.07 GHz` (`-42.2%`, driving `T14`'s `E_S` up to `46.8%`).
- On `T15` (`BALUN`), ADS's true floating 4-port differential operation yields significantly higher winding $Q_{1,d}$ (`~17.7` peak vs. `12.0` grounded-return) and lower effective $k$ (`0.707` vs. `0.759`) due to eliminated single-ended substrate shunt loss — confirming why 4-port EM sign-off is mandatory for RF baluns!

![Multi-Winding Coupled Wires, Planar Transformer & Balun](../benchmarks/ads-accuracy/figures/fig4_transformers_balun.png)
*Figure 4: Multi-winding `L1, L2, M, k` (top) and winding quality factor `Q` (bottom) overlays for `T13`, `T14`, and `T15`, comparing `reASITIC` `CALCTRANS`, ADS MW 4P→2P grounded reduction, and ADS MW 4P floating differential operation.*

---

### 3.4 Three-Way Decomposition (`ADS MW` vs. `ADS RF` vs. `reASITIC`) & Quasi-Static Breakdown

Running **true quasi-static Keysight ADS Momentum RF** (`MOM3D_RF_MODE=1`, `quasistatic_matrix=True`) alongside **full-wave ADS Momentum MW** cleanly separates **Maxwell retardation/radiation error** (`ADS RF` vs. `ADS MW`) from **ASITIC's quasi-static discretization/physics error** (`reASITIC` vs. `ADS RF`):

| Case | Regime | $E_S$ ($f \le f_{SR}$): **RF vs. MW** (Full-Wave) | $E_S$ ($f \le f_{SR}$): **ASITIC vs. RF** (QS Model) | $E_S$ ($f \le f_{SR}$): **ASITIC vs. MW** (Total) | $E_S$ (Full Sweep): **RF vs. MW** | $E_S$ (Full Sweep): **ASITIC vs. MW** |
|---|---|---:|---:|---:|---:|---:|
| **`T01`** SG13G2 SQ | Baseline RF | **0.61%** | 3.17% | 3.35% | 1.58% | 6.54% |
| **`T02`** GF180D SQ | 10 Ω·cm CMOS | **0.50%** | 7.24% | 7.53% | 1.91% | 14.26% |
| **`T03`** CMOS SQ | **1 mΩ·cm p++** | **29.28%** | **2.96%** | 28.90% | **37.79%** | 30.81% |
| **`T07`** Wide SQ | $W=18\;\mu\text{m}$ | **0.71%** | 7.96% | 8.08% | 4.11% | 24.58% |
| **`T08`** Tight SQ | $S=2\;\mu\text{m}$ | **0.23%** | 3.33% | 3.35% | 2.26% | 22.12% |
| **`T11`** mmWave Ring | `1–60 GHz` | **1.23%** | 1.78% | 2.58% | 1.23% | 2.58% |
| **`T16`** BiCMOS SQ | `0.1 Ω·cm` p+ | **1.44%** | 13.46% | 13.41% | 4.97% | 23.64% |
| **`T18`** Large 300 µm | $\ell \le 0.5\lambda_{\text{eff}}$ | **0.81%** | 4.42% | 4.36% | **7.17%** (`39%` @ 40G) | 21.02% (`68%` @ 40G) |

**Striking insight on high-frequency low-$L$ loops (`T11`, `T12`, `T13`)**:
Look at Figure 5(a) (`T11` 1–60 GHz mmWave ring): `ADS MW` and `ADS RF` agree tightly up to `40 GHz` (`Q1 ≈ 24`), and then **diverge from 40 to 60 GHz** (`MW Q1` drops to `13.0` due to full-wave radiation/retardation while `RF Q1` stays flat at `25.2`). Meanwhile, **`reASITIC` climbs to `Q1 = 50.9` (+112%!) starting right at 10 GHz** — proving that on thick `3 µm` `TM2` at 10–40 GHz, ASITIC's **excessively high $Q$ on `T11`/`T12`/`T13`** is driven primarily by its **filament vertical skin-effect underestimate** (`filaments.cpp:63`, where thickness filaments are compressed instead of resolving surface skin currents across the full `3 µm` depth when $\delta(30\text{ GHz}) = 0.53\;\mu\text{m}$!), compounded above 40 GHz by missing radiation loss!

![Quasi-Static Breakdown & 3-Way Decomposition](../benchmarks/ads-accuracy/figures/fig5_quasistatic_breakdown.png)
*Figure 5: (a) 1–60 GHz mmWave ring $Q_1(f)$ showing both ASITIC's skin-effect under-damping (`10–40 GHz`) and full-wave radiation roll-off (`40–60 GHz`), (b) 300 µm large coil $|S_{21}|$ up to 40 GHz, (c) Frobenius error $E_S$ vs. electrical length $\ell/\lambda_{\text{eff}}$, and (d) 3-way error decomposition across all 8 ADS RF cases.*

---

### 3.5 Mesh Convergence (`T01`) & ADS 3D FEM Differential Cross-Check (`T05`)

#### A. `reASITIC` Filament Mesh Sensitivity on `T01_sg13_sq_base` (vs. ADS MW)

| `reASITIC` Mesh Variant | Filaments | Runtime / Freq | $L_{\text{qs}}$ Bias | $R_{\text{qs}}$ Bias | $Q_1$ @ 5G (Err) | $Q_{1,\max}$ Err | $f_{SR,1}$ Err | Mean $E_S$ ($f \le f_{SR}$) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Coarse (`W=2.5, T=1.0 µm`) | 432 | **0.26 s** | -0.41% | +4.21% | 17.44 (-1.3%) | +11.8% | +10.0% | 3.29% |
| Standard (`W=1.5, T=1.0 µm`) | 756 | 1.14 s | **-0.33%** | +6.65% | 16.79 (-5.0%) | **+5.8%** | +10.1% | 3.35% |
| Ultra-fine (`W=1.5, T=0.5 µm`) | 1,512 | 8.25 s | **+0.34%** | +4.39% | 17.17 (-2.9%) | +8.0% | **+8.1%** | **2.68%** |

*Takeaway*: Coarse `W=2.5, T=1.0` runs **32× faster** than ultra-fine `W=1.5, T=0.5` with `<0.8%` inductance change; refining thickness filaments from `T=1.0 → 0.5 µm` cuts broadband $E_S$ from `3.35%` to `2.68%` but cannot eliminate the `+8%` $f_{SR}$ bias from zero-thickness same-layer capacitance.

#### B. Keysight ADS 3D FEM Differential Cross-Check on `T05_sg13_symsq`

| Freq (GHz) | $L_d$ FEM (nH) | $L_d$ ADS MW (nH) | $L_d$ `reASITIC` (nH) | $R_d$ FEM ($\Omega$) | $R_d$ ADS MW ($\Omega$) | $R_d$ `reASITIC` ($\Omega$) | $Q_d$ FEM | $Q_d$ ADS MW | $Q_d$ `reASITIC` |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **1.0** | 1.834 | 1.949 | 1.942 | 2.49 | 2.33 | 2.25 | 4.63 | 5.25 | 5.42 |
| **2.0** | 1.815 | 1.955 | 1.928 | 3.05 | 2.51 | 2.53 | 7.47 | 9.78 | 9.59 |
| **5.0** | 1.948 | 2.026 | 1.955 | 4.74 | 3.36 | 3.15 | 12.90 | 18.95 | 19.50 |
| **10.0** | 3.044 | 2.341 | 2.148 | 16.05 | 6.51 | 4.50 | 11.92 | 22.59 | 29.99 |
| **15.0** | -14.54 | 3.222 | 2.610 | 2610.4 | 17.76 | 7.81 | -0.53 | 17.10 | 31.49 |

*Physical interpretation*: In 3D FEM, bridging `P1` and `P2` with a physical `20 µm` horizontal differential sheet port inside a finite 3D airbox (`lateralExtension=200 µm`) introduces direct port-edge capacitance & true 3D thick-metal crossover capacitance across all 4 `TM2/TM1` bridges, lowering differential $f_{SR,d}$ to `~14.9 GHz` vs. Momentum MW's `~23.0 GHz` and `reASITIC`'s `~27.3 GHz` — confirming the monotonic ordering **$f_{SR}(\text{3D FEM}) < f_{SR}(\text{Momentum MW}) < f_{SR}(\text{ASITIC})$** as 3D capacitive fidelity increases!

---

### 3.6 Broadband S-Parameters & Speed-vs-Accuracy Profile

![Broadband S-Parameters and Speed-vs-Accuracy](../benchmarks/ads-accuracy/figures/fig6_sparam_and_speed.png)
*Figure 6: (a) `T01` baseline square spiral $|S_{11}|, |S_{21}|$ tracking closely all the way to 40 GHz, (b) `T08` tight-gap spiral showing the classic $+16.4\%$ $f_{SR}$ shift in the $|S_{21}|$ transmission notch, and (c) `reASITIC` per-frequency runtime (`0.26–4.0 s/freq`) vs. accuracy (`E_S`) colored by Keysight ADS Momentum MW AFS solve time (`2.5–123 s`).*

**Runtime comparison**:
- For **single-frequency / synthesis evaluations** (e.g. optimizing $L$ and $Q$ at 2–5 GHz over 100 candidate geometries), `reASITIC` takes **`0.26–1.1 s` per frequency point** (`20–90 s` for a full 80-point sweep with fine mesh, or **`<0.3 s/pt`** at synthesis mesh `W=2.5/T=1`), requiring **zero substrate DB precomputation** and zero license checkout.
- Keysight ADS Momentum MW + AFS requires **`31–123 s` cold** (building the stratified Green's-function DB) and **`2.5–112 s` warm** per layout for a full broadband `0.5–40 GHz` AFS sweep (averaging **`~16 s/case`** wall-clock at 3× concurrency across our 18-case batch = `416.7 s` total for 26 MW+RF sweeps).

---

## 4. Physical Root-Cause Analysis (Mapped to ASITIC Source Code)

Every systematic discrepancy observed in §3 traces directly to an identifiable physical approximation or legacy implementation detail in the original ASITIC kernel:

| # | Observed Discrepancy | Affected Cases | Exact Root Cause in ASITIC Source |
|---|---|---|---|
| **1** | **Systematic `+10%` to `+26%` $f_{SR,1}$ overprediction & `-6%` to `-18%` $C_{s1}$ deficit** | `T01, T02, T04, T05, T07–T10, T15–T18` | `vendor/asitic/src/potential.cpp:81–85`: For same-layer contacts (`a.metal == b.metal`), ASITIC sets `source_half = target_half = 0` (zero-thickness 2D sheet), omitting all vertical sidewall-to-sidewall capacitance between adjacent thick-metal turns ($C_{\text{sidewall}} \propto \varepsilon_{\text{ox}} t / S$, huge when $t/S = 1.5$ in `T08`). |
| **2** | **High-frequency $Q$ overprediction (`+97%` to `+123%`) on thick-metal mmWave loops/wires (`10–60 GHz`) & `+55%` stacked proximity $R$ on `MMSQ`** | `T11, T12, T13, T10, T07` | `vendor/asitic/src/filaments.cpp:60–65`: `z = (t*0.5 + d) - (zi+1)/(nz+1)` omits `* layer_thickness` on the vertical filament spacing, clustering all thickness filaments into a `1 µm` band rather than spanning the full `3 µm` `TM2` thickness. Combined with `reduce_filament_impedance` forcing equal segment currents on stacked coils (`T10`), vertical skin & proximity currents are distorted when $t \gtrsim 2\delta$. |
| **3** | **Massive `EDDY ON` loss overprediction (`+41%` to `+707%`), 1-layer blow-up, and omitted $-\Delta L$ screening on `1 mΩ·cm` Si** | `T01, T02, T03, T16, T17` | (a) `vendor/asitic/src/green.cpp:83–87` & `technology.cpp:24`: 1-layer `eddy` selects `green_reflection_kernel = exp(-kh)` (dropping `Im[R_TE]`), blowing up to negative $L/R$.<br>(b) `vendor/asitic/src/eddy.cpp:158–159, 176–190`: `EDDY ON` adds real-part resistance ONLY (`value.imag += 0.0`), making it physically impossible to capture inductive image screening ($-\Delta L = -29\%$ on `T03`).<br>(c) `eddy.cpp:80–101` (`mode 2`) applies an infinite-wire 2D integral to finite segments, massively overcounting eddy coupling (`+348%–707%` on `T16`/`T17`). |
| **4** | **Quasi-static breakdown & missing radiation loss above $\ell/\lambda_{\text{eff}} \gtrsim 0.1$** | `T18` (`>15 GHz`), `T11` (`>40 GHz`) | `vendor/asitic/src/impedance.cpp`: Magnetostatic Grover/Greenhouse filament mutual inductance omits the retardation factor $e^{-j k r}$ and radiation resistance. Confirmed cleanly by `ADS RF` vs. `ADS MW` diverging above $\ell = 0.1\lambda_{\text{eff}}$ (Fig. 5c). |
| **5** | **45° / polygonal capacitance & $Q$ error (`+19%` $Q_1$, `+61%` $Q_d$ on `T04`)** | `T04, T06, T11` | `vendor/asitic/src/contacts.cpp:97–100`: Non-Manhattan segments are staircased into axis-aligned FFT grid rectangles (`horizontal = |angle| < pi/4 || > 3pi/4`), underestimating diagonal fringing capacitance and distorting distributed shunt symmetry. |
| **6** | **1D segment-chain blindness to 2D polygon shorts & missing `MMSQ` vias** | `T06` (`+91%` $L$ error), `T10` (`via=0`) | `node_equations.cpp` and `composite_geometry.cpp:82–105` operate purely on the 1D segment linked list without 2D layout DRC/overlap checking (`T06` `SYMPOLY` diagonal `TM2` bridge overlaps turn-2 via pad) and without emitting physical via polygons between `MMSQ` stacked layers (`T10`). |
| **7** | **Lumped zero-impedance ground junction in `CALCTRANS`** | `T14` ($f_{SR}$ `-42%`), `T15` | `vendor/asitic/src/later_analysis.cpp:48–65` shorts physically distant `P1-` and `P2-` terminals together at a single ideal ground node (`termination=0`) and reverses the secondary segment list (flipping Port-2 $S_{21}$ sign on `T13`/`T14`). |
| **8** | **Native ASITIC `s11` scattering conversion bug** | All asymmetric 2-port coils if native `2PORT S` is exported directly | `vendor/asitic/src/two_port_output.cpp:71–93` multiplies `(Y0 - y22)` by `(Y0 + y22)` instead of `(Y0 + y11)` in `s11`'s numerator. Always compute $S$ from the canonical 2×2 $Y$-matrix (as done in this study). |

---

## 5. Actionable RFIC Design Guidelines & ASITIC Upgrade Roadmap

### 5.1 Practical Guidelines for RFIC Designers Using `reASITIC`

| Design Task / Regime | Recommended `reASITIC` Setting | Expected Accuracy vs. Full-Wave ADS | Recommendation |
|---|---|---|---|
| **Rapid synthesis & geometry sweeps** of planar spirals (`SQ, SP, SYMSQ`) on RF/CMOS Si (`10–50 Ω·cm`, $f \le 0.4 f_{SR}$) | **`EDDY OFF`**, `W=2.0–2.5 µm, T=1.0 µm` | $L$: **±1–3%**, $R$: **±5–10%**, $Q_{1,\max}$: **±5–15%** | **Use `reASITIC` freely** (10–100× faster than ADS cold runs); apply a **`-12%` to `-20%` $f_{SR}$ safety derating** for thick metals ($t \ge 1.2\;\mu\text{m}$). |
| **Tight-spacing high-$L$ spirals** ($t/S \ge 0.8$, $N \ge 4$) | `EDDY OFF`, `fft ≥ 256` | $L, Q_{1,\max}$: **±1–4%**, $f_{SR}$: **`+16%` to `+25%` high** | Good for $L$ & peak $Q$; **verify $f_{SR}$ and above-band isolation in ADS Momentum MW**. |
| **mmWave 1-turn loops / interconnects** (`10–60 GHz`, $\ell > 0.1\lambda_{\text{eff}}$) | `EDDY OFF`, `W ≤ 1.5, T ≤ 0.5` | $L$: **±1–4%**, $Q$: **up to `+100%` high** | Use `reASITIC` for initial $L$ sizing only; **mandatory full-wave ADS MW / FEM sign-off for $Q$ and loss**. |
| **2-winding transformers & baluns** (`TRANS`, `BALUN`) | `CALCTRANS`, `EDDY OFF` | $L_1, L_2, k$ at $f \le 0.3 f_{SR}$: **±2–13%** | Use for first-pass turns ratio & $k$; **mandatory 4-port ADS MW sign-off** for floating differential $Q_d$, phase balance, and $f_{SR}$. |
| **Heavily doped substrates** ($\rho \le 0.1\;\Omega\cdot\text{cm}$ bulk, e.g. `1 mΩ·cm` p++ Si) | **Do NOT trust `EDDY ON`** | `T03`: $L$ `+40%`, $Q$ `+131%–295%` | **Mandatory full-wave ADS Momentum MW** (note: even **ADS Momentum RF** misses `1 mΩ·cm` eddy screening by `29%`!). |
| **Multi-metal stacked coils (`MMSQ`) & `SYMPOLY` crossovers** | Always inspect exported GDSII + run DRC! | `T10` $Q$: `-49%`; `T06` `SYMPOLY`: layout short | **Never tape out `SYMPOLY` or `MMSQ` without DRC + 3D layout EM sign-off** (and add physical connecting vias to `MMSQ`). |

### 5.2 Prioritized Roadmap for Next-Generation `reASITIC` Physics Upgrades

*(Strictly as an optional modern solver mode, preserving 100% legacy ASITIC parity as the default.)*

1. **Priority 1 — 3D Thick-Metal Sidewall Capacitance (`potential.cpp`)**: Add vertical sidewall charge panels (or analytical thick-strip lateral capacitance correction) for same-layer conductors. Eliminates the single largest universal bias (**`+17.2%` median $f_{SR}$ error**) across all foundry RF stacks.
2. **Priority 2 — Fix Thickness-Filament Z-Distribution (`filaments.cpp:63`)**: Restore the missing `* layer_thickness` multiplier on `(zi+1)/(nz+1)` and apply geometric (Chebyshev/exponential) skin-depth grading in both width and thickness. Directly fixes `T10` (`MMSQ`), `T07` (`W=18 µm`), and `T11`–`T13` (`10–40 GHz` $Q$ overprediction).
3. **Priority 3 — Complex Eddy-Current Green's Function (`green.cpp`, `eddy.cpp`)**: Fix the 1-layer `reflection` kernel bug AND retain **both** the imaginary (loss $\Delta R$) and real (inductive image screening $-\Delta L$) parts of the TE magnetic reflection coefficient $R_{\text{TE}}(k,\omega)$, properly normalized for finite-length segments. Unlocks accurate modeling down to `1 mΩ·cm` p++ silicon.
4. **Priority 4 — Full 4-Port Transformer Matrix & Layout-Overlap DRC Check**: Expose a true 4-port `(P1+, P1-, P2+, P2-)` solver mode alongside legacy grounded `CALCTRANS`, emit physical via arrays inside `MMSQUARE`, and run a fast 2D SAT polygon-overlap check on exported GDS to flag creator crossover shorts like `T06` (`SYMPOLY`) immediately in the UI.
5. **Priority 5 — Optional Quasi-Retarded PEEC ($e^{-jkr}$)**: Multiply off-diagonal filament mutual inductances and potential coefficients by the phase-retardation factor $e^{-j k_{\text{eff}} r_{ij}}$ to extend accurate modeling past $\ell = \lambda_{\text{eff}}/10$ into the mmWave regime (`T11`, `T18`).

---

## 6. Validation of Pure-Maxwell Physics Mode (`set_physics_mode(1)`)

To resolve the four core quasi-static & eddy-current defects identified in §4 (#1, #2, #3, and #8) without compromising 100% legacy 1999 ASITIC parity, `reASITIC` now provides an opt-in **Pure-Maxwell Physics Mode** (`_set_physics_mode(1)`, `REASITIC_PHYSICS_MODE=1`, or the **"Enhanced 3D Physics (ADS-verified)"** UI toggle; default `off`, forced `off` whenever `reference_numerics(1)` is active, and `vendor/*` untouched):

1. **Exact Thickness-Filament Z-Spacing & Pythagorean GMD (`filaments.cpp`, `parallel.cpp`)**: Restores centered vertical sub-filaments `z = z_bot + ((zi + 0.5)/nz) * t` across the full metal thickness and fixes a companion 1999 ASITIC sign bug in `parallel.cpp` (`sqrt(ysep^2 - sep^2)` instead of `sqrt(sep^2 + ysep^2)`, which previously triple-counted `dz^2`).
2. **Exact 3D Equipotential Conducting-Slab Layered Electrostatics + Ewald Open-Wafer Split (`port_potential.py`, `potential.cpp`)**: Replaces the zero-thickness 2D sheet Green's function and finite-box Neumann DC term with the exact Galerkin projection of the N-layer Maxwell electrostatic Green's function (with semi-infinite `TOP OPEN MATERIAL=AIR` upper boundary) onto the real-weighted equipotential conducting-slab basis `f_a(z) = w_b δ(z_b) + w_t δ(z_t) + (w_i/t)·1_[z_t,z_b]`, split smoothly via Ewald (`σ = 0.1·min(W,H)`) into high-$k$ FFT + exact infinite-wafer low-$k$ Hankel integration. Reduces identically to `1 / (k·(Y_down + Y_up + y_m k t))` on lossless dielectrics and is strictly symmetric and unconditionally passive (`Re(Y) > 0, Im(Y) > 0`) across all same-layer and cross-layer lossy silicon/oxide pairs (verified on `BiCMOS` `MSUB` vs. `M3`).
3. **Exact 3D N-Layer TE Sommerfeld Eddy-Current Impedance (`portable_green.cpp`, `solver.cpp`)**: Replaces legacy `add_eddy_square` / `fold_eddy_segments` with upward Wait/Sommerfeld recursion for complex $R_{\text{TE}}(k;\omega)$ through arbitrary $N$ conductive substrate layers and 4×2 Gauss-Legendre finite-segment Hankel integration, capturing both eddy loss ($\Delta R > 0$) and inductive image screening ($\Delta L < 0$) identically for 1, 2, or $N$ layers without the legacy 1-layer blow-up.
4. **Exact 2-Port `S11` Scattering Formula (`two_port_output.cpp`, `pi_shunts.cpp`)**: Replaces `(Y0 - y22)(Y0 + y22)` with exact `(Y0 - y22)(Y0 + y11)` in `S11`'s numerator.

### 6.1 Headline Cohort Medians: Legacy ASITIC vs. Pure-Maxwell Physics Mode (vs. Keysight ADS Momentum MW)

| Benchmark Cohort | $N$ | Median $\|C_{s1}/k\|$ Err | Median $\|Q_{1,\max}\|$ Err | Median $\|Q_{d,\max}/Q_2\|$ Err | Median $\|f_{SR,1}\|$ Err (Signed) | Median $\|R_{\text{qs}}\|$ Err | Median Mean $E_S$ ($f \le f_{SR}$) |
|---|---:|---:|---:|---:|---:|---:|---:|
| **All 18 structures** (`T01`–`T18`) | 18 | `8.56%` → **`1.08%`** | `15.93%` → **`9.83%`** | `23.11%` → **`10.90%`** | `21.48%` (`+16.43%`) → **`10.19%` (`+9.16%`)** | `5.48%` → **`5.38%`** | `6.87%` → **`5.33%`** |
| **17 physical structures** (excl. `T06` layout short) | 17 | `7.97%` → **`1.17%`** | `15.70%` → **`9.29%`** | `21.96%` → **`9.22%`** | `19.35%` (`+16.82%`) → **`9.77%` (`+9.25%`)** | `5.36%` → **`4.79%`** | `6.22%` → **`5.12%`** |
| **16 clean standard-$\rho$** (excl. `T03`, `T06`) | 16 | `8.56%` → **`1.17%`** | `14.36%` → **`9.83%`** | `21.08%` → **`10.90%`** | `21.48%` (`+17.22%`) → **`10.19%` (`+9.35%`)** | `5.01%` → `5.38%` | `5.58%` → **`5.33%`** |

### 6.2 Complete 18-Structure Before-vs-After Comparison (`reASITIC` Legacy → Physics Mode vs. Keysight ADS Momentum MW)

| ID | Stack | $L_{\text{qs}}$ (Old → New) | $R_{\text{qs}}$ (Old → New) | $C_{s1}$ / $k$ (Old → New) | $Q_{1,\max}$ (Old → New) | $Q_{d,\max}$ / $Q_2$ (Old → New) | $f_{SR,1}$ (Old → New) | Mean $E_S \le f_{SR}$ (Old → New) | Max $\sigma_1(S)$ |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **T01** | SG13G2 | -0.3% → -2.7% | +6.6% → +12.2% | -9.7% → **+0.3%** | +5.8% → -10.6% | +24.3% → **-5.1%** | +10.1% → **+5.8%** | 3.4% → 3.9% | 0.99675 |
| **T02** | GF180D | +0.6% → **-0.1%** | +5.6% → **+4.8%** | -8.0% → **+0.5%** | -4.0% → -10.4% | -11.0% → -12.8% | +22.8% → **+9.1%** | 7.5% → **5.6%** | 0.99784 |
| **T03** | CMOS (`1 mΩ·cm`) | +25.4% → **+0.0%** | -38.9% → **+3.3%** | -3.6% → **+0.6%** | +294.7% → **-6.3%** | +464.4% → **-6.9%** | -16.9% → **+3.6%** | 28.9% → **3.8%** | 1.00000 |
| **T04** | SG13G2 | -2.7% → -5.5% | +5.4% → +12.5% | -10.3% → **-1.2%** | +19.2% → **-7.9%** | +61.2% → **+5.6%** | +13.3% → **+9.2%** | 4.9% → 6.3% | 0.99787 |
| **T05** | SG13G2 | -1.5% → -4.2% | -1.0% → +4.2% | -11.3% → **-1.2%** | +13.0% → **-5.7%** | +40.7% → **+5.2%** | +17.2% → **+12.3%** | 6.2% → 6.8% | 0.99637 |
| **T06\*** | SG13G2 (short) | +91.2% → +86.3% | -12.0% → -6.7% | -9.3% → **+0.3%** | +92.0% → +57.9% | +159.7% → +90.8% | -32.4% → -35.2% | 48.7% → 49.3% | 0.99708 |
| **T07** | SG13G2 | -2.2% → -4.2% | +31.9% → +40.6% | -12.0% → **-0.4%** | -15.7% → -26.9% | -10.2% → -25.9% | +21.5% → **+15.8%** | 8.1% → 8.9% | 0.99265 |
| **T08** | SG13G2 | +0.2% → -2.0% | +0.2% → +1.8% | -9.1% → **-0.7%** | -0.1% → -9.3% | +6.1% → -12.6% | +16.4% → **+10.3%** | 3.4% → 3.7% | 0.99626 |
| **T09** | GF180D | +0.3% → **-0.4%** | -0.3% → **-0.4%** | -6.2% → **-1.0%** | +3.4% → **-0.1%** | +1.6% → **-0.9%** | +25.2% → **+10.2%** | 4.4% → **2.9%** | 0.99840 |
| **T10** | SG13G2 (`MMSQ`) | -11.5% → **-6.1%** | +29.9% → +36.9% | -18.0% → **-1.9%** | -48.7% → **-47.0%** | -50.9% → **-48.0%** | +22.4% → +23.4% | 14.8% → **13.0%** | 0.99668 |
| **T11** | SG13G2 (60G) | -1.2% → -6.1% | -6.1% → **-2.3%** | -5.6% → **+3.7%** | +111.7% → **+62.7%** | +96.8% → **+64.8%** | — | 2.6% → 3.6% | 0.99817 |
| **T12** | SG13G2 (Wire) | +3.7% → -4.2% | -4.7% → **-1.8%** | +1.9% → +9.9% | +114.9% → **+47.9%** | +122.7% → **+48.4%** | — | 1.2% → 1.5% | 0.99972 |
| **T13** | SG13G2 (Coupled) | +2.4% → -5.5% | +2.4% → +6.0% | +5.9% → +6.9% ($k$) | +102.3% → **+50.1%** | +106.5% → **+53.6%** | — | 4.6% → 4.9% | 0.99108 |
| **T14** | SG13G2 (`TRANS`) | +1.2% → -1.4% | -0.5% → +4.3% | +4.3% → +7.7% ($k$) | +16.2% → **-8.7%** | +22.0% → **-5.8%** | -42.2% → -47.4% | 46.8% → 54.5% | 0.97799 |
| **T15** | SG13G2 (`BALUN`) | -1.9% → -4.9% | -8.6% → **-7.9%** | +2.7% → +6.1% ($k$) | +22.3% → **-1.2%** | +20.2% → **-9.2%** | +26.1% → **+17.9%** | 9.6% → 10.5% | 0.97381 |
| **T16** | BiCMOS (`0.1 Ω·cm`) | +0.7% → -1.2% | +9.3% → +10.5% | -14.9% → **+0.9%** | -2.4% → -12.2% | -5.8% → -16.0% | +24.8% → **+4.3%** | 13.4% → **5.1%** | 0.99855 |
| **T17** | BiCMOS (`SYMSQ`) | -0.8% → -2.7% | +0.4% → +2.0% | -13.2% → **+0.9%** | +4.1% → -7.9% | +10.9% → **-3.5%** | +15.9% → **+2.1%** | 13.1% → **5.5%** | 0.99919 |
| **T18** | SG13G2 (`300 µm`) | +0.1% → -2.5% | +3.3% → +6.9% | -2.5% → **+1.6%** | +0.8% → -7.9% | +16.8% → **-2.4%** | +11.6% → **+9.3%** | 4.4% → 5.1% | 0.99441 |

*Notes*: All **18/18 structures are strictly passive** ($\max \sigma_1(S) = 1.00000$). The small `-2%` to `-4%` downward shift in $L_{\text{qs}}$ on `SG13G2` thick `3 µm` `TM2` structures reflects true mesh convergence removing legacy ASITIC's `+3.5%–4.6%` `filaments`/`parallel` error cancellation (verified against exact Rosa-PEC on `T12`: `0.15120 → 0.15103 → 0.15096 nH` as $T: 3 \to 1 \to 0.5\;\mu\text{m}$ vs. Rosa `0.15127 nH`). Remaining large outliers (`T06` `SYMPOLY` layout short, `T14` lumped `CALCTRANS` ground junction, and `T11`–`T13` >40 GHz radiation) are topological/full-wave effects outside quasi-static PEEC (§4 #4, #6, #7).

### 6.3 Four-Decade Substrate Eddy-Current Validation (`50 → 10 → 0.1 → 0.001 Ω·cm` @ 5 GHz)

| Case & Substrate $\rho$ | Mode | $L_{\text{eff}}$ @ 5G (nH, Err) | $R_{\text{eff}}$ @ 5G ($\Omega$, Err) | $Q_1$ @ 5G (Err) | $Q_{1,\max}$ Err | $f_{SR,1}$ Err | Mean $E_S \le f_{SR}$ |
|---|---|---:|---:|---:|---:|---:|---:|
| **`T01`** SG13G2 (`50/20 Ω·cm`) | ADS MW | `1.634` | `2.32` | `17.67` | — | — | — |
| | Legacy `EDDY ON m1` | `1.613` (-1.3%) | `3.89` (+68.2%) | `11.36` (-35.7%) | -30.2% | +10.1% | 3.63% |
| | **Physics Mode** | `1.570` (-3.9%) | `2.72` (+17.4%) | `14.94` (-15.4%) | -10.6% | **+5.8%** | 3.93% |
| **`T02`** GF180D (`10 Ω·cm`) | ADS MW | `1.672` | `5.82` | `6.19` | — | — | — |
| | Legacy `EDDY ON m1 [0,0]` | `1.672` (-0.0%) | `8.19` (+40.8%) | `4.98` (-19.6%) | -18.4% | +22.7% | 7.72% |
| | **Physics Mode** | `1.650` (-1.3%) | `6.52` (+12.1%) | `5.64` (-8.9%) | -10.4% | **+9.1%** | **5.61%** |
| **`T16`** BiCMOS (`10 + 0.1 Ω·cm`) | ADS MW | `1.627` | `2.42` | `8.81` | — | — | — |
| | Legacy `EDDY ON m1 / m2` | `1.653 / 1.668` | `5.06 / 19.55` (+109% / +707%) | `6.62 / 2.22` (-25% / -75%) | -24.6% / -74.7% | +24.8% / +16.9% | 13.53% / 22.75% |
| | **Physics Mode** | `1.584` (-2.7%) | `3.17` (+31.0%) | `7.75` (-11.9%) | -12.2% | **+4.3%** | **5.08%** |
| **`T17`** BiCMOS `SYMSQ` (`0.1 Ω·cm`) | ADS MW | `1.007` | `2.54` | `9.18` | — | — | — |
| | Legacy `EDDY ON m2` | `1.006` (-0.1%) | `11.37` (+348.2%) | `2.49` (-72.9%) | -74.0% | +10.8% | 20.95% |
| | **Physics Mode** | `0.971` (-3.6%) | `2.77` (+9.3%) | `8.45` (-8.0%) | **-7.9%** | **+2.1%** | **5.53%** |
| **`T03`** CMOS (`0.001 Ω·cm` p++) | ADS MW | `1.142` | `13.19` | `2.44` | — | — | — |
| | Legacy `EDDY OFF / m1 [0,0]` | `1.600 / 1.601` (+40%) | `5.47 / 9.43` (-59% / -29%) | `8.03 / 4.82` (+229% / +98%) | +294.7% / +130.8% | -16.9% / -17.2% | 28.90% / 26.59% |
| | **Physics Mode** | **`1.125` (-1.5%)** | **`13.87` (+5.2%)** | **`2.29` (-6.2%)** | **`-6.3%`** | **`+3.6%`** | **`3.75%`** |

---

## 7. Reproducibility & Archived Benchmark Artifacts

All inputs, scripts, raw solver outputs, Touchstone S-parameters, and figures are archived under `benchmarks/ads-accuracy/`:

- `benchmarks/ads-accuracy/cases.json` — Complete 18-structure manifest (`T01`–`T18`)
- `benchmarks/ads-accuracy/generate_testbenches.py` — Programmatic `.tek` → `.ltd` converter + `web/gds.mjs` GDSII & ADS 7-file generator
- `benchmarks/ads-accuracy/run_reasitic.py` — Parallel `reASITIC` sweep runner + canonical Y/S/Pi/Transformer extractor
- `benchmarks/ads-accuracy/check_asitic_parity.py` — Live original `asitic.linux.2.2` parity spot-checker
- `benchmarks/ads-accuracy/run_ads_remote.py` — Remote Keysight ADS 2024u2.1 Momentum MW/RF & 3D FEM orchestrator
- `benchmarks/ads-accuracy/analyze_and_plot.py` — Apples-to-apples metric engine & figure generator
- `benchmarks/ads-accuracy/results/comparison_metrics.json` — Complete numerical comparison database
- `benchmarks/ads-accuracy/results/{reasitic,ads}/` — Full Touchstone `.s2p`/`.s4p`/`.s1p`, JSON, and raw ADS CITIFILE archives
- `benchmarks/ads-accuracy/figures/fig{1..6}_*.png` — All 6 publication-quality 200-DPI figures
