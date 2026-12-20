#include "extended_real.hpp"
#include "asitic/port_output.hpp"

namespace asitic {
namespace {
/// Copy a record byte by byte without modifying its representation.
inline void raw_copy(void* to, const void* from, unsigned n) {
    auto* a = static_cast<unsigned char*>(to);
    const auto* b = static_cast<const unsigned char*>(from);
    for (unsigned i = 0; i < n; ++i)
        a[i] = b[i];
}

/// Read a four-byte word at the requested record offset.
inline unsigned word(const void* value, unsigned offset) {
    unsigned out;
    raw_copy(&out, static_cast<const unsigned char*>(value) + offset, 4);
    return out;
}

/// Widen a stored value before port record formatting.
inline AsiticReal load(double value) {
    AsiticReal out;
#ifdef __EMSCRIPTEN__
    out = value;
#else
    asm volatile("fldl %1" : "=t"(out) : "m"(value));
#endif
    return out;
}
} // namespace

/// Print two-port column labels for the selected parameter and coordinate format.
void write_two_port_header(void* file, int parameter, unsigned char polar,
                           const PortOutputRuntime& runtime) {
    if (parameter == 1 && !polar)
        runtime.print(file,
                      "\n%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s",
                      "# GHZ S RI R 50\n! f (GHz)", "S11r", "S11i", "S12r", "S12i", "S21r", "S21i",
                      "S22r", "S22i");
    else if (parameter == 1 && polar)
        runtime.print(file,
                      "\n%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s",
                      "# GHZ S MA R 50\n! f (GHz)", "S11 mag", "S11 phase", "S12 mag", "S12 phase",
                      "S21 mag", "S21 phase", "S22 mag", "S22 phase");
    else if (parameter == 2 && !polar)
        runtime.print(file,
                      "\n%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s",
                      "# GHZ Y RI R 1\n! f (GHz)", "Y11r", "Y11i", "Y12r", "Y12i", "Y21r", "Y21i",
                      "Y22r", "Y22i");
    else if (parameter == 2 && polar)
        runtime.print(file,
                      "\n%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s",
                      "# GHZ Y MA R 1\n! f (GHz)", "Y11 mag", "Y11 phase", "Y12 mag", "Y12 phase",
                      "Y21 mag", "Y21 phase", "Y22 mag", "Y22 phase");
    else if (parameter == 4)
        runtime.print(
            file,
            "\n%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s",
            "# GHZ PI\n! f (GHz)", "L (nH)", "R (ohm)", "C1 (fF)", "C2 (fF)", "R1s (ohm)",
            "R2s (ohm)", "Qin", "Qout", "Qdiff");
    else if (parameter == 5)
        runtime.print(file, "\n%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s%-11.11s",
                      "# GHZ TRANS\n! f (GHz)", "L1 (nH)", "R1 (ohm)", "L2 (nH)", "R2 (ohm)",
                      "M  (nH)", "k-factor", "RG");
}

/// Print three-port column labels for rectangular or polar S, Y or Z data.
void write_three_port_header(void* file, int parameter, unsigned char polar,
                             const PortOutputRuntime& runtime) {
    const int letter = (parameter == 2 ? 'Y' : parameter == 3 ? 'Z' : 'S') & 0x5b;
    const int first = polar ? 'm' : 'r', second = polar ? 'p' : 'i';
    for (int i = 1; i <= 3; ++i) {
        runtime.print(file, "\n!");
        for (int j = 1; j <= 3; ++j)
            runtime.print(file, "\t%c%d%d%c\t%c%d%d%c", letter, i, j, first, letter, i, j, second);
    }
}

/// Format one frequency and its three-port parameter matrix in native record order.
void write_three_port_record(void* file, double frequency, int parameter, unsigned char polar,
                             ThreePortOutputState& state, const PortOutputRuntime& runtime) {
    const auto* frequency_words = reinterpret_cast<const volatile unsigned*>(&frequency);
    const unsigned frequency_low = frequency_words[0], frequency_high = frequency_words[1];
    ComplexValue cells[9];
    if (parameter == 1) {
        convert_three_port_scattering(state.impedance, state.scattering, runtime.memory,
                                      runtime.inverse);
        const unsigned order[] = {4, 5, 5, 1, 2, 2, 7, 8, 8};
        const auto* values = reinterpret_cast<const ComplexValue*>(&state.scattering);
        for (unsigned i = 0; i < 9; ++i)
            raw_copy(cells + i, values + order[i], 16);
    } else if (parameter == 2) {
        convert_three_port_admittance(state.impedance, state.admittance, runtime.memory,
                                      runtime.inverse);
        const unsigned order[] = {4, 5, 5, 1, 2, 2, 7, 8, 8};
        const auto* values = reinterpret_cast<const ComplexValue*>(&state.admittance);
        for (unsigned i = 0; i < 9; ++i)
            raw_copy(cells + i, values + order[i], 16);
    } else if (parameter == 3) {
        const unsigned order[] = {0, 2, 2, 3, 5, 5, 6, 8, 8};
        const auto* values = reinterpret_cast<const ComplexValue*>(&state.impedance);
        for (unsigned i = 0; i < 9; ++i)
            raw_copy(cells + i, values + order[i], 16);
    } else {
        runtime.warnings.emit("Error:  Only support S, Y, or Z 3-Port output parameters");
        return;
    }
    cells[7] = {0., 0.};
    if (polar)
        for (unsigned i = 0; i < 9; ++i) {
            const AsiticReal real = load(cells[i].real), imag = load(cells[i].imag);
            const AsiticReal sum = real * real + imag * imag;
            const double magnitude = x87::binary64(x87::sqrt(sum));
            const double phase = x87::binary64(x87::atan2(imag, real));
            cells[0].real = magnitude;
            cells[0].imag = x87::binary64(load(phase) * AsiticReal(0x1.ca5dc1a63c1f8p+5L));
        }
    runtime.print(file, "\n%-20.15e", frequency_low, frequency_high);
    for (unsigned row = 0; row < 3; ++row) {
        const auto* z = cells + row * 3;
        runtime.print(file, "\n%-20.15e  %-20.15e  %-20.15e  %-20.15e  %-20.15e  %-20.15e",
                      word(z, 0), word(z, 4), word(z, 8), word(z, 12), word(z, 16), word(z, 20),
                      word(z, 24), word(z, 28), word(z, 32), word(z, 36), word(z, 40), word(z, 44));
    }
}

} // namespace asitic
