#include "extended_real.hpp"
#include "asitic/technology_text.hpp"

namespace asitic {
/// Normalize whitespace, case and quoted text in place according to the parser flags.
char* normalize_input_line(char* line, unsigned flags, const CharacterTables& t) {
    char* out = line;
    const char* in = line;
    bool space = false, content = false, quoted = false;
    char quote = 0;
    while (const char value = *in++) {
        char c = value;
        if (quoted) {
            *out++ = c;
            if (c == quote)
                quoted = false;
            continue;
        }
        if ((flags & 16) && (c == '\"' || c == '\'')) {
            *out++ = c;
            space = false;
            content = true;
            quoted = true;
            quote = c;
            continue;
        }
        const int index = static_cast<signed char>(c);
        const auto classification =
            static_cast<const volatile unsigned short*>(t.classification)[index];
        if ((classification & 0x2000) && index >= 0) {
            if ((flags & 1) || ((flags & 2) && !content))
                continue;
            if (flags & 8) {
                if (!space) {
                    *out++ = ' ';
                    space = true;
                }
                continue;
            }
            if ((flags & 128) && (classification & 2))
                continue;
        } else {
            space = false;
            content = true;
            if ((classification & 2) && index >= 0) {
                if (flags & 128)
                    continue;
            } else if (index >= 0) {
                if (flags & 32)
                    c = static_cast<char>(t.uppercase[index]);
                if (flags & 64)
                    c = static_cast<char>(t.lowercase[static_cast<signed char>(c)]);
            }
        }
        *out++ = c;
    }
    *out = 0;
    if (flags & 4)
        for (;;) {
            --out;
            const int c = *reinterpret_cast<const volatile signed char*>(out);
            const auto classification =
                reinterpret_cast<const volatile unsigned char*>(t.classification)[c * 2 + 1];
            if (!(classification & 0x20) || c < 0 ||
                reinterpret_cast<unsigned>(out) < reinterpret_cast<unsigned>(line))
                break;
            *out = 0;
        }
    return line;
}
} // namespace asitic
