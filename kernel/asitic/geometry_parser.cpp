#include "extended_real.hpp"
#include "asitic/command_runtime.hpp"

namespace asitic {
namespace {
const CommandDefinition catalog[] = {
#include "command_catalog.inc"
};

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

/// Return the native command definitions and their accepted aliases.
const CommandDefinition* native_command_catalog() {
    return catalog;
}

/// Find the catalog row matching an alias or return -1 for an unknown command.
int lookup_command_index(const char* text, const CommandDefinition* rows) {
    for (int i = 0; rows[i].id != -2; ++i)
        for (const char* alias : rows[i].aliases)
            if (equal(text, alias))
                return i;
    return -1;
}

/// Normalize a command line and extract the command plus up to fifteen arguments.
bool tokenize_command(char* line, CommandArguments& out, int& count, const CommandRuntime& r) {
    count = 0;
    normalize_input_line(line, 0x8e, r.characters);
    if (!*line || *line == '#')
        return false;
    char* token = r.token(line, " ,");
    if (!line)
        return false; // Native tests the original pointer, not token.
    normalize_input_line(token, 0x20, r.characters);
    copy(out.command.text, token);
    while (count < 15) {
        token = r.token(nullptr, " ,");
        if (!token)
            break;
        unsigned n = 0;
        for (; n < 256 && token[n]; ++n)
            out.arguments[count].text[n] = token[n];
        for (; n < 256; ++n)
            out.arguments[count].text[n] = 0;
        ++count;
    }
    return true;
}

/// Return the command ID, -2 for an unknown command or -3 for invalid input.
int parse_command_arguments(char* line, CommandArguments& out, const CommandRuntime& r,
                            CommandParseHistory* histories, const CommandDefinition* rows) {
    int count;
    if (!tokenize_command(line, out, count, r))
        return -3;
    const int index = lookup_command_index(out.command.text, rows);
    if (index == -1)
        return -2;
    const auto& command = rows[index];
    if (count < command.minimum || count > command.maximum) {
        r.format(r.message, "Invalid Argument(s):  %s", command.usage);
        warn(r, r.message);
        return -3;
    }
    out.command.value = count;
    for (int i = 0; i < count && i < command.maximum; ++i)
        if (!parse_command_argument(out.arguments[i], command.types[i], r, histories[i]))
            return -3;
    return command.id;
}
} // namespace asitic
