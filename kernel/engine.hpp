#pragma once
#include "asitic/geometry.hpp"
#include "asitic/technology.hpp"

namespace reasitic {
struct EngineView {
    asitic::GeometryShape* shapes;
    const asitic::MetalLayer* metals;
    const asitic::ViaLayer* vias;
    int metal_count;
    asitic::WarningSink warnings;
    const asitic::SubstrateLayer* substrate;
    int substrate_count;
    const double* metal_heights;
    int max_width_cells;
};

/// Borrow the current layout, technology arrays and warning sink.
EngineView engine_view();

/// Reset the diagnostic buffer for a new operation.
void clear_diagnostics();

/// Check that discretizing the shape fits the requested solver limit.
bool bounded_solver_clone(const asitic::GeometryShape&, double, double, int);

/// Free the shared simulation and filament current result buffers.
void release_simulation_result();

/// Free and invalidate the shared capacitance output buffer.
void release_capacitance_result();
} // namespace reasitic
