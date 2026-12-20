#include "extended_real.hpp"
#include "asitic/extended_twoport.hpp"

namespace asitic {
namespace {
/// Free the matrix storage unless the matrix borrows a vector buffer.
void destroy(const ComplexMatrix& matrix, SolverMemory memory) {
    if (!matrix.vector_reference)
        memory.put(matrix.data);
}

/// Record the start time through the optional timing callback.
void start(InductanceTimer& timer, const ExtendedTwoPortOptions& o) {
    if (o.time)
        o.time(timer.first, timer.zone, o.user);
}

/// Add the elapsed interval to the accumulated solver time.
void stop(InductanceTimer& timer, const ExtendedTwoPortOptions& o) {
    if (o.time)
        o.time(timer.last, timer.zone, o.user);
    timer.accumulated =
        static_cast<int>(static_cast<unsigned>(timer.accumulated) +
                         static_cast<unsigned>(inductance_elapsed_milliseconds(timer)));
}
} // namespace

/// Solve the extended two-port network for a winding and reference conductor.
bool solve_extended_twoport_network(const GeometryShape& first, const GeometryShape& ground,
                                    double frequency, ExtendedTwoPortState& state,
                                    const ExtendedTwoPortOptions& o) {
    auto& s = state.network;
    const auto& options = o.network;
    const auto memory = o.geometry.memory;
    InductanceTimer total{}, cap_time{}, ind_time{}, node_time{};
    start(total, o);
    AsiticReal f;
#ifdef __EMSCRIPTEN__
    f = frequency;
#else
    asm volatile("fldl %1" : "=t"(f) : "m"(frequency));
#endif
    state.frequency = x87::binary64(f);
    auto* clone = clone_geometry_shape(s.shapes, first, options.discretization, o.geometry);
    start(cap_time, o);
    ComplexMatrix capacitance{};
    auto cap_options = options.capacitance;
    if (!solve_unfolded_capacitance(clone->filaments, ground.filaments, capacitance, frequency,
                                    s.capacitance, cap_options, memory)) {
        options.warnings.emit("Error:  Could not generate capacitance matrix.");
        remove_geometry_shape(s.shapes, clone, memory);
        destroy(capacitance, memory);
        return false;
    }
    stop(cap_time, o);
    start(ind_time, o);
    ComplexMatrix inductance{};
    auto ind_options = options.inductance;
    ind_options.impedance = true;
    if (!solve_inductance(clone->filaments, inductance, frequency, ind_options, options.eddy,
                          memory, options.warnings)) {
        options.warnings.emit("Error:  Could not generate inductance matrix.");
        remove_geometry_shape(s.shapes, clone, memory);
        destroy(inductance, memory);
        destroy(capacitance, memory);
        return false;
    }
    if (options.snapshot) {
        options.snapshot("ZC.out", capacitance, options.snapshot_user);
        options.snapshot("YM.out", inductance, options.snapshot_user);
    }
    stop(ind_time, o);
    start(node_time, o);
    remove_geometry_shape(s.shapes, clone, memory);
    auto nodes = o.nodes;
    nodes.frequency = state.frequency;
    solve_extended_node_equations(capacitance, inductance, s.ports, memory, nodes);
    stop(node_time, o);
    stop(total, o);
    char buffer[512];
    char* message = o.message ? o.message : buffer;
    o.format(message, "Calc Times (ms):  total = %5.2ld, cap = %5.2ld, ind = %5.2ld, node = %5.2ld",
             total.accumulated, cap_time.accumulated, ind_time.accumulated, node_time.accumulated);
    if (options.timing)
        options.warnings.emit(message);
    s.pi = extract_pi_equivalent(s.ports, frequency);
    if (options.print && options.runtime.report)
        options.runtime.report(s.pi, frequency, options.runtime.user);
    destroy(inductance, memory);
    destroy(capacitance, memory);
    return true;
}

/// Check whether the geometry supports the extended port model.
bool recognized_port_shape(int kind) {
    return kind == 0 || kind == 1 || kind == 16 || kind == 17 || kind == 18;
}

/// Choose the numerical port model from the shape kind and extended-mode request.
int numerical_port_model(int kind, bool extended) {
    return kind == 4 ? 2 : extended && recognized_port_shape(kind) ? 1 : 0;
}
} // namespace asitic
