#pragma once

// Keep the solver's extended intermediates at binary80 precision on both targets.
#ifdef __EMSCRIPTEN__
#include "x87_port.hpp"
using AsiticReal = SoftReal;
static_assert(sizeof(AsiticReal) == 16);
#else
#include "x87.hpp"
using AsiticReal = long double;
static_assert(__LDBL_MANT_DIG__ == 64, "ASITIC requires x87 extended precision");
#endif
