#pragma once
#include "asitic/impedance.hpp"

namespace reasitic {
/// Reject edge grading that would leave zero edge cells or no interior cells.
///
/// The native edge grading uses floor(0.4*ny) edge cells and divides the
/// middle-cell width by that count. With ny < 3 and active grading the
/// original produces an infinite width. Reject that mesh before solving;

/// the native -1/-1 history override to 3x3 remains valid and unchanged.
template <class Real>
bool valid_width_grading(const asitic::InductanceContext& context, double cell, int maximum) {
    for (int i = 0; i < context.segment_count; ++i)
        if (Real(context.segments[i]->width) / cell > maximum) {
            const int edges =
                static_cast<int>(Real(0x1.999999999999ap-2L) * context.width_counts[i]);
            if (context.width_counts[i] < 3 || edges < 1 || maximum - 2 * edges <= 0)
                return false;
        }
    return true;
}
} // namespace reasitic
