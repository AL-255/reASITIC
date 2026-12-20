#pragma once
#ifdef __EMSCRIPTEN__
#include "soft_real.hpp"

namespace reasitic {
/// Widen the ported glibc sine result to SoftReal.
SoftReal runtime_sin(double);

/// Widen the ported glibc cosine result to SoftReal.
SoftReal runtime_cos(double);
} // namespace reasitic
#else
namespace reasitic {
/// Preserve the native sine return value in the x87 register format.
long double runtime_sin(double);

/// Preserve the native cosine return value in the x87 register format.
long double runtime_cos(double);
} // namespace reasitic
#endif
