#pragma once

namespace reasitic {
/// Solve for individual filament currents and serialize the current distribution.
const char* simulate_filament_currents_impl(int shape_index, double frequency, double length_cell,
                                            double width_cell, double thickness_cell,
                                            int max_width_cells, int filament_limit);

/// Release the previous filament current output buffer.
void release_filament_current_result();
} // namespace reasitic
