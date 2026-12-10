#pragma once
namespace reasitic {
const char* simulate_filament_currents_impl(
    int shape_index,
    double frequency,
    double length_cell,
    double width_cell,
    double thickness_cell,
    int max_width_cells,
    int filament_limit);
void release_filament_current_result();
}
