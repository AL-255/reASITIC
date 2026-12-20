#pragma once
#pragma pack(push, 8)
extern "C" {
#include "platform.h"
#include "softfloat.h"
}

struct SoftReal {
    extFloat80_t value;

    /// Initialize a positive extended-precision zero.
    SoftReal() : SoftReal(0.) {}

    /// Widen a signed 32-bit integer through binary64.
    SoftReal(int x) : SoftReal(static_cast<double>(x)) {}

    /// Widen an unsigned 32-bit integer through binary64.
    SoftReal(unsigned x) : SoftReal(static_cast<double>(x)) {}

    /// Convert a signed 64-bit integer through the wider host type.
    SoftReal(long long x) : SoftReal(static_cast<long double>(x)) {}

    /// Round a WebAssembly binary128 long double to extended precision.
    SoftReal(long double x) {
        union {
            long double d;
            float128_t f;
        } u = {.d = x};

        value = f128_to_extF80(u.f);
    }

    /// Widen the stored binary80 value to a WebAssembly long double.
    long double wide() const {
        union {
            long double d;
            float128_t f;
        } u;

        u.f = extF80_to_f128(value);
        return u.d;
    }

    /// Truncate toward zero using SoftFloat’s signed 32-bit conversion.
    explicit operator int() const {
        return extF80_to_i32(value, softfloat_round_minMag, false);
    }

    /// Truncate toward zero and return the x87 integer indefinite value on overflow.
    explicit operator long long() const {
        int e = (value.signExp & 0x7fff) - 16383;
        if (e < 0)
            return 0;
        if (e > 63 ||
            (e == 63 && (!(value.signExp & 0x8000) || value.signif != 0x8000000000000000ULL)))
            return (-9223372036854775807LL - 1);
        unsigned long long n = value.signif >> (63 - e);
        return value.signExp & 0x8000 ? static_cast<long long>(0ULL - n)
                                      : static_cast<long long>(n);
    }

    /// Widen a binary64 input to binary80.
    SoftReal(double x) {
        union {
            double d;
            float64_t f;
        } u = {.d = x};

        value = f64_to_extF80(u.f);
    }

    /// Wrap an existing SoftFloat extended value without conversion.
    explicit SoftReal(extFloat80_t x) : value(x) {}

    /// Narrow to float through the wide representation.
    explicit operator float() const {
        return static_cast<float>(wide());
    }

    /// Round to binary64 using the active SoftFloat mode.
    explicit operator double() const {
        union {
            double d;
            float64_t f;
        } u;

        u.f = extF80_to_f64(value);
        return u.d;
    }

    /// Reverse the sign without changing the significand.
    SoftReal operator-() const {
        auto x = value;
        x.signExp ^= 0x8000;
        return SoftReal(x);
    }

    /// Add in place with extended rounding.
    SoftReal& operator+=(SoftReal x) {
        value = extF80_add(value, x.value);
        return *this;
    }

    /// Subtract in place with extended rounding.
    SoftReal& operator-=(SoftReal x) {
        value = extF80_sub(value, x.value);
        return *this;
    }

    /// Multiply in place with extended rounding.
    SoftReal& operator*=(SoftReal x) {
        value = extF80_mul(value, x.value);
        return *this;
    }

    /// Divide in place with extended rounding.
    SoftReal& operator/=(SoftReal x) {
        value = extF80_div(value, x.value);
        return *this;
    }
};

/// Add two binary80 values.
inline SoftReal operator+(SoftReal a, SoftReal b) {
    return SoftReal(extF80_add(a.value, b.value));
}

/// Subtract the second binary80 value from the first.
inline SoftReal operator-(SoftReal a, SoftReal b) {
    return SoftReal(extF80_sub(a.value, b.value));
}

/// Multiply two binary80 values.
inline SoftReal operator*(SoftReal a, SoftReal b) {
    return SoftReal(extF80_mul(a.value, b.value));
}

/// Divide the first binary80 value by the second.
inline SoftReal operator/(SoftReal a, SoftReal b) {
    return SoftReal(extF80_div(a.value, b.value));
}

/// Test strict ordering using SoftFloat comparison.
inline bool operator<(SoftReal a, SoftReal b) {
    return extF80_lt(a.value, b.value);
}

/// Test less-than-or-equal with unordered inputs returning false.
inline bool operator<=(SoftReal a, SoftReal b) {
    return extF80_le(a.value, b.value);
}

/// Compare numeric values, treating opposite signed zeros as equal.
inline bool operator==(SoftReal a, SoftReal b) {
    return extF80_eq(a.value, b.value);
}

/// Test strict descending order by reversing the operands.
inline bool operator>(SoftReal a, SoftReal b) {
    return b < a;
}

/// Test greater-than-or-equal with unordered inputs returning false.
inline bool operator>=(SoftReal a, SoftReal b) {
    return b <= a;
}

/// Report unequal or unordered operands.
inline bool operator!=(SoftReal a, SoftReal b) {
    return !(a == b);
}

namespace asitic::x87 {
/// Round the extended result to a binary64 storage value.
inline double binary64(SoftReal a) {
    return static_cast<double>(a);
}

/// Clear the sign of an extended value.
inline SoftReal abs(SoftReal a) {
    a.value.signExp &= 0x7fff;
    return a;
}

/// Compute the square root with extended rounding.
inline SoftReal sqrt(SoftReal a) {
    return SoftReal(extF80_sqrt(a.value));
}
} // namespace asitic::x87

static_assert(sizeof(extFloat80_t) == 16);
static_assert(sizeof(long double) == 16);
#pragma pack(pop)
