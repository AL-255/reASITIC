#pragma once
#include "asitic/impedance.hpp"

namespace reasitic {
// Count admission follows the storage of a dense complex matrix. Share this
// policy with the request boundary; JavaScript must reject values before the
// WASM i32 ABI can truncate or wrap them.
constexpr unsigned dense_solver_matrix_bytes = 16u * 1024u * 1024u;
constexpr unsigned dense_filament_matrix_bytes = 256u * 1024u * 1024u;

/// Find the largest square complex matrix dimension that fits the byte budget.
constexpr int dense_matrix_count_limit(unsigned bytes) {
    int n = 0;
    while (static_cast<unsigned long long>(n + 1) * (n + 1) <= bytes / sizeof(asitic::ComplexValue))
        ++n;
    return n;
}

/// Return the dense contact matrix dimension limit.
constexpr int dense_solver_count_limit() {
    return dense_matrix_count_limit(dense_solver_matrix_bytes);
}

constexpr int maximum_solver_contacts = dense_solver_count_limit();
constexpr int maximum_solver_filaments = dense_matrix_count_limit(dense_filament_matrix_bytes);
constexpr int default_solver_filaments = 2048;

/// Check that a positive contact count fits the dense solver budget.
inline bool dense_solver_count_fits(int n) {
    return n >= 1 && static_cast<unsigned long long>(n) * n <=
                         dense_solver_matrix_bytes / sizeof(asitic::ComplexValue);
}

/// Check that a positive filament count fits the filament matrix budget.
inline bool dense_filament_count_fits(int n) {
    return n >= 1 && static_cast<unsigned long long>(n) * n <=
                         dense_filament_matrix_bytes / sizeof(asitic::ComplexValue);
}

constexpr int maximum_green_evaluations = 10000000, maximum_port_samples = 101;
constexpr int maximum_eddy_mode = 2, maximum_eddy_layers = 2;
} // namespace reasitic
