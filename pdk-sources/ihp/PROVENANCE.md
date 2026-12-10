# IHP Open PDK Stackup Provenance

This directory archives the authoritative upstream stackup XML, ITF, LEF, and DRC rule files used to generate the IHP ASITIC `.tek` files in `web/technology/`:

- `web/technology/ihp_sg13g2.tek` — **IHP SG13G2** (130 nm SiGe BiCMOS, 5 thin metals M1–M5 + 2 thick top metals TM1 2 µm & TM2 3 µm)
- `web/technology/ihp_sg13cmos5l.tek` — **IHP SG13CMOS5L** (130 nm CMOS, 4 thin metals M1–M4 + 1 thick top metal TM1 2 µm)
- `web/technology/ihp_openint_m4tm2.tek` — **IHP OpenIntM4TM2** (RF silicon interposer, reduced SG13G2 BEOL: M4, M5, TM1, TM2)

## Upstream Repositories & Commit SHAs

| Repository | Commit SHA | Role |
|---|---|---|
| `https://github.com/IHP-GmbH/IHP-Open-PDK` | `e73adb4045731ddec21634146d536380057f6a26` | Official IHP SG13G2 & SG13CMOS5L PDK (ITF, LEF, KLayout DRC/tech JSON, submodule pins) |
| `https://github.com/VolkerMuehlhaus/openems_ihp_sg13g2` | `74e612e819e77bc38c92e19c1143049528e0c147` | Official `ihp-sg13g2/libs.tech/openems` submodule (SG13G2 & SG13CMOS5L FDTD XML stackups) |
| `https://github.com/VolkerMuehlhaus/gds2palace_ihp_sg13g2` | `c8abeadc6ef8e4126d82f02a6adfd58c5b893c50` | Official `ihp-sg13g2/libs.tech/palace` submodule (SG13G2 & SG13CMOS5L FEM XML stackups) |
| `https://github.com/IHP-GmbH/OpenIntM4TM2` | `5e7682b0ec0428ad2c57ac6eac20247bec3f974c` | Official IHP OpenIntM4TM2 silicon interposer PDK (openEMS/Palace XML, stack JSON, ITF, DRC) |

Documentation cross-check: `https://ihp-open-pdk-docs.readthedocs.io/en/latest/em_simulation/em_simulation_overview.html`

## Archived Upstream Source Files

| Local File | Upstream Raw URL | SHA-256 |
|---|---|---|
| `SG13G2_FDTD_300um.xml` | `https://raw.githubusercontent.com/VolkerMuehlhaus/openems_ihp_sg13g2/74e612e819e77bc38c92e19c1143049528e0c147/XML_stackup/latest/IHP/SG13G2_FDTD_300um.xml` | `0fc122350012d7fd4b418cf15922267fad453a79adf498c0cd19d8ea085fe25e` |
| `SG13G2_FEM_200um.xml` | `https://raw.githubusercontent.com/VolkerMuehlhaus/gds2palace_ihp_sg13g2/c8abeadc6ef8e4126d82f02a6adfd58c5b893c50/XML_stackup/latest/IHP/SG13G2_FEM_200um.xml` | `46ae76762dccb68aeb94300a6c9afe77ddef9fd741476ce1b775aef75bbb2e86` |
| `SG13G2_legacy.xml` | `https://raw.githubusercontent.com/VolkerMuehlhaus/openems_ihp_sg13g2/74e612e819e77bc38c92e19c1143049528e0c147/XML_stackup/legacy/SG13G2.xml` | `e0a9762bd85e15b2b173d2bfb509a0e97568a5de53b149935a3ae6913682fea1` |
| `SG13G2_openems_README.md` | `https://raw.githubusercontent.com/VolkerMuehlhaus/openems_ihp_sg13g2/74e612e819e77bc38c92e19c1143049528e0c147/XML_stackup/latest/IHP/README.md` | `6c53754f113057c50a4ac4446981949488d766c465de2d0ca7600ae4efc535d9` |
| `sg13g2_typ.itf` | `https://raw.githubusercontent.com/IHP-GmbH/IHP-Open-PDK/e73adb4045731ddec21634146d536380057f6a26/ihp-sg13g2/libs.tech/parasitics/itf/sg13g2_typ.itf` | `c73498a236bbc2cea74d992c396a18742f1a1df082afa6f0d46582ac7e6983ab` |
| `sg13g2_tech.json` | `https://raw.githubusercontent.com/IHP-GmbH/IHP-Open-PDK/e73adb4045731ddec21634146d536380057f6a26/ihp-sg13g2/libs.tech/klayout/python/sg13g2_pycell_lib/sg13g2_tech.json` | `a723b38b0d002d7d0339918fec2411d32b132c1274a61a591beaa59bd1d0a901` |
| `sg13g2_tech_default.json` | `https://raw.githubusercontent.com/IHP-GmbH/IHP-Open-PDK/e73adb4045731ddec21634146d536380057f6a26/ihp-sg13g2/libs.tech/klayout/tech/drc/rule_decks/sg13g2_tech_default.json` | `07930b016cdffe14c2cb82b47fbec193643347607db6d44aa1abfdece056cd2f` |
| `sg13g2_tech.lef` | `https://raw.githubusercontent.com/IHP-GmbH/IHP-Open-PDK/e73adb4045731ddec21634146d536380057f6a26/ihp-sg13g2/libs.ref/sg13g2_stdcell/lef/sg13g2_tech.lef` | `fb6f0aa5647efc822ad6551a11b57002a278d7d3f98ac20a12cb9f7a65e81d2d` |
| `SG13CMOS5L_FDTD_300um.xml` | `https://raw.githubusercontent.com/VolkerMuehlhaus/openems_ihp_sg13g2/74e612e819e77bc38c92e19c1143049528e0c147/XML_stackup/latest/IHP/SG13CMOS5L_FDTD_300um.xml` | `6728fbaf315b827cf103225c6297d6537939c0bfb337deb377f524a853617b55` |
| `SG13CMOS5L_FEM_200um.xml` | `https://raw.githubusercontent.com/VolkerMuehlhaus/gds2palace_ihp_sg13g2/c8abeadc6ef8e4126d82f02a6adfd58c5b893c50/XML_stackup/latest/IHP/SG13CMOS5L_200um.xml` | `d972c649a51aae7c8f99bc8cad611532b34e4d72145abe9e289e2860afc625a5` |
| `SG13CMOS5L_legacy.xml` | `https://raw.githubusercontent.com/VolkerMuehlhaus/openems_ihp_sg13g2/74e612e819e77bc38c92e19c1143049528e0c147/XML_stackup/legacy/SG13CMOS5L.xml` | `5bc5871883e598cc872f308f18d1be585fba45abb69151c2db633b020365518f` |
| `sg13cmos5l_typ.itf` | `https://raw.githubusercontent.com/IHP-GmbH/IHP-Open-PDK/e73adb4045731ddec21634146d536380057f6a26/ihp-sg13cmos5l/libs.tech/parasitics/itf/sg13cmos5l_typ.itf` | `08d0de3413256b996b7b6c5a1816e02f8dae4151e0df12c7a8f081ccee415cea` |
| `sg13cmos5l_tech.json` | `https://raw.githubusercontent.com/IHP-GmbH/IHP-Open-PDK/e73adb4045731ddec21634146d536380057f6a26/ihp-sg13cmos5l/libs.tech/klayout/python/sg13cmos5l_pycell_lib/sg13cmos5l_tech.json` | `b4d28ed1978d5929c03ef78c74ae4e20fb380ef77ad38d7ab71d028212b6474` |
| `sg13cmos5l_tech.lef` | `https://raw.githubusercontent.com/IHP-GmbH/IHP-Open-PDK/e73adb4045731ddec21634146d536380057f6a26/ihp-sg13cmos5l/libs.ref/sg13cmos5l_stdcell/lef/sg13cmos5l_tech.lef` | `d16bb609a966ce4463e18c30a7bcd44c925d793a51ab47a259b5acc0ba49ed47` |
| `INTM4TM2_openems.xml` | `https://raw.githubusercontent.com/IHP-GmbH/OpenIntM4TM2/5e7682b0ec0428ad2c57ac6eac20247bec3f974c/libs.tech/openems/openems_intm4tm2/workflow/INTM4TM2.xml` | `31d4bea245b27f4d25ed3166fab16c5ef222b0c61cd59f6fcbaf720e972da934` |
| `INTM4TM2_palace.xml` | `https://raw.githubusercontent.com/IHP-GmbH/OpenIntM4TM2/5e7682b0ec0428ad2c57ac6eac20247bec3f974c/libs.tech/palace/workflow/INTM4TM2.xml` | `3b46d01ef8d0f2fa483d150b4e2116243538c0a25c190c4339012106cdff2bd5` |
| `intm4tm2_stack.json` | `https://raw.githubusercontent.com/IHP-GmbH/OpenIntM4TM2/5e7682b0ec0428ad2c57ac6eac20247bec3f974c/libs.tech/intm4tm2_stack.json` | `46a5879540ece79cec3267975a29af51d617e81fb77e358dfd5af67452d24117` |
| `intm4tm2_typ.itf` | `https://raw.githubusercontent.com/IHP-GmbH/OpenIntM4TM2/5e7682b0ec0428ad2c57ac6eac20247bec3f974c/libs.tech/parasitics/itf/intm4tm2_typ.itf` | `8c5ada60bc533c1fe1feaf4c6c452cd755640a4aadb3449524cdfca808283bc9` |
| `intm4tm2_tech.json` | `https://raw.githubusercontent.com/IHP-GmbH/OpenIntM4TM2/5e7682b0ec0428ad2c57ac6eac20247bec3f974c/libs.tech/klayout/python/intm4tm2_pycell_lib/intm4tm2_tech.json` | `10f8263ce5dea73e766644700a6857f46b533d056453f654dd700c69b2e70a86` |
| `interposer_tech_default.json` | `https://raw.githubusercontent.com/IHP-GmbH/OpenIntM4TM2/5e7682b0ec0428ad2c57ac6eac20247bec3f974c/libs.tech/klayout/tech/drc/rule_decks/interposer_tech_default.json` | `825db44984f31cd0fc321412fd6525d9500d0dbcf9974ca8f47d4b60aae08570` |

## Conversion Formulas (XML / ITF -> ASITIC `.tek`)

1. **Semiconductor substrate resistivity (`rho` in Ω·cm):**
   $$\rho\ [\Omega\cdot\text{cm}] = \frac{100}{\sigma\ [\text{S/m}]}$$
   - Bulk Si (`Conductivity="2.0"`): $\rho = 100 / 2.0 = 50\ \Omega\cdot\text{cm}$, $\varepsilon_r = 11.9$.
   - Epitaxial Si (`Conductivity="5.0"`, SG13G2 & SG13CMOS5L): $\rho = 100 / 5.0 = 20\ \Omega\cdot\text{cm}$, $t = 3.75\ \mu\text{m}$, $\varepsilon_r = 11.9$.
2. **Metal sheet resistance (`rsh` in mΩ/sq):**
   $$R_{\text{sh}}\ [\text{m}\Omega/\square] = \frac{1000}{\sigma\ [\text{S/m}] \cdot t\ [\mu\text{m}] \cdot 10^{-6}}$$
   Cross-checked against the `*_typ.itf` `RPSQ` values (exact agreement to `< 0.1%`):
   - `Metal1` ($t = 0.42\ \mu\text{m}$, $\sigma = 2.164\times 10^7\ \text{S/m}$): $110.03 \to 110\ \text{m}\Omega/\square$ (ITF `RPSQ=0.110`)
   - `Metal2–Metal5` ($t = 0.49\ \mu\text{m}$, $\sigma = 2.319\times 10^7\ \text{S/m}$): $88.00 \to 88\ \text{m}\Omega/\square$ (ITF `RPSQ=0.088`)
   - `TopMetal1` ($t = 2.00\ \mu\text{m}$, $\sigma = 2.780\times 10^7\ \text{S/m}$): $17.99 \to 18\ \text{m}\Omega/\square$ (ITF `RPSQ=0.018`)
   - `TopMetal2` ($t = 3.00\ \mu\text{m}$, $\sigma = 3.030\times 10^7\ \text{S/m}$): $11.00 \to 11\ \text{m}\Omega/\square$ (ITF `RPSQ=0.011`)
3. **Metal elevations (`d` in µm):**
   - Bottom-of-metal height above the bottom of the BEOL `SiO2` dielectric layer (i.e. above EPI top for SG13G2/SG13CMOS5L, and above the bulk Si carrier top for OpenIntM4TM2), taken verbatim from the XML stackup `Zmin`.
4. **Via resistance (`r` in Ω/via) and geometry:**
   $$R_{\text{via}} = \frac{h_{\text{via}}}{\sigma_{\text{via}} \cdot w_{\text{via}}^2}$$
   Cross-checked against `*_typ.itf` `RPV` and KLayout DRC rules (`V*.a/b/c1`, `TV1.a/b/c/d`, `TV2.a/b/c/d`):
   - `Via1–Via4`: $w = 0.19\ \mu\text{m}$, $s = 0.22\ \mu\text{m}$, `overplot1/2 = 0.05` µm (endcap enclosure `c1`), $R = 9\ \Omega$ (XML $9.01\ \Omega$, ITF `RPV=9`)
   - `TopVia1`: $w = 0.42\ \mu\text{m}$, $s = 0.42\ \mu\text{m}$, `overplot1 = 0.10` µm (`TV1.c`), `overplot2 = 0.42` µm (`TV1.d`), $R = 2.2\ \Omega$ (XML $2.20\ \Omega$, ITF `RPV=2.2`)
   - `TopVia2`: $w = 0.90\ \mu\text{m}$, $s = 1.06\ \mu\text{m}$, `overplot1 = 0.50` µm (`TV2.c`), `overplot2 = 0.50` µm (`TV2.d`), $R = 1.1\ \Omega$ (XML $1.10\ \Omega$, ITF `RPV=1.1`)
5. **Upper ambient Air layer:**
   - All three `.tek` files place `50 um` of Air ($\varepsilon_r = 1.0$, $\rho = 10^{10}\ \Omega\cdot\text{cm}$) above the `0.40 um` SiN passivation ($\varepsilon_r = 6.6$), matching the `gf180mcu*.tek` convention and keeping ASITIC's spectral Green's function (`cosh(k*z)`) well below its overflow clip across all FFT sizes (`< 0.4%` difference in $C_s$ and $f_{\text{res}}$ vs `300 um` Air).
6. **Note on `EDDY TRUE` with high-resistivity 1-layer Si substrates:**
   - `ihp_sg13g2.tek` and `ihp_sg13cmos5l.tek` define both `eddy = 0` (bulk Si) and `eddy = 1` (EPI Si), which converges cleanly in both live `asitic.linux.2.2` and `reASITIC` (`0.0000%` LMAT parity, `<= 0.16%` PI2 parity).
   - `ihp_openint_m4tm2.tek` defines `eddy = 0` (single 50 Ω·cm Si carrier). As with `gf180mcuD.tek` (single 10 Ω·cm Si substrate), original 1999 ASITIC's 1-layer QUADPACK `DQAGI` reflection integral does not converge when `EDDY TRUE` is forced on high-resistivity single-layer Si (`rho >= 10 ohm-cm`, where physical eddy loss is negligible); `EDDY FALSE` is recommended for high-resistivity single-layer substrates.
