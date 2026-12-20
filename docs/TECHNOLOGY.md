# Technology stacks

[Overview](../README.md) · [Technology files](../web/technology/) · [Process sources](../pdk-sources/)

Alongside custom `.tek` file import, reASITIC ships **25 built-in process stackups** under
`web/technology/`—spanning 2 classic ASITIC reference processes, 19 foundry open-source PDKs
(IHP, SkyWater, ICsprout, GlobalFoundries GF180MCU), 1 silicon interposer, and 3 predictive /
academic PDKs. Every open-source PDK `.tek` file is verified against live original ASITIC 2.2
and reASITIC (`tests/gf180-technology.mjs`, `tests/open-pdk-stacks.mjs`).

| Category | Process / `.tek` File | Node / Platform | Metals | Dielectric / Substrate Layers | Top Metal (`t`, `Rsh`, `d`) |
|---|---|---|---:|---|---|
| **Reference** | `CMOS.tek` *(default)* | Sample CMOS | 5M (`M1`–`M5`) | 2L (Si 700 µm, Oxide) | `M5` (1.0 µm, 30 mΩ/□, 6.0 µm) |
| **Reference** | `BiCMOS.tek` | Sample BiCMOS | 3M (`MSUB`, `M2`, `M3`) | 3L (Si 600 µm, p+ 2 µm, Oxide) | `M3` (2.0 µm, 20 mΩ/□, 5.0 µm) |
| **Foundry RF & CMOS** | `ihp_sg13g2.tek` | IHP 130 nm SiGe BiCMOS | 7M (`M1`–`M5`, `TM1`, `TM2`) | 5L (Si 280.12 µm, EPI 3.75 µm, SiO₂, SiN, Air) | `TM2` (3.0 µm, 11 mΩ/□, 11.23 µm) |
| **Foundry RF & CMOS** | `ihp_sg13cmos5l.tek` | IHP 130 nm CMOS | 5M (`M1`–`M4`, `TM1`) | 5L (Si 286.95 µm, EPI 3.75 µm, SiO₂, SiN, Air) | `TM1` (2.0 µm, 18 mΩ/□, 5.40 µm) |
| **Foundry RF & CMOS** | `sky130A.tek` | SkyWater 130 nm CMOS | 6M (`LI1`, `MET1`–`MET5`) | 4L (Si 725 µm, SiO₂ 6.72 µm, SiN, Air) | `MET5` (1.26 µm, 28.5 mΩ/□, 5.37 µm) |
| **Foundry RF & CMOS** | `sky130B.tek` | SkyWater 130 nm + ReRAM | 6M (`LI1`, `MET1`–`MET5`) | 4L (Si 725 µm, SiO₂ 7.02 µm, SiN, Air) | `MET5` (1.26 µm, 28.5 mΩ/□, 5.67 µm) |
| **Foundry RF & CMOS** | `icsprout55.tek` | ICsprout 55 nm LLULP CMOS | 7M (`M1`–`M5`, `TM`, `RDL`) | 4L (Si 775 µm, low-k/SiO₂ 6.41 µm, SiN, Air) | `RDL` (1.45 µm, 15.1 mΩ/□, 4.56 µm) |
| **GF180MCU (`open_pdks`)** | `gf180mcuA.tek` | GlobalFoundries 180 nm (1P3M MIM) | 3M (`M1`–`M2`, `TM`) | 4L (Si 725 µm, SiO₂, SiN, Air) | `TM` (3.0 µm / 30kÅ, 8.3 mΩ/□) |
| **GF180MCU (`open_pdks`)** | `gf180mcuB.tek` | GlobalFoundries 180 nm (1P4M MIM) | 4M (`M1`–`M3`, `TM`) | 4L (Si 725 µm, SiO₂, SiN, Air) | `TM` (1.19 µm / 11kÅ, 40 mΩ/□) |
| **GF180MCU (`open_pdks`)** | `gf180mcuC.tek` | GlobalFoundries 180 nm (1P5M MIM) | 5M (`M1`–`M4`, `TM`) | 4L (Si 725 µm, SiO₂, SiN, Air) | `TM` (1.00 µm / 9kÅ, 40 mΩ/□) |
| **GF180MCU (`open_pdks`)** | `gf180mcuD.tek` | GlobalFoundries 180 nm (1P5M MIM) | 5M (`M1`–`M4`, `TM`) | 4L (Si 725 µm, SiO₂, SiN, Air) | `TM` (1.19 µm / 11kÅ, 40 mΩ/□) |
| **GF180MCU BEOL (×10)** | `gf180mcu_1p{2..6}m_{6,9,11,30}k.tek` | GlobalFoundries 180 nm (`inter_specs_3`) | 2M–6M (`M1`.., `TM`) | 4L (Si 725 µm, SiO₂, SiN, Air) | 6kÅ / 9kÅ / 11kÅ / 30kÅ `TM` |
| **Silicon Interposer** | `ihp_openint_m4tm2.tek` | IHP OpenIntM4TM2 Interposer | 4M (`M4`, `M5`, `TM1`, `TM2`) | 4L (Si 250 µm, SiO₂ 12.31 µm, SiN, Air) | `TM2` (3.0 µm, 11 mΩ/□, 7.81 µm) |
| **Predictive / Academic** | `freepdk45.tek` | NCSU FreePDK45 (45 nm) | 10M (`M1`–`M10`) | 3L (Si 725 µm, SiOCH 14.09 µm, Air) | `M10` (2.0 µm, 30 mΩ/□, 10.09 µm) |
| **Predictive / Academic** | `freepdk3d45.tek` | NCSU FreePDK3D45 (45 nm 3D Tier) | 11M (`M1`–`M10`, `TM`) | 3L (Thinned Si 40 µm, SiOCH 15.09 µm, Air) | `TM` (1.0 µm, 60 mΩ/□, 13.09 µm) |
| **Predictive / Academic** | `asap7.tek` | ASU/ARM ASAP7 (7 nm FinFET) | 9M (`M1`–`M9`) | 5L (Si 775 µm, Low-k, Ox Passiv, SiN, Air) | `M9` (0.08 µm, 360 mΩ/□, 1.34 µm) |

- **GF180MCU BEOL options (10 stacks)** built from the official
  [GF180MCU Interconnect Specifications (Section 3)](https://gf180mcu-pdk.readthedocs.io/en/latest/analog/layout/inter_specs/inter_specs_3.html):
  `gf180mcu_1p2m_30k`, `gf180mcu_1p3m_6k`, `gf180mcu_1p3m_9k`, `gf180mcu_1p3m_11k`,
  `gf180mcu_1p4m_9k`, `gf180mcu_1p4m_30k`, `gf180mcu_1p5m_30k`, `gf180mcu_1p6m_9k`,
  `gf180mcu_1p6m_11k`, `gf180mcu_1p6m_30k`.
- **Authoritative Upstream Provenance (`pdk-sources/`)**: Pinned upstream ITF, XML, JSON, LEF,
  SPICE, Calibre xRC, and DRC reference files with exact commit SHAs and cross-verification notes
  are archived under `pdk-sources/{ihp,sky130,ics55,academic}/` (`PROVENANCE.md` in each directory).
