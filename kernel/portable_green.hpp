#pragma once
namespace reasitic {
// Pure IEEE-754 binary64 Green kernels for production mode (!reference_numerics()).
// Plain scalar double parameters avoid any struct-packing ABI coupling.

// Two-layer oscillating eddy kernel: matches asitic::green_oscillating_kernel
// with hoisted log(FLT_MAX) cutoff, complex tanh via expm1, and /k factor.
double portable_green_oscillating_kernel(double k,double frequency,
                                         double layer1,double layer2,double depth,
                                         double height,double separation);

// Single-layer reflection eddy kernel: matches asitic::green_reflection_kernel
// (exp(-k*height) below hoisted log(FLT_MAX) cutoff, omitting /k).
double portable_green_reflection_kernel(double k,double height);
}
