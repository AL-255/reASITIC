"""Build the browser kernel from the pinned C++ recovery and SoftFloat."""
import argparse,concurrent.futures,hashlib,json,os,shutil,subprocess
from pathlib import Path
from port_geometry import generate,SOURCES
from port_libm import build as build_libm
from port_libbf import build as build_libbf
from port_potential import generate as generate_portable_potential
from package_site import package
ROOT=Path(__file__).resolve().parents[1]

KERNEL_SOURCES=[
    'extended_network.cpp','folded_network.cpp','bridge.cpp','simulation.cpp',
    'coupling.cpp','capacitance.cpp','two_port_records.cpp','port_schedule.cpp',
    'self_resonance.cpp','automatic_cells.cpp','three_history.cpp',
    'transcendentals.cpp','portable_gmd.cpp','portable_gmd_big.cpp',
    'portable_lapack.cpp','portable_green.cpp',
    'pi_shunts.cpp','numerical_policy.cpp','math_probe.cpp',
    'runtime_math.cpp','eddy_runtime.cpp','command_input.cpp',
]

def _headers_mtime(directories):
    latest=0.0
    for directory in directories:
        if not directory.exists():continue
        for header in directory.rglob('*'):
            if header.suffix in ('.h','.hpp','.inc') and header.is_file():
                latest=max(latest,header.stat().st_mtime)
    return latest

def main():
    parser=argparse.ArgumentParser();parser.add_argument('--emxx',default=os.environ.get('EMXX',shutil.which('em++') or str(Path.home()/'emsdk/upstream/emscripten/em++')));parser.add_argument('--jobs',type=int,default=min(8,os.cpu_count() or 4));args=parser.parse_args()
    manifests={}
    for vendor, source_dir in [('asitic', ROOT/'build/solver-sources'), ('softfloat', ROOT/'vendor/softfloat')]:
        manifest=json.loads((source_dir/'provenance.json').read_text())
        for name,digest in manifest['files'].items():
            if hashlib.sha256((source_dir/name).read_bytes()).hexdigest()!=digest:raise RuntimeError('Reference snapshot changed: '+vendor+'/'+name)
        manifests[vendor]=manifest
    emxx_resolved=shutil.which(args.emxx) or args.emxx
    clang_candidate=Path(emxx_resolved).resolve().parent.parent/'bin/clang++'
    clang=clang_candidate if clang_candidate.is_file() else None
    port=generate(clang=clang);portable_potential=generate_portable_potential(port);dist=ROOT/'dist'
    if dist.exists():shutil.rmtree(dist)
    shutil.copytree(ROOT/'web',dist)
    inc=['-I'+str(port),'-I'+str(ROOT/'kernel'),'-I'+str(ROOT/'vendor/softfloat/include'),'-I'+str(ROOT/'vendor/softfloat/8086'),'-I'+str(ROOT/'vendor/libbf')]
    c_flags=['-O3','-flto','-fno-fast-math','-ffp-contract=off','-DSOFTFLOAT_FAST_INT64','-DINLINE_LEVEL=5','-DSOFTFLOAT_ROUND_ODD']
    cxx_flags=['-std=c++17',*c_flags,'-fno-exceptions','-fno-rtti','-include',str(ROOT/'kernel/soft_real.hpp'),'-fpack-struct=4']
    version=subprocess.check_output([args.emxx,'--version'],text=True)
    fingerprint=hashlib.sha256((version+repr(c_flags)+repr(cxx_flags)+(ROOT/'kernel/platform.h').read_text()+json.dumps(manifests['softfloat'],sort_keys=True)).encode()).hexdigest()
    objdir=ROOT/'build/obj'/fingerprint[:16];objdir.mkdir(parents=True,exist_ok=True)
    cxx_objdir=ROOT/'build/obj-cxx'/fingerprint[:16];cxx_objdir.mkdir(parents=True,exist_ok=True)
    header_mtime=_headers_mtime([ROOT/'kernel',port/'asitic',ROOT/'vendor/softfloat',ROOT/'vendor/libbf'])

    jobs=[]
    objects=[]
    for p in sorted((ROOT/'vendor/softfloat').rglob('*.c')):
        obj=objdir/(p.parent.name+'_'+p.stem+'.o');objects.append(str(obj))
        if not obj.exists() or p.stat().st_mtime>obj.stat().st_mtime:
            jobs.append([args.emxx,'-x','c',*c_flags,*inc,'-c',str(p),'-o',str(obj)])

    cxx_units=[(portable_potential,'port_portable_potential')]
    cxx_units+=[(ROOT/'kernel'/name,'kernel_'+Path(name).stem) for name in KERNEL_SOURCES]
    cxx_units+=[(port/(n+'.cpp'),'port_'+n) for n in SOURCES]
    for src,stem in cxx_units:
        obj=cxx_objdir/(stem+'.o');objects.append(str(obj))
        needed_mtime=max(src.stat().st_mtime,header_mtime)
        if not obj.exists() or needed_mtime>obj.stat().st_mtime:
            jobs.append([args.emxx,*cxx_flags,*inc,'-c',str(src),'-o',str(obj)])

    if jobs:
        with concurrent.futures.ThreadPoolExecutor(max_workers=max(1,args.jobs)) as pool:
            list(pool.map(lambda command:subprocess.run(command,check=True),jobs))

    objects+=build_libm(args.emxx,dist)
    objects+=build_libbf(args.emxx,dist)
    cmd=[args.emxx,'-O3','-flto','-fno-fast-math','-ffp-contract=off','-fno-exceptions','-fno-rtti',*objects,
         '-sMODULARIZE=1','-sEXPORT_ES6=1','-sENVIRONMENT=web,worker,node','-sINITIAL_MEMORY=67108864','-sSTACK_SIZE=1048576','-sALLOW_MEMORY_GROWTH=1','-sFILESYSTEM=0',
         '-sEXPORTED_FUNCTIONS=["_loaded_port_impedance","_malloc","_free","_generate","_create_geometry","_set_layer_name","_set_geometry_options","_set_ring_gap_radians","_normalize_value","_reset_technology","_set_substrate","_set_substrate_material","_finalize_technology","_set_metal","_set_metal_rules","_set_via","_last_warnings","_analyze","_coupling","_optimization_plan","_optimization_multimetal_plan","_optimization_create","_optimization_accept","_set_potential_memo","_potential_memo_stats","_simulate","_solver_limits","_simulate_capacitance","_max_contact_count","_potential_grid_fits","_probe_math","_probe_potential_contact","_probe_gmd","_probe_error_power","_set_reference_numerics","_probe_retained_math","_probe_runtime_trig","_probe_green","_simulate_eddy","_simulate_pi3","_simulate_network","_simulate_extended_network","_simulate_pad_network","_simulate_transformer","_simulate_three_port","_probe_three_port","_probe_three_port_conversion","_probe_two_port_output","_port_frequency_schedule","_automatic_cell_limits","_set_max_width_cells","_edit_geometry","_self_resonance_plan","_shape_kind","_port_analysis_plan","_capacitor_port_matrix","_capacitor_port_response"]',
         '-sEXPORTED_RUNTIME_METHODS=["UTF8ToString","HEAPF64"]','-o',str(dist/'asitic.js')]
    subprocess.run(cmd,check=True)
    site=package(dist)
    print('Built',dist/'asitic.wasm','in browser release',site['release'])
if __name__=='__main__':main()
