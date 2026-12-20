#include "extended_real.hpp"
#include "asitic/port_commands.hpp"

namespace asitic {
namespace {
/// Compare two null-terminated command names exactly.
bool same(const char* a, const char* b) {
    while (*a && *a == *b) {
        ++a;
        ++b;
    }
    return *a == *b;
}

/// Search a name list for the requested command.
bool member(const char* value, const char* const* names) {
    while (**names) {
        if (same(value, *names))
            return true;
        ++names;
    }
    return false;
}

/// Copy a frequency through the native binary64 load and store boundary.
double floating_copy(const double& value) {
    double out;
#ifdef __EMSCRIPTEN__
    out = value;
#else
    asm volatile("fldl %1; fstpl %0" : "=m"(out) : "m"(value) : "st");
#endif
    return out;
}
} // namespace

/// Dispatch a port sweep and emit a record for each accepted frequency.
void run_port_frequency_sweep(PortSweepKind kind, const GeometryShape* const* shapes,
                              double termination, const PortSweepSettings& settings,
                              const PortSweepRuntime& runtime) {
    const char* filename = "";
    if (settings.filename.length) {
        settings.filename.data[settings.filename.length] = 0;
        filename = settings.filename.data;
    }
    const double first = floating_copy(settings.first_frequency),
                 last = floating_copy(settings.last_frequency),
                 step = floating_copy(settings.frequency_step);
    const unsigned char polar = settings.polar, option = settings.two_port_option,
                        three_option = settings.three_port_option;
    const int parameter = settings.parameter_format;
    void* file = runtime.open(filename, "a", runtime.user);
    if (!file) {
        runtime.warnings.emit("Could not open requested file.");
        return;
    }
    const char* label = kind == PortSweepKind::Pad           ? "2PortPad"
                        : kind == PortSweepKind::Transformer ? "2PortTrans"
                        : kind == PortSweepKind::ThreePort   ? "3Port"
                                                             : "2Port";
    const bool pair = kind == PortSweepKind::Ground || kind == PortSweepKind::Extended;
    runtime.header(file, pair ? option : 0, shapes[0], label, runtime.user);
    if (kind == PortSweepKind::ThreePort)
        runtime.three_port_columns(file, runtime.user);
    else
        runtime.two_port_columns(file, parameter, polar, runtime.user);
    double frequency = first;
    AsiticReal test = first;
    while (test <= static_cast<AsiticReal>(last)) {
        runtime.flush(file, runtime.user);
        if (!pair && settings.progress && *settings.progress)
            runtime.update_frequency_geometry(frequency, runtime.user);
        const bool success = runtime.analyze(
            kind, shapes, frequency, termination,
            kind == PortSweepKind::ThreePort ? three_option
            : pair                           ? option
                                             : 0,
            kind == PortSweepKind::ThreePort ? three_option != 0 : true, runtime.user);
        if (pair && !success)
            break;
        if (kind == PortSweepKind::ThreePort)
            runtime.three_port_record(file, frequency, runtime.user);
        else
            runtime.two_port_record(file, frequency, parameter, polar, runtime.user);
        test = static_cast<AsiticReal>(frequency) + static_cast<AsiticReal>(step);
        frequency = x87::binary64(test);
    }
    runtime.close(file, runtime.user);
}
} // namespace asitic
