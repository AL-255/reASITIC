#pragma once
#include "soft_real.hpp"
extern "C" long double ldexpl(long double,int);
namespace asitic::x87 {
SoftReal sin(SoftReal);
SoftReal cos(SoftReal);
SoftReal atan2(SoftReal,SoftReal);
SoftReal log(SoftReal);
SoftReal log1p(SoftReal);
SoftReal log2(SoftReal);
SoftReal log2p1(SoftReal);
SoftReal pow2m1(SoftReal);
SoftReal tan(SoftReal);
inline SoftReal load_float_word(unsigned word) { float value;__builtin_memcpy(&value,&word,4);return SoftReal(value); }
inline unsigned comparison(SoftReal a,SoftReal b) { return a!=a || b!=b ? 0x45 : a<b ? 1 : a==b ? 0x40 : 0; }
inline SoftReal round(SoftReal x) { return SoftReal(extF80_roundToInt(x.value,softfloat_round_near_even,false)); }
inline SoftReal floor(SoftReal x) { return SoftReal(extF80_roundToInt(x.value,softfloat_round_min,false)); }
inline SoftReal ceil(SoftReal x) { return SoftReal(extF80_roundToInt(x.value,softfloat_round_max,false)); }
inline int truncate_int(SoftReal x) { return extF80_to_i32(x.value,softfloat_round_minMag,false); }
inline long long truncate64(SoftReal x) { return static_cast<long long>(x); }
inline SoftReal scale(SoftReal x,SoftReal e) {
    const unsigned x_exp=x.value.signExp&0x7fff,e_exp=e.value.signExp&0x7fff;
    if(x_exp==0x7fff && (x.value.signif&0x7fffffffffffffffULL))return x;
    if(e_exp==0x7fff && (e.value.signif&0x7fffffffffffffffULL))return e;
    const bool x_zero=!x_exp && !x.value.signif,x_inf=x_exp==0x7fff;
    if(e_exp==0x7fff) {
        if(e.value.signExp&0x8000)return x_inf?sqrt(SoftReal(-1.)):SoftReal(extFloat80_t{0,static_cast<unsigned short>(x.value.signExp&0x8000)});
        return x_zero?sqrt(SoftReal(-1.)):SoftReal(extFloat80_t{0x8000000000000000ULL,static_cast<unsigned short>(0x7fff|(x.value.signExp&0x8000))});
    }
    if(x_inf || x_zero)return x;
    int n;
    if(e>SoftReal(32768.))n=32768;
    else if(e<SoftReal(-32768.))n=-32768;
    else n=truncate_int(e);
    while(n!=0) {
        const int step=n>16383?16383:(n<-16382?-16382:n);
        const SoftReal factor(extFloat80_t{0x8000000000000000ULL,static_cast<unsigned short>(16383+step)});
        x=SoftReal(extF80_mul(x.value,factor.value));
        n-=step;
    }
    return x;
}
}

namespace asitic::x87 {
inline SoftReal log2e() { return SoftReal(extFloat80_t{0xb8aa3b295c17f0bcULL,0x3fff}); }
inline SoftReal exp(SoftReal x) {
    if((x.value.signExp&0x7fff)==0x7fff) {
        if(x.value.signif&0x7fffffffffffffffULL)return x;
        return (x.value.signExp&0x8000)?SoftReal(0.):x;
    }
    const SoftReal e=x*log2e();
    if(e>SoftReal(16384.))return SoftReal(extFloat80_t{0x8000000000000000ULL,0x7fff});
    if(e<SoftReal(-16500.))return SoftReal(0.);
    const SoftReal i=round(e);
    return scale(pow2m1(e-i)+1,i);
}
inline SoftReal atanh(SoftReal x) {
    const SoftReal a=abs(x),u=-(a+a)/(a+1);
    const SoftReal crossover=SoftReal(0x95f619980c4336f8p-65L);
    const SoftReal logarithm=abs(u)>=crossover?log(1+u):log1p(u);
    return (SoftReal(-.5)*logarithm)*(x>=0?1:-1);
}
}
