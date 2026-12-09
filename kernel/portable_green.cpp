#include "portable_green.hpp"
extern "C" {
double cos(double);
double sin(double);
double exp(double);
double expm1(double);
double sqrt(double);
}
namespace {
struct C { double r,i; };
inline double fabs_d(double x){return x<0.0?-x:x;}
inline C cdiv(C a,C b){
    if(fabs_d(b.i)>=fabs_d(b.r)){
        const double r=b.r/b.i,d=r*r*b.i+b.i;
        return {(a.r*r+a.i)/d,(a.i*r-a.r)/d};
    }
    const double r=b.i/b.r,d=r*r*b.r+b.r;
    return {(a.i*r+a.r)/d,(a.i-a.r*r)/d};
}
inline C csqrt_nonneg_real(double re,double im){
    const double ar=fabs_d(re),ai=fabs_d(im);
    double m;
    if(ar==0.0&&ai==0.0)return {0.0,0.0};
    if(ar>=ai){const double t=ai/ar;m=ar*sqrt(1.0+t*t);}
    else{const double t=ar/ai;m=ai*sqrt(1.0+t*t);}
    if(re>0.0){
        const double t=sqrt((m+re)*0.5);
        return {t,(im/t)*0.5};
    }
    double t=sqrt((m-re)*0.5);
    if(im<0.0)t=-t;
    return {(im/t)*0.5,t};
}
inline C ctanh(double x,double y){
    // For |x| >= 20, exp(-2|x|) < 4.3e-18 < 2^-57, so tanh(x + i*y) = sgn(x) to
    // full binary64 precision without cosh/sinh overflow.
    if(x>=20.0)return {1.0,0.0};
    if(x<=-20.0)return {-1.0,0.0};
    const double e=exp(x),inv_e=1.0/e;
    const double sh=fabs_d(x)<1e-4?0.5*(expm1(x)-expm1(-x)):0.5*(e-inv_e);
    const double ch=0.5*(e+inv_e);
    const double cy=cos(y),sy=sin(y);
    return cdiv({sh*cy,ch*sy},{ch*cy,sh*sy});
}
// Hoisted log(0x1.fffffep+127) = log(FLT_MAX), replacing per-call x87::log.
constexpr double k_kh_cutoff=0x1.62e42feba39efp+6;
constexpr double k_factor=0x1.08ef67ae4dd49p-17;
}
namespace reasitic {
double portable_green_oscillating_kernel(double k,double frequency,
                                         double layer1,double layer2,double depth,
                                         double height,double separation){
    const double kh=k*height;
    if(kh>=k_kh_cutoff)return 0.0;
    const double k2=k*k,wf=k_factor*frequency;
    const C a=csqrt_nonneg_real(k2,wf*layer1);
    const C b=csqrt_nonneg_real(k2,wf*layer2);
    const double sr=a.r*a.r-a.i*a.i,si=2.0*a.r*a.i;
    const C t=ctanh(depth*a.r,depth*a.i);
    const double diff=k-b.r,neg_bi=-b.i;
    const double base_r=a.r*diff-a.i*neg_bi,base_i=a.r*neg_bi+a.i*diff;
    const double kr=k*b.r,ki=k*b.i;
    const double nr=-sr+kr,ni=-si+ki;
    const C num{(nr*t.r-ni*t.i)+base_r,base_i+(ni*t.r+nr*t.i)};
    const double sum=k+b.r,dr=sr+kr,di=si+ki;
    const C den{(a.r*sum-a.i*b.i)+(dr*t.r-di*t.i),(sum*a.i+a.r*b.i)+(di*t.r+dr*t.i)};
    const double integrand=cdiv(num,den).i;
    return ((cos(k*separation)*integrand)*exp(-kh))/k;
}
double portable_green_reflection_kernel(double k,double height){
    const double kh=k*height;
    if(kh>=k_kh_cutoff)return 0.0;
    return exp(-kh);
}
}
