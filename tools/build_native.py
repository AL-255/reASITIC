"""Compile recovered geometry and mathematical layout fixes with x87 arithmetic."""
import argparse,subprocess
from pathlib import Path
from build import OPT_SPECS,add_opt_args,resolve_opts
from port_geometry import ROOT,SOURCES,source
from port_potential import generate as generate_portable_potential

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--portable-potential',action='store_true',help='Also compile binary64 portable_potential.cpp into the native harness for non-reference mode')
parser.add_argument('--portable-lapack',action='store_true',help='Also compile binary64 portable_lapack.cpp into the native harness for non-reference mode')
parser.add_argument('--portable-green',action='store_true',help='Also compile binary64 portable_green.cpp into the native harness for non-reference mode')
parser.add_argument('--portable-modal',action='store_true',help='Also compile binary64 modal_inductance.cpp into the native harness for non-reference mode')
parser.add_argument('--portable-all',action='store_true',help='Enable all zero-dependency binary64 portable fast paths (potential, lapack, green, modal)')
parser.add_argument('--output',type=Path,default=ROOT/'build/native-geometry')
add_opt_args(parser)
args=parser.parse_args()
opts=resolve_opts(args)

use_potential=args.portable_potential or args.portable_all
use_lapack=args.portable_lapack or args.portable_all
use_green=args.portable_green or args.portable_all
use_modal=args.portable_modal or args.portable_all
use_any_portable=use_potential or use_lapack or use_green or use_modal

(ROOT/'build').mkdir(exist_ok=True)
ADAPTED=['estimate','metal_area','argument_value','input_normalization','native_creators','potential_solver','eddy','later_analysis','three_port_analysis','port_records','port_sweep','extended_driver','extended_analysis','frequency_geometry','geometry_parser','geometry_dispatch','composite_geometry','self_resonance','capacitor_ports','optimization_plan','potential','potential_tables','impedance','solver','green','filaments','parallel','two_port_output']
for name in ADAPTED:
    out=ROOT/'build'/(name+'.cpp');content=source(name)
    if not out.exists() or out.read_text()!=content:out.write_text(content)
extra_flags=[f'-DREASITIC_OPT_{name}={opts[name]}' for name,_,is_cpp in OPT_SPECS if is_cpp]
extra_sources=[]
if use_any_portable and opts['SIMD']:
    extra_flags.append('-msse2')
if use_potential:
    portable_potential=generate_portable_potential(ROOT/'build')
    extra_flags.append('-DREASITIC_PORTABLE_POTENTIAL')
    extra_sources.append(str(portable_potential))
if use_lapack:
    extra_flags.append('-DREASITIC_PORTABLE_LAPACK')
if use_lapack or use_modal:
    extra_sources.append(str(ROOT/'kernel/portable_lapack.cpp'))
if use_green:
    extra_flags.append('-DREASITIC_PORTABLE_GREEN')
    extra_sources.append(str(ROOT/'kernel/portable_green.cpp'))
if use_modal:
    extra_flags.append('-DREASITIC_PORTABLE_MODAL')
    extra_sources.append(str(ROOT/'kernel/modal_inductance.cpp'))
subprocess.run(['g++','-std=c++17','-O2','-m32','-mfpmath=387','-fno-fast-math','-ffp-contract=off','-fexcess-precision=standard','-fno-pie','-fno-pic','-fno-exceptions','-fno-rtti','-fno-stack-protector','-fno-builtin','-nostdlib','-no-pie',
               *extra_flags,
               '-I'+str(ROOT/'build/solver-sources/include'),'-I'+str(ROOT/'build/solver-sources/src'),'-I'+str(ROOT/'kernel'),
               *[str(ROOT/('build/'+n+'.cpp' if n in ADAPTED else 'build/solver-sources/src/'+n+'.cpp')) for n in SOURCES],*extra_sources,str(ROOT/'kernel/bridge.cpp'),str(ROOT/'kernel/simulation.cpp'),str(ROOT/'kernel/filament_current.cpp'),str(ROOT/'kernel/coupling.cpp'),str(ROOT/'kernel/capacitance.cpp'),str(ROOT/'kernel/two_port_records.cpp'),str(ROOT/'kernel/port_schedule.cpp'),str(ROOT/'kernel/self_resonance.cpp'),str(ROOT/'kernel/automatic_cells.cpp'),str(ROOT/'kernel/numerical_policy.cpp'),str(ROOT/'kernel/three_history.cpp'),str(ROOT/'kernel/math_probe.cpp'),str(ROOT/'kernel/runtime_math.cpp'),str(ROOT/'kernel/eddy_runtime.cpp'),str(ROOT/'kernel/command_input.cpp'),str(ROOT/'tests/native_geometry.cpp'),
               '/lib/i386-linux-gnu/libm.so.6','/lib/i386-linux-gnu/libc.so.6','-Wl,--dynamic-linker=/lib/ld-linux.so.2','-o',str(args.output)],check=True)
