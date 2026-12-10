# SkyWater SKY130 Stackup Provenance (`sky130A.tek` & `sky130B.tek`)

## Generated Technology Files
- `web/technology/sky130A.tek` — SkyWater 130 nm CMOS, 1P5M + `li1` (`METAL5`, `MIM`, no `RERAM`)
- `web/technology/sky130B.tek` — SkyWater 130 nm CMOS, 1P5M + `li1` + ReRAM (`METAL5`, `MIM`, `RERAM`)

## Authoritative Upstream Repositories & Pinned Commits

| Repository | Pinned Commit SHA | Commit Date | License |
| --- | --- | --- | --- |
| `https://github.com/fossi-foundation/open-pdks` | `bb8c82ecc7a9750faabeea98d5ca13e76e4ae744` | 2026-11-04 | Apache-2.0 |
| `https://github.com/google/skywater-pdk` | `7198cf647113f56041e02abf3eb623692820c5e1` | 2023-05-29 | Apache-2.0 |
| `https://github.com/google/skywater-pdk-libs-sky130_fd_pr` | `f62031a1be9aefe902d6d54cddd6f59b57627436` | 2021-12-10 | Apache-2.0 |
| `https://github.com/RTimothyEdwards/capiche` | `85905e8810982bd89966cbf8b7e9d3fd1e922d42` | 2023-07-26 | Apache-2.0 |

## Archived Reference Files (`pdk-sources/sky130/`)
- From `fossi-foundation/open-pdks@bb8c82ecc7a9750faabeea98d5ca13e76e4ae744`:
  - `sky130.tech` (`sky130/magic/sky130.tech`)
  - `sky130-extract.tech` (`sky130/magic/sky130-extract.tech`) — exact layer `height`/thickness tables for both `!RERAM` (`sky130A`) and `RERAM` (`sky130B`), sheet resistances, and contact/via resistances
  - `sky130.json` (`sky130/sky130.json`)
- From `google/skywater-pdk@7198cf647113f56041e02abf3eb623692820c5e1`:
  - `02-mins.csv`, `04-physical.csv` (`docs/rules/assumptions/`)
  - `rcx.rst`, `rcx-all.tsv`, `resistance-values.tsv`, `capacitance-parallel.tsv` (`docs/rules/rcx/`)
  - `metal_stack.svg` (`docs/_static/metal_stack.svg`) — official SkyWater cross-section diagram with dielectric thicknesses and permittivities
  - `p035-li.csv`, `p035-ct.csv`, `p038-m1.csv`, `p039-via.csv`, `p040-m2.csv`, `p041-via2.csv`, `p042-m3.csv`, `p042-via3.csv`, `p044-m4.csv`, `p044-via4.csv`, `p044-m5.csv` (`docs/rules/periphery/`)
- From `google/skywater-pdk-libs-sky130_fd_pr@f62031a1be9aefe902d6d54cddd6f59b57627436`:
  - `res_typical__cap_typical.spice` (`models/r+c/res_typical__cap_typical.spice`) — official typical-corner SPICE sheet and via resistances
- From `RTimothyEdwards/capiche@85905e8810982bd89966cbf8b7e9d3fd1e922d42`:
  - `metal_stack_sky130A.py` (`sky130A/metal_stack_sky130A.py`)
  - `metal_stack_sky130B.py` (`sky130B/metal_stack_sky130B.py`)

## Why Two Files: `sky130A.tek` vs `sky130B.tek`
Per `open-pdks/sky130/Makefile.in` (`SKY130A_DEFS` vs `SKY130B_DEFS`), `sky130-extract.tech` lines 80–130 & 197–201, and `capiche/sky130B/metal_stack_sky130B.py`, **`sky130A` and `sky130B` differ physically in their BEOL metal stack**:
- `sky130B` enables `-DRERAM`, placing the ReRAM module between `met1` and `met2`.
- This increases `via1` height from `0.27 µm` (`sky130A`) to `0.565 µm` (`sky130B`, `+0.295 µm`), raises `met2`–`met5` elevations by `+0.295 µm`, and increases `via1` resistance from `4.5 Ω` (`sky130A`) to `9.0 Ω` (`sky130B`).

## Stackup Parameter Summary & Unit Conversions

### Dielectric Layers (`<layer>`)
| Layer | Material | `rho` (Ω·cm) | `t` (µm) | `eps` | Source & Notes |
| --- | --- | --- | --- | --- | --- |
| `<layer> 0` | Bulk P-Si substrate | `15` | `725` | `11.9` | `assumptions.rst` Table 3a `NWBCONC = 8.0e14 cm⁻³` (`ρ ≈ 16.6 Ω·cm`; nominal 10–20 Ω·cm 200 mm P-type wafer, `t = 725 µm`). `eddy = 0`. |
| `<layer> 1` | BEOL oxide (`FOX`..`TOPOX`) | `1e10` | `6.7211` (`A`) / `7.0161` (`B`) | `4.0` (`A`) / `4.1` (`B`) | `met5_bot + met5_t(1.26) + topox(0.09)`. Encompasses `FOX`(3.9), `PSG`(3.9), `LINT`(7.3, 0.075 µm), `NILD2`(4.05), `NILD3`(4.5 / 3.5 sw), `NILD4`(4.2 / 3.5 sw), `NILD5`(4.1), `NILD6`(4.0), `TOPOX`(3.9). Series harmonic mean is `4.07` (`A`) / `4.09` (`B`); `platecap` to substrate implies `3.83–4.01` (`A`) and `4.13–4.21` (`B`). All metals reside in `<layer> 1` so ASITIC `d` and eddy heights reference `z = 0` (Si top). |
| `<layer> 2` | `TOPNIT` SiN passivation | `1e10` | `0.54` | `7.5` | `metal_stack.svg` & `metal_stack_sky130A.py` (`topnit` over `topox`/`met5`). |
| `<layer> 3` | Air | `1e10` | `50` | `1.0` | Bare die / wirebond stack (excludes optional WLCSP polyimide `PI1`). |

### Metal Layers (`<metal>`)
| Index | Name | `rsh` (mΩ/□) | `t` (µm) | `d` `sky130A` (µm) | `d` `sky130B` (µm) | `wmin` (µm) | `smin` (µm) | Primary Sources |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | `li1` | `12200` | `0.10` | `0.9361` | `0.9361` | `0.17` | `0.17` | `rl1=12.2 Ω/□` (`res_typical__cap_typical.spice`; Magic/RCX doc `12800`); `li.1`/`li.3` |
| 1 | `met1` | `125` | `0.36` | `1.3761` | `1.3761` | `0.14` | `0.14` | `rm1=0.125 Ω/□`; `m1.1`/`m1.2` |
| 2 | `met2` | `125` | `0.36` | `2.0061` | `2.3011` | `0.14` | `0.14` | `rm2=0.125 Ω/□`; `m2.1`/`m2.2` |
| 3 | `met3` | `47` | `0.845` | `2.7861` | `3.0811` | `0.30` | `0.30` | `rm3=0.047 Ω/□`; `m3.1`/`m3.2` |
| 4 | `met4` | `47` | `0.845` | `4.0211` | `4.3161` | `0.30` | `0.30` | `rm4=0.047 Ω/□`; `m4.1`/`m4.2` |
| 5 | `met5` | `28.5` | `1.26` | `5.3711` | `5.6661` | `1.60` | `1.60` | `rm5=0.0285 Ω/□` (Magic/RCX doc `29`); `m5.1`/`m5.2` |

### Via Layers (`<via>`)
| Index | Name | Bottom → Top | `r` (Ω/via) | `width` (µm) | `space` (µm) | `overplot1` (µm) | `overplot2` (µm) | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | `mcon` | `li1` → `met1` | `9.3` | `0.17` | `0.19` | `0.005` | `0.03` | `rcl1=9.3 Ω` (`sky130_fd_pr` & `sky130-extract.tech`; `resistance-values.tsv` swaps `mcon`/`pc`). `ct.4=0.000 µm` clamped to 1 SkyWater drawn grid (`GSF=0.005 µm`) because native ASITIC rejects `overplot1 <= 0`. |
| 1 | `via1` | `met1` → `met2` | `4.5` (`A`) / `9.0` (`B`) | `0.15` | `0.17` | `0.055` | `0.055` | `rcvia=4.5 Ω` (`A`), `sky130-extract.tech` `#ifdef RERAM contact m2c 9000` (`B`); `via.1a`/`via.2`/`via.4a`/`m2.4` |
| 2 | `via2` | `met2` → `met3` | `3.41` | `0.20` | `0.20` | `0.04` | `0.065` | `rcvia2=3.41 Ω`; `via2.1a`/`via2.2`/`via2.4`/`m3.4` |
| 3 | `via3` | `met3` → `met4` | `3.41` | `0.20` | `0.20` | `0.06` | `0.065` | `rcvia3=3.41 Ω`; `via3.1`/`via3.2`/`via3.4`/`m4.3` |
| 4 | `via4` | `met4` → `met5` | `0.38` | `0.80` | `0.80` | `0.19` | `0.31` | `rcvia4=0.38 Ω`; `via4.1`/`via4.2`/`via4.4`/`m5.3` |

## Verification Summary (Live ASITIC 2.2 vs reASITIC `--portable-all`)
- `parseTechnology` (`web/technology.mjs`): 0 errors, 0 warnings on both `sky130A.tek` and `sky130B.tek`.
- Square spirals (`Sq`, `LMAT`, `CAP`, `PI2`, `EDDY`) @ 2.0 GHz (`CELL 50 5 1`, `CCELL 50 20`):
  - `sky130A_met5_sq` (`LEN=200, W=10, S=3, N=3.5, METAL=MET5, EXIT=MET4`): `L=3.194 nH`, `R=6.662 Ω`, `Q1=5.229`, `C=158.0 fF`, `f_res=9.82 GHz`; max error vs live ASITIC = `0.293%` (`LMAT`/`EDDY` `0.0000%`, `CAP` `0.0002%`).
  - `sky130A_met4_sq` (`LEN=160, W=8, S=3, N=3, METAL=MET4, EXIT=MET3`): `L=2.052 nH`, `R=9.479 Ω`, `Q1=2.599`, `C=128.7 fF`, `f_res=13.60 GHz`; max error vs live ASITIC = `0.283%`.
  - `sky130B_met5_sq` (identical `met5` coil on ReRAM stack): `L=3.194 nH`, `R=6.665 Ω`, `Q1=5.235`, `C=155.4 fF`, `f_res=9.89 GHz`; max error vs live ASITIC = `0.137%`.
