# Performance and regression results

[Overview](../README.md) · [Build instructions](../docs/BUILD.md) · [Solver notes](../docs/SOLVER.md)

These measurements come from the recorded benchmark runs. For the latest checks on
`main`, see [Build and deploy](https://github.com/AL-255/reASITIC/actions/workflows/pages.yml).

## PI2 quality factor sweep

Each case requests 20 frequencies from 1 to 39 GHz in 2 GHz steps. The exact sweep
solves every frequency. The adaptive sweep solves a subset and interpolates the rest.
Times are medians on the benchmark host. The speedup column compares the four-worker
adaptive sweep with the original executable.

| Case | Filaments | Original | Optimizations off | Exact C++ | Adaptive, 1 worker | Adaptive, 4 workers | Speedup |
|---|---:|---:|---:|---:|---:|---:|---:|
| CMOS default, 256 × 256 | 34 | 12,528.6 ms | 5,500.2 ms | 615.3 ms | 317.9 ms | 93.5 ms | 134.0× |
| CMOS, L=150 W=10 S=5 N=4 | 532 | 16,791.6 ms | 8,941.1 ms | 757.1 ms | 503.7 ms | 226.7 ms | 74.1× |
| BiCMOS symmetric square, 128 × 128 | 126 | 1,648.1 ms | 938.2 ms | 194.9 ms | 86.6 ms | 36.3 ms | 45.4× |
| BiCMOS square, eddy currents on | 64 | 1,505.2 ms | 790.6 ms | 153.4 ms | 64.8 ms | 23.8 ms | 63.1× |
| GF180MCU D, 5LM 11 kÅ | 448 | 6,300.0 ms | 3,998.6 ms | 265.8 ms | 135.0 ms | 85.3 ms | 73.9× |

### Maximum errors against the unoptimized build

| Case | Direct solves, 1 worker | Exact Q | Adaptive Q | Adaptive L | Adaptive R |
|---|---:|---:|---:|---:|---:|
| CMOS default | 9/20 | 1.1e-10% | 0.0017% | 0.0004% | 0.0017% |
| CMOS, four turns | 14/20 | 2.7e-9% | 0.0004% | 0.0000% | 0.0003% |
| BiCMOS symmetric square | 11/20 | 1.1e-9% | 0.0021% | 0.0001% | 0.0027% |
| BiCMOS square | 9/20 | 2.3e-11% | 0.0036% | 0.0005% | 0.0041% |
| GF180MCU D | 10/20 | 1.2e-9% | 0.0015% | 0.0003% | 0.0185% |

The recorded geometry suite passed 172 of 172 cases in 1.04 seconds. The analysis
suite passed 200 of 200 cases with a maximum relative error of `9.96e-6`.
The two suites use different cases and acceptance criteria.

## Reproduce the default comparison

[Build the WebAssembly release](../docs/BUILD.md#run-locally) first. The comparison
script runs all 20 points without Green-table reuse. The default CMOS case uses a
256 × 256 FFT grid, 50/1.5/0.5 µm filament cells, 50/20 µm contacts and no eddy
currents. The optional original-executable profile requires GDB. Replace
`/path/to/asitic-re` with the checkout containing the pinned executable.

```sh
python3 tools/benchmark_pi2.py --profile-original --reference /path/to/asitic-re
```

The tool runs the pinned original binary first, then fresh production workers.
It records every run, original reports, program hashes and the actual input
script under `build/perf` and `build/evidence/pi2-speed.json`. It fails if the
production median is slower than the original median on the same task.

`python3 tests/browser-pi2-q.py` exercises the packaged page in headless Chrome
(requires `pip install playwright==1.63.0`, Chrome or Playwright Chromium, and a
built `dist`). It clicks **Sweep PI2 Q** with untouched defaults, completes all
20 samples, checks the rise and fall, compares 40 exported PI2 values with the
original blob, and switches all three port-Q definitions. It also checks visible
coarse-grid failure, recovery, manual-grid preservation through generation/edits,
and the original 7.5 GHz peak for the medium coil. Screenshots, downloaded CSV and
results are saved under `build/evidence/browser-pi2-q`. This browser job is a
required deployment gate; `--url https://al-255.github.io/reASITIC/` runs the same
test against the published page. The default 20-point browser sweep also has a
15-second CI performance budget, so the former minute-per-point regression
cannot pass by merely producing the correct eventual curve.

## Frozen 200-Case Original-Simulator Regression Corpus

The frozen `tests/fixtures/original-analysis-200.json.gz` regression corpus holds
200 original-simulator analysis cases: ten designs in both sample CMOS and BiCMOS
processes, each at 0.25, 1, 2, 3, 5, 7.5, 10, 15, 20 and 40 GHz. Coverage includes
the default CMOS coil, larger square, polygon, symmetric square/polygon, rotated
wire, ring, multi-metal square, planar transformer and balun winding. These cases
check 19 values each: five conductor estimates, four LMAT impedance/inductance/Q
values, and ten direct PI2 model/port-Q/resonance values. Eddy currents are disabled
in this corpus; existing dedicated eddy and other model suites remain separate.

The reference comes from two fresh processes of the pinned original executable
per case (400 runs), with identical repeated numeric results and stage-file hashes.
Read-only GDB breakpoints observe binary64 reporting arguments before console
rounding; LMAT aggregates come from the original 20-decimal matrix files. The blob
includes those raw report words, console reports, normalized frequencies and stage
hashes. Its SHA-256 manifest also pins the input definitions; the blob pins the
capture script, original executable and technology files. No recompiled output
is used to generate reference results.

CI builds the production WASM kernel and compares all 3,800 metrics in four
50-case jobs. Every finite nonzero reference requires
`abs(actual-reference)/abs(reference) < 0.001` (strictly below 0.1%). A reference
zero requires exact numeric zero; an undefined result requires matching `null`.
There are no case exclusions, absolute-error floors, averaged pass criteria or
CPU-specific tolerances. A missing result or failed solve fails its case.
Deployment requires all four jobs to pass, and each job uploads every metric,
relative error and failure as an artifact. CI never needs the original executable
or GDB for this comparison.

Run the comparison after building WASM with `python3 tools/build.py`:

```sh
node tests/analysis-accuracy-policy.mjs
node tests/analysis-200.mjs
# The same complete corpus split across four independent jobs:
node tests/analysis-200.mjs --shard 0 --shards 4 # repeat for shards 1, 2, 3
```

To regenerate the reference using the original simulator and its legacy i386
runtime, install GDB with Python support and run:

```sh
python3 tools/generate_analysis_200.py
python3 tools/capture_analysis_200.py --reference /path/to/asitic-re
# Add --library-path /path/to/legacy/DSOs if needed.
```

The recorder retains raw inputs, GDB observations, logs, caches and matrices below
`build/original-analysis-200/capture-*`. Commit both the gzip blob and its manifest
when intentionally updating the corpus. `--case ID` selects a single local
comparison for investigation; CI rejects this option.

## Numerical checks and known differences

Recorded results from the verification suites follow.

- All twelve original creator families match 3,320 raw physical binary64
  fields from repeated fresh original-executable sessions, pass 1,995 original SAVE printed-field
  checks, and 4,125 numeric fields match the i386 build exactly. Capacitor join,
  balun reflection/phase and mirror-transformer prompt composition are retained.
- All 6,972 numeric fields in 20 i386/WASM construction cases match exactly.
- All 300 conductor-estimate fields across 50 frequency cases match the native audit build exactly.
- All 33,836 LMAT fields across 33 native/WASM cases match exactly, including
  coarse, cross-section and unequal longitudinal meshes, phase and rotation.
- Two fresh unmodified original-executable runs per winding case produced
  identical physical outputs. WASM matches all 2,277 raw BSAVE geometry values
  and 33,704 matrix components at the original LMAT 20-decimal output boundary.
- Seven additional original SAVE fixtures pass 955 printed-precision checks;
  eleven connected command reports pass 121 L / DC / R(f) checks.
- Eleven complete CAP cases match 1,000 native numeric fields exactly, plus 846
  original printed matrix/report fields. All 17,219,040 bytes of the original
  raw Green-table payloads match their FNV-1a-64 fingerprints. Every reference
  case repeats the original executable with a fresh cache, including one-cell whole-chip and 256×256
  FFT spiral, refined/distinct grounds, capacitor plates, and rotated wires.
- Thirteen eddy cases reproduce the original executable: twelve finite LMAT
  solves match 2,268 printed matrix components, and one original nonfinite case
  is consistently rejected. All 2,554 native numeric fields and 39,089 Green
  evaluation samples/values match exactly through trace fingerprints, including
  the original nonconvergence diagnostics and finite partial results.
- Twelve whole-program PI2 cases match 1,322 native numeric fields and 912
  original printed fields: capacitance/inductance/node-stamping matrices, pi
  components, port Q, input impedance, shunt resistance and pi resonance estimates.
  Original raw Green-table fingerprints also match. Cases cover native default,
  explicit same-device and distinct grounds, refined longitudinal/cross-section
  meshes, rotation, square coils, both eddy kernels and low/high frequencies.
- Sixteen coupled-winding cases match 4,019 native numeric fields, 1,420 original
  printed fields and 2,968,320 raw Green-table bytes through payload hashes.
  Repeated fresh CALCTRANS and 2PORTTRANS runs cover both eddy kernels, native
  terminations (including binary32 parsing at the near-short threshold),
  ground acquisition, phase, rotation, mesh refinement, two square spirals with
  vias, polygons and a planar transformer. Two-port Y records retain the native
  mixed final-column precision; native matrix/model arithmetic compares exactly.
- Twelve three-port cases match 19,725 native numeric fields, 15,012 original
  printed system/model fields, 31,503 bytes of original rectangular/polar S/Y/Z
  records and 1,638,720 raw Green-table bytes through payload hashes. Native
  CELL parsing and signed zeros are retained. Cases include mesh refinement,
  phase, rotation, both eddy kernels, explicit first-winding reference, square
  coils with vias and polygons. Four additional captured separate-reference
  states match all 132 raw original Z/model fields exactly, including live
  backing aliases. Archived ordinary original executions demonstrate six
  different outputs from eight identical scripts for each SAVEMAT setting.
- All 2,118 i386 libm sin/cos probes match both binary64 and raw binary80 return
  words. Pinned glibc 2.36 scalar numerical sources supply these callbacks; the
  recovered Green runtime calls libm, rather than the x87 FSIN instruction.
- All 681 hardware-x87 instruction/arithmetic cases match their consumed
  binary64 outputs. Nine raw binary80 differences are recorded separately;
  this remains a limit on universal microcode identity.
- A separate 533-case QUADPACK error-power diagnostic finds three finite
  one-ULP binary64 discrepancies at extreme inputs. Hardware FYL2X differs from
  mathematically nearest binary80 in these cases. No empirical rounding rule
  or per-input correction is substituted. The differences are retained in
  `build/evidence/eddy-math-diagnostics.json`; `--strict` records failure of historical instruction-bit identity. Production
  error-power accuracy is checked independently against the high-precision
  algebraic reference, with no per-input corrections.
- All 96 recovered scalar/frequency/grid/angle parser cases match i386 exactly,
  including the original negative-angle normalization behavior.
- Both transformer windings match the unchanged i386 solver in reference mode;
  production agrees to ten significant digits. Rejected meshes
  recover, simulation does not mutate source geometry, and 100 repeated solves
  retain a bounded heap. An independent gdstk reader validates 33 GDS exports.

These are bounded tests, not universal parity claims. The historical numerical
comparisons run in explicit reference mode. Production is independently gated by
the software-math references and default-policy solver/worker checks. The explicitly unresolved error-power
measurement is uploaded separately and does not claim a passing identity check. The source translator rejects unknown
assembly. Native Clang AST ranges expose implicit long-double-to-double stores
in creator, layered-potential, Green, quadrature, eddy and network units; the build retains an expression/offset report. This preserves
original narrowing boundaries without changing vendor sources. Arithmetic and square root use Berkeley SoftFloat binary80;
logarithms, trig and exponent fractions use binary128 guard evaluation with
native x87 constants, followed by the original binary80 stores. This avoids
Emscripten's binary64 `logl` fallback. The SoftFloat license ships with the site.
Raw binary80 microcode equality beyond the consumed/tested stores remains
unproven. Native comparison builds use the reference's
`-fexcess-precision=standard` rule.
