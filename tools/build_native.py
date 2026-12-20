"""Compile recovered geometry and mathematical layout fixes with x87 arithmetic."""
import argparse,subprocess
from pathlib import Path
from build import OPT_SPECS,add_opt_args,resolve_opts
from kernel_sources import KERNEL, SOLVER_SOURCES, NATIVE_RUNTIME

ROOT = KERNEL.parent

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
extra_flags=[f'-DREASITIC_OPT_{name}={opts[name]}' for name,_,is_cpp in OPT_SPECS if is_cpp]
extra_sources=[]
if use_any_portable and opts['SIMD']:
    extra_flags.append('-msse2')
if use_potential:
    extra_flags.append('-DREASITIC_PORTABLE_POTENTIAL')
    extra_sources.append(KERNEL/'portable_potential.cpp')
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
               '-I'+str(KERNEL), *SOLVER_SOURCES, *extra_sources, *NATIVE_RUNTIME,
               ROOT/'tests/native_geometry.cpp',
               '/lib/i386-linux-gnu/libm.so.6','/lib/i386-linux-gnu/libc.so.6','-Wl,--dynamic-linker=/lib/ld-linux.so.2','-o',str(args.output)],check=True)
