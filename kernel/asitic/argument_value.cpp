#include "extended_real.hpp"
#include "asitic/command_runtime.hpp"

namespace asitic {
namespace {
/// Compare two null-terminated strings byte for byte.
bool equal(const char* a, const char* b) {
    while (*a && *a == *b) {
        ++a;
        ++b;
    }
    return *a == *b;
}

/// Copy the text including its terminating null byte.
void copy(char* d, const char* s) {
    do {
        *d = *s;
        ++d;
    } while (*s++);
}

/// Round an extended argument to the binary32 command format.
float binary32(AsiticReal n) {
    volatile float out = static_cast<float>(n);
    return out;
}

/// Widen a stored binary64 value to extended precision.
AsiticReal load(const double& n) {
    AsiticReal out;
#ifdef __EMSCRIPTEN__
    out = n;
#else
    asm volatile("fldl %1; fstpt %0" : "=m"(out) : "m"(n) : "st");
#endif
    return out;
}

/// Store the binary32 bit pattern in the argument value field.
void value(CommandArgument& a, float n) {
    __builtin_memcpy(&a.value, &n, 4);
}

/// Round down to an integer and store the result in binary64.
double floor_spill(AsiticReal n) {
#ifdef __EMSCRIPTEN__
    return x87::binary64(x87::floor(n));
#else
    unsigned short saved, down;
    double out;
    asm volatile("fnstcw %0" : "=m"(saved));
    down = (saved & 0xf3ffu) | 0x400u;
    asm volatile("fldcw %1; fldt %2; frndint; fldcw %3; fstpl %0"
                 : "=m"(out)
                 : "m"(down), "m"(n), "m"(saved)
                 : "st");
    return out;
#endif
}

/// Send a parser diagnostic to the configured warning sink.
void warn(const CommandRuntime& r, const char* message) {
    r.warnings.emit(message);
}
} // namespace

/// Decode an argument according to its catalog type and report invalid input.
bool parse_command_argument(CommandArgument& a, unsigned type, const CommandRuntime& r,
                            CommandParseHistory& h) {
    switch (type) {
    case 0:
    case 8: {
        normalize_input_line(a.text, 0x20, r.characters);
        GeometryShape* shape = find_geometry_shape(r.shapes, r.selected, a.text);
        if (!shape) {
            r.format(r.message,
                     type == 0 ? "Error:  Could not Find Spiral <%s>."
                               : "Error:  Could not Find Ground Spiral <%s>.",
                     a.text);
            warn(r, r.message);
            return false;
        }
        a.value = reinterpret_cast<unsigned long>(shape);
        if (type == 8)
            reset_geometry_mesh_counts(*shape);
        return true;
    }
    case 1:
        normalize_input_line(a.text, 0x20, r.characters);
        return *a.text;
    case 3:
        return *a.text;
    case 2:
        normalize_input_line(a.text, 0x20, r.characters);
        r.scan(a.text, "%c", &h.character);
        if (static_cast<unsigned char>(h.character - 65) > 25)
            return false;
        reinterpret_cast<unsigned char*>(&a.value)[0] = h.character;
        return true;
    case 4:
        r.scan(a.text, "%lf", &h.number);
        value(a, binary32(load(h.number)));
        return true;
    case 5: {
        r.scan(a.text, "%lf", &h.number);
        const AsiticReal n = load(h.number);
        value(a, binary32(n * load(r.frequency_scale)));
        if (n <= load(1e-10)) {
            warn(r, "Error 2102:  Frequency must be positive.");
            return false;
        }
        return true;
    }
    case 6:
        r.scan(a.text, "%d", &h.integer);
        __builtin_memcpy(&a.value, &h.integer, 4);
        return true;
    case 7: {
        r.scan(a.text, "%lf", &h.number);
        float f = binary32(load(h.number) * load(r.length_scale) * AsiticReal(1000000.L));
        value(a, f);
        if (r.snap) {
            const AsiticReal grid = load(r.grid_size);
            const double steps =
                floor_spill((grid * AsiticReal(0.5L) + static_cast<AsiticReal>(f)) / grid);
            f = binary32(load(steps) * grid);
            value(a, f);
        }
        return true;
    }
    case 9: {
        normalize_input_line(a.text, 0x20, r.characters);
        const char* yes[] = {"TRUE", "T", "YES", "ON", "Y"};
        const char* no[] = {"FALSE", "F", "NO", "OFF", "N"};
        for (const char* s : yes)
            if (equal(a.text, s)) {
                reinterpret_cast<unsigned char*>(&a.value)[0] = 1;
                return true;
            }
        for (const char* s : no)
            if (equal(a.text, s)) {
                reinterpret_cast<unsigned char*>(&a.value)[0] = 0;
                return true;
            }
        r.format(r.message,
                 "Error:  <%s> is not a member of the set:  (true, yes, on, false, no, off)",
                 a.text);
        warn(r, r.message);
        return false;
    }
    case 10: {
        r.scan(a.text, "%lf", &h.number);
        const AsiticReal n = load(h.number);
        float f = 0;
        if (n > 0)
            f = binary32(n - load(floor_spill(n / AsiticReal(360.L))) * AsiticReal(360.L));
        else if (n < 0)
            f = binary32(load(floor_spill(n / AsiticReal(360.L))) * AsiticReal(360.L) + n);
        value(a, f);
        value(a, binary32(static_cast<AsiticReal>(f) * load(0x1.1df46a2529d39p-6)));
        return true;
    }
    default:
        warn(r, "Error:  Unknown argument type.");
        return false;
    }
}
} // namespace asitic
