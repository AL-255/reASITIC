# ICsprout 55 nm CMOS (ICS55) Stackup Provenance (`icsprout55.tek`)

## Generated Technology File
- `web/technology/icsprout55.tek` — ICsprout 55 nm LLULP CMOS (`ICsprout_55LLULP_1P6M_5Ic_V1p1_TYP`: 1P6M `M1`–`M5` + `TM`/`T4M2` + `RDL`)

## Authoritative Upstream Repository & Pinned Commit

| Repository | Pinned Commit SHA | Commit Date | License |
| --- | --- | --- | --- |
| `https://github.com/openecos-projects/icsprout55-pdk` | `a90410c7261ea93774ec3fe680356db5f46cb151` | 2026-12-09 | Apache-2.0 |

## Archived Reference Files (`pdk-sources/ics55/`)
All files downloaded verbatim from `openecos-projects/icsprout55-pdk@a90410c7261ea93774ec3fe680356db5f46cb151`:
- `ICsprout55_TYP.itf` (`techfile/ICsprout55_TYP.itf`) — StarRC interconnect technology file with complete typical-corner dielectric thicknesses, permittivities, conductor thicknesses, `WMIN`/`SMIN`, `RPSQ`, and via `AREA`/`RPV`
- `ICsprout55_TYP.tech` (`techfile/ICsprout55_TYP.tech`) — Calibre/RCX interconnect stackup confirming exact bottom-up ordering from `FOXA Height = 0.0`
- `N551P6M.lef` (`prtech/techLEF/N551P6M.lef`) — P&R tech LEF with drawn metal widths/spacings, via spacings, and metal-over-via enclosures
- `icsprout55.layermap` (`techfile/icsprout55.layermap`) — GDS layer mapping
- `README.md` (`README.md`) — PDK overview confirming ICsprout 12-inch (300 mm) 55 nm pilot line

## Completeness Assessment
The public `icsprout55-pdk` repository publishes a **complete physical BEOL interconnect stackup** (`ICsprout55_TYP.itf`, `ICsprout55_TYP.tech`, `N551P6M.lef`) with all metal thicknesses, vertical dielectric thicknesses and permittivities, sheet resistances, via areas/resistances, and DRC rules. The only parameters not tabulated in the open collateral are the starting bulk silicon wafer resistivity and thickness, which are assigned standard SEMI M1 300 mm bulk CMOS values (`rho = 10 Ω·cm`, `t = 775 µm`, `eps = 11.9`) consistent with `gf180mcuD.tek` and ICsprout's 12-inch wafer line.

## Optical Shrink Handling (`HALF_NODE_SCALE_FACTOR = 0.9`)
Both `ICsprout55_TYP.itf` and `ICsprout55_TYP.tech` specify `HALF_NODE_SCALE_FACTOR = 0.9` (65 nm drawn shrunk 0.9× optically to 55 nm on silicon):
- Vertical layer thicknesses and heights in `.itf`/`.tech` are physical post-shrink silicon values.
- Lateral `WMIN`/`SMIN` and via `AREA` in `.itf` are physical post-shrink silicon values (`0.9 ×` drawn `N551P6M.lef` values; e.g., `M1`: `0.09 × 0.9 = 0.081 µm`, `TM`/`T4M2`: `0.40 × 0.9 = 0.36 µm`, `RDL`: `3.0 × 0.9 = 2.7 µm`, `VIA1` area `0.081² = 0.006561 µm²`, `T4V2` area `0.324² = 0.104976 µm²`, `RV` area `2.7² = 7.29 µm²`).
- `icsprout55.tek` uses physical post-shrink silicon dimensions directly from `ICsprout55_TYP.itf` (with via spacings and enclosures from `N551P6M.lef` consistently scaled by `0.9`).

## Stackup Parameter Summary & Unit Conversions

### Dielectric Layers (`<layer>`)
| Layer | Material | `rho` (Ω·cm) | `t` (µm) | `eps` | Source & Notes |
| --- | --- | --- | --- | --- | --- |
| `<layer> 0` | Bulk P-Si substrate | `10` | `775` | `11.9` | Nominal 300 mm (12-inch) SEMI M1 bulk Si wafer (`README.md`); `eddy = 0`. |
| `<layer> 1` | BEOL dielectric stack (`FOXA`..`PASS5`) | `1e10` | `6.405` | `3.68` | Referenced from `FOXA Height = 0.0` (bottom of STI): `RDL_bot(4.555) + RDL(1.45) + PASS5_topox(0.40) = 6.405 µm`. Spans `FOXA/FOXB/GOX`(4.0), `ILD1a`(7.0), `ILD1b`(4.0), low-k `IMD1`–`IMD5`(3.0) with etch-stop liners(5.0), `IMD7a`(7.0), `IMD7b1/b2`(4.0), `PASS1/3`(7.0), `PASS2/4/5`(4.0). `eps = 3.68` equals the series harmonic mean through top of `TM` (`3.684`; `3.60` below `TM`, `3.78` below `RDL`). All metals reside in `<layer> 1` so ASITIC `d` and eddy heights reference `z = 0`. |
| `<layer> 2` | `PASS6` SiN passivation | `1e10` | `0.60` | `7.0` | `ICsprout55_TYP.itf` (`PASS6 THICKNESS = 0.6, ER = 7`). |
| `<layer> 3` | Air | `1e10` | `50` | `1.0` | Free space above passivation. |

### Metal Layers (`<metal>`)
| Index | Name | ITF / LEF Layer | `rsh` (mΩ/□) | `t` (µm) | `d` (µm) | `wmin` (µm) | `smin` (µm) | Drawn LEF W/S (µm) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | `m1` | `M1` / `MET1` | `112.2` | `0.18` | `0.630` | `0.081` | `0.081` | `0.09 / 0.09` |
| 1 | `m2` | `M2` / `MET2` | `91.4` | `0.21` | `0.930` | `0.090` | `0.090` | `0.10 / 0.10` |
| 2 | `m3` | `M3` / `MET3` | `91.4` | `0.21` | `1.260` | `0.090` | `0.090` | `0.10 / 0.10` |
| 3 | `m4` | `M4` / `MET4` | `91.4` | `0.21` | `1.590` | `0.090` | `0.090` | `0.10 / 0.10` |
| 4 | `m5` | `M5` / `MET5` | `91.4` | `0.21` | `1.920` | `0.090` | `0.090` | `0.10 / 0.10` |
| 5 | `tm` | `TM` / `T4M2` | `23.9` | `0.90` | `2.905` | `0.360` | `0.360` | `0.40 / 0.40` |
| 6 | `rdl` | `RDL` / `RDL` | `15.1` | `1.45` | `4.555` | `2.700` | `1.800` | `3.00 / 2.00` |

### Via Layers (`<via>`)
| Index | Name | ITF / LEF Via | Bottom → Top | `r` (Ω/via) | `width` (µm) | `space` (µm) | `overplot1` (µm) | `overplot2` (µm) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | `v1` | `V1` / `VIA1` | `m1` → `m2` | `2.0` | `0.081` | `0.099` | `0.036` | `0.036` |
| 1 | `v2` | `V2` / `VIA2` | `m2` → `m3` | `2.0` | `0.081` | `0.099` | `0.036` | `0.036` |
| 2 | `v3` | `V3` / `VIA3` | `m3` → `m4` | `2.0` | `0.081` | `0.099` | `0.036` | `0.036` |
| 3 | `v4` | `V4` / `VIA4` | `m4` → `m5` | `2.0` | `0.081` | `0.099` | `0.036` | `0.036` |
| 4 | `tv` | `TV` / `T4V2` | `m5` → `tm` | `0.25` | `0.324` | `0.306` | `0.018` | `0.018` |
| 5 | `rv` | `RV` / `RV` | `tm` → `rdl` | `0.08` | `2.700` | `2.700` | `1.350` | `1.350` |

## Verification Summary (Live ASITIC 2.2 vs reASITIC `--portable-all`)
- `parseTechnology` (`web/technology.mjs`): 0 errors, 0 warnings.
- Square spirals (`Sq`, `LMAT`, `CAP`, `PI2`, `EDDY`) @ 5.0 GHz (`CELL 50 4/6 1`, `CCELL 50 20`):
  - `ics55_tm_sq` (`LEN=150, W=8, S=3, N=3, METAL=TM, EXIT=M5`): `L=1.841 nH`, `R=5.038 Ω`, `Q1=7.168`, `C=101.9 fF`, `f_res=16.15 GHz`; max error vs live ASITIC = `0.389%` (`LMAT`/`EDDY` `0.0000%`, `CAP` `0.0002%`).
  - `ics55_rdl_sq` (`LEN=200, W=12, S=4, N=3, METAL=RDL, EXIT=TM`): `L=2.266 nH`, `R=3.275 Ω`, `Q1=8.436`, `C=120.0 fF`, `f_res=13.59 GHz`; max error vs live ASITIC = `0.264%` (`LMAT`/`EDDY` `0.0000%`, `CAP` `0.0001%`).
