# Building and testing reASITIC

[Overview](../README.md) · [Build options](#build-options) · [Test suites](#test-suites) · [Deployment](#deployment)

## Run locally

One checkout contains the solver sources, math libraries and regression fixtures.
Run commands from the repository root with the Emscripten SDK activated.
The [CI workflow](../.github/workflows/pages.yml) uses Ubuntu 24.04, Python 3.12,
Node.js 24 and Emscripten 6.0.6.

```sh
python3 tools/build.py
python3 -m http.server 8766 --bind 127.0.0.1 --directory dist
```

Open [localhost:8766](http://localhost:8766/) and keep the server running while using the
workbench. It serves the files in `dist/`. The browser runs the solver locally.

For a quick check after building, run these commands in another terminal.

```sh
node tests/kernel-factory.mjs
node tests/ui-config.mjs
node tests/physics-mode.mjs
```

## Kernel sources

Both builds compile the C++ files in [kernel/asitic](../kernel/asitic/) directly.
Edit the geometry, mesh and network routines there. The
[extended precision header](../kernel/extended_real.hpp) selects native x87 arithmetic
or the WebAssembly SoftFloat implementation. The production binary64 potential
solver lives in [kernel/portable_potential.cpp](../kernel/portable_potential.cpp).
The [shared source list](../tools/kernel_sources.py) sets the compilation order
for the recovered ASITIC routines in both builds.

## Native builds and verification dependencies

The native comparison harness needs a 32-bit x86 runtime. CI enables i386 on Ubuntu
and installs `g++-multilib`, `libc6:i386` and `libcairo2`. Install the Python packages
below in a virtual environment. The normal test suites use recorded fixtures.
Only [live comparisons and fixture capture](#regenerating-fixtures) need the
original ASITIC executable.

```sh
# Emscripten 6.0.6, Python 3, Node 24
# SVG raster checks also need system Cairo (libcairo2 on Debian/Ubuntu).
python3 -m pip install gdstk==1.0.2 mpmath==1.3.0 CairoSVG==2.9.1
python3 tools/build.py                         # production WASM + dist/ release (or --emxx /path/to/em++)
python3 tools/build_native.py                  # GCC i386 + libc.so.6 x87 reference audit
python3 tools/build_native.py --portable-all   # native binary64 portable fast paths
python3 tools/build_portable_math.py           # native/WASM software-math verification
```

The native build deliberately keeps x87 instructions. It needs i386 glibc at
`/lib/i386-linux-gnu/libc.so.6`, `/lib/i386-linux-gnu/libm.so.6` and `/lib/ld-linux.so.2`. Production uses only
WebAssembly, without Python, the native executable, or a remote simulation API.

## Build options

Production builds enable **10 compile-time optimization switches** (7 C++ macros in
`kernel/opt_config.hpp` and 3 JS/WebAssembly runtime switches generated into
`web/build-options.mjs` / `dist/build-options.mjs` by `tools/build.py`). Every flag defaults
to `1` / `true`. The reference arithmetic mode uses historical x87/SoftReal paths
for numerical audits. See [known differences](../doc/BENCHMARK.md#numerical-checks-and-known-differences).
Active flags are inspectable at runtime via `optimization_flags()` in C++/WASM and
`BUILD_OPTIONS` in `web/build-options.mjs`.

| Flag (`REASITIC_OPT_*`) | CLI Toggle | Layer | Optimization |
|---|---|---|---|
| `REASITIC_OPT_SIMD` | `--[no-]opt-simd` | C++ / WASM | WASM SIMD128 (`-msimd128`) / x86 SSE2 (`-msse2`) vectorization in portable LAPACK, modal inductance, and potential kernels |
| `REASITIC_OPT_SPARSE_BLOCKS` | `--[no-]opt-sparse-blocks` | C++ | Orthogonal-direction filament block decomposition (Union-Find on undirected segment directions) skipping zero mutual terms |
| `REASITIC_OPT_MODAL_CACHE` | `--[no-]opt-modal-cache` | C++ | 4-slot LRU cache of frequency-invariant generalized modal inductance decompositions across frequency sweeps |
| `REASITIC_OPT_POTENTIAL_SPLINE` | `--[no-]opt-potential-spline` | C++ | Smooth spectral spline interpolation for layered potential Green-table evaluations |
| `REASITIC_OPT_ACTIVE_METALS` | `--[no-]opt-active-metals` | C++ | Restrict layered CAP Green-table generation to metal layers actually occupied by the geometry |
| `REASITIC_OPT_SPARSE_SOLVER` | `--[no-]opt-sparse-solver` | C++ | Sparse/banded elimination inside the 128-bit guarded folded-network and common-mode shunt solver (`kernel/pi_shunts.cpp`) |
| `REASITIC_OPT_COMPACT_JSON` | `--[no-]opt-compact-json` | C++ | Compact sweep-sample JSON serialization (`set_compact_output(1)`, `~53×` smaller payload with bit-identical `pi`/`two_port`/`resonance_hz`) |
| `REASITIC_OPT_ADAPTIVE_SWEEP` | `--[no-]opt-adaptive-sweep` | JS (`OPT_ADAPTIVE_SWEEP`) | Adaptive rational frequency sampling (`web/adaptive-sweep.mjs`, `5e-4` relative tolerance with automatic refinement & exact fallback) |
| `REASITIC_OPT_PARALLEL_SWEEP` | `--[no-]opt-parallel-sweep` | JS (`OPT_PARALLEL_SWEEP`) | Multi-worker sweep pool (`web/worker-pool.mjs`, up to 6 workers via `hardwareConcurrency`, state-versioned cache sync, ordered delivery & cancel) |
| `REASITIC_OPT_PRECOMPILE` | `--[no-]opt-precompile` | JS (`OPT_PRECOMPILE`) | Upfront `WebAssembly.compile` caching and module reuse across workers and optimizer instances (`web/kernel.mjs`) |

Override any flag via CLI arguments or `REASITIC_OPT_<NAME>=0|1` environment variables in
both `tools/build.py` and `tools/build_native.py`:

```sh
python3 tools/build.py                                         # all 10 optimizations enabled (default)
python3 tools/build.py --no-opts                               # disable all 10 optimizations
python3 tools/build.py --no-opt-adaptive-sweep --no-opt-simd   # disable selected optimizations
REASITIC_OPT_MODAL_CACHE=0 python3 tools/build.py              # env-var override
python3 tools/build_native.py --portable-all                   # native binary64 portable build (all C++ opts on)
python3 tools/build_native.py --portable-all --no-opts         # native binary64 baseline (all C++ opts off)
```

## Test suites

### Feature, Technology, UI & Performance Suites

The browser sweep needs Chrome and Playwright. CI installs Playwright with
`python3 -m pip install playwright==1.63.0` and uses
`python3 -m playwright install --with-deps chromium` if Chrome is unavailable.

```sh
node tests/all-geometry-modes.mjs              # 172 cases across 27 CMOS/BiCMOS geometries
node tests/gf180-technology.mjs                # all 14 GF180MCU stacks, with optional live comparison
node tests/filament-budget.mjs                 # configurable 2048 default / 4096 max filament budget & dynamic cache parity
node tests/ui-3d-viewer.mjs                    # 3D layer-stack extrusion, vias, camera presets, Z-scale, WebGL/2D fallback
node tests/ui-config.mjs                       # 65-parameter Config Page schema, presets, search, JSON export/import, localStorage
node tests/adaptive-sweep.mjs                  # adaptive rational frequency sweep parity, physics accuracy & guardrails
node tests/worker-pool.mjs                     # parallel worker pool fan-out, state caching, ordered delivery & cancellation
python3 tests/browser-pi2-q.py                 # headless Chrome Playwright gate (or --url https://al-255.github.io/reASITIC/)
```

### Complete Core, Numerical & Historical Audit Suites

```sh
node tests/worker-integer-controls.mjs
node tests/portable-gmd.mjs
node tests/portable-error-power.mjs
node tests/portable-pi-shunts.mjs
node tests/portable-scattering.mjs
node tests/portable-three-conversion.mjs
node tests/loaded-port.mjs
node tests/worker-loaded-port.mjs
node tests/pi3.mjs
node tests/portable-extended-shunts.mjs
node tests/portable-extended-ports.mjs
node tests/portable-folded-ports.mjs
node tests/portable-simulation.mjs
node tests/portable-pad.mjs
node tests/portable-two-port.mjs
node tests/portable-transformer.mjs
node tests/portable-extended.mjs
node tests/two-port-output.mjs
node tests/port-schedule.mjs
node tests/self-resonance-plan.mjs
node tests/worker-self-resonance.mjs
node tests/automatic-cells.mjs
node tests/maxnw.mjs
node tests/maxnw-ports.mjs
node tests/worker-maxnw.mjs
node tests/worker-automatic-cells.mjs
node tests/port-sweep.mjs
node tests/port-dispatch.mjs
node tests/worker-port-sweep.mjs
node tests/portable-three-port.mjs
node tests/three-port-sweep.mjs
node tests/worker-three-port-sweep.mjs
node tests/native-creators.mjs
node tests/creator-aliases.mjs
node tests/creator-coverage.mjs
python3 tests/gds_creator_coverage_reader.py
node tests/creator-coverage.mjs --ranges
python3 tests/gds_creator_coverage_reader.py --ranges
node tests/creator-ranges.mjs
node tests/creator-coverage.mjs --counts
python3 tests/gds_creator_coverage_reader.py --counts
node tests/creator-counts.mjs
node tests/gds-stream.mjs
node tests/geometry-preview.mjs
python3 tests/svg_preview_reader.py
node tests/metal-rules.mjs
python tests/gds_metal_rules_reader.py
node tests/geometry-edits.mjs
node tests/worker-geometry-edits.mjs
python3 tests/gds_edits_reader.py
node tests/original-creator-binary.mjs
node tests/parity.mjs
node tests/original-geometry.mjs
node tests/estimates.mjs
node tests/conductor-metrics.mjs
node tests/connected-analysis.mjs
node tests/coupling.mjs
node tests/potential-memo.mjs
node tests/optimization.mjs
node tests/worker-optimization.mjs
python3 tests/gds_optimization_reader.py
node tests/optimization.mjs --multimetal
node tests/worker-optimization.mjs --multimetal
python3 tests/gds_optimization_reader.py --multimetal
node tests/capacitance.mjs
node tests/contact-budget.mjs             # dense CAP/PI2 references; may take minutes
node tests/capacitance-data.mjs
node tests/capacitance-grids.mjs
node tests/fft-budget.mjs                  # original 512-grid thin-wire CAP/PI2
node tests/potential-normalization.mjs
node tests/worker-capacitance.mjs
node tests/eddy.mjs
node tests/eddy-runtime.mjs
node tests/eddy-lifecycle.mjs
node tests/worker-eddy.mjs
node tests/pad.mjs
node tests/pad-lifecycle.mjs
node tests/worker-pad.mjs
node tests/pad-rounding.mjs
node tests/extended.mjs
node tests/extended-lifecycle.mjs
node tests/worker-extended.mjs
node tests/network.mjs
node tests/network-lifecycle.mjs
node tests/worker-network.mjs
node tests/network-data.mjs
node tests/transformer.mjs
node tests/transformer-lifecycle.mjs
node tests/worker-transformer.mjs
node tests/transformer-data.mjs
node tests/three-port.mjs
node tests/three-port-backing.mjs
node tests/three-port-lifecycle.mjs
node tests/worker-three-port.mjs
node tests/three-port-data.mjs
node tests/eddy-math-diagnostics.mjs        # records 3 unresolved finite differences
# Historical instruction-identity check; known differences remain:
# node tests/eddy-math-diagnostics.mjs --strict
node tests/lmat.mjs
node tests/original-lmat.mjs
node tests/lmat-lifecycle.mjs
node tests/worker-simulation.mjs
node tests/command-input.mjs
node tests/simulation-data.mjs
node tests/retained-math.mjs
node tests/worker.mjs
python3 tests/gds_reader.py
```

## Math library sources

The portable glibc callbacks preserve the numerical C sources unchanged and adapt
runtime headers only. They do not expose errno or floating exception flags.
LGPL notices and licenses are available under `dist/licenses/glibc-math`; source
hashes and rebuild/relink scripts are in `vendor/glibc-math` and
`tools/port_libm.py`. No native libm binary is shipped to the browser.

## Regenerating fixtures

For a live comparison, point `--reference` at a directory containing
`run/asitic.linux.2.2` and its legacy libraries in `run/libs/`. Use
`--library-path` or `ASITIC_LIBRARY_PATH` for a separate library directory.
The capture tools check the original executable against its recorded hash.

Set `ASITIC_REFERENCE` to the same directory for optional comparisons in the
GF180MCU, open PDK and filament budget tests. To compare geometry cases directly,
run `node tests/all-geometry-modes.mjs --live` with that variable set, or pass
`--original-bin` and `--original-libs`.

Run only the capture commands for the fixtures you intend to update.

```sh
python3 tools/capture_lmat.py --reference /path/to/reference
python3 tools/capture_self_resonance.py --reference /path/to/reference # requires GDB
python3 tools/capture_maxnw.py --reference /path/to/reference
python3 tools/capture_maxnw_ports.py --reference /path/to/reference
python3 tools/capture_automatic_cells.py --reference /path/to/reference # requires GDB
python3 tools/capture_creators.py --reference /path/to/reference
python3 tools/capture_creator_aliases.py --reference /path/to/reference
python3 tools/capture_metal_rules.py --reference /path/to/reference # requires GDB
python3 tools/capture_geometry_edits.py --reference /path/to/reference
python3 tools/capture_capacitance.py --reference /path/to/reference
python3 tools/capture_eddy.py --reference /path/to/reference
python3 tools/capture_network.py --reference /path/to/reference
python3 tools/capture_pi3.py --reference /path/to/reference
python3 tools/capture_loaded_port.py --reference /path/to/reference # requires GDB
python3 tools/capture_transformer.py --reference /path/to/reference
python3 tools/capture_three_port.py --reference /path/to/reference # also requires GDB
python3 tools/audit_three_port_backing.py --reference /path/to/reference
```

Raw paired logs, BSAVE files, CAP cache files and
matrices are retained under `build/original-lmat`, `build/original-creators` and
`build/original-capacitance`; eddy logs and matrices are under
`build/original-eddy` with the original executable and libm hashes pinned.
PI2 stage matrices, Green caches and reports are under `build/original-network`.
CALCTRANS reports, 2PORTTRANS files and raw caches are under
`build/original-transformer`. Three-port records, systems and read-only backing
captures are under `build/original-three-port`; the variability audit is under
`build/original-three-port-variability`.

## Deployment

GitHub Actions (`.github/workflows/pages.yml`, 11 jobs: `build`, 4× `numerical-budget-audit`,
4× `analysis-regression`, `browser-pi2-q`, and `deploy`) rebuilds the module, runs these
checks including headless Chromium verification, retains the numerical difference reports
and GDS artifacts, then deploys `dist/` to GitHub Pages (`https://al-255.github.io/reASITIC/`).

The public page loads a complete browser release from `releases/<sha256>/`.
The identifier covers the JavaScript modules, WASM bytes, technology files,
styles and bundled notices. Module imports, workers, the WASM loader and process
loads stay within that release, so independently cached root files cannot mix
kernel versions. `dist/build.json` records each input's SHA-256 and byte count;
unversioned root artifacts remain available for Node verification.

If a cached page refers to a release removed by a newer deployment, startup
shows an explicit reload link that requests fresh root HTML. The same recovery
is available after a worker load fails, including older pages without that link.
An incompatible old kernel is rejected before the worker reports ready.
The worker also retains the compiled WASM module after its initial load. A later
optimizer creates a fresh instance from that code without fetching the old
release again. Instances have independent memory, geometry, process data and
solver state; the shared module contains immutable code only. Failed initial
downloads or compilation can be retried. Tests cover concurrent creation, heap
growth isolation and a real three-candidate original SWEEP after removing its
release's WASM file, followed by an unchanged live-layout CAP solve.
A separate controlled interleaving delays one private initializer until a newer
search has completed its first candidate. The obsolete initializer cannot
publish its instance over the active one; the remaining original candidates,
live geometry and applied GDS stay correct. Searches and retained applications
keep explicit references to their own private kernel. The integration check models two cacheable deployments, verifies the module graph
and stale-page recovery, then runs real packaged WASM/worker CAP and byte-identical
GDS export (complemented by the headless Chrome Playwright gate in `tests/browser-pi2-q.py`).

```sh
node tests/kernel-factory.mjs
node tests/optimizer-startup.mjs
node --experimental-vm-modules tests/site-package.mjs
node --experimental-vm-modules tests/app-process-loading.mjs
node tests/deployment.mjs
```

After deployment, CI also checks the files actually served by Pages against the
release SHA produced by its build. The audit downloads and verifies every
manifest file, checks executable MIME types, and runs the downloaded worker and
WASM without a mutable-root fallback. All 37 original creator cases cover the
twelve families on both process stacks, exact physical geometry and GDS bytes;
CAP tables and PI2 stage matrices/metrics are checked against original captures.
Reported decimals are checked at their original rounding resolution, including
decimal midpoint boundaries; the one-branch resistance also equals its physical
DC resistance exactly. The evidence records the URL, release, bytes and results.
These delivery/execution checks do not replace rendered browser QA.

```sh
node tools/verify_deployment.mjs
```
