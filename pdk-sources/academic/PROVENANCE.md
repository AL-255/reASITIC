# Academic / Predictive Open PDKs — Upstream Stackup Provenance

This directory archives authoritative upstream interconnect specifications used to derive the ASITIC technology files:

- [`web/technology/asap7.tek`](../../web/technology/asap7.tek) — **ASAP7** (7 nm FinFET, 9 routing metals `M1`–`M9`)
- [`web/technology/freepdk45.tek`](../../web/technology/freepdk45.tek) — **FreePDK45** (45 nm Bulk CMOS, 10 metals `M1`–`M10`)
- [`web/technology/freepdk3d45.tek`](../../web/technology/freepdk3d45.tek) — **FreePDK3D45** (45 nm 3D Stacked Bulk CMOS, thinned 40 µm tier, 11 frontside metals `M1`–`M10` + `TM`)

---

## 1. ASAP7 (7 nm FinFET Predictive PDK, Release r1p7)

### Upstream Sources & Commit SHAs
1. **StarRC Interconnect Technology File (`asap07.itf.x1` + `Note.md`)**
   - Repository: `https://github.com/snishizawa/asap7_snps`
   - Commit SHA: `ec386fe9ed13f44ce39c993c2dbd57c0454f0180` (branch `main`, 2023-01-27)
   - Raw URLs:
     - `https://raw.githubusercontent.com/snishizawa/asap7_snps/ec386fe9ed13f44ce39c993c2dbd57c0454f0180/starrc/asap07.itf.x1` → archived as `asap07.itf.x1`
     - `https://raw.githubusercontent.com/snishizawa/asap7_snps/ec386fe9ed13f44ce39c993c2dbd57c0454f0180/starrc/Note.md` → archived as `asap7_snps_Note.md`
2. **Official ASU ASAP7 PDK r1p7 Design Rule Manual & Microelectronics Journal Paper**
   - Repository: `https://github.com/The-OpenROAD-Project/asap7_pdk_r1p7`
   - Commit SHA: `58d72c9d291e186a77468586ab0c43d8a21eda6a` (branch `main`, 2024-07-18)
   - Documents inspected:
     - `docs/asap7_drm_201207a.pdf` (Sections 2.3, 3.12–3.19: `M1`–`M9` width/spacing, `V1`–`V8` width/spacing/enclosure rules)
     - `docs/mej_paper_asap7.pdf` (L. T. Clark et al., *Microelectronics Journal*, vol. 53, pp. 105–115, July 2016)
3. **OpenROAD ASAP7 1x Unscaled Tech LEF & RC Extraction Parameters**
   - Repository: `https://github.com/The-OpenROAD-Project/OpenROAD-flow-scripts`
   - Commit SHA: `cd0fed1651cff4f16dc35b600e3e0b6479c304b5` (branch `master`)
   - Raw URLs:
     - `https://raw.githubusercontent.com/The-OpenROAD-Project/OpenROAD-flow-scripts/cd0fed1651cff4f16dc35b600e3e0b6479c304b5/flow/platforms/asap7/lef/asap7_tech_1x_201209.lef` → archived as `asap7_tech_1x_201209.lef`
     - `https://raw.githubusercontent.com/The-OpenROAD-Project/OpenROAD-flow-scripts/cd0fed1651cff4f16dc35b600e3e0b6479c304b5/flow/platforms/asap7/setRC.tcl` → archived as `asap7_setRC.tcl`
4. **ASAP7 BEOL DTCO Paper (Sheet Resistances, Via Resistances, Low-k Permittivity)**
   - V. Vashishtha, A. Dosi, L. Masand, and L. T. Clark, *"Design Technology Co-Optimization of Back End of Line Design Rules for a 7 nm Predictive Process Design Kit,"* IEEE ISQED 2017, pp. 149–154 (Table II: 2:1 aspect ratio Cu M1–M9, 1.1× via/IMD height with 10% hard mask, low-k ILD `εr = 2.9`, `Rsh = 1.20 / 0.77 / 0.50 / 0.36 Ω/□`, `Rvia = 17.2 / 11.8 / 8.2 / 6.3 Ω`).
   - Cross-checked with `https://github.com/siliconcompiler/lambdapdk/blob/main/lambdapdk/asap7/__init__.py` (via resistances `17.2 / 11.8 / 8.2 / 6.3 Ω`).

### Unit Conversions & Parameter Reconciliation
- **Length**: `1 nm = 0.001 µm`. All `t`, `d`, `wmin`, `smin`, `width`, `space`, `overplot1`, `overplot2` are in `µm`.
- **Elevations (`d`)**: Cumulative Z-heights from `asap07.itf.x1`:
  - FEOL/MOL below `M1`: `FOX_C (0.190) + ACTIVE (0.016) + FOX_B (0.160) + FOX_A (0.050) + GATE (0.020) + ILD_C (0.0346) + ILD_B (0.0050) = 0.4756 µm`.
  - Inter-metal dielectrics (`IMD1`–`IMD8`) match ISQED 2017 Table II (`1.1 × t_metal`): `0.0396 µm` (`M1`–`M3`), `0.0528 µm` (`M4`–`M5`), `0.0704 µm` (`M6`–`M7`), `0.0880 µm` (`M8`–`M9`).
  - `M9` sits at `d = 1.3408 µm`, `t = 0.080 µm` (top `1.4208 µm`), capped by `IMD9 = 0.215 µm` (`<layer> 1` total `1.6358 µm`, `εr = 2.9`), followed by `PASS1+PASS2 = 1.15 µm` (`εr = 4.2`), `PASS3 = 0.60 µm` SiN (`εr = 7.9`), and `Air = 50 µm` (`εr = 1.0`).
- **Sheet Resistance (`rsh` in `mΩ/□`)**: Converted from `Ω/□ × 1000` using Vashishtha ISQED 2017 Table II (`M1`–`M3: 1200`, `M4`–`M5: 770`, `M6`–`M7: 500`, `M8`–`M9: 360 mΩ/□`), corresponding to physically realistic 7 nm Cu+barrier effective resistivities (`4.32` → `2.88 µΩ·cm`). Note: `snishizawa/asap7_snps/starrc/asap07.itf.x1` lists a uniform placeholder `RPSQ=0.078 Ω/□` across `M1`–`M9` (which would imply `0.28 µΩ·cm` on 36 nm `M1`, 6× below bulk Cu) and `Note.md` states `ER=3.7` was borrowed from another process; therefore the official ISQED 2017 Table II sheet resistances and low-k `εr = 2.9` are used.
- **Substrate (`<layer> 0`)**: Standard 300 mm bulk P-type Silicon wafer (`t = 775 µm`, `ρ = 10 Ω·cm`, `εr = 11.9`, `eddy = 0`).
- **Chip Domain**: `256 × 256 µm`, `128 × 128` FFT (`2 µm/cell`), sized for scaled multi-GHz RF/mmWave inductors on `M9`/`M8`.

---

## 2. FreePDK45 (45 nm Predictive Bulk CMOS PDK, Version 1.4)

### Upstream Sources & Commit SHAs
1. **Official NCSU FreePDK45 Metal Layers & DRC Documentation**
   - URL: `https://eda.ncsu.edu/freepdk/freepdk45/` (WordPress API `https://eda.ncsu.edu/wp-json/wp/v2/pages/63`) → archived as `ncsu_freepdk45_page.txt`
   - Contains the official NCSU Metal Layers table (`Poly`, `M1`–`M10`, `ILD 1`–`ILD 9`, thicknesses, sheet resistances, `εr = 2.5` porous SiOCH per Arnal et al. IITC 2006, CVD W plug via resistances) and Calibre DRC rules (`METAL1..METALG`, `VIA1..VIA9`, `GRID = 2.5 nm`).
2. **NCSU FreePDK45 v1.4 Calibre xRC Stackup Profile (`calibrexRC.rul`)**
   - Mirror repository: `https://github.com/baichen318/FreePDK45`
   - Commit SHA: `a75cb116a3efd1d3ae05b695285452e6ffbc7ca5` (branch `main`, 2020-12-17)
   - Raw URL: `https://raw.githubusercontent.com/baichen318/FreePDK45/a75cb116a3efd1d3ae05b695285452e6ffbc7ca5/FreePDK45/ncsu_basekit/techfile/calibre/calibrexRC.rul`
   - Archived stackup header (lines 1–305: full `Z-COORD` dielectric/metal profile, `PEX PROFILE default`, `PEX THICKNESS`) as `freepdk45_calibrexRC_stackup.rul` (full file is 2.75 MB of generated capacitance polynomials).
3. **FreePDK45 Tech LEF & Encounter CapTable (`mflowgen/freepdk-45nm`)**
   - Repository: `https://github.com/mflowgen/freepdk-45nm`
   - Commit SHA: `d3be42a72ca6eabff54a4f3be50c16613f69f1b6` (branch `master`, 2020-03-08)
   - Raw URLs:
     - `https://raw.githubusercontent.com/mflowgen/freepdk-45nm/d3be42a72ca6eabff54a4f3be50c16613f69f1b6/rtk-tech.lef` → archived as `freepdk45_rtk-tech.lef`
     - `https://raw.githubusercontent.com/mflowgen/freepdk-45nm/d3be42a72ca6eabff54a4f3be50c16613f69f1b6/rtk-typical.captable` → `PROCESS_VARIATION` header (lines 1–185) archived as `freepdk45_rtk-typical_header.captable` (full file is 624 KB).

### Unit Conversions & Parameter Notes
- All 3 upstream sources agree identically on `M1`–`M10` elevations (`0.37` to `10.09 µm`), thicknesses (`0.13` to `2.00 µm`), and sheet resistances (`380 / 250 / 210 / 75 / 30 mΩ/□` = `Ω/□ × 1000`).
- **BEOL Dielectric (`<layer> 1`)**: Total thickness `14.09 µm`, `εr = 2.5` (porous SiOCH), folding the thin `0.20 µm` `field_base_diel` (`εr = 3.9`) into `M1` elevation `d = 0.37 µm` so every metal `d` equals its exact `calibrexRC.rul` Z-coordinate above Si substrate top; topped by `Air` (`<layer> 2`, `50 µm`, `εr = 1.0`, matching `calibrexRC.rul` `Background Dielectric = 1`).
- **Substrate (`<layer> 0`)**: Nominal bulk P-type Silicon (`t = 725 µm`, `ρ = 10 Ω·cm`, `εr = 11.9`, `eddy = 0`).
- **Via Overplot Note**: Official NCSU FreePDK45 DRC allows `0 nm` via enclosure on `M4`–`M10` (`METALSMG.3`, `METALTNG.3`, `METALG.3 = 0 nm`). Original ASITIC strictly requires `overplot1 > 0` and `overplot2 > 0`; therefore `via3` uses `0.035 µm` (matching `Via3Array-0` in `rtk-tech.lef`) and `via4`–`via9` use `0.0025 µm` (1 manufacturing grid unit per `GRID.[1-26]`). Note also `rtk-tech.lef` rounds `M1` min width to `0.070 µm` and `via1` to `0.070 µm / 5 Ω` for Nangate standard-cell grids, whereas `freepdk45.tek` uses the official NCSU FreePDK45 Metal Layers table & DRC values (`M1 wmin = 0.065 µm`, `via1 = 0.065 µm / 6 Ω`).

---

## 3. FreePDK3D45 (45 nm 3D Stacked Bulk CMOS PDK, Version 1.1)

### Upstream Source
- **Official NCSU FreePDK3D45 Metal Layers, Stackup & 3D DRC Documentation**
  - URL: `https://eda.ncsu.edu/freepdk/freepdk3d45/` (WordPress API `https://eda.ncsu.edu/wp-json/wp/v2/pages/61`) → archived as `ncsu_freepdk3d45_page.txt`
  - Contains the complete official *Five-Tier Bulk Option* per-tier metal/ILD/TSV table (`Back Metal`, `BM Cap Oxide`, `40,000 nm` thinned `Substrate`, `Gate Oxide`, `Poly`, `M1`–`M10`, `ILD 1`–`ILD 9`, `TM Cap Oxide`, `Top Metal`, `VUP`, `VDN`, `VTT`) and all 3D DRC rules (`VUP.1–4`, `TM.1–3`, `VDN.1–6`, `BM.1–3`, `VTT.1–16`).

### Planar ASITIC Representation of the Multi-Tier 3D Stackup
NCSU FreePDK3D45 defines up to 5 stacked face-to-back bulk 45 nm tiers. Each thinned tier contains:
- **Backside bonding & TSVs (below active tier Si)**: `Back Metal (BM)` (`t = 1.0 µm`, `rsh = 60 mΩ/□`, `wmin/smin = 0.8 µm`), `BM Cap Oxide` (`t = 0.2 µm`, `εr = 2.5`), and `VDN`/`VTT` TSVs (`6.0 × 6.0 µm`, `space = 6.0 µm`, `R_VDN = 0.2 Ω`).
- **Thinned Silicon Tier (`<layer> 0`)**: `t = 40.0 µm` (`40,000 nm`), nominal `ρ = 10 Ω·cm`, `εr = 11.9` (silicon bulk permittivity; the NCSU HTML table repeats `2.5` in the permittivity column for Substrate, while specifying bulk 45 nm CMOS silicon), `eddy = 0`.
- **Frontside BEOL + 3D Top Bonding Interface (`<layer> 1`)**: Total thickness `15.09 µm`, `εr = 2.5` (porous SiOCH), hosting all 11 frontside metals (`M1`–`M10` identical to FreePDK45 plus `TM Cap Oxide = 1.0 µm` and `Top Metal TM` at `d = 13.09 µm`, `t = 1.0 µm`, `rsh = 60 mΩ/□`, `wmin/smin = 0.8 µm`, top at `14.09 µm`, matching the NCSU specification `VTT: from TM to BM Cap Oxide (14090 nm)` + `1.0 µm` top cap dielectric) and 10 vias (`via1`–`via9` plus `vup`: `width = 0.8 µm`, `space = 0.88 µm`, `R = 0.25 Ω`, `overplot1 = 0.0025 µm`, `overplot2 = 0.6 µm` per `TM.3`).
- **Ambient (`<layer> 2`)**: `Air`, `50 µm`, `εr = 1.0`.

Because ASITIC solves planar stratified media above a bottom reference plane (`z = 0`), `web/technology/freepdk3d45.tek` represents a **single thinned 3D tier** (capturing the 40 µm thinned silicon substrate physics and the full `M1`–`M10` + `VUP` + `TM` 3D-bonding BEOL stack, with backside `BM` and `VDN`/`VTT` TSVs located beneath `z = 0`).

---

## Archived Files in `pdk-sources/academic/`

| File | Upstream Source | Notes |
| --- | --- | --- |
| `asap07.itf.x1` | `snishizawa/asap7_snps` @ `ec386fe9` | Full 1× StarRC ITF for ASAP7 |
| `asap7_snps_Note.md` | `snishizawa/asap7_snps` @ `ec386fe9` | Author notes citing Vashishtha ISQED 2017 |
| `asap7_tech_1x_201209.lef` | `The-OpenROAD-Project/OpenROAD-flow-scripts` @ `cd0fed16` | Unscaled 1× ASAP7 tech LEF |
| `asap7_setRC.tcl` | `The-OpenROAD-Project/OpenROAD-flow-scripts` @ `cd0fed16` | OpenROAD ASAP7 layer & via R/C |
| `freepdk45_calibrexRC_stackup.rul` | `baichen318/FreePDK45` @ `a75cb116` | Lines 1–305 of `calibrexRC.rul` (`Z-COORD` & `PEX PROFILE`) |
| `freepdk45_rtk-tech.lef` | `mflowgen/freepdk-45nm` @ `d3be42a7` | FreePDK45 tech LEF (`M1`–`M10`, `via1`–`via9`) |
| `freepdk45_rtk-typical_header.captable` | `mflowgen/freepdk-45nm` @ `d3be42a7` | `PROCESS_VARIATION` section of `rtk-typical.captable` |
| `ncsu_freepdk45_page.txt` | `https://eda.ncsu.edu/freepdk/freepdk45/` | Official NCSU FreePDK45 Metal Layers & DRC text |
| `ncsu_freepdk3d45_page.txt` | `https://eda.ncsu.edu/freepdk/freepdk3d45/` | Official NCSU FreePDK3D45 Metal Layers & 3D DRC text |
