# reASITIC

[![Build and deploy](https://github.com/AL-255/reASITIC/actions/workflows/pages.yml/badge.svg?branch=main)](https://github.com/AL-255/reASITIC/actions/workflows/pages.yml)
[![Open the workbench](docs/workbench.svg)](https://al-255.github.io/reASITIC/)

Design and simulate on-chip RF inductors and transformers in your browser. reASITIC
runs the recovered ASITIC C++ solver locally through WebAssembly. Your layouts and
simulation inputs stay in the browser.

**reASITIC is vibe coded and does not guarantee simulation accuracy**

Check critical results against measurements or an independently validated model before fabrication.

**[Open the workbench](https://al-255.github.io/reASITIC/)** to try a design without installing a toolchain.

## Try a spiral inductor

1. Choose **Sample CMOS** under **Process Technology** and **Square spiral (SQ)** in **Geometry Studio**.
2. Select **Generate Layout**. Switch to **3D** to see how the winding and vias sit in the metal stack.
3. Choose **PI2 · folded network** and select **Solve** for a single frequency, or **Sweep PI2 Q** to plot quality factor across frequencies.
4. Change the trace width or turn count, regenerate the layout, and compare the peaks. If the peak falls at the end of the sweep, extend the frequency range.

Use **PI2** to see how capacitance and substrate effects change port Q. The **LMAT**
plot shows conductor-only Q, which can keep rising after the port response peaks.

## Explore the design

| Goal | Workbench tools |
|---|---|
| Choose a process | Start from one of [25 built-in stacks](docs/TECHNOLOGY.md) or import a custom `.tek` file. |
| Inspect current crowding | In **2D**, toggle **Filaments** to see the mesh and **Current** to map RF current density. |
| Analyze a network | Inspect S, Y and Z matrices, plot a Smith chart, or solve coupled windings and three-port networks. |
| Optimize a coil | Search single-metal or multimetal spirals by inductance and quality factor. |
| Export a design | Save a GDSII layout, Touchstone network, CSV data or JSON snapshot. |

**Enhanced 3D Physics** is on by default. Turn it off to compare a design with the
legacy ASITIC model. The [solver reference](docs/SOLVER.md) explains the model
choices, mesh limits and historical arithmetic checks.

## Documentation

- [Build and test](docs/BUILD.md) — local setup, compiler options, test suites and deployment
- [Benchmarks](doc/BENCHMARK.md) — sweep timings, numerical errors and reproduction steps
- [Technology stacks](docs/TECHNOLOGY.md) — layer dimensions, materials and process sources
- [Solver reference](docs/SOLVER.md) — geometry commands, optimization and network equations

The native and WebAssembly builds share the [C++ solver](kernel/asitic/).
This repository includes the [kernel](kernel/), [browser interface](web/) and
[regression fixtures](tests/fixtures/). A single checkout is enough to build and test.

## Original software and research

reASITIC is an independent implementation of [ASITIC · Analysis and Simulation
of Spiral Inductors and Transformers for ICs](https://rfic.eecs.berkeley.edu/software.html),
with program traces captured using GDB to assist numerical accuracy debugging.
Ali M. Niknejad and Robert G. Meyer developed the original software at UC Berkeley in 1995.

Two papers by Niknejad and Meyer describe the design methods and substrate losses.

- [Analysis, Design, and Optimization of Spiral Inductors and Transformers for Si RF ICs](https://doi.org/10.1109/4.720393).
  *IEEE Journal of Solid-State Circuits*, 33(10), 1470–1481, 1998.
- [Analysis of Eddy-Current Losses Over Conductive Substrates With Applications to Monolithic Inductors and Transformers](https://doi.org/10.1109/22.900004).
  *IEEE Transactions on Microwave Theory and Techniques*, 49(1), 166–176, 2001.

## Acknowledgments

This project is made using Gemini4, the author would like to thank [Google Antigravity for Science](https://antigravity.google/use-cases/science/) for support.

[Third-party code](vendor/) and [process data](pdk-sources/) retain their upstream terms.
