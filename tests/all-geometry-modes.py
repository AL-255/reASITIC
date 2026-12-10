#!/usr/bin/env python3
"""Comprehensive parity & timing test suite: ALL ASITIC geometries x ALL analysis modes.

Covers all 12 ASITIC geometry creators + Rotated Wire + Pad-Deembed + 3-Port
across both CMOS.tek and BiCMOS.tek, and every applicable analysis mode:
  IND, RESIS, RESISHF, Q_LF, METALAREA, LMAT, EDDY, CAP,
  PI2, PIX, PI3, PI4/PAD, 2PORT (S-params), CALCTRANS, 3PORT, SELFRES,
plus expected-rejection checks for structurally inapplicable modes.

Usage:
  python3 tests/all-geometry-modes.py                # CI mode: verify vs golden fixture (portable + x87)
  python3 tests/all-geometry-modes.py --live         # Re-run original ASITIC live & compare
  python3 tests/all-geometry-modes.py --capture      # Regenerate tests/fixtures/original-all-geometry-modes.json
  python3 tests/all-geometry-modes.py --mode portable|reference|both
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import resource
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FIXTURE_PATH = ROOT / "tests/fixtures/original-all-geometry-modes.json"
RUNNER_BIN = ROOT / "build/all-geometry-modes-runner"
DRIVER_CPP = ROOT / "tests/all-geometry-modes-driver.cpp"
DEFAULT_ORIG_BIN = Path.home() / "github/asitic-re/run/asitic.linux.2.2"
DEFAULT_ORIG_LIBS = Path.home() / "github/asitic-re/run/libs"
ORIGINAL_SHA256 = "72bcb93444604b89a65cb64e5825bfcff0ac740a816120d0f171855206bd572f"

sys.path.insert(0, str(ROOT / "tools"))
from port_geometry import SOURCES, source as port_source
from port_potential import generate as generate_portable_potential

ADAPTED = [
    "estimate", "metal_area", "argument_value", "input_normalization",
    "native_creators", "potential_solver", "eddy", "later_analysis",
    "three_port_analysis", "port_records", "port_sweep", "extended_driver",
    "extended_analysis", "frequency_geometry", "geometry_parser",
    "geometry_dispatch", "composite_geometry", "self_resonance",
    "capacitor_ports", "optimization_plan", "potential", "potential_tables",
    "impedance", "solver", "green", "filaments", "parallel", "two_port_output",
]

# ---------------------------------------------------------------------------
# Full Geometry x Mode Coverage Matrix (26 geometries across CMOS & BiCMOS)
# ---------------------------------------------------------------------------
# Each geometry specifies:
#   id: unique case id
#   family: creator / topology family
#   tech: 'CMOS' or 'BiCMOS'
#   creators: list of {id, cmd, keywords, answers}
#   target: primary winding name
#   secondary: optional secondary winding name (for CALCTRANS)
#   third: optional third winding name (for 3PORT)
#   pads: optional [p1_name, p2_name] (for PI4/PAD)
#   ground_creator: optional extra ground wire {id, cmd, keywords, name} (for PI3 / PI4)
#   freq_ghz: analysis frequency in GHz
#   cells: [L, W, T] filament mesh
#   contact_cells: [L, W] capacitance contact mesh
#   fft: [nx, ny]
#   modes: list of analysis modes to execute and compare
#   eddy_layers: substrate layer indices for EDDY mode
CASES = [
    # --- 1. SQUARE (id=0) ---
    dict(
        id="cmos_square", family="Square", tech="CMOS",
        creators=[dict(id=0, cmd="SQUARE", keywords="NAME=A:LEN=120:WID=100:W=6:S=4:N=2:METAL=M4:EXIT=M3:XORG=100:YORG=100:ORIENT=0:PHASE=1", answers="")],
        target="A", freq_ghz=5.0, cells=[50, 3, 1], contact_cells=[50, 20], fft=[128, 128],
        ground_creator=dict(id=2, cmd="WIRE", keywords="NAME=G:LEN=120:WID=20:METAL=M1:XORG=100:YORG=260:ORIENT=0:PHASE=1", name="G"),
        eddy_layers=[0],
        modes=["EST", "LMAT", "EDDY", "CAP", "PI2", "PIX", "PI3", "2PORT", "SELFRES"],
    ),
    dict(
        id="bicmos_square", family="Square", tech="BiCMOS",
        creators=[dict(id=0, cmd="SQUARE", keywords="NAME=A:LEN=120:WID=120:W=10:S=2:N=1.5:METAL=M3:EXIT=M2:XORG=100:YORG=100:ORIENT=0:PHASE=1", answers="")],
        target="A", freq_ghz=5.0, cells=[50, 5, 1], contact_cells=[50, 20], fft=[128, 128],
        ground_creator=dict(id=2, cmd="WIRE", keywords="NAME=G:LEN=120:WID=20:METAL=MSUB:XORG=100:YORG=260:ORIENT=0:PHASE=1", name="G"),
        eddy_layers=[0, 1],
        modes=["EST", "LMAT", "EDDY", "CAP", "PI2", "PIX", "PI3", "2PORT", "SELFRES"],
    ),
    # --- 2. SPIRAL / OCTAGON (id=1) ---
    dict(
        id="cmos_spiral", family="Spiral", tech="CMOS",
        creators=[dict(id=1, cmd="SPIRAL", keywords="NAME=A:RAD=60:SIDES=8:W=6:S=4:N=1.5:METAL=M4:EXIT=M3:XORG=256:YORG=256:ORIENT=0:PHASE=1", answers="")],
        target="A", freq_ghz=5.0, cells=[50, 3, 1], contact_cells=[50, 20], fft=[128, 128],
        ground_creator=dict(id=2, cmd="WIRE", keywords="NAME=G:LEN=100:WID=20:METAL=M1:XORG=100:YORG=100:ORIENT=0:PHASE=1", name="G"),
        eddy_layers=[0],
        modes=["EST", "LMAT", "EDDY", "CAP", "PI2", "PIX", "PI3", "2PORT", "SELFRES"],
    ),
    dict(
        id="bicmos_spiral", family="Spiral", tech="BiCMOS",
        creators=[dict(id=1, cmd="SPIRAL", keywords="NAME=A:RAD=60:SIDES=8:W=6:S=2:N=2:METAL=M3:EXIT=M2:XORG=256:YORG=256:ORIENT=0:PHASE=1", answers="")],
        target="A", freq_ghz=5.0, cells=[50, 5, 1], contact_cells=[50, 20], fft=[128, 128],
        eddy_layers=[0, 1],
        modes=["EST", "LMAT", "EDDY", "CAP", "PI2", "PIX", "2PORT", "SELFRES"],
    ),
    # --- 3. SYMMETRIC SQUARE (id=16) ---
    dict(
        id="cmos_symsq", family="SymSq", tech="CMOS",
        creators=[dict(id=16, cmd="SYMSQ", keywords="NAME=A:LEN=140:ILEN=20:W=8:S=4:N=2:METAL=M4:METAL2=M3:XORG=256:YORG=256:ORIENT=0:PHASE=1", answers="")],
        target="A", freq_ghz=5.0, cells=[50, 5, 1], contact_cells=[50, 20], fft=[128, 128],
        eddy_layers=[0],
        modes=["EST", "LMAT", "EDDY", "CAP", "PI2", "PIX", "2PORT", "SELFRES"],
    ),
    dict(
        id="bicmos_symsq", family="SymSq", tech="BiCMOS",
        creators=[dict(id=16, cmd="SYMSQ", keywords="NAME=A:LEN=150:ILEN=15:W=8:S=2:N=2:METAL=M3:METAL2=M2:XORG=256:YORG=256:ORIENT=0:PHASE=1", answers="")],
        target="A", freq_ghz=5.0, cells=[50, 5, 1], contact_cells=[50, 20], fft=[128, 128],
        eddy_layers=[0, 1],
        modes=["EST", "LMAT", "EDDY", "CAP", "PI2", "PIX", "2PORT", "SELFRES"],
    ),
    # --- 4. SYMMETRIC SPIRAL / POLYGON (id=17) ---
    dict(
        id="cmos_sympoly", family="SymPoly", tech="CMOS",
        creators=[dict(id=17, cmd="SYMPOLY", keywords="NAME=A:RAD=60:ILEN=15:SIDES=6:W=8:S=4:N=2:METAL=M4:METAL2=M3:XORG=256:YORG=256:ORIENT=0:PHASE=1", answers="")],
        target="A", freq_ghz=5.0, cells=[50, 5, 1], contact_cells=[50, 20], fft=[128, 128],
        eddy_layers=[0],
        modes=["EST", "LMAT", "CAP", "PI2", "PIX", "2PORT", "SELFRES"],
    ),
    dict(
        id="bicmos_sympoly", family="SymPoly", tech="BiCMOS",
        creators=[dict(id=17, cmd="SYMPOLY", keywords="NAME=A:RAD=60:ILEN=15:SIDES=6:W=8:S=4:N=2:METAL=M3:METAL2=M2:XORG=256:YORG=256:ORIENT=0:PHASE=1", answers="")],
        target="A", freq_ghz=5.0, cells=[50, 5, 1], contact_cells=[50, 20], fft=[128, 128],
        eddy_layers=[0, 1],
        modes=["EST", "LMAT", "CAP", "PI2", "PIX", "2PORT", "SELFRES"],
    ),
    # --- 5. RING / CIRCULAR (id=22) ---
    dict(
        id="cmos_ring", family="Ring", tech="CMOS",
        creators=[dict(id=22, cmd="RING", keywords="NAME=A:RAD=60:W=8:GAP=15:SIDES=16:METAL=M4:XORG=256:YORG=256:ORIENT=0:PHASE=1", answers="")],
        target="A", freq_ghz=5.0, cells=[50, 5, 1], contact_cells=[50, 20], fft=[128, 128],
        eddy_layers=[0],
        modes=["EST", "LMAT", "EDDY", "CAP", "PI2", "PIX", "2PORT", "SELFRES"],
    ),
    dict(
        id="bicmos_ring", family="Ring", tech="BiCMOS",
        creators=[dict(id=22, cmd="RING", keywords="NAME=A:RAD=60:W=8:GAP=15:SIDES=16:METAL=M3:XORG=256:YORG=256:ORIENT=0:PHASE=1", answers="")],
        target="A", freq_ghz=5.0, cells=[50, 5, 1], contact_cells=[50, 20], fft=[128, 128],
        eddy_layers=[0, 1],
        modes=["EST", "LMAT", "EDDY", "CAP", "PI2", "PIX", "2PORT", "SELFRES"],
    ),
    # --- 6. WIRE (id=2) ---
    dict(
        id="cmos_wire", family="Wire", tech="CMOS",
        creators=[dict(id=2, cmd="WIRE", keywords="NAME=A:LEN=100:WID=20:METAL=M4:XORG=100:YORG=100:ORIENT=0:PHASE=1", answers="")],
        target="A", freq_ghz=2.0, cells=[50, 10, 1], contact_cells=[50, 20], fft=[64, 64],
        ground_creator=dict(id=2, cmd="WIRE", keywords="NAME=G:LEN=100:WID=20:METAL=M2:XORG=100:YORG=100:ORIENT=0:PHASE=1", name="G"),
        eddy_layers=[0],
        modes=["EST", "LMAT", "EDDY", "CAP", "PI2", "PIX", "PI3", "2PORT"],
    ),
    dict(
        id="bicmos_wire", family="Wire", tech="BiCMOS",
        creators=[dict(id=2, cmd="WIRE", keywords="NAME=A:LEN=100:WID=20:METAL=M3:XORG=100:YORG=100:ORIENT=0:PHASE=1", answers="")],
        target="A", freq_ghz=2.0, cells=[50, 10, 1], contact_cells=[50, 20], fft=[64, 64],
        ground_creator=dict(id=2, cmd="WIRE", keywords="NAME=G:LEN=100:WID=20:METAL=M2:XORG=100:YORG=100:ORIENT=0:PHASE=1", name="G"),
        eddy_layers=[0, 1],
        modes=["EST", "LMAT", "EDDY", "CAP", "PI2", "PIX", "PI3", "2PORT"],
    ),
    # --- 7. ROTATED WIRE (id=2, ORIENT=37) ---
    dict(
        id="cmos_rotwire", family="RotWire", tech="CMOS",
        creators=[dict(id=2, cmd="WIRE", keywords="NAME=A:LEN=120:WID=20:METAL=M4:XORG=150:YORG=150:ORIENT=37:PHASE=1", answers="")],
        target="A", freq_ghz=5.0, cells=[50, 10, 1], contact_cells=[50, 20], fft=[64, 64],
        eddy_layers=[0],
        modes=["EST", "LMAT", "CAP", "PI2", "PIX", "2PORT"],
    ),
    dict(
        id="bicmos_rotwire", family="RotWire", tech="BiCMOS",
        creators=[dict(id=2, cmd="WIRE", keywords="NAME=A:LEN=160:WID=32:METAL=MSUB:XORG=150:YORG=150:ORIENT=37:PHASE=-1", answers="")],
        target="A", freq_ghz=5.0, cells=[50, 16, 1], contact_cells=[50, 20], fft=[64, 64],
        eddy_layers=[0, 1],
        modes=["EST", "LMAT", "CAP", "PI2", "PIX", "2PORT"],
    ),
    # --- 8. MULTI-METAL SPIRAL (id=18) ---
    dict(
        id="cmos_mmsq", family="MMSq", tech="CMOS",
        creators=[dict(id=18, cmd="MMSQUARE", keywords="NAME=A:LEN=120:WID=100:W=8:S=4:N=1.5:METAL=M5:EXIT=M3:XORG=100:YORG=100:ORIENT=0:PHASE=1", answers="")],
        target="A", freq_ghz=5.0, cells=[50, 5, 1], contact_cells=[50, 20], fft=[128, 128],
        eddy_layers=[0],
        modes=["EST", "LMAT", "CAP", "PI2", "PIX", "2PORT", "SELFRES"],
    ),
    dict(
        id="bicmos_mmsq", family="MMSq", tech="BiCMOS",
        creators=[dict(id=18, cmd="MMSQUARE", keywords="NAME=A:LEN=120:WID=100:W=8:S=4:N=1.5:METAL=M3:EXIT=M2:XORG=100:YORG=100:ORIENT=0:PHASE=1", answers="")],
        target="A", freq_ghz=5.0, cells=[50, 5, 1], contact_cells=[50, 20], fft=[128, 128],
        eddy_layers=[0, 1],
        modes=["EST", "LMAT", "CAP", "PI2", "PIX", "2PORT", "SELFRES"],
    ),
    # --- 9. CAPACITOR / STACKED PAD (id=4) ---
    dict(
        id="cmos_capacitor", family="Cap/Pad", tech="CMOS",
        creators=[dict(id=4, cmd="CAPACITOR", keywords="NAME=A:LEN=60:WID=40:METAL1=M4:METAL2=M3:XORG=100:YORG=100:ORIENT=0", answers="")],
        target="A", freq_ghz=2.0, cells=[60, 20, 1], contact_cells=[30, 20], fft=[64, 64],
        modes=["EST", "LMAT", "CAP", "PI2", "PIX", "2PORT"],
    ),
    dict(
        id="bicmos_capacitor", family="Cap/Pad", tech="BiCMOS",
        creators=[dict(id=4, cmd="CAPACITOR", keywords="NAME=A:LEN=60:WID=60:METAL1=M3:METAL2=M2:XORG=100:YORG=100:ORIENT=0", answers="")],
        target="A", freq_ghz=2.0, cells=[60, 20, 1], contact_cells=[30, 20], fft=[64, 64],
        modes=["EST", "LMAT", "CAP", "PI2", "PIX", "2PORT"],
    ),
    # --- 10. VIA ARRAY (id=14, interactive stdin) ---
    dict(
        id="cmos_via", family="Via", tech="CMOS",
        creators=[dict(id=14, cmd="VIA", keywords="", answers="A\nVIA1\n2\n3\n1\n100 100\n")],
        target="A", freq_ghz=2.0, cells=[50, 10, 1], contact_cells=[50, 20], fft=[64, 64],
        modes=["EST"],
    ),
    # --- 11. PLANAR TRANSFORMER (id=3, 2 windings P & S) ---
    dict(
        id="cmos_planar_trans", family="PlanarTrans", tech="CMOS",
        creators=[dict(id=3, cmd="TRANS", keywords="PNAME=P:SNAME=S:LEN=120:WID=100:W=8:S=4:NP=1.5:NS=1.25:METAL=M4:EXIT=M3:XORG=100:YORG=100:ORIENT=0:PHASE=1", answers="")],
        target="P", secondary="S", freq_ghz=2.0, cells=[60, 8, 1], contact_cells=[60, 20], fft=[128, 128],
        modes=["EST", "LMAT", "CAP", "PI2", "PIX", "2PORT", "CALCTRANS"],
    ),
    dict(
        id="bicmos_planar_trans", family="PlanarTrans", tech="BiCMOS",
        creators=[dict(id=3, cmd="TRANS", keywords="PNAME=P:SNAME=S:LEN=120:WID=100:W=8:S=4:NP=1.5:NS=1.25:METAL=M3:EXIT=M2:XORG=100:YORG=100:ORIENT=0:PHASE=1", answers="")],
        target="P", secondary="S", freq_ghz=2.0, cells=[60, 8, 1], contact_cells=[60, 20], fft=[128, 128],
        modes=["EST", "LMAT", "CAP", "PI2", "PIX", "2PORT", "CALCTRANS"],
    ),
    # --- 12. BALUN (id=5, 2 windings B-P & B-S) ---
    dict(
        id="cmos_balun", family="Balun", tech="CMOS",
        creators=[dict(id=5, cmd="BALUN", keywords="NAME=B:LEN=140:W1=8:W2=8:S=4:N=2:METAL=M4:METAL2=M3:XORG=100:YORG=100:ORIENT=0", answers="")],
        target="B-P", secondary="B-S", freq_ghz=2.0, cells=[60, 8, 1], contact_cells=[60, 20], fft=[128, 128],
        modes=["EST", "LMAT", "CAP", "PI2", "PIX", "2PORT", "CALCTRANS"],
    ),
    dict(
        id="bicmos_balun", family="Balun", tech="BiCMOS",
        creators=[dict(id=5, cmd="BALUN", keywords="NAME=B:LEN=140:W1=8:W2=8:S=4:N=2:METAL=M3:METAL2=M2:XORG=100:YORG=100:ORIENT=0", answers="")],
        target="B-P", secondary="B-S", freq_ghz=2.0, cells=[60, 8, 1], contact_cells=[60, 20], fft=[128, 128],
        modes=["EST", "LMAT", "CAP", "PI2", "PIX", "2PORT", "CALCTRANS"],
    ),
    # --- 13. 3D MIRROR TRANSFORMER (id=10, interactive stdin, 2 windings P & S) ---
    # Note: original ASITIC's 3DMIRRORTRANS produces coincident-XY parallel segments
    # whose potential matrix is singular (NaN in CAP/PI2/CALCTRANS), while EST & LMAT are finite.
    dict(
        id="cmos_3d_trans", family="3DMirrorTrans", tech="CMOS",
        creators=[dict(id=10, cmd="3DMIRRORTRANS", keywords="", answers="P\nS\n100 100\n6\n10\n2\nM4\nM3\n100 100\n0\n1\n")],
        target="P", secondary="S", freq_ghz=2.0, cells=[60, 6, 1], contact_cells=[60, 20], fft=[128, 128],
        modes=["EST", "LMAT"],
    ),
    # --- 14. PAD DEEMBEDDING (PI4 / PAD: device + 2 pads + ground) ---
    dict(
        id="cmos_pad_deembed", family="Pad(PI4)", tech="CMOS",
        creators=[
            dict(id=2, cmd="WIRE", keywords="NAME=A:LEN=100:WID=40:METAL=M4:XORG=100:YORG=100:ORIENT=0:PHASE=1", answers=""),
            dict(id=2, cmd="WIRE", keywords="NAME=P1:LEN=64:WID=64:METAL=M4:XORG=36:YORG=100:ORIENT=0:PHASE=1", answers=""),
            dict(id=2, cmd="WIRE", keywords="NAME=P2:LEN=64:WID=64:METAL=M4:XORG=200:YORG=100:ORIENT=0:PHASE=1", answers=""),
        ],
        target="A", pads=["P1", "P2"],
        ground_creator=dict(id=2, cmd="WIRE", keywords="NAME=G:LEN=100:WID=40:METAL=M2:XORG=100:YORG=100:ORIENT=0:PHASE=1", name="G"),
        freq_ghz=2.0, cells=[1000, 1000, 1000], contact_cells=[1000, 1000], fft=[32, 32],
        modes=["PI4"],
    ),
    # --- 15. 3-PORT STRUCTURES (3 windings A, B, C) ---
    dict(
        id="cmos_3port", family="3Port", tech="CMOS",
        creators=[
            dict(id=2, cmd="WIRE", keywords="NAME=A:LEN=100:WID=40:METAL=M1:XORG=100:YORG=100:ORIENT=0:PHASE=1", answers=""),
            dict(id=2, cmd="WIRE", keywords="NAME=B:LEN=100:WID=40:METAL=M3:XORG=100:YORG=180:ORIENT=0:PHASE=1", answers=""),
            dict(id=2, cmd="WIRE", keywords="NAME=C:LEN=100:WID=40:METAL=M5:XORG=100:YORG=260:ORIENT=0:PHASE=1", answers=""),
        ],
        target="A", secondary="B", third="C", freq_ghz=2.0,
        cells=[1000, 1000, 1000], contact_cells=[1000, 1000], fft=[32, 32],
        modes=["3PORT"],
    ),
    dict(
        id="bicmos_3port", family="3Port", tech="BiCMOS",
        creators=[
            dict(id=2, cmd="WIRE", keywords="NAME=A:LEN=100:WID=40:METAL=M3:XORG=100:YORG=100:ORIENT=0:PHASE=1", answers=""),
            dict(id=2, cmd="WIRE", keywords="NAME=B:LEN=100:WID=40:METAL=M2:XORG=100:YORG=180:ORIENT=0:PHASE=1", answers=""),
            dict(id=2, cmd="WIRE", keywords="NAME=C:LEN=100:WID=40:METAL=MSUB:XORG=100:YORG=260:ORIENT=0:PHASE=1", answers=""),
        ],
        target="A", secondary="B", third="C", freq_ghz=2.0,
        cells=[1000, 1000, 1000], contact_cells=[1000, 1000], fft=[32, 32],
        modes=["3PORT"],
    ),
]


# ---------------------------------------------------------------------------
# Build persistent native runner (with --portable-all enabled)
# ---------------------------------------------------------------------------
def build_runner(force: bool = False) -> Path:
    (ROOT / "build").mkdir(exist_ok=True)
    # Check if rebuild needed
    watched = [DRIVER_CPP, *sorted((ROOT / "kernel").glob("*.cpp")), *sorted((ROOT / "kernel").glob("*.hpp")),
               *sorted((ROOT / "kernel").glob("*.inc")), ROOT / "tools/port_geometry.py", ROOT / "tools/port_potential.py"]
    newest = max(p.stat().st_mtime for p in watched)
    if not force and RUNNER_BIN.exists() and RUNNER_BIN.stat().st_mtime >= newest:
        return RUNNER_BIN

    for name in ADAPTED:
        out = ROOT / "build" / f"{name}.cpp"
        content = port_source(name)
        if not out.exists() or out.read_text() != content:
            out.write_text(content)
    portable_potential = generate_portable_potential(ROOT / "build")

    cmd = [
        "g++", "-std=c++17", "-O2", "-m32", "-mfpmath=387",
        "-fno-fast-math", "-ffp-contract=off", "-fexcess-precision=standard",
        "-fno-pie", "-fno-pic", "-fno-exceptions", "-fno-rtti",
        "-fno-stack-protector", "-fno-builtin", "-nostdlib", "-no-pie",
        "-DREASITIC_PORTABLE_POTENTIAL", "-DREASITIC_PORTABLE_LAPACK", "-DREASITIC_PORTABLE_GREEN",
        "-I" + str(ROOT / "build/solver-sources/include"),
        "-I" + str(ROOT / "build/solver-sources/src"),
        "-I" + str(ROOT / "kernel"),
        *[str(ROOT / (f"build/{n}.cpp" if n in ADAPTED else f"build/solver-sources/src/{n}.cpp")) for n in SOURCES],
        str(portable_potential),
        str(ROOT / "kernel/portable_lapack.cpp"),
        str(ROOT / "kernel/portable_green.cpp"),
        str(ROOT / "kernel/bridge.cpp"),
        str(ROOT / "kernel/simulation.cpp"),
        str(ROOT / "kernel/filament_current.cpp"),
        str(ROOT / "kernel/coupling.cpp"),
        str(ROOT / "kernel/capacitance.cpp"),
        str(ROOT / "kernel/two_port_records.cpp"),
        str(ROOT / "kernel/port_schedule.cpp"),
        str(ROOT / "kernel/self_resonance.cpp"),
        str(ROOT / "kernel/automatic_cells.cpp"),
        str(ROOT / "kernel/numerical_policy.cpp"),
        str(ROOT / "kernel/three_history.cpp"),
        str(ROOT / "kernel/math_probe.cpp"),
        str(ROOT / "kernel/runtime_math.cpp"),
        str(ROOT / "kernel/eddy_runtime.cpp"),
        str(ROOT / "kernel/command_input.cpp"),
        str(DRIVER_CPP),
        "/lib/i386-linux-gnu/libm.so.6",
        "/lib/i386-linux-gnu/libc.so.6",
        "-Wl,--dynamic-linker=/lib/ld-linux.so.2",
        "-o", str(RUNNER_BIN),
    ]
    subprocess.run(cmd, check=True)
    return RUNNER_BIN


# ---------------------------------------------------------------------------
# Original ASITIC binary runner & parsers
# ---------------------------------------------------------------------------
def make_tek(tech_name: str, fft: list[int], eddy_layers: list[int] | None = None) -> str:
    txt = (ROOT / "web/technology" / f"{tech_name}.tek").read_text()
    txt = re.sub(r"(?mi)^\s*fftx\s*=.*$", f"fftx = {fft[0]}", txt)
    txt = re.sub(r"(?mi)^\s*ffty\s*=.*$", f"ffty = {fft[1]}", txt)
    if eddy_layers is not None:
        # Replace all existing eddy = lines with the exact requested layers
        lines = [ln for ln in txt.splitlines() if not re.match(r"^\s*eddy\s*=", ln, re.I)]
        out_lines = []
        inserted = False
        for ln in lines:
            out_lines.append(ln)
            if not inserted and re.match(r"^\s*freq\s*=", ln, re.I):
                for el in eddy_layers:
                    out_lines.append(f"\teddy = {el}")
                inserted = True
        txt = "\n".join(out_lines) + "\n"
    return txt


def run_orig_asitic(binary: Path, libs: Path, tek_text: str, script: str, stdin_text: str = "EXIT\n", timeout: int = 90):
    with tempfile.TemporaryDirectory() as td:
        td = Path(td)
        (td / "process.tek").write_text(tek_text)
        (td / "input.asit").write_text(script)
        env = dict(os.environ, TERM="dumb", INPUTRC="/dev/null", LD_LIBRARY_PATH=str(libs))
        env.pop("LD_PRELOAD", None)
        def limits():
            resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        t0 = time.perf_counter()
        p = subprocess.run(
            [str(binary), "-g", "-t", str(td / "process.tek"), "-x", str(td / "input.asit")],
            cwd=td, env=env, input=stdin_text, text=True, capture_output=True,
            start_new_session=True, preexec_fn=limits, timeout=timeout,
        )
        dt = time.perf_counter() - t0
        files = {}
        for fn in ["lmat.out", "eddy_lmat.out", "two.s2p", "three.s", "three.y", "three.z"]:
            fp = td / fn
            if fp.exists():
                files[fn] = fp.read_text()
        return p.returncode, dt, p.stdout, p.stderr, files


def parse_lmat_file(text: str):
    re_sum = im_sum = 0.0
    max_i = -1
    for ln in text.splitlines():
        fs = ln.split()
        if len(fs) != 4:
            continue
        i, j = int(fs[0]), int(fs[1])
        max_i = max(max_i, i, j)
        re_sum += float(fs[2])
        im_sum += float(fs[3])
    return dict(filaments=max_i + 1, resistance=re_sum, reactance=im_sum)


def parse_pi_block(text: str):
    # Use the LAST Pi Model block in stdout (PI4 prints with-pads first, then deembedded model).
    pos = text.rfind("Pi Model at f=")
    if pos >= 0:
        text = text[pos:]
    m_q = re.search(r"Pi Model at f=.*?Q\s*=\s*([^,\s]+)\s*,\s*([^,\s]+)\s*,\s*([^\s]+)", text)
    m_lr = re.search(r"L\s*=\s*([0-9.eE+-]+)\s*nH\s+R\s*=\s*([0-9.eE+-]+)", text)
    m_c1 = re.search(r"Cs1=\s*([0-9.eE+-]+)\s*fF\s+Rs1=\s*([0-9.eE+-]+)", text)
    m_c2 = re.search(r"Cs2=\s*([0-9.eE+-]+)\s*fF\s+Rs2=\s*([0-9.eE+-]+)(?:\s+f_res\s*=\s*([0-9.eE+-]+)\s*GHz)?", text)
    if not (m_q and m_lr):
        return None
    def fnum(s):
        if s is None:
            return None
        try:
            v = float(s.rstrip("."))
            return v if math.isfinite(v) else None
        except ValueError:
            return None
    return dict(
        q1=fnum(m_q.group(1)), q2=fnum(m_q.group(2)), qd=fnum(m_q.group(3)),
        L_nh=fnum(m_lr.group(1)), R_ohm=fnum(m_lr.group(2)),
        Cs1_ff=fnum(m_c1.group(1)) if m_c1 else None, Rs1_ohm=fnum(m_c1.group(2)) if m_c1 else None,
        Cs2_ff=fnum(m_c2.group(1)) if m_c2 else None, Rs2_ohm=fnum(m_c2.group(2)) if m_c2 else None,
        f_res_ghz=fnum(m_c2.group(3)) if m_c2 else None,
    )


def parse_2port_s(text: str):
    # Parse Touchstone / ASITIC 2PORT S rect file: freq s11r s11i s21r s21i s12r s12i s22r s22i
    for ln in text.splitlines():
        s = ln.strip()
        if not s or s.startswith(("!", "#")):
            continue
        fs = s.split()
        if len(fs) >= 9:
            vals = [float(x) for x in fs[1:9]]
            # ASITIC writes S11, S21, S12, S22 (Touchstone standard order)
            return dict(
                s11=[vals[0], vals[1]], s21=[vals[2], vals[3]],
                s12=[vals[4], vals[5]], s22=[vals[6], vals[7]],
            )
    return None


def parse_3port_record(text: str):
    rows = []
    for ln in text.splitlines():
        s = ln.strip()
        if not s or s.startswith(("!", "#")):
            continue
        fs = s.split()
        try:
            vals = [float(x) for x in fs]
        except ValueError:
            continue
        # First data line has freq + 6 values (row 1); next two lines have 6 values each
        if len(rows) == 0 and len(vals) == 7:
            rows.append(vals[1:])
        elif len(vals) == 6:
            rows.append(vals)
    return rows if len(rows) == 3 else None


def capture_case_from_original(case: dict, binary: Path, libs: Path) -> dict:
    """Run original ASITIC for every analysis mode of a geometry case."""
    c = case["cells"]
    cc = case["contact_cells"]
    f = case["freq_ghz"]
    tgt = case["target"]
    modes = case["modes"]

    def creator_lines_and_stdin(include_ground: bool = False):
        lines = [f"CELL {c[0]} {c[1]} {c[2]}", f"CCELL {cc[0]} {cc[1]}", "MAXNW 500", "SAVEMAT FALSE", "TEKIO FALSE"]
        stdin_parts = []
        for cr in case["creators"]:
            if cr["keywords"]:
                lines.append(f"{cr['cmd']} {cr['keywords']}")
            else:
                lines.append(cr["cmd"])
                stdin_parts.append(cr["answers"])
        if include_ground and case.get("ground_creator"):
            gc = case["ground_creator"]
            lines.append(f"{gc['cmd']} {gc['keywords']}")
        stdin_parts.append("EXIT\n")
        return lines, "".join(stdin_parts)

    out_modes = {}
    timings = {}

    # 1. EST + LMAT + CAP + PI2 + PIX + 2PORT (Eddy OFF)
    non_eddy_single = [m for m in modes if m in ("EST", "LMAT", "CAP", "PI2", "PIX", "2PORT")]
    if non_eddy_single:
        tek = make_tek(case["tech"], case["fft"])
        # Run each mode cleanly with markers (or separate fast runs for clean timing)
        for m in non_eddy_single:
            lines, stdin_txt = creator_lines_and_stdin(False)
            lines.append("EDDY FALSE")
            if m == "EST":
                lines += [f"IND {tgt}", f"RES {tgt}", f"RESHF {tgt} {f}", f"Q {tgt} {f}", f"METAREA {tgt}"]
            elif m == "LMAT":
                lines += [f"LMAT {tgt} {f} lmat.out"]
            elif m == "CAP":
                lines += [f"CAP {tgt} {f}"]
            elif m == "PI2":
                lines += [f"PI2 {tgt} {f}"]
            elif m == "PIX":
                lines += [f"PIX {tgt} {f}"]
            elif m == "2PORT":
                lines += [f"2PORT {tgt} {f} {f} 1 S rect slow two.s2p"]
            rc, dt, stdout, stderr, files = run_orig_asitic(binary, libs, tek, "\n".join(lines) + "\n", stdin_txt)
            assert rc == 0, f"Original ASITIC failed on {case['id']} {m}: rc={rc} stderr={stderr}"
            timings[m] = round(dt, 5)
            if m == "EST":
                def rx(pat):
                    mm = re.search(pat, stdout)
                    return float(mm.group(1).rstrip(".")) if mm else None
                out_modes["EST"] = dict(
                    ind_nh=rx(rf"Inductance of {re.escape(tgt)}\s*=\s*([0-9.eE+-]+)"),
                    res_dc=rx(rf"Resistance of {re.escape(tgt)}\s*=\s*([0-9.eE+-]+)"),
                    res_hf=rx(rf"{re.escape(tgt)}:\s*at\s+[0-9.]+\s+GHz\s+R\s*=\s*([0-9.eE+-]+)"),
                    q_lf=rx(rf"LF Extrapolated Q of {re.escape(tgt)}\s*=\s*([0-9.eE+-]+)"),
                    metal_area=rx(rf"Total Metal Area of {re.escape(tgt)}\s*=\s*([0-9.eE+-]+)"),
                )
            elif m == "LMAT":
                lm = parse_lmat_file(files["lmat.out"])
                omega = 2.0 * math.pi * f * 1e9
                lm["L_nh"] = (lm["reactance"] / omega) * 1e9
                lm["Q"] = lm["reactance"] / lm["resistance"] if lm["resistance"] != 0 else None
                out_modes["LMAT"] = lm
            elif m == "CAP":
                mc = re.search(r"Total Capacitance\s*=\s*([0-9.eE+-]+)\s*\(fF\)", stdout)
                mr = re.search(r"Total Resistance\s*=\s*([0-9.eE+-]+)", stdout)
                mn = re.search(r"Generating capacitance matrix \((\d+)x", stdout)
                out_modes["CAP"] = dict(
                    C_ff=float(mc.group(1).rstrip(".")) if mc else None,
                    R_ohm=float(mr.group(1).rstrip(".")) if mr else None,
                    contacts=int(mn.group(1)) if mn else None,
                )
            elif m in ("PI2", "PIX"):
                out_modes[m] = parse_pi_block(stdout)
                assert out_modes[m] is not None, f"Failed parsing {m} for {case['id']}:\n{stdout}"
            elif m == "2PORT":
                s2 = parse_2port_s(files.get("two.s2p", ""))
                assert s2 is not None, f"Failed parsing 2PORT for {case['id']}:\n{stdout}"
                out_modes["2PORT"] = s2

    # 2. SELFRES (run real original ASITIC SELFRES ... SLOW bisection search!)
    if "SELFRES" in modes:
        tek = make_tek(case["tech"], case["fft"])
        lines, stdin_txt = creator_lines_and_stdin(False)
        lines += ["EDDY FALSE", f"SELFRES {tgt} 1 200 2 S SLOW 10"]
        rc, dt, stdout, stderr, _ = run_orig_asitic(binary, libs, tek, "\n".join(lines) + "\n", stdin_txt)
        assert rc == 0, f"Orig SELFRES failed on {case['id']}: {stderr}"
        ms = re.search(r"Self Resonant Frequency Occurs at\s*([0-9.eE+-]+)\s*\(GHz\)", stdout)
        assert ms is not None, f"Failed parsing SELFRES for {case['id']}:\n{stdout}"
        out_modes["SELFRES"] = dict(
            bounds_ghz=[1.0, 200.0], step_ghz=2.0,
            srf_ghz=float(ms.group(1).rstrip(".")),
        )
        timings["SELFRES"] = round(dt, 5)

    # 3. EDDY (EDDY TRUE: both LMAT & PI2!)
    if "EDDY" in modes:
        elayers = case["eddy_layers"]
        tek = make_tek(case["tech"], case["fft"], eddy_layers=elayers)
        lines, stdin_txt = creator_lines_and_stdin(False)
        lines += ["EDDY TRUE", f"LMAT {tgt} {f} eddy_lmat.out"]
        rc, dt_l, stdout_l, stderr_l, files_l = run_orig_asitic(binary, libs, tek, "\n".join(lines) + "\n", stdin_txt)
        assert rc == 0 and "eddy_lmat.out" in files_l, f"Orig EDDY LMAT failed on {case['id']}: {stderr_l}"
        lm = parse_lmat_file(files_l["eddy_lmat.out"])
        omega = 2.0 * math.pi * f * 1e9
        lm["L_nh"] = (lm["reactance"] / omega) * 1e9
        lines2, stdin_txt2 = creator_lines_and_stdin(False)
        lines2 += ["EDDY TRUE", f"PI2 {tgt} {f}"]
        rc2, dt_p, stdout_p, stderr_p, _ = run_orig_asitic(binary, libs, tek, "\n".join(lines2) + "\n", stdin_txt2)
        assert rc2 == 0, f"Orig EDDY PI2 failed on {case['id']}: {stderr_p}"
        out_modes["EDDY"] = dict(lmat=lm, pi2=parse_pi_block(stdout_p))
        timings["EDDY"] = round(dt_l + dt_p, 5)

    # 4. PI3 (explicit ground)
    if "PI3" in modes:
        tek = make_tek(case["tech"], case["fft"])
        lines, stdin_txt = creator_lines_and_stdin(True)
        gname = case["ground_creator"]["name"]
        lines += ["EDDY FALSE", f"PI3 {tgt} {gname} {f}"]
        rc, dt, stdout, stderr, _ = run_orig_asitic(binary, libs, tek, "\n".join(lines) + "\n", stdin_txt)
        assert rc == 0, f"Orig PI3 failed on {case['id']}: {stderr}"
        out_modes["PI3"] = parse_pi_block(stdout)
        assert out_modes["PI3"] is not None, f"Failed parsing PI3 for {case['id']}:\n{stdout}"
        timings["PI3"] = round(dt, 5)

    # 5. PI4 / PAD deembedding
    if "PI4" in modes:
        tek = make_tek(case["tech"], case["fft"])
        lines, stdin_txt = creator_lines_and_stdin(True)
        p1, p2 = case["pads"]
        gname = case["ground_creator"]["name"]
        lines += ["EDDY FALSE", f"PI4 {tgt} {f} {p1} {p2} {gname}"]
        rc, dt, stdout, stderr, _ = run_orig_asitic(binary, libs, tek, "\n".join(lines) + "\n", stdin_txt)
        assert rc == 0, f"Orig PI4 failed on {case['id']}: {stderr}"
        out_modes["PI4"] = parse_pi_block(stdout)
        assert out_modes["PI4"] is not None, f"Failed parsing PI4 for {case['id']}:\n{stdout}"
        timings["PI4"] = round(dt, 5)

    # 6. CALCTRANS (2-winding transformer)
    if "CALCTRANS" in modes:
        tek = make_tek(case["tech"], case["fft"])
        lines, stdin_txt = creator_lines_and_stdin(False)
        sec = case["secondary"]
        lines += ["EDDY FALSE", f"CALCTRANS {tgt} {sec} {f}"]
        rc, dt, stdout, stderr, _ = run_orig_asitic(binary, libs, tek, "\n".join(lines) + "\n", stdin_txt)
        assert rc == 0, f"Orig CALCTRANS failed on {case['id']}: {stderr}"
        m = re.search(
            r"L1=\s*([0-9.eE+-]+)\s+R1=\s*([0-9.eE+-]+)\s+L2=\s*([0-9.eE+-]+)\s+R2=\s*([0-9.eE+-]+)\s+M=\s*([0-9.eE+-]+)\s+\(k=\s*([0-9.eE+-]+)\)(?:\s+RG\s*=\s*([0-9.eE+-]+))?",
            stdout,
        )
        assert m is not None, f"Failed parsing CALCTRANS for {case['id']}:\n{stdout}"
        out_modes["CALCTRANS"] = dict(
            L1_nh=float(m.group(1).rstrip(".")), R1_ohm=float(m.group(2).rstrip(".")),
            L2_nh=float(m.group(3).rstrip(".")), R2_ohm=float(m.group(4).rstrip(".")),
            M_nh=float(m.group(5).rstrip(".")), k=float(m.group(6).rstrip(".")),
            Rg_ohm=float(m.group(7).rstrip(".")) if m.group(7) else None,
        )
        timings["CALCTRANS"] = round(dt, 5)

    # 7. 3PORT (3-winding)
    if "3PORT" in modes:
        tek = make_tek(case["tech"], case["fft"])
        lines, stdin_txt = creator_lines_and_stdin(False)
        sec, thd = case["secondary"], case["third"]
        lines += [
            "EDDY FALSE",
            f"3PORT {tgt} {sec} {thd} {f} {f} 1 S RECT three.s",
            f"3PORT {tgt} {sec} {thd} {f} {f} 1 Y RECT three.y",
        ]
        rc, dt, stdout, stderr, files = run_orig_asitic(binary, libs, tek, "\n".join(lines) + "\n", stdin_txt)
        assert rc == 0, f"Orig 3PORT failed on {case['id']}: {stderr}"
        s_mat = parse_3port_record(files.get("three.s", ""))
        y_mat = parse_3port_record(files.get("three.y", ""))
        assert s_mat and y_mat, f"Failed parsing 3PORT matrices for {case['id']}:\n{stdout}"
        out_modes["3PORT"] = dict(s_rect=s_mat, y_rect=y_mat)
        timings["3PORT"] = round(dt, 5)

    return dict(id=case["id"], family=case["family"], tech=case["tech"], modes=out_modes, timings_s=timings)


# ---------------------------------------------------------------------------
# Persistent reASITIC Native Driver Client
# ---------------------------------------------------------------------------
class KernelClient:
    def __init__(self, binary: Path):
        self.p = subprocess.Popen([str(binary)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)

    def cmd(self, *args) -> str:
        self.p.stdin.write("\t".join(str(x) for x in args) + "\n")
        self.p.stdin.flush()
        line = self.p.stdout.readline()
        if not line:
            raise RuntimeError("all-geometry-modes-runner terminated unexpectedly")
        return line.rstrip("\n")

    def jcmd(self, *args) -> dict:
        return json.loads(self.cmd(*args))

    def load_tech(self, name: str):
        self.cmd("RESET_TECH")
        if name == "CMOS":
            self.cmd("SET_SUB", 0, 700.0)
            self.cmd("SET_SUB", 1, 50.0)
            self.cmd("SET_SUB_MAT", 0, 11.9, 1e-3)
            self.cmd("SET_SUB_MAT", 1, 3.9, 1e10)
            self.cmd("FIN_TECH")
            for i, (h, t, rsh, nm) in enumerate([
                (1.3, 0.5, 65.0, "M1"), (2.4, 0.5, 55.0, "M2"),
                (3.5, 0.5, 55.0, "M3"), (4.5, 0.5, 55.0, "M4"), (6.0, 1.0, 30.0, "M5"),
            ]):
                self.cmd("SET_METAL", i, h, t, rsh, 1)
                self.cmd("SET_LAYER_NAME", 0, i, nm)
            for i, (w, sp, nm) in enumerate([
                (0.5, 1.1, "VIA1"), (0.4, 1.1, "VIA2"), (0.4, 1.1, "VIA3"), (0.4, 1.2, "VIA4"),
            ]):
                self.cmd("SET_VIA", i, i, i + 1, w, sp, 0.2, 0.2, 4.0)
                self.cmd("SET_LAYER_NAME", 1, i, nm)
        elif name == "BiCMOS":
            self.cmd("SET_SUB", 0, 800.0)
            self.cmd("SET_SUB", 1, 2.0)
            self.cmd("SET_SUB", 2, 50.0)
            self.cmd("SET_SUB_MAT", 0, 11.9, 10.0)
            self.cmd("SET_SUB_MAT", 1, 11.9, 0.1)
            self.cmd("SET_SUB_MAT", 2, 4.0, 1e10)
            self.cmd("FIN_TECH")
            for idx, d, t, rsh, lay, nm in [
                (0, 2.0, 0.4, 35.0, 1, "MSUB"),
                (1, 3.0, 0.8, 50.0, 2, "M2"),
                (2, 5.0, 2.0, 20.0, 2, "M3"),
            ]:
                self.cmd("SET_METAL", idx, d, t, rsh, lay)
                self.cmd("SET_LAYER_NAME", 0, idx, nm)
            self.cmd("SET_VIA", 0, 1, 2, 0.75, 1.5, 0.5, 0.5, 2.0)
            self.cmd("SET_LAYER_NAME", 1, 0, "VIA3")
            self.cmd("SET_VIA", 1, 0, 1, 0.5, 1.3, 0.35, 0.35, 3.0)
            self.cmd("SET_LAYER_NAME", 1, 1, "VIA2")
        else:
            raise ValueError(name)

    def create_case(self, case: dict, include_ground: bool = False) -> list[str]:
        self.load_tech(case["tech"])
        self.cmd("SET_MAXNW", 500)
        layout = None
        for idx, cr in enumerate(case["creators"]):
            ans_esc = cr["answers"].replace("\n", "\\n")
            layout = self.jcmd("CREATE", cr["id"], cr["keywords"], ans_esc, 512, 512, case["fft"][0], case["fft"][1], 0.1, 1, 1 if idx > 0 else 0)
            assert "error" not in layout, f"CREATE failed on {case['id']}: {layout['error']}"
        if include_ground and case.get("ground_creator"):
            gc = case["ground_creator"]
            layout = self.jcmd("CREATE", gc["id"], gc["keywords"], "", 512, 512, case["fft"][0], case["fft"][1], 0.1, 1, 1)
            assert "error" not in layout, f"CREATE ground failed on {case['id']}: {layout['error']}"
        return [s["name"] for s in layout["shapes"]]

    def close(self):
        try:
            self.cmd("QUIT")
        except Exception:
            pass
        self.p.wait(timeout=5)


# ---------------------------------------------------------------------------
# Accuracy Comparison Helpers
# ---------------------------------------------------------------------------
def cmp_rel(actual, ref, tol=1e-3, abs_floor=1e-12):
    """Strict relative comparison for high-precision outputs."""
    if ref is None and actual is None:
        return 0.0, True
    if ref is None or actual is None or not (math.isfinite(actual) and math.isfinite(ref)):
        return float("inf"), False
    if abs(ref) <= abs_floor and abs(actual) <= abs_floor:
        return 0.0, True
    if ref == 0.0:
        return (0.0 if actual == 0.0 else float("inf")), (actual == 0.0)
    r = abs(actual - ref) / abs(ref)
    return r, (r <= tol)


def cmp_printed(actual, ref, sig_figs: int | None = None, decimals: int | None = None, tol: float = 1e-3):
    """Compare high-precision actual against ASITIC's printed rounded number.

    Passes if either:
      - relative error <= tol (0.1%), OR
      - rounding `actual` to ASITIC's exact print format (3 sig figs / 3 decimals / 2 decimals)
        matches `ref` within 1 half-ULP of the printed format (0.6 * last-digit step).
    """
    if ref is None and actual is None:
        return 0.0, True
    if ref is None or actual is None or not (math.isfinite(actual) and math.isfinite(ref)):
        return float("inf"), False
    if ref == 0.0:
        step = (10.0 ** (-decimals)) if decimals is not None else 1e-12
        return (0.0 if abs(actual) <= 0.6 * step else float("inf")), (abs(actual) <= 0.6 * step)
    r = abs(actual - ref) / abs(ref)
    if r <= tol:
        return r, True
    if decimals is not None:
        step = 10.0 ** (-decimals)
        if abs(actual - ref) <= 0.6 * step:
            return r, True
    if sig_figs is not None and ref != 0.0:
        exp = math.floor(math.log10(abs(ref)))
        step = 10.0 ** (exp - sig_figs + 1)
        if abs(actual - ref) <= 0.6 * step:
            return r, True
    return r, False


def check_pi(actual_res: dict, ref_pi: dict, label: str):
    assert "error" not in actual_res, f"{label}: kernel error: {actual_res['error']}"
    p = actual_res["pi"]
    f_act = None if actual_res.get("resonance_hz") is None else actual_res["resonance_hz"] / 1e9
    checks = [
        ("L_nh", p["inductance_h"] * 1e9, ref_pi["L_nh"], dict(sig_figs=3)),
        ("R_ohm", p["resistance"], ref_pi["R_ohm"], dict(sig_figs=3)),
        # Note ASITIC prints Cs1/Rs1 = capacitance_second_f/resistance_second, Cs2/Rs2 = capacitance_first_f/resistance_first
        ("Cs1_ff", None if p["capacitance_second_f"] is None else p["capacitance_second_f"] * 1e15, ref_pi["Cs1_ff"], dict(sig_figs=3)),
        ("Rs1_ohm", p["resistance_second"], ref_pi["Rs1_ohm"], dict(sig_figs=3)),
        ("Cs2_ff", None if p["capacitance_first_f"] is None else p["capacitance_first_f"] * 1e15, ref_pi["Cs2_ff"], dict(sig_figs=3)),
        ("Rs2_ohm", p["resistance_first"], ref_pi["Rs2_ohm"], dict(sig_figs=3)),
        ("Q1", p["quality_first"], ref_pi["q1"], dict(decimals=3)),
        ("Q2", p["quality_second"], ref_pi["q2"], dict(decimals=3)),
        ("Qd", p["quality_differential"], ref_pi["qd"], dict(decimals=3)),
        ("f_res_ghz", f_act, ref_pi.get("f_res_ghz"), dict(decimals=2)),
    ]
    max_r = 0.0
    errs = []
    for k, av, rv, kw in checks:
        r, ok = cmp_printed(av, rv, **kw)
        if math.isfinite(r):
            max_r = max(max_r, r)
        if not ok:
            errs.append(f"{k}(act={av},ref={rv},rel={r:.3e})")
    return max_r, errs


def verify_suite(golden: dict, ref_numerics: int, mode_label: str) -> tuple[bool, list[dict]]:
    kc = KernelClient(RUNNER_BIN)
    kc.cmd("SET_REF_NUM", ref_numerics)
    kc.cmd("SET_PHYSICS_MODE", 0)
    kc.cmd("SET_MEMO", 0)  # disable memo so timing reflects uncached parity per mode

    golden_map = {c["id"]: c for c in golden["cases"]}
    rows = []
    all_ok = True

    for case in CASES:
        g = golden_map[case["id"]]
        c = case["cells"]
        cc = case["contact_cells"]
        f_ghz = case["freq_ghz"]
        tgt = case["target"]
        hz = float(kc.cmd("NORM", f_ghz, 5, 0.1, 0))
        m_norm = [float(kc.cmd("NORM", x, 7, 0.1, 1)) for x in c]
        cc_norm = [float(kc.cmd("NORM", x, 7, 0.1, 1)) for x in cc]

        for mode in case["modes"]:
            ref = g["modes"][mode]
            orig_s = g["timings_s"].get(mode, 0.0)
            t0 = time.perf_counter()
            max_r = 0.0
            errs = []

            if mode == "EST":
                names = kc.create_case(case, False)
                widx = names.index(tgt)
                an = kc.jcmd("ANALYZE", hz)
                assert "error" not in an, an["error"]
                w = an["windings"][widx]
                for k, ak, dec in [
                    ("ind_nh", "inductance_nh", 6), ("res_dc", "resistance_dc", 6),
                    ("res_hf", "resistance_hf", 6), ("q_lf", "quality_low_frequency", 6),
                    ("metal_area", "metal_area_um2", 6),
                ]:
                    if ref[k] is not None:
                        r, ok = cmp_printed(w[ak], ref[k], decimals=dec, tol=1e-3)
                        if math.isfinite(r): max_r = max(max_r, r)
                        if not ok: errs.append(f"{k}(act={w[ak]},ref={ref[k]},rel={r:.3e})")

            elif mode == "LMAT":
                names = kc.create_case(case, False)
                widx = names.index(tgt)
                sim = kc.jcmd("SIM", widx, hz, m_norm[0], m_norm[1], m_norm[2], cc_norm[0], 1024)
                assert "error" not in sim, sim["error"]
                # lmat.out stores the reduced segment/group impedance matrix
                if len(sim["matrix"]) != ref["filaments"]:
                    errs.append(f"matrix_dim({len(sim['matrix'])}!={ref['filaments']})")
                for k, av in [("resistance", sim["resistance"]), ("reactance", sim["reactance"]), ("L_nh", sim["inductance_h"] * 1e9)]:
                    r, ok = cmp_rel(av, ref[k], tol=1e-3)
                    if math.isfinite(r): max_r = max(max_r, r)
                    if not ok: errs.append(f"{k}(act={av},ref={ref[k]},rel={r:.3e})")

            elif mode == "EDDY":
                names = kc.create_case(case, False)
                widx = names.index(tgt)
                el = case["eddy_layers"]
                ed = kc.jcmd("EDDY", widx, hz, m_norm[0], m_norm[1], m_norm[2], cc_norm[0], 1024, 1, len(el), el[0], el[1] if len(el) > 1 else 0, 250000)
                assert "error" not in ed, ed["error"]
                for k, av in [("resistance", ed["resistance"]), ("reactance", ed["reactance"]), ("L_nh", ed["inductance_h"] * 1e9)]:
                    r, ok = cmp_rel(av, ref["lmat"][k], tol=1e-3)
                    if math.isfinite(r): max_r = max(max_r, r)
                    if not ok: errs.append(f"lmat.{k}(act={av},ref={ref['lmat'][k]},rel={r:.3e})")
                pi2 = kc.jcmd("PI2", widx, -1, hz, m_norm[0], m_norm[1], m_norm[2], cc_norm[0], cc_norm[1], 512, 512, case["fft"][0], case["fft"][1], 512, 1024, 1, len(el), el[0], el[1] if len(el) > 1 else 0, 250000)
                pr, pe = check_pi(pi2, ref["pi2"], f"{case['id']}.EDDY.PI2")
                max_r = max(max_r, pr)
                errs.extend(pe)

            elif mode == "CAP":
                names = kc.create_case(case, False)
                widx = names.index(tgt)
                cap = kc.jcmd("CAP", widx, -1, hz, cc_norm[0], cc_norm[1], 512, 512, case["fft"][0], case["fft"][1], 512, 0)
                assert "error" not in cap, cap["error"]
                if ref["contacts"] is not None and cap["contacts"] != ref["contacts"]:
                    errs.append(f"contacts({cap['contacts']}!={ref['contacts']})")
                c_ff = None if cap["capacitance_f"] is None else cap["capacitance_f"] * 1e15
                r1, ok1 = cmp_printed(c_ff, ref["C_ff"], decimals=3, tol=1e-3)
                r2, ok2 = cmp_printed(cap["resistance"], ref["R_ohm"], decimals=3, tol=1e-3)
                for r in (r1, r2):
                    if math.isfinite(r): max_r = max(max_r, r)
                if not ok1: errs.append(f"C_ff(act={c_ff},ref={ref['C_ff']},rel={r1:.3e})")
                if not ok2: errs.append(f"R_ohm(act={cap['resistance']},ref={ref['R_ohm']},rel={r2:.3e})")

            elif mode in ("PI2", "PIX"):
                names = kc.create_case(case, False)
                widx = names.index(tgt)
                res = kc.jcmd(mode, widx, -1, hz, m_norm[0], m_norm[1], m_norm[2], cc_norm[0], cc_norm[1], 512, 512, case["fft"][0], case["fft"][1], 512, 1024, 0, 0, 0, 0, 250000)
                pr, pe = check_pi(res, ref, f"{case['id']}.{mode}")
                max_r = max(max_r, pr)
                errs.extend(pe)

            elif mode == "2PORT":
                names = kc.create_case(case, False)
                widx = names.index(tgt)
                res = kc.jcmd("PI2", widx, -1, hz, m_norm[0], m_norm[1], m_norm[2], cc_norm[0], cc_norm[1], 512, 512, case["fft"][0], case["fft"][1], 512, 1024, 0, 0, 0, 0, 250000)
                assert "error" not in res, res["error"]
                sm = res["two_port"]["scattering_matrix"]
                # sm is 2x2 of [re, im]: sm[0][0]=S11, sm[0][1]=S12, sm[1][0]=S21, sm[1][1]=S22
                pairs = [("s11", sm[0][0]), ("s12", sm[0][1]), ("s21", sm[1][0]), ("s22", sm[1][1])]
                for sk, av in pairs:
                    rv = ref[sk]
                    # Compare complex magnitude difference relative to complex magnitude (handles near-zero re/im)
                    mag_ref = math.hypot(rv[0], rv[1])
                    mag_err = math.hypot(av[0] - rv[0], av[1] - rv[1])
                    r = mag_err / mag_ref if mag_ref > 1e-12 else mag_err
                    max_r = max(max_r, r)
                    if r > 1e-3:
                        errs.append(f"{sk}(act={av},ref={rv},rel={r:.3e})")

            elif mode == "SELFRES":
                names = kc.create_case(case, False)
                widx = names.index(tgt)
                f_lo = float(kc.cmd("NORM", ref["bounds_ghz"][0], 5, 0.1, 0))
                f_hi = float(kc.cmd("NORM", ref["bounds_ghz"][1], 5, 0.1, 0))
                f_step = float(kc.cmd("NORM", ref["step_ghz"], 5, 0.1, 0))
                history = []
                plan = None
                for _ in range(30):
                    hist_str = " ".join(f"{v:.17g}" for v in history)
                    plan = kc.jcmd("SELFRES", f_lo, f_hi, f_step, 0, 0, 10, 40, len(history) // 9, hist_str)
                    if "error" in plan or plan.get("status") != "need_sample":
                        break
                    req_hz = plan["next_frequency_hz"]
                    res = kc.jcmd("PI2", widx, -1, req_hz, m_norm[0], m_norm[1], m_norm[2], cc_norm[0], cc_norm[1], 512, 512, case["fft"][0], case["fft"][1], 512, 1024, 0, 0, 0, 0, 250000)
                    assert "error" not in res, res["error"]
                    ym = res["matrix"]
                    history.extend([req_hz, ym[0][0][0], ym[0][0][1], ym[0][1][0], ym[0][1][1], ym[1][0][0], ym[1][0][1], ym[1][1][0], ym[1][1][1]])
                if not plan or plan.get("status") != "found":
                    errs.append(f"SELFRES did not converge: {plan}")
                else:
                    srf_act = plan["frequency_hz"] / 1e9
                    r, ok = cmp_printed(srf_act, ref["srf_ghz"], decimals=2, tol=1e-3)
                    if math.isfinite(r): max_r = max(max_r, r)
                    if not ok: errs.append(f"srf_ghz(act={srf_act},ref={ref['srf_ghz']},rel={r:.3e})")

            elif mode == "PI3":
                names = kc.create_case(case, True)
                widx = names.index(tgt)
                gidx = names.index(case["ground_creator"]["name"])
                res = kc.jcmd("PI3", widx, gidx, hz, m_norm[0], m_norm[1], m_norm[2], cc_norm[0], cc_norm[1], 512, 512, case["fft"][0], case["fft"][1], 512, 1024, 0, 0, 0, 0, 250000)
                pr, pe = check_pi(res, ref, f"{case['id']}.PI3")
                max_r = max(max_r, pr)
                errs.extend(pe)

            elif mode == "PI4":
                names = kc.create_case(case, True)
                didx = names.index(tgt)
                p1idx = names.index(case["pads"][0])
                p2idx = names.index(case["pads"][1])
                gidx = names.index(case["ground_creator"]["name"])
                res = kc.jcmd("PAD", didx, p1idx, p2idx, gidx, hz, m_norm[0], m_norm[1], m_norm[2], cc_norm[0], cc_norm[1], 512, 512, case["fft"][0], case["fft"][1], 512, 1024, 0, 0, 0, 0, 250000)
                pr, pe = check_pi(res, ref, f"{case['id']}.PI4")
                max_r = max(max_r, pr)
                errs.extend(pe)

            elif mode == "CALCTRANS":
                names = kc.create_case(case, False)
                pidx = names.index(tgt)
                sidx = names.index(case["secondary"])
                res = kc.jcmd("TRANS", pidx, sidx, -1, hz, m_norm[0], m_norm[1], m_norm[2], cc_norm[0], cc_norm[1], 512, 512, case["fft"][0], case["fft"][1], 512, 1024, 0, 0, 0, 0, 0.0, 250000)
                assert "error" not in res, res["error"]
                tr = res["transformer"]
                for k, av in [
                    ("L1_nh", tr["first_inductance_h"] * 1e9), ("R1_ohm", tr["first_resistance_ohm"]),
                    ("L2_nh", tr["second_inductance_h"] * 1e9), ("R2_ohm", tr["second_resistance_ohm"]),
                    ("M_nh", tr["mutual_inductance_h"] * 1e9), ("k", tr["coupling"]),
                    ("Rg_ohm", tr["ground_resistance_ohm"]),
                ]:
                    r, ok = cmp_printed(av, ref[k], sig_figs=3, tol=1e-3)
                    if math.isfinite(r): max_r = max(max_r, r)
                    if not ok: errs.append(f"{k}(act={av},ref={ref[k]},rel={r:.3e})")

            elif mode == "3PORT":
                names = kc.create_case(case, False)
                i1, i2, i3 = names.index(tgt), names.index(case["secondary"]), names.index(case["third"])
                res = kc.jcmd("THREE", i1, i2, i3, -1, hz, m_norm[0], m_norm[1], m_norm[2], cc_norm[0], cc_norm[1], 512, 512, case["fft"][0], case["fft"][1], 512, 1024, 0, 0, 0, 0, 250000)
                assert "error" not in res, res["error"]
                for mkey, rkey in [("s_rect", "s"), ("y_rect", "y")]:
                    act_rows = parse_3port_record(res["records"][rkey])
                    ref_rows = ref[mkey]
                    assert act_rows and ref_rows
                    for ri in range(3):
                        for ci in range(3):
                            ar, ai = act_rows[ri][2 * ci], act_rows[ri][2 * ci + 1]
                            rr, ri_v = ref_rows[ri][2 * ci], ref_rows[ri][2 * ci + 1]
                            mag_ref = math.hypot(rr, ri_v)
                            mag_err = math.hypot(ar - rr, ai - ri_v)
                            r = mag_err / mag_ref if mag_ref > 1e-12 else mag_err
                            max_r = max(max_r, r)
                            if r > 1e-3:
                                errs.append(f"{rkey}[{ri},{ci}](rel={r:.3e})")

            dt = time.perf_counter() - t0
            passed = len(errs) == 0
            if not passed:
                all_ok = False
            rows.append(dict(
                case_id=case["id"], family=case["family"], tech=case["tech"], mode=mode,
                passed=passed, max_rel=max_r, orig_s=orig_s, re_s=dt, errors=errs,
            ))

    # --- Expected-Rejection Negative Checks (inapplicable modes) ---
    # 1. CALCTRANS on 1-winding Square must reject cleanly
    sq_case = CASES[0]
    kc.create_case(sq_case, False)
    neg_tr = kc.jcmd("TRANS", 0, 0, -1, 5e9, 50, 3, 1, 50, 20, 512, 512, 128, 128, 512, 1024, 0, 0, 0, 0, 50.0, 250000)
    neg1_ok = "error" in neg_tr
    rows.append(dict(case_id="cmos_square", family="Square", tech="CMOS", mode="CALCTRANS(reject)", passed=neg1_ok, max_rel=0.0, orig_s=0.0, re_s=0.0, errors=[] if neg1_ok else ["Expected error on 1-winding CALCTRANS"]))
    # 2. 3PORT on 1-winding Square must reject cleanly
    neg_3p = kc.jcmd("THREE", 0, 0, 0, -1, 5e9, 50, 3, 1, 50, 20, 512, 512, 128, 128, 512, 1024, 0, 0, 0, 0, 250000)
    neg2_ok = "error" in neg_3p
    rows.append(dict(case_id="cmos_square", family="Square", tech="CMOS", mode="3PORT(reject)", passed=neg2_ok, max_rel=0.0, orig_s=0.0, re_s=0.0, errors=[] if neg2_ok else ["Expected error on <3-winding 3PORT"]))
    # 3. PI4 on 1-winding Square with duplicate pad index must reject cleanly
    neg_p4 = kc.jcmd("PAD", 0, 0, 0, -1, 5e9, 50, 3, 1, 50, 20, 512, 512, 128, 128, 512, 1024, 0, 0, 0, 0, 250000)
    neg3_ok = "error" in neg_p4
    rows.append(dict(case_id="cmos_square", family="Square", tech="CMOS", mode="PI4(reject)", passed=neg3_ok, max_rel=0.0, orig_s=0.0, re_s=0.0, errors=[] if neg3_ok else ["Expected error on duplicate-pad PI4"]))
    if not (neg1_ok and neg2_ok and neg3_ok):
        all_ok = False

    kc.close()

    # Print clean summary table
    passed_n = sum(1 for r in rows if r["passed"])
    failed_n = len(rows) - passed_n
    tot_orig = sum(r["orig_s"] for r in rows)
    tot_re = sum(r["re_s"] for r in rows)
    max_all = max((r["max_rel"] for r in rows if math.isfinite(r["max_rel"])), default=0.0)
    print(f"\n=== ALL GEOMETRIES x ALL ANALYSIS MODES [{mode_label}] ===")
    print(f"{'Geometry':22s} {'Tech':6s} {'Mode':17s} {'Result':6s} {'MaxRelErr':10s} {'Orig(s)':8s} {'reASITIC(s)':11s}")
    print("-" * 86)
    for r in rows:
        st = "PASS" if r["passed"] else "FAIL"
        print(f"{r['case_id']:22s} {r['tech']:6s} {r['mode']:17s} {st:6s} {r['max_rel']:10.2e} {r['orig_s']:8.4f} {r['re_s']:11.4f}")
        if r["errors"]:
            print(f"    MISMATCH: {'; '.join(r['errors'][:4])}")
    print("-" * 86)
    print(f"Summary [{mode_label}]: {passed_n}/{len(rows)} PASS, {failed_n} FAIL | max_rel={max_all:.2e} | total Orig={tot_orig:.2f}s vs reASITIC={tot_re:.2f}s ({tot_orig/max(tot_re,1e-6):.2f}x faster)")
    return all_ok, rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--capture", action="store_true", help="Capture golden ground-truth JSON from live original ASITIC")
    parser.add_argument("--live", action="store_true", help="Run original ASITIC live instead of loading golden fixture")
    parser.add_argument("--mode", choices=["portable", "reference", "both"], default="both")
    parser.add_argument("--original-bin", type=Path, default=DEFAULT_ORIG_BIN)
    parser.add_argument("--original-libs", type=Path, default=DEFAULT_ORIG_LIBS)
    parser.add_argument("--rebuild", action="store_true")
    args = parser.parse_args()

    if args.capture or args.live:
        assert args.original_bin.exists(), f"Original ASITIC binary not found at {args.original_bin}"
        sha = hashlib.sha256(args.original_bin.read_bytes()).hexdigest()
        assert sha == ORIGINAL_SHA256, f"Original ASITIC SHA256 mismatch: {sha}"
        print(f"Running original ASITIC across {len(CASES)} geometries (all modes)...", flush=True)
        captured = []
        t0 = time.perf_counter()
        for case in CASES:
            res = capture_case_from_original(case, args.original_bin, args.original_libs)
            captured.append(res)
            print(f"  captured {case['id']:22s} ({len(res['modes'])} modes, {sum(res['timings_s'].values()):.2f}s)", flush=True)
        golden = dict(
            schema=1,
            executable_sha256=ORIGINAL_SHA256,
            case_count=len(captured),
            total_capture_seconds=round(time.perf_counter() - t0, 3),
            cases=captured,
        )
        if args.capture:
            FIXTURE_PATH.parent.mkdir(parents=True, exist_ok=True)
            FIXTURE_PATH.write_text(json.dumps(golden, indent=2) + "\n")
            print(f"Wrote golden fixture: {FIXTURE_PATH} ({len(captured)} geometries, {golden['total_capture_seconds']}s)")
    else:
        assert FIXTURE_PATH.exists(), f"Golden fixture missing: {FIXTURE_PATH} (run with --capture)"
        golden = json.loads(FIXTURE_PATH.read_text())

    build_runner(force=args.rebuild)

    overall_ok = True
    evidence = {}
    modes_to_run = [("portable (ref=0)", 0), ("x87-reference (ref=1)", 1)] if args.mode == "both" else (
        [("portable (ref=0)", 0)] if args.mode == "portable" else [("x87-reference (ref=1)", 1)]
    )
    for label, ref_num in modes_to_run:
        ok, rows = verify_suite(golden, ref_num, label)
        evidence[label] = dict(passed=sum(1 for r in rows if r["passed"]), failed=sum(1 for r in rows if not r["passed"]), total=len(rows), rows=rows)
        if not ok:
            overall_ok = False

    ev_path = ROOT / "build/evidence/all-geometry-modes.json"
    ev_path.parent.mkdir(parents=True, exist_ok=True)
    ev_path.write_text(json.dumps(evidence, indent=2) + "\n")
    sys.exit(0 if overall_ok else 1)


if __name__ == "__main__":
    main()
