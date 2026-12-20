#pragma once

namespace reasitic {
// Pure IEEE-754 binary64 complex dense matrix inversion for production mode
// (!reference_numerics()). Uses plain double* interleaved {re, im} layout in
// column-major order (element (row, col) at 2*(col*n + row)) so there is zero
// struct-packing ABI coupling across translation units.

/// Invert complex SYMMETRIC (A = A^T, non-Hermitian) n x n matrix given its
/// upper triangle (row <= col). Overwrites the upper triangle (and mirrors to
/// the lower triangle when mirror==true) with A^-1. Returns false if singular,
/// invalid, or allocation fails.
bool portable_invert_symmetric(int n, double* matrix, bool mirror = false);

/// Invert general n x n complex matrix via blocked partial-pivoting LU
/// (ZGETRF + ZGETRI). Overwrites matrix with A^-1. Returns false if singular,
/// invalid, or allocation fails.
bool portable_invert_general(int n, double* matrix);
} // namespace reasitic
