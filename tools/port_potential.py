"""Build the recovered layered Green equations with ordinary binary64 arithmetic.

The reference implementation is preserved in port_geometry. Production uses
the same layer transfers, spectral weights, FFT and original constants here,
without emulating x87 operations inside every spectral sample/butterfly.
"""
import math, re
from port_geometry import source


def _chebyshev_tables_cpp():
    n = 8
    xs = [math.cos((2 * j + 1) * math.pi / (2 * n)) for j in range(n)]
    ws = [
        [math.cos(m * (2 * j + 1) * math.pi / (2 * n)) * (1.0 / n if m == 0 else 2.0 / n) for j in range(n)]
        for m in range(n)
    ]
    lines = ['static constexpr double cheb8_x[8]={']
    lines.append('    ' + ','.join(f'{v:.17g}' for v in xs))
    lines.append('};')
    lines.append('static constexpr double cheb8_w[8][8]={')
    for row in ws:
        lines.append('    {' + ','.join(f'{v:.17g}' for v in row) + '},')
    lines.append('};')
    return '\n'.join(lines) + '\n'


def generate(target):
    text = source('potential_tables')
    text = text[text.index('namespace asitic {') + len('namespace asitic {'):text.rfind('}')]
    dispatch='\n#if defined(__EMSCRIPTEN__) || defined(REASITIC_PORTABLE_POTENTIAL)\n    if(!reasitic::reference_numerics()){reasitic::generate_portable_potential_tables(source,target,g,out,memory,status);return;}\n#endif\n'
    assert text.count(dispatch)==1
    text=text.replace(dispatch,'\n')
    start = text.index('double potential_tanh(long double x) {')
    end = text.index('\nstruct Transfer', start)
    text = text[:start] + 'double potential_tanh(double x) { return ::tanh(x); }\n' + text[end:]
    text = text.replace('long double', 'double')
    text = re.sub(r'(?<![\w.])((?:0x[\da-f]+(?:\.[\da-f]*)?p[+-]?\d+|\d+(?:\.\d*)?(?:e[+-]?\d+)?))L\b', r'\1', text, flags=re.I)
    text = text.replace('using x87::binary64;', '')
    text = text.replace('x87::binary64', 'binary64')
    for name in ['sin', 'exp', 'sqrt']:
        text = text.replace('x87::' + name, '::' + name)
    text = text.replace('legacy::divide', 'divide')

    # Optimization 1: When source == target (same dielectric layer — 100% of
    # CMOS/BiCMOS same-layer metal pairs), from_source and from_target execute
    # identical transfer calls and divide to {1, 0}.
    same_layer_old = (
        '    const auto from_source=down?potential_source_down(source,last,k,source_height,layers):potential_source_up(source,k,source_height,layers);\n'
        '    const auto from_target=down?potential_source_down(target,last,k,source_height,layers):potential_source_up(target,k,source_height,layers);\n'
        '    const auto ratio=divide(from_source,from_target);'
    )
    same_layer_new = (
        '    const ComplexValue ratio=(source==target)?ComplexValue{1,0}:divide(\n'
        '        down?potential_source_down(source,last,k,source_height,layers):potential_source_up(source,k,source_height,layers),\n'
        '        down?potential_source_down(target,last,k,source_height,layers):potential_source_up(target,k,source_height,layers));'
    )
    assert text.count(same_layer_old) == 1
    text = text.replace(same_layer_old, same_layer_new, 1)

    # Optimization 2: Precompute FFT twiddles once per axis length in
    # transform_potential_grid instead of calling sin() inside every row/col.
    fft_old = text[text.index('void potential_fft(ComplexValue* a,int n) {'):text.index('void transform_potential_grid_allocated(')]
    fft_new = '''void build_fft_twiddles(int n,double* tw_r,double* tw_i) {
    constexpr double two_pi=0x1.921fb54442d1cp+2;
    for(int half=1;half<n;half<<=1) {
        const int step=half*2;
        const double angle=two_pi/step;
        const double sine=::sin(0.5*angle);
        const double wpr=(sine*-2.0)*sine;
        const double wpi=::sin(angle);
        double wr=1.0,wi=0.0;
        for(int m=0;m<half;++m) {
            tw_r[half+m]=wr;tw_i[half+m]=wi;
            const double old_wr=wr;
            wr=(wr*wpr-wi*wpi)+wr;
            wi=wi*wpr+old_wr*wpi+wi;
        }
    }
}
void potential_fft_twiddled(ComplexValue* a,int n,const double* tw_r,const double* tw_i) {
    for(int i=0,j=0;i<n-1;++i) {
        if(i<j) { const ComplexValue t=a[j];a[j]=a[i];a[i]=t; }
        int k=n>>1;
        for(;k>1 && j>=k;k>>=1)j-=k;
        j+=k;
    }
    for(int half=1;half<n;half<<=1) {
        const int step=half*2;
        const double* tr_base=tw_r+half;
        const double* ti_base=tw_i+half;
#if REASITIC_OPT_SIMD
        for(int m=0;m<half;++m) {
            reasitic::simd::f64x2 w_rr,w_ii;
            reasitic::simd::c_prep_mul(tr_base[m],ti_base[m],w_rr,w_ii);
            for(int i=m;i<n;i+=step) {
                const auto va=reasitic::simd::f64x2_load(&a[i].real);
                const auto vb=reasitic::simd::f64x2_load(&a[i+half].real);
                const auto vt=reasitic::simd::c_mul_prepped(w_rr,w_ii,vb);
                reasitic::simd::f64x2_store(&a[i+half].real,reasitic::simd::f64x2_sub(va,vt));
                reasitic::simd::f64x2_store(&a[i].real,reasitic::simd::f64x2_add(va,vt));
            }
        }
#else
        for(int m=0;m<half;++m) {
            const double wr=tr_base[m],wi=ti_base[m];
            for(int i=m;i<n;i+=step) {
                const auto other=a[i+half];
                const double tr=wr*other.real-wi*other.imag;
                const double ti=wr*other.imag+wi*other.real;
                const double ar=a[i].real,ai=a[i].imag;
                a[i+half]={ar-tr,ai-ti};
                a[i]={ar+tr,ai+ti};
            }
        }
#endif
    }
}
void potential_fft(ComplexValue* a,int n) {
    if(n<=1)return;
    static double cached_r[2048],cached_i[2048];
    static int cached_n=0;
    if(n<=2048) {
        if(cached_n!=n) { build_fft_twiddles(n,cached_r,cached_i);cached_n=n; }
        potential_fft_twiddled(a,n,cached_r,cached_i);
        return;
    }
    for(int i=0,j=0;i<n-1;++i) {
        if(i<j) { const ComplexValue t=a[j];a[j]=a[i];a[i]=t; }
        int k=n>>1;
        for(;k>1 && j>=k;k>>=1)j-=k;
        j+=k;
    }
    for(int half=1;half<n;) {
        const int step=half*2;
        constexpr double two_pi=0x1.921fb54442d1cp+2;
        const double angle=two_pi/step;
        const double sine=::sin(0.5*angle);
        const double wpr=(sine*-2.0)*sine;
        const double wpi=::sin(angle);
        double wr=1,wi=0;
        for(int m=0;m<half;++m) {
            for(int i=m;i<n;i+=step) {
                const auto other=a[i+half];
                const double tr=wr*other.real-wi*other.imag;
                const double ti=wr*other.imag+wi*other.real;
                a[i+half]={a[i].real-tr,a[i].imag-ti};
                a[i]={tr+a[i].real,ti+a[i].imag};
            }
            const double old_wr=wr;
            wr=(wr*wpr-wi*wpi)+wr;
            wi=wi*wpr+old_wr*wpi+wi;
        }
        half=step;
    }
}
void transform_potential_grid(ComplexValue* grid,int nx,int ny,ComplexValue* scratch) {
    const int stride=ny+1;
    const int len_y=2*ny,len_x=2*nx;
    static double tw_r_y[2048],tw_i_y[2048],tw_r_x[2048],tw_i_x[2048];
    static int cached_len_y=0,cached_len_x=0;
    const bool cached_y=len_y>1 && len_y<=2048;
    const bool cached_x=len_x>1 && len_x<=2048;
    if(cached_y && cached_len_y!=len_y) { build_fft_twiddles(len_y,tw_r_y,tw_i_y);cached_len_y=len_y; }
    for(int x=0;x<=nx;++x) {
        for(int y=0;y<=ny;++y)scratch[y]=grid[x*stride+y];
        for(int y=ny+1;y<len_y;++y)scratch[y]=grid[x*stride+len_y-y];
        if(cached_y)potential_fft_twiddled(scratch,len_y,tw_r_y,tw_i_y);
        else potential_fft(scratch,len_y);
        for(int y=0;y<=ny;++y)grid[x*stride+y]=scratch[y];
    }
    const double* rx=tw_r_x;const double* ix=tw_i_x;
    if(cached_x) {
        if(len_x==len_y && cached_y) { rx=tw_r_y;ix=tw_i_y; }
        else { if(cached_len_x!=len_x) { build_fft_twiddles(len_x,tw_r_x,tw_i_x);cached_len_x=len_x; } }
    }
    for(int y=0;y<=ny;++y) {
        for(int x=0;x<=nx;++x)scratch[x]=grid[x*stride+y];
        for(int x=nx+1;x<len_x;++x)scratch[x]=grid[(len_x-x)*stride+y];
        if(cached_x)potential_fft_twiddled(scratch,len_x,rx,ix);
        else potential_fft(scratch,len_x);
        for(int x=0;x<=nx;++x)grid[x*stride+y]=scratch[x];
    }
}
'''
    text = text.replace(fft_old, fft_new, 1)

    # Optimization 3: Hoist metal parameters out of the 2D loop, exploit exact
    # (x,y)<->(y,x) symmetry on square chips (2x fewer spectral evaluations),
    # and divide once by exact (x*x)*(y*y).
    grid_old = (
        '    for(int x=0;x<=g.nx;++x)for(int y=0;y<=g.ny;++y) {\n'
        '        auto& z=out.xy[x*((reasitic::reference_numerics()?g.nx:g.ny)+1)+y];\n'
        '        if(x==0 || y==0 || x==g.nx || y==g.ny) { z={0,0};continue; }\n'
        '        const double kx=(static_cast<double>(x)*pi)/g.width,ky=(static_cast<double>(y)*pi)/g.height;\n'
        '        z=sample(binary64(::sqrt(kx*kx+ky*ky)),false);\n'
        '        const ComplexValue dx{static_cast<double>(x),0},dy{static_cast<double>(y),0};\n'
        '        z=divide(z,dx);z=divide(z,dx);z=divide(z,dy);z=divide(z,dy);\n'
        '    }'
    )
    grid_new = (
        '    const int stride=g.ny+1;\n'
        '    const bool square=(g.nx==g.ny && g.width==g.height);\n'
        '    const auto& sm_h=g.metals[source];const auto& tm_h=g.metals[target];\n'
        '    const int sl_h=*reinterpret_cast<const int*>(sm_h.prefix+0xa0),tl_h=*reinterpret_cast<const int*>(tm_h.prefix+0xa0);\n'
        '    double sh_xy=*reinterpret_cast<const double*>(sm_h.prefix+0xa8),th_xy=*reinterpret_cast<const double*>(tm_h.prefix+0xa8);\n'
        '    const bool a_xy=sh_xy<th_xy;\n'
        '    if(source!=target) {\n'
        '        if(a_xy) { sh_xy+=0.5*sm_h.thickness;th_xy-=0.5*tm_h.thickness; }\n'
        '        else { sh_xy-=0.5*sm_h.thickness;th_xy+=0.5*tm_h.thickness; }\n'
        '    }\n'
        '    for(int x=0;x<=g.nx;++x) { out.xy[x*stride]={0,0};out.xy[x*stride+g.ny]={0,0}; }\n'
        '    for(int y=1;y<g.ny;++y) { out.xy[y]={0,0};out.xy[g.nx*stride+y]={0,0}; }\n'
        '    const double pi_over_w=pi/g.width,pi_over_h=pi/g.height;\n'
        '    bool used_spline=false;\n'
        '#if REASITIC_OPT_POTENTIAL_SPLINE\n'
        '    if(!reasitic::reference_numerics() && g.nx>2 && g.ny>2) {\n'
        '        const long long nx_int=g.nx-1,ny_int=g.ny-1;\n'
        '        const long long direct_evals=square?(nx_int*(nx_int+1))/2:nx_int*ny_int;\n'
        '        if(direct_evals>512) {\n'
        '            constexpr int P=64;\n'
        '            const double k_min=::sqrt(pi_over_w*pi_over_w+pi_over_h*pi_over_h);\n'
        '            const double kx_max=static_cast<double>(nx_int)*pi_over_w,ky_max=static_cast<double>(ny_int)*pi_over_h;\n'
        '            const double k_max=::sqrt(kx_max*kx_max+ky_max*ky_max);\n'
        '            const double u0=::sqrt(::sqrt(::sqrt(k_min))),u1=::sqrt(::sqrt(::sqrt(k_max)));\n'
        '            if(__builtin_isfinite(u0) && __builtin_isfinite(u1) && u1>u0) {\n'
        '                ComplexValue panels[P][8];\n'
        '                const double du=(u1-u0)/static_cast<double>(P);\n'
        '                const double half_du=0.5*du;\n'
        '                bool ok=true;\n'
        '                for(int p=0;p<P && ok;++p) {\n'
        '                    const double mid=u0+(static_cast<double>(p)+0.5)*du;\n'
        '                    ComplexValue vals[8];\n'
        '                    for(int j=0;j<8;++j) {\n'
        '                        const double u=mid+half_du*cheb8_x[j];\n'
        '                        const double u2=u*u,u4=u2*u2,kj=u4*u4;\n'
        '                        const auto z=a_xy?potential_spectral_a(sl_h,tl_h,g.layer_count-1,kj,sh_xy,th_xy,g.layers):\n'
        '                                          potential_spectral_b(sl_h,tl_h,g.layer_count-1,kj,sh_xy,th_xy,g.layers);\n'
        '                        vals[j]={kj*z.real,kj*z.imag};\n'
        '                        if(!__builtin_isfinite(vals[j].real) || !__builtin_isfinite(vals[j].imag)) { ok=false;break; }\n'
        '                    }\n'
        '                    if(!ok)break;\n'
        '                    for(int m=0;m<8;++m) {\n'
        '                        double sr=0.0,si=0.0;\n'
        '                        for(int j=0;j<8;++j) { sr+=vals[j].real*cheb8_w[m][j];si+=vals[j].imag*cheb8_w[m][j]; }\n'
        '                        panels[p][m]={sr,si};\n'
        '                    }\n'
        '                }\n'
        '                if(ok) {\n'
        '                    const double inv_du=static_cast<double>(P)/(u1-u0);\n'
        '                    for(int x=1;x<g.nx;++x) {\n'
        '                        const double kx=static_cast<double>(x)*pi_over_w;\n'
        '                        const double kx2=kx*kx;\n'
        '                        const double x2=static_cast<double>(x)*static_cast<double>(x);\n'
        '                        const int y_start=square?x:1;\n'
        '                        for(int y=y_start;y<g.ny;++y) {\n'
        '                            const double ky=static_cast<double>(y)*pi_over_h;\n'
        '                            const double k=::sqrt(kx2+ky*ky);\n'
        '                            const double u=::sqrt(::sqrt(::sqrt(k)));\n'
        '                            const double pos=(u-u0)*inv_du;\n'
        '                            int idx=static_cast<int>(pos);\n'
        '                            if(idx<0)idx=0;else if(idx>=P)idx=P-1;\n'
        '                            const double s=2.0*(pos-static_cast<double>(idx))-1.0;\n'
        '                            const ComplexValue* c=panels[idx];\n'
        '                            using namespace reasitic::simd;\n'
        '                            const f64x2 vs=f64x2_splat(s),vs2=f64x2_splat(s+s);\n'
        '                            f64x2 b1=f64x2_load(&c[7].real),b2=f64x2_zero();\n'
        '                            for(int m=6;m>=1;--m) {\n'
        '                                const f64x2 b0=f64x2_add(f64x2_sub(f64x2_mul(vs2,b1),b2),f64x2_load(&c[m].real));\n'
        '                                b2=b1;b1=b0;\n'
        '                            }\n'
        '                            f64x2 val=f64x2_add(f64x2_sub(f64x2_mul(vs,b1),b2),f64x2_load(&c[0].real));\n'
        '                            const double denom=k*x2*(static_cast<double>(y)*static_cast<double>(y));\n'
        '                            val=f64x2_div(val,f64x2_splat(denom));\n'
        '                            f64x2_store(&out.xy[x*stride+y].real,val);\n'
        '                            if(square && y!=x)f64x2_store(&out.xy[y*stride+x].real,val);\n'
        '                        }\n'
        '                    }\n'
        '                    used_spline=true;\n'
        '                }\n'
        '            }\n'
        '        }\n'
        '    }\n'
        '#endif\n'
        '    if(!used_spline) {\n'
        '        for(int x=1;x<g.nx;++x) {\n'
        '            const double kx=static_cast<double>(x)*pi_over_w;\n'
        '            const double x2=static_cast<double>(x)*static_cast<double>(x);\n'
        '            const int y_start=square?x:1;\n'
        '            for(int y=y_start;y<g.ny;++y) {\n'
        '                const double ky=static_cast<double>(y)*pi_over_h;\n'
        '                const double k=::sqrt(kx*kx+ky*ky);\n'
        '                auto z=a_xy?potential_spectral_a(sl_h,tl_h,g.layer_count-1,k,sh_xy,th_xy,g.layers):\n'
        '                            potential_spectral_b(sl_h,tl_h,g.layer_count-1,k,sh_xy,th_xy,g.layers);\n'
        '                const double denom=x2*(static_cast<double>(y)*static_cast<double>(y));\n'
        '                z={z.real/denom,z.imag/denom};\n'
        '                out.xy[x*stride+y]=z;\n'
        '                if(square && y!=x)out.xy[y*stride+x]=z;\n'
        '            }\n'
        '        }\n'
        '    }'
    )
    assert text.count(grid_old) == 1
    text = text.replace(grid_old, grid_new, 1)

    # Keep these helpers separate from the historical functions during ADL.
    for name in ['potential_clipped_cosh', 'build_fft_twiddles', 'potential_fft_twiddled', 'potential_fft', 'transform_potential_grid_allocated', 'transform_potential_grid', 'potential_tanh', 'potential_transfer_up', 'potential_transfer_down', 'potential_source_up', 'potential_source_down', 'potential_spectral_a', 'potential_spectral_b', 'generate_potential_tables']:
        text = re.sub(r'\b' + name + r'\b', 'portable_' + name, text)
    assert 'x87::' not in text and 'asm(' not in text and 'long double' not in text
    prefix = '''// Generated from the pinned recovered Green equations; do not edit.
#include "portable_potential.hpp"
#include "numerical_policy.hpp"
#include "opt_config.hpp"
#include "simd_math.hpp"
extern "C" double tanh(double);
extern "C" double sin(double);
extern "C" double exp(double);
extern "C" double sqrt(double);
namespace reasitic::portable_green {
using namespace asitic;
static_assert(sizeof(ComplexValue)==16,"ComplexValue must be two contiguous doubles");
inline double binary64(double x){return x;}
inline double abs_double(double x){return x<0?-x:x;}
inline ComplexValue divide(ComplexValue a,ComplexValue b){
    if(b.imag==0)return {a.real/b.real,a.imag/b.real};
    if(abs_double(b.imag)>=abs_double(b.real)){
        const double r=b.real/b.imag,d=r*r*b.imag+b.imag;
        return {(a.real*r+a.imag)/d,(a.imag*r-a.real)/d};
    }
    const double r=b.imag/b.real,d=r*r*b.real+b.real;
    return {(a.imag*r+a.real)/d,(a.imag-a.real*r)/d};
}
''' + _chebyshev_tables_cpp()
    suffix = '''
}
namespace reasitic {
namespace {
unsigned g_active_potential_metal_mask=~0u;
}
void set_active_potential_metal_mask(unsigned mask){g_active_potential_metal_mask=mask;}
unsigned active_potential_metal_mask(){return g_active_potential_metal_mask;}
void generate_portable_potential_tables(int source,int target,
    const asitic::PotentialTableGeometry& g,asitic::PotentialTableOutput out,
    asitic::SolverMemory memory,asitic::WarningSink status){
#if REASITIC_OPT_ACTIVE_METALS
    if(!reasitic::reference_numerics()){
        const unsigned mask=g_active_potential_metal_mask;
        if(source>=0 && source<32 && target>=0 && target<32){
            if(((mask>>source)&1u)==0u || ((mask>>target)&1u)==0u)return;
        }
    }
#endif
    portable_green::portable_generate_potential_tables(source,target,g,out,memory,status);
}
}
'''
    output = target / 'portable_potential.cpp'
    content = prefix + text + suffix
    if not output.exists() or output.read_text() != content:
        output.write_text(content)
    return output
