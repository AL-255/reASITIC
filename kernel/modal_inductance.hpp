#pragma once
#include "asitic/impedance.hpp"

namespace reasitic {
// Fast block-sparse & frequency-invariant modal inductance reduction for
// production mode (!reference_numerics()).
//
// Computes the reduced group_count x group_count complex symmetric conductor
// admittance matrix Y_cond(frequency) into output_y (interleaved {re, im}
// column-major with column stride output_stride, filling both upper and lower
// triangles), matching fill_filament_impedance + invert + reduce_filament_impedance.
//
// Returns true on success; returns false if disabled, in reference_numerics()
// mode, or on any degenerate/error path so the caller can cleanly fall back to
// the original dense filament solver.
bool try_solve_inductance_fast(const asitic::InductanceContext& ctx,
                               const asitic::FilamentSettings& settings,
                               int metal_count,
                               double frequency,
                               double* output_y,
                               int output_stride,
                               asitic::WarningSink warnings = {});

// Release all cached frequency-invariant modal inductance entries.
void clear_modal_inductance_cache();

struct ModalCacheStats {
    unsigned hits;
    unsigned misses;
    unsigned entries;
    unsigned last_blocks;
    unsigned last_filaments;
};

ModalCacheStats modal_inductance_cache_stats();
}
