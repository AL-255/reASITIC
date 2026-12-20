#pragma once
#include "asitic/optimization.hpp"

namespace reasitic {
using GridCandidateSink = bool (*)(const asitic::GeometryShape&, unsigned, void*);

/// Visit single-metal candidates in native sweep order until the sink stops.
///
/// Extracted original SWEEP iteration. No candidate dimensions pass through a
/// second command parser or grid snap after the original range normalization.
bool enumerate_spiral_grid(const asitic::OptimizationSweepState&, double, double, GridCandidateSink,
                           void*);

/// Visit multimetal candidates in native sweep order until the sink stops.
bool enumerate_multimetal_grid(const asitic::OptimizationSweepState&, double, double,
                               GridCandidateSink, void*);

/// Test inductance and quality against the optimization bounds.
bool accept_spiral_grid(double, double, double, double, double);
} // namespace reasitic
