"""Shared solver inputs, in link order, for the WebAssembly and native builds."""
from pathlib import Path

KERNEL = Path(__file__).resolve().parents[1] / "kernel"
SOLVER_SOURCES = [KERNEL / "asitic" / (name + ".cpp") for name in """
    geometry shape_construction spiral_construction symmetric_construction winding_construction
    transformer3d composite_geometry resistance numerics rectangular separation parallel
    intersection canonicalize planar spatial segment estimate metal_area filaments
    filament_setup impedance vias complex symmetric blocked general solver argument_value
    input_normalization shape_prompts shape_prompt_symmetric shape_prompt_transformer
    shape_prompt_ring_via shape_creation_commands shape_creation_primitives
    shape_creation_symmetric shape_creation_sympoly shape_creation_transformer
    shape_creation_mirror native_creators legacy_complex potential potential_tables
    potential_cache contacts potential_solver green green_integration quadrature
    quadrature_wrappers oscillatory eddy technology network node_equations combined_network
    later_analysis three_port three_port_analysis three_port_transforms two_port_output
    port_sweep port_records extended_node extended_driver extended_analysis frequency_geometry
    geometry_parser geometry_edit geometry_dispatch self_resonance capacitor_ports optimization
    optimization_radius optimization_plan
""".split()]

# Both native test drivers link the same bridge and runtime.
NATIVE_RUNTIME = [KERNEL / (name + ".cpp") for name in """
    bridge simulation filament_current coupling capacitance two_port_records port_schedule
    self_resonance automatic_cells numerical_policy three_history math_probe runtime_math
    eddy_runtime command_input
""".split()]
