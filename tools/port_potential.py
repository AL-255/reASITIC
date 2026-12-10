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

    # Physics mode: exact 3D conducting-slab layered Green's function + Ewald
    # open-wafer high-pass split (1 - exp(-(k*sigma)^2)), removing finite-box
    # Neumann wall artifacts while retaining exact 1/r FFT panel integration.
    sample_old = '    const auto sample=[&](double k,bool y_axis) {'
    sample_new = (
        '    const double ewald_sigma=0.1*(g.width<g.height?g.width:g.height);\n'
        '    const auto physics_sample=[&](double k) -> ComplexValue {\n'
        '        const double ks=k*ewald_sigma;\n'
        '        const double w_hi=ks<10.0?(1.0-::exp(-(ks*ks))):1.0;\n'
        '        const ComplexValue v=physics_green_3d(source,target,g.metals,g.layers.view(),g.layer_count,k);\n'
        '        return {v.real*w_hi,v.imag*w_hi};\n'
        '    };\n'
        '    const bool use_physics=reasitic::physics_mode();\n'
        '    const auto sample=[&](double k,bool y_axis) {\n'
        '        if(use_physics)return physics_sample(k);'
    )
    assert text.count(sample_old) == 1
    text = text.replace(sample_old, sample_new, 1)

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
        '                        const auto z=use_physics?physics_sample(kj):\n'
        '                                     (a_xy?potential_spectral_a(sl_h,tl_h,g.layer_count-1,kj,sh_xy,th_xy,g.layers):\n'
        '                                           potential_spectral_b(sl_h,tl_h,g.layer_count-1,kj,sh_xy,th_xy,g.layers));\n'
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
        '                auto z=use_physics?physics_sample(k):\n'
        '                       (a_xy?potential_spectral_a(sl_h,tl_h,g.layer_count-1,k,sh_xy,th_xy,g.layers):\n'
        '                             potential_spectral_b(sl_h,tl_h,g.layer_count-1,k,sh_xy,th_xy,g.layers));\n'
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
#include "engine.hpp"
#include "numerical_policy.hpp"
#include "opt_config.hpp"
#include "simd_math.hpp"
extern "C" double tanh(double);
extern "C" double sin(double);
extern "C" double cos(double);
extern "C" double exp(double);
extern "C" double sqrt(double);
namespace reasitic::portable_green {
using namespace asitic;
static_assert(sizeof(ComplexValue)==16,"ComplexValue must be two contiguous doubles");
inline double binary64(double x){return x;}
inline double abs_double(double x){return x<0?-x:x;}
inline ComplexValue c_mul(ComplexValue a,ComplexValue b){return {a.real*b.real-a.imag*b.imag,a.real*b.imag+a.imag*b.real};}
inline ComplexValue divide(ComplexValue a,ComplexValue b){
    if(b.imag==0)return {a.real/b.real,a.imag/b.real};
    if(abs_double(b.imag)>=abs_double(b.real)){
        const double r=b.real/b.imag,d=r*r*b.imag+b.imag;
        return {(a.real*r+a.imag)/d,(a.imag*r-a.real)/d};
    }
    const double r=b.imag/b.real,d=r*r*b.real+b.real;
    return {(a.imag*r+a.real)/d,(a.imag-a.real*r)/d};
}
inline ComplexValue tl_step(ComplexValue y_in,ComplexValue y_lay,double th){
    return c_mul(y_lay,divide({y_in.real+y_lay.real*th,y_in.imag+y_lay.imag*th},{y_lay.real+y_in.real*th,y_lay.imag+y_in.imag*th}));
}
inline ComplexValue y_down_at(double z_pos,double k,const PotentialLayers& layers,int last){
    const auto* z=layers.depths;const auto* c=layers.coefficients;
    ComplexValue yd{0,0};bool has_y=false;
    for(int i=0;i<=last;++i){
        const double z_hi=z_pos>z[i+1]?z_pos:z[i+1],d=z[i]-z_hi;
        if(d>0.0){
            const ComplexValue yi=divide({1,0},c[i]);
            const double th=::tanh(k*d);
            yd=has_y?tl_step(yd,yi,th):divide(yi,{th,0});has_y=true;
        }
    }
    return yd;
}
inline ComplexValue y_up_at(double z_pos,double k,const PotentialLayers& layers,int last){
    const auto* z=layers.depths;const auto* c=layers.coefficients;
    double eps_top=0.0;
    const auto ev=reasitic::engine_view();
    if(ev.substrate && last>=0 && last<ev.substrate_count)
        __builtin_memcpy(&eps_top,ev.substrate[last].prefix+4,8);
    const ComplexValue y_top=divide({1,0},c[last]);
    ComplexValue yu=eps_top>0.0?ComplexValue{0.0,y_top.imag/eps_top}:ComplexValue{0.0,0.0};
    for(int i=last;i>=0;--i){
        const double z_lo=z_pos<z[i]?z_pos:z[i],d=z_lo-z[i+1];
        if(d>0.0)yu=tl_step(yu,divide({1,0},c[i]),::tanh(k*d));
    }
    return yu;
}
inline int layer_of_mid(double z_top,double z_bot,const double* z,int last){
    const double zm=0.5*(z_top+z_bot);
    for(int i=0;i<=last;++i)if(zm>=z[i+1] && zm<=z[i])return i;
    return last;
}
inline double c_mag(ComplexValue v){
    const double ar=abs_double(v.real),ai=abs_double(v.imag);
    if(ar==0.0 && ai==0.0)return 0.0;
    if(ar>=ai){const double r=ai/ar;return ar*::sqrt(1.0+r*r);}
    const double r=ar/ai;return ai*::sqrt(1.0+r*r);
}
inline double sech_safe(double x){
    if(x>=700.0)return 0.0;
    const double e=::exp(-x);
    return (2.0*e)/(1.0+e*e);
}
inline void slab_t_alpha(double x,ComplexValue ym,ComplexValue y_end,ComplexValue& t_out,ComplexValue& a_out){
    const double th=::tanh(x),sc=sech_safe(x);
    t_out=divide({ym.real*sc,ym.imag*sc},{ym.real+y_end.real*th,ym.imag+y_end.imag*th});
    const double h=0.5*x;
    const double t_over_h=h<1e-4?(1.0-h*h/3.0+2.0*h*h*h*h/15.0):(::tanh(h)/h);
    const double tau=h<1e-4?(h*t_over_h): ::tanh(h);
    const double t2=1.0+tau*tau;
    a_out=divide({t_over_h*(ym.real+y_end.real*tau),t_over_h*(ym.imag+y_end.imag*tau)},
                 {ym.real*t2+2.0*y_end.real*tau,ym.imag*t2+2.0*y_end.imag*tau});
}
inline ComplexValue g_ii_slab(double x,double k,ComplexValue ym,ComplexValue yd,ComplexValue yu){
    const double h=0.5*x;
    const double t_over_h=h<1e-4?(1.0-h*h/3.0+2.0*h*h*h*h/15.0):(::tanh(h)/h);
    const double tau=h<1e-4?(h*t_over_h): ::tanh(h);
    const double c1=h<1e-4?(0.5*(h/3.0-2.0*h*h*h/15.0)):((h-tau)/(2.0*h*h));
    const ComplexValue ydyu=c_mul(yd,yu),ym2=c_mul(ym,ym),ysum{yd.real+yu.real,yd.imag+yu.imag};
    const ComplexValue ymys=c_mul(ym,ysum);
    const ComplexValue N{2.0*ydyu.real*tau+ymys.real,2.0*ydyu.imag*tau+ymys.imag};
    const double t2=1.0+tau*tau;
    const ComplexValue D{2.0*(ydyu.real+ym2.real)*tau+t2*ymys.real,2.0*(ydyu.imag+ym2.imag)*tau+t2*ymys.imag};
    const ComplexValue r2=c_mul(ym,{2.0*ym.real+tau*ysum.real,2.0*ym.imag+tau*ysum.imag});
    const ComplexValue num{c1*N.real+0.5*t_over_h*r2.real,c1*N.imag+0.5*t_over_h*r2.imag};
    const ComplexValue den=c_mul(ym,D);
    return divide(num,{k*den.real,k*den.imag});
}
// Exact Galerkin projection of the N-layer Maxwell electrostatic Green's function
// (with semi-infinite open-air top boundary) onto the real-weighted equipotential
// conducting-slab charge distribution f_a(z) = wb*delta(z_b) + wt*delta(z_t) + (wi/t)*1_[z_t,z_b].
// Reduces identically to 1/(k*(Y_down+Y_up+y_m*k*t)) on lossless dielectrics (zero volume-charge
// drop), and is strictly symmetric, overflow-free, and unconditionally passive (Re G > 0, -Im G > 0)
// for every (source, target) layer pair including cross-layer lossy silicon/oxide stacks.
inline ComplexValue physics_green_3d(int source,int target,const MetalLayer* metals,
                                     const PotentialLayers& layers,int layer_count,double k){
    const auto& sm=metals[source];const auto& tm=metals[target];
    const double sb=*reinterpret_cast<const double*>(sm.prefix+0xa8),tb=*reinterpret_cast<const double*>(tm.prefix+0xa8);
    const double st=sb-sm.thickness>0.0?sb-sm.thickness:0.0,t_top=tb-tm.thickness>0.0?tb-tm.thickness:0.0;
    const int last=layer_count-1;
    const auto* z=layers.depths;const auto* c=layers.coefficients;
    auto slab_weights=[&](double zt,double zb,ComplexValue& ym,ComplexValue& yd,ComplexValue& yu,
                          double& wb,double& wt,double& wi){
        ym=divide({1,0},c[layer_of_mid(zt,zb,z,last)]);
        yd=y_down_at(zb,k,layers,last);yu=y_up_at(zt,k,layers,last);
        const double Wb=c_mag(yd),Wt=c_mag(yu),Wi=c_mag(ym)*k*(zb-zt),Wtot=Wb+Wt+Wi;
        if(Wtot>0.0){wb=Wb/Wtot;wt=Wt/Wtot;wi=Wi/Wtot;}else{wb=1.0;wt=0.0;wi=0.0;}
    };
    if(source==target || (sb==tb && st==t_top)){
        const double t=sb-st;
        if(t<=0.0){
            const ComplexValue yd=y_down_at(sb,k,layers,last),yu=y_up_at(sb,k,layers,last);
            return divide({1.0/k,0},{yd.real+yu.real,yd.imag+yu.imag});
        }
        ComplexValue ym,yd,yu,t_up,a_up,t_dn,a_dn;double wb,wt,wi;
        slab_weights(st,sb,ym,yd,yu,wb,wt,wi);
        const double x=k*t,th=::tanh(x);
        const ComplexValue yu_b=tl_step(yu,ym,th),yd_t=tl_step(yd,ym,th);
        const ComplexValue g_bb=divide({1.0/k,0},{yd.real+yu_b.real,yd.imag+yu_b.imag});
        const ComplexValue g_tt=divide({1.0/k,0},{yu.real+yd_t.real,yu.imag+yd_t.imag});
        slab_t_alpha(x,ym,yu,t_up,a_up);slab_t_alpha(x,ym,yd,t_dn,a_dn);
        const ComplexValue g_bt=c_mul(t_up,g_bb),g_bi=c_mul(a_up,g_bb),g_ti=c_mul(a_dn,g_tt);
        const ComplexValue g_ii=g_ii_slab(x,k,ym,yd,yu);
        return {wb*wb*g_bb.real+wt*wt*g_tt.real+wi*wi*g_ii.real
                +2.0*(wb*wt*g_bt.real+wb*wi*g_bi.real+wt*wi*g_ti.real),
                wb*wb*g_bb.imag+wt*wt*g_tt.imag+wi*wi*g_ii.imag
                +2.0*(wb*wt*g_bt.imag+wb*wi*g_bi.imag+wt*wi*g_ti.imag)};
    }
    const bool a_hi=(sb<tb)||(sb==tb && st<t_top);
    const double zhi_b=a_hi?sb:tb,zhi_t=a_hi?st:t_top,thi=zhi_b-zhi_t;
    const double zlo_b=a_hi?tb:sb,zlo_t=a_hi?t_top:st,tlo=zlo_b-zlo_t;
    ComplexValue ym_h,yd_h,yu_h,ym_l,yd_l,yu_l;double wbh,wth,wih,wbl,wtl,wil;
    slab_weights(zhi_t,zhi_b,ym_h,yd_h,yu_h,wbh,wth,wih);
    slab_weights(zlo_t,zlo_b,ym_l,yd_l,yu_l,wbl,wtl,wil);
    ComplexValue th_s{1.0,0.0},ah_s{1.0,0.0},tl_s{1.0,0.0},al_s{1.0,0.0};
    if(thi>0.0)slab_t_alpha(k*thi,ym_h,yu_h,th_s,ah_s);
    if(tlo>0.0)slab_t_alpha(k*tlo,ym_l,yd_l,tl_s,al_s);
    const ComplexValue F_h{wbh+wth*th_s.real+wih*ah_s.real,wth*th_s.imag+wih*ah_s.imag};
    const ComplexValue F_l{wtl+wbl*tl_s.real+wil*al_s.real,wbl*tl_s.imag+wil*al_s.imag};
    const double z_lo_face=zlo_t>zhi_b?zlo_t:zhi_b;
    ComplexValue yin=y_down_at(z_lo_face,k,layers,last),T{1.0,0.0};
    for(int i=0;i<=last;++i){
        const double bot_i=z_lo_face<z[i]?z_lo_face:z[i],top_i=zhi_b>z[i+1]?zhi_b:z[i+1],d=bot_i-top_i;
        if(d>0.0){
            const ComplexValue ym=divide({1,0},c[i]);
            const double x=k*d,th=::tanh(x),sc=sech_safe(x);
            T=c_mul(T,divide({ym.real*sc,ym.imag*sc},{ym.real+yin.real*th,ym.imag+yin.imag*th}));
            yin=tl_step(yin,ym,th);
        }
    }
    const ComplexValue ya=y_up_at(zhi_b,k,layers,last);
    const ComplexValue g_face=divide(T,{k*(ya.real+yin.real),k*(ya.imag+yin.imag)});
    return c_mul(c_mul(F_h,F_l),g_face);
}
inline double j0_ewald(double x){
    const double ax=abs_double(x);
    if(ax<8.0){
        const double y=x*x;
        return (57568490574.0+y*(-13362590354.0+y*(651619640.7+y*(-11214424.18+y*(77392.33017+y*-184.9052456)))))
              /(57568490411.0+y*(1029532985.0+y*(9494680.718+y*(59272.64853+y*(267.8532712+y)))));
    }
    const double z=8.0/ax,y=z*z,xx=ax-0.785398164;
    const double p=1.0+y*(-0.1098628627e-2+y*(0.2734510407e-4+y*(-0.2073370639e-5+y*0.2093887211e-6)));
    const double q=-0.1562499995e-1+y*(0.1430488765e-3+y*(-0.6911147651e-5+y*(0.7621095161e-6-y*0.934945152e-7)));
    return ::sqrt(0.636619772/ax)*(::cos(xx)*p-z*::sin(xx)*q);
}
''' + _chebyshev_tables_cpp()
    suffix = '''
}
namespace reasitic {
namespace {
unsigned g_active_potential_metal_mask=~0u;
struct EwaldLowKSlot {
    bool valid=false;
    int m_lo=0,m_hi=0,layer_count=0;
    double sigma=0.0,r_max=0.0;
    unsigned long long key_hash=0;
    asitic::ComplexValue tab[256];
};
EwaldLowKSlot g_ewald_cache[8]{};
int g_ewald_next=0;
unsigned long long hash_ewald_key(int lo,int hi,int lc,double sigma,const asitic::PotentialGeometry& g){
    unsigned long long h=14695981039346656037ULL;
    auto mix=[&](const void* p,unsigned n){
        const auto* b=static_cast<const unsigned char*>(p);
        for(unsigned i=0;i<n;++i){h^=b[i];h*=1099511628211ULL;}
    };
    mix(&lo,4);mix(&hi,4);mix(&lc,4);mix(&sigma,8);
    mix(g.layers.coefficients,static_cast<unsigned>(lc)*16u);
    mix(g.layers.depths,static_cast<unsigned>(lc+1)*8u);
    const auto ev=engine_view();
    if(ev.substrate && lc>0 && lc<=ev.substrate_count)mix(ev.substrate[lc-1].prefix+4,8u);
    mix(&g.metals[lo],236u);if(hi!=lo)mix(&g.metals[hi],236u);
    return h;
}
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
asitic::ComplexValue portable_potential_low_k(const asitic::PotentialContact& a,
    const asitic::PotentialContact& b,const asitic::PotentialGeometry& g){
    const int lc=engine_view().substrate_count;
    const int lo=a.metal<=b.metal?a.metal:b.metal,hi=a.metal<=b.metal?b.metal:a.metal;
    const double sigma=0.1*(g.width<g.height?g.width:g.height);
    const double r_max=::sqrt(g.width*g.width+g.height*g.height);
    const unsigned long long kh=hash_ewald_key(lo,hi,lc,sigma,g);
    EwaldLowKSlot* slot=nullptr;
    for(int i=0;i<8;++i){
        auto& s=g_ewald_cache[i];
        if(s.valid && s.key_hash==kh && s.m_lo==lo && s.m_hi==hi && s.layer_count==lc && s.sigma==sigma && s.r_max==r_max){
            slot=&s;break;
        }
    }
    if(!slot){
        slot=&g_ewald_cache[g_ewald_next];g_ewald_next=(g_ewald_next+1)&7;
        slot->valid=true;slot->m_lo=lo;slot->m_hi=hi;slot->layer_count=lc;slot->sigma=sigma;slot->r_max=r_max;slot->key_hash=kh;
        constexpr int nk=128;
        const double kmax=5.5/sigma,ds=1.0/static_cast<double>(nk);
        constexpr double inv_2pi=0.15915494309189533577;
        double ks[nk],wr[nk],wi[nk];
        for(int q=0;q<nk;++q){
            const double s=(static_cast<double>(q)+0.5)*ds;
            const double k=kmax*s*s*s,dk=3.0*kmax*s*s*ds;
            const double ks_val=k*sigma,wt=::exp(-(ks_val*ks_val))*k*dk*inv_2pi;
            const auto gv=portable_green::physics_green_3d(lo,hi,g.metals,g.layers,lc,k);
            ks[q]=k;wr[q]=gv.real*wt;wi[q]=gv.imag*wt;
        }
        const double dr=r_max/255.0;
        for(int ir=0;ir<256;++ir){
            const double rho=static_cast<double>(ir)*dr;
            double sr=0.0,si=0.0;
            for(int q=0;q<nk;++q){
                const double jv=portable_green::j0_ewald(ks[q]*rho);
                sr+=wr[q]*jv;si+=wi[q]*jv;
            }
            slot->tab[ir]={sr,si};
        }
    }
    // 2x2 Gauss-Legendre integration over contact rectangles a and b.
    constexpr double g2[2]={0.21132486540518713,0.7886751345948129};
    const double dx_cell=g.width/static_cast<double>(g.nx),dy_cell=g.height/static_cast<double>(g.ny);
    const double ax0=a.x0*dx_cell,aw=(a.x1-a.x0)*dx_cell,ay0=a.y0*dy_cell,ah=(a.y1-a.y0)*dy_cell;
    const double bx0=b.x0*dx_cell,bw=(b.x1-b.x0)*dx_cell,by0=b.y0*dy_cell,bh=(b.y1-b.y0)*dy_cell;
    double ax[2]={ax0+g2[0]*aw,ax0+g2[1]*aw},ay[2]={ay0+g2[0]*ah,ay0+g2[1]*ah};
    double bx[2]={bx0+g2[0]*bw,bx0+g2[1]*bw},by[2]={by0+g2[0]*bh,by0+g2[1]*bh};
    const double inv_dr=255.0/r_max;
    double sr=0.0,si=0.0;
    for(int ia=0;ia<2;++ia)for(int ja=0;ja<2;++ja)
        for(int ib=0;ib<2;++ib)for(int jb=0;jb<2;++jb){
            const double ddx=ax[ia]-bx[ib],ddy=ay[ja]-by[jb];
            const double pos=::sqrt(ddx*ddx+ddy*ddy)*inv_dr;
            int idx=static_cast<int>(pos);
            double frac=pos-static_cast<double>(idx);
            if(idx>=255){idx=254;frac=1.0;}
            sr+=slot->tab[idx].real+frac*(slot->tab[idx+1].real-slot->tab[idx].real);
            si+=slot->tab[idx].imag+frac*(slot->tab[idx+1].imag-slot->tab[idx].imag);
        }
    return {sr*0.0625,si*0.0625};
}
}
'''
    output = target / 'portable_potential.cpp'
    content = prefix + text + suffix
    if not output.exists() or output.read_text() != content:
        output.write_text(content)
    return output
