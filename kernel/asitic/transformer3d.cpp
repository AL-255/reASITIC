#include "extended_real.hpp"
// The numbered intermediates preserve the original transformer rounding order.
#include "asitic/transformer3d.hpp"

namespace asitic {
namespace {
using x87::binary64;

/// Access a binary64 segment field at a byte offset.
double& field(ConductorSegment& segment, unsigned offset) {
    return *reinterpret_cast<double*>(reinterpret_cast<unsigned char*>(&segment) + offset);
}

/// Read a floating-point shape parameter at a byte offset.
double number(const GeometryShape& shape, unsigned offset) {
    return *reinterpret_cast<const double*>(shape.filaments.prefix + offset);
}

/// Read an integer shape parameter at a byte offset.
int integer(const GeometryShape& shape, unsigned offset) {
    return *reinterpret_cast<const int*>(shape.filaments.prefix + offset);
}

/// Add two extended values with the native operand order.
/// Explicit operations preserve rounding even for zero/one/sign operands.
AsiticReal add(AsiticReal a, AsiticReal b) {
    AsiticReal r;
#ifdef __EMSCRIPTEN__
    r = a + b;
#else
    asm volatile("fadd %%st(1),%%st" : "=t"(r) : "0"(a), "u"(b));
#endif
    return r;
}

/// Subtract the second extended value from the first.
AsiticReal subtract(AsiticReal a, AsiticReal b) {
    AsiticReal r;
#ifdef __EMSCRIPTEN__
    r = a - b;
#else
    asm volatile("fsub %%st(1),%%st" : "=t"(r) : "0"(a), "u"(b));
#endif
    return r;
}

/// Multiply extended operands before any narrowing store.
AsiticReal multiply(AsiticReal a, AsiticReal b) {
    AsiticReal r;
#ifdef __EMSCRIPTEN__
    r = a * b;
#else
    asm volatile("fmul %%st(1),%%st" : "=t"(r) : "0"(a), "u"(b));
#endif
    return r;
}

/// Divide extended operands before any narrowing store.
[[maybe_unused]] AsiticReal divide(AsiticReal a, AsiticReal b) {
    AsiticReal r;
#ifdef __EMSCRIPTEN__
    r = a / b;
#else
    asm volatile("fdiv %%st(1),%%st" : "=t"(r) : "0"(a), "u"(b));
#endif
    return r;
}

/// Set the metal index on all copies of the segment geometry.
void set_metals(ConductorSegment& s, int metal) {
    const unsigned offsets[] = {0x40, 0x84, 0xc8, 0xdc};
    for (unsigned offset : offsets)
        *reinterpret_cast<int*>(reinterpret_cast<unsigned char*>(&s) + offset) = metal;
}
} // namespace

/// Emit a transformer terminal with the original corner offsets and rounding order.
void emit_transformer_terminal(GeometryShape& target, const GeometryShape& args, double x, double y,
                               double clearance, double direction, int metal,
                               const GeometryTechnology& technology, const GeometryRuntime& runtime,
                               const TransformerTerminalHistory& history) {
    ConductorSegment s;
    s.width_count = history.mesh.width_count;
    s.thickness_count = history.mesh.thickness_count;
    s.group_next_address = 0;
    s.next_address = history.next_address;
    s.metal = metal;
    [[maybe_unused]] double width;
    [[maybe_unused]] double rounded_19c;
    [[maybe_unused]] double spacing;
    [[maybe_unused]] double corner_inset;
    [[maybe_unused]] double rounded_110;
    [[maybe_unused]] double rounded_118;
    [[maybe_unused]] AsiticReal extended_158;
    [[maybe_unused]] AsiticReal extended_164;
    [[maybe_unused]] AsiticReal extended_170;
    [[maybe_unused]] AsiticReal extended_188;
    [[maybe_unused]] double rounded_130;
    [[maybe_unused]] double rounded_128;
    [[maybe_unused]] double rounded_120;
    [[maybe_unused]] double rounded_138;
    [[maybe_unused]] AsiticReal extended_14c;
    [[maybe_unused]] AsiticReal extended_194;
    [[maybe_unused]] double rounded_140;
    [[maybe_unused]] const AsiticReal q001 = number(args, 0x88);
    width = binary64(q001);
    s.width = binary64(q001);
    [[maybe_unused]] const AsiticReal q002 = technology.metals[integer(args, 0x68)].thickness;
    rounded_19c = binary64(q002);
    s.thickness = binary64(q002);
    [[maybe_unused]] const AsiticReal q003 = number(args, 0x90);
    spacing = binary64(q003);
    [[maybe_unused]] const AsiticReal q004 = AsiticReal(0x1.a827999fdbb9dp-2L);
    [[maybe_unused]] const AsiticReal q005 = width;
    [[maybe_unused]] const AsiticReal q006 = multiply(q004, q005);
    [[maybe_unused]] const AsiticReal q007 = x;
    corner_inset = binary64(q005);
    corner_inset = binary64(q006);
    s.outer_start[0] = binary64(q007);
    [[maybe_unused]] const AsiticReal q008 = y;
    s.outer_start[1] = binary64(q008);
    [[maybe_unused]] const AsiticReal q009 = corner_inset;
    rounded_110 = binary64(q009);
    [[maybe_unused]] const AsiticReal q010 = add(q009, y);
    [[maybe_unused]] const AsiticReal q011 = technology.metal_heights[metal];
    s.outer_start[2] = binary64(q011);
    s.outer_end[0] = binary64(q007);
    rounded_110 = binary64(q010);
    s.outer_end[1] = binary64(q010);
    [[maybe_unused]] const AsiticReal q012 = direction;
    [[maybe_unused]] const AsiticReal q013 = -q012;
    [[maybe_unused]] const AsiticReal q014 = multiply(q013, width);
    [[maybe_unused]] const AsiticReal q015 = add(q014, q007);
    [[maybe_unused]] const AsiticReal q016 = width;
    [[maybe_unused]] const AsiticReal q017 = -q016;
    [[maybe_unused]] const AsiticReal q018 = technology.metal_heights[metal];
    [[maybe_unused]] const AsiticReal q019 = y;
    s.inner_start[1] = binary64(q019);
    [[maybe_unused]] const AsiticReal q020 = q017;
    [[maybe_unused]] const AsiticReal q021 = subtract(q020, corner_inset);
    [[maybe_unused]] const AsiticReal q022 = direction;
    [[maybe_unused]] const AsiticReal q023 = multiply(q022, q021);
    [[maybe_unused]] const AsiticReal q024 = add(q023, q007);
    [[maybe_unused]] const AsiticReal q025 = q017;
    [[maybe_unused]] const AsiticReal q026 = multiply(q025, AsiticReal(0x1.0000000000000p-1L));
    s.outer_end[2] = binary64(q018);
    rounded_118 = binary64(q017);
    s.inner_start[0] = binary64(q015);
    [[maybe_unused]] const AsiticReal q027 = technology.metal_heights[metal];
    s.inner_start[2] = binary64(q027);
    rounded_118 = binary64(q021);
    [[maybe_unused]] const AsiticReal q028 = rounded_110;
    s.inner_end[1] = binary64(q028);
    s.inner_end[0] = binary64(q024);
    [[maybe_unused]] const AsiticReal q029 = technology.metal_heights[metal];
    s.inner_end[2] = binary64(q029);
    [[maybe_unused]] const AsiticReal q030 = direction;
    [[maybe_unused]] const AsiticReal q031 = multiply(q026, q030);
    [[maybe_unused]] const AsiticReal q032 = add(q031, q007);
    [[maybe_unused]] const AsiticReal q033 = y;
    s.endpoints[1] = binary64(q033);
    s.endpoints[0] = binary64(q032);
    [[maybe_unused]] const AsiticReal q034 = technology.metal_heights[metal];
    s.endpoints[2] = binary64(q034);
    [[maybe_unused]] const AsiticReal q035 = width;
    [[maybe_unused]] const AsiticReal q036 = add(q035, corner_inset);
    [[maybe_unused]] const AsiticReal q037 = direction;
    [[maybe_unused]] const AsiticReal q038 = multiply(q036, AsiticReal(0x1.0000000000000p-1L));
    [[maybe_unused]] const AsiticReal q039 = multiply(q037, q038);
    [[maybe_unused]] const AsiticReal q040 = q007;
    [[maybe_unused]] const AsiticReal q041 = subtract(q040, q039);
    [[maybe_unused]] const AsiticReal q042 = rounded_110;
    s.endpoints[4] = binary64(q042);
    s.endpoints[3] = binary64(q041);
    [[maybe_unused]] const AsiticReal q043 = technology.metal_heights[metal];
    s.endpoints[5] = binary64(q043);
    [[maybe_unused]] const AsiticReal q044 = q007;
    [[maybe_unused]] const AsiticReal q045 = subtract(q044, q015);
    [[maybe_unused]] const AsiticReal q046 = q007;
    [[maybe_unused]] const AsiticReal q047 = subtract(q046, q024);
    [[maybe_unused]] const AsiticReal q048 = x87::abs(q045);
    [[maybe_unused]] const AsiticReal q049 = x87::abs(q047);
    [[maybe_unused]] const AsiticReal q050 = add(q048, q049);
    [[maybe_unused]] const AsiticReal q051 = rounded_19c;
    field(s, 0x38) = binary64(q051);
    field(s, 0xc0) = binary64(q051);
    field(s, 0x7c) = binary64(q051);
    [[maybe_unused]] const AsiticReal q052 = multiply(q050, AsiticReal(0x1.0000000000000p-1L));
    field(s, 0x30) = binary64(q052);
    field(s, 0xb8) = binary64(q052);
    field(s, 0x74) = binary64(q052);
    extended_158 = q049;
    extended_164 = q024;
    extended_170 = q007;
    extended_188 = q017;
    // Native emission 1: 0x8059409.
    set_metals(s, metal);
    prepend_geometry_segment(target.filaments.first, s, runtime);
    [[maybe_unused]] const AsiticReal q053 = extended_188;
    [[maybe_unused]] const AsiticReal q054 = subtract(q053, spacing);
    [[maybe_unused]] const AsiticReal q055 = extended_170;
    s.outer_start[0] = binary64(q055);
    [[maybe_unused]] const AsiticReal q056 = rounded_110;
    s.outer_start[1] = binary64(q056);
    [[maybe_unused]] const AsiticReal q057 = y;
    rounded_130 = binary64(q057);
    [[maybe_unused]] const AsiticReal q058 = add(q057, width);
    [[maybe_unused]] const AsiticReal q059 = technology.metal_heights[metal];
    s.outer_start[2] = binary64(q059);
    [[maybe_unused]] const AsiticReal q060 = q054;
    [[maybe_unused]] const AsiticReal q061 = add(q060, corner_inset);
    [[maybe_unused]] const AsiticReal q062 = add(q058, spacing);
    [[maybe_unused]] const AsiticReal q063 = direction;
    [[maybe_unused]] const AsiticReal q064 = multiply(q061, q063);
    [[maybe_unused]] const AsiticReal q065 = add(q064, q055);
    [[maybe_unused]] const AsiticReal q066 = extended_164;
    rounded_128 = binary64(q055);
    rounded_120 = binary64(q054);
    rounded_130 = binary64(q062);
    s.outer_end[1] = binary64(q062);
    [[maybe_unused]] const AsiticReal q067 = rounded_110;
    rounded_128 = binary64(q065);
    s.outer_end[0] = binary64(q065);
    [[maybe_unused]] const AsiticReal q068 = technology.metal_heights[metal];
    s.outer_end[2] = binary64(q068);
    s.inner_start[0] = binary64(q066);
    s.inner_start[1] = binary64(q067);
    [[maybe_unused]] const AsiticReal q069 = technology.metal_heights[metal];
    s.inner_start[2] = binary64(q069);
    [[maybe_unused]] const AsiticReal q070 = -AsiticReal(0x1.0000000000000p+1L);
    [[maybe_unused]] const AsiticReal q071 = width;
    [[maybe_unused]] const AsiticReal q072 = multiply(q070, q071);
    [[maybe_unused]] const AsiticReal q073 = subtract(q072, spacing);
    [[maybe_unused]] const AsiticReal q074 = direction;
    [[maybe_unused]] const AsiticReal q075 = multiply(q073, q074);
    [[maybe_unused]] const AsiticReal q076 = add(q075, q055);
    s.inner_end[0] = binary64(q076);
    [[maybe_unused]] const AsiticReal q077 = width;
    [[maybe_unused]] const AsiticReal q078 = add(q077, spacing);
    [[maybe_unused]] const AsiticReal q079 = rounded_128;
    [[maybe_unused]] const AsiticReal q080 = subtract(q079, q076);
    [[maybe_unused]] const AsiticReal q081 = q078;
    [[maybe_unused]] const AsiticReal q082 = add(q081, y);
    [[maybe_unused]] const AsiticReal q083 = x87::abs(q080);
    rounded_19c = binary64(q078);
    rounded_19c = binary64(q082);
    s.inner_end[1] = binary64(q082);
    [[maybe_unused]] const AsiticReal q084 = rounded_118;
    [[maybe_unused]] const AsiticReal q085 = multiply(q084, AsiticReal(0x1.0000000000000p-1L));
    [[maybe_unused]] const AsiticReal q086 = technology.metal_heights[metal];
    s.inner_end[2] = binary64(q086);
    [[maybe_unused]] const AsiticReal q087 = direction;
    [[maybe_unused]] const AsiticReal q088 = multiply(q085, q087);
    [[maybe_unused]] const AsiticReal q089 = add(q088, q055);
    [[maybe_unused]] const AsiticReal q090 = extended_158;
    [[maybe_unused]] const AsiticReal q091 = add(q090, q083);
    [[maybe_unused]] const AsiticReal q092 = rounded_110;
    s.endpoints[1] = binary64(q092);
    [[maybe_unused]] const AsiticReal q093 = width;
    s.endpoints[0] = binary64(q089);
    [[maybe_unused]] const AsiticReal q094 = technology.metal_heights[metal];
    s.endpoints[2] = binary64(q094);
    [[maybe_unused]] const AsiticReal q095 = AsiticReal(0x1.8000000000000p+0L);
    [[maybe_unused]] const AsiticReal q096 = multiply(q095, q093);
    [[maybe_unused]] const AsiticReal q097 = add(q096, spacing);
    rounded_138 = binary64(q093);
    [[maybe_unused]] const AsiticReal q098 = q097;
    [[maybe_unused]] const AsiticReal q099 = -q098;
    rounded_138 = binary64(q097);
    [[maybe_unused]] const AsiticReal q100 = corner_inset;
    [[maybe_unused]] const AsiticReal q101 = multiply(q100, AsiticReal(0x1.0000000000000p-1L));
    [[maybe_unused]] const AsiticReal q102 = add(q099, q101);
    [[maybe_unused]] const AsiticReal q103 = direction;
    [[maybe_unused]] const AsiticReal q104 = multiply(q102, q103);
    [[maybe_unused]] const AsiticReal q105 = add(q104, q055);
    [[maybe_unused]] const AsiticReal q106 = multiply(q091, AsiticReal(0x1.0000000000000p-1L));
    [[maybe_unused]] const AsiticReal q107 = rounded_19c;
    s.endpoints[4] = binary64(q107);
    s.endpoints[3] = binary64(q105);
    [[maybe_unused]] const AsiticReal q108 = technology.metal_heights[metal];
    s.endpoints[5] = binary64(q108);
    field(s, 0x30) = binary64(q106);
    field(s, 0xb8) = binary64(q106);
    field(s, 0x74) = binary64(q106);
    extended_14c = q105;
    extended_164 = q083;
    extended_188 = q076;
    extended_194 = q078;
    // Native emission 2: 0x80595ee.
    set_metals(s, metal);
    prepend_geometry_segment(target.filaments.first, s, runtime);
    [[maybe_unused]] const AsiticReal q109 = rounded_128;
    s.outer_start[0] = binary64(q109);
    [[maybe_unused]] const AsiticReal q110 = rounded_19c;
    s.outer_start[1] = binary64(q110);
    [[maybe_unused]] const AsiticReal q111 = technology.metal_heights[metal];
    s.outer_start[2] = binary64(q111);
    [[maybe_unused]] const AsiticReal q112 = direction;
    [[maybe_unused]] const AsiticReal q113 = multiply(q112, rounded_120);
    [[maybe_unused]] const AsiticReal q114 = extended_170;
    [[maybe_unused]] const AsiticReal q115 = q114;
    [[maybe_unused]] const AsiticReal q116 = add(q113, q115);
    [[maybe_unused]] const AsiticReal q117 = extended_194;
    [[maybe_unused]] const AsiticReal q118 = add(q117, corner_inset);
    [[maybe_unused]] const AsiticReal q119 = rounded_130;
    [[maybe_unused]] const AsiticReal q120 = add(q119, corner_inset);
    [[maybe_unused]] const AsiticReal q121 = add(q118, y);
    [[maybe_unused]] const AsiticReal q122 = extended_188;
    s.outer_end[0] = binary64(q116);
    rounded_140 = binary64(q120);
    s.outer_end[1] = binary64(q120);
    [[maybe_unused]] const AsiticReal q123 = technology.metal_heights[metal];
    s.outer_end[2] = binary64(q123);
    s.inner_start[0] = binary64(q122);
    [[maybe_unused]] const AsiticReal q124 = rounded_19c;
    s.inner_start[1] = binary64(q124);
    [[maybe_unused]] const AsiticReal q125 = technology.metal_heights[metal];
    s.inner_start[2] = binary64(q125);
    s.inner_end[0] = binary64(q122);
    s.inner_end[1] = binary64(q121);
    [[maybe_unused]] const AsiticReal q126 = technology.metal_heights[metal];
    s.inner_end[2] = binary64(q126);
    [[maybe_unused]] const AsiticReal q127 = extended_14c;
    s.endpoints[0] = binary64(q127);
    [[maybe_unused]] const AsiticReal q128 = direction;
    [[maybe_unused]] const AsiticReal q129 = multiply(q128, rounded_138);
    s.endpoints[1] = binary64(q124);
    [[maybe_unused]] const AsiticReal q130 = technology.metal_heights[metal];
    s.endpoints[2] = binary64(q130);
    [[maybe_unused]] const AsiticReal q131 = subtract(q114, q129);
    s.endpoints[4] = binary64(q121);
    s.endpoints[3] = binary64(q131);
    [[maybe_unused]] const AsiticReal q132 = technology.metal_heights[metal];
    s.endpoints[5] = binary64(q132);
    [[maybe_unused]] const AsiticReal q133 = q116;
    [[maybe_unused]] const AsiticReal q134 = subtract(q133, q122);
    [[maybe_unused]] const AsiticReal q135 = x87::abs(q134);
    [[maybe_unused]] const AsiticReal q136 = extended_164;
    [[maybe_unused]] const AsiticReal q137 = add(q135, q136);
    [[maybe_unused]] const AsiticReal q138 = multiply(q137, AsiticReal(0x1.0000000000000p-1L));
    field(s, 0x30) = binary64(q138);
    field(s, 0xb8) = binary64(q138);
    field(s, 0x74) = binary64(q138);
    extended_158 = q116;
    extended_194 = q121;
    // Native emission 3: 0x8059724.
    set_metals(s, metal);
    prepend_geometry_segment(target.filaments.first, s, runtime);
    [[maybe_unused]] const AsiticReal q139 = width;
    [[maybe_unused]] const AsiticReal q140 = subtract(q139, clearance);
    [[maybe_unused]] const AsiticReal q141 = extended_158;
    [[maybe_unused]] const AsiticReal q142 = extended_194;
    s.outer_start[0] = binary64(q141);
    s.outer_start[1] = binary64(q142);
    [[maybe_unused]] const AsiticReal q143 = technology.metal_heights[metal];
    s.outer_start[2] = binary64(q143);
    [[maybe_unused]] const AsiticReal q144 = width;
    [[maybe_unused]] const AsiticReal q145 = multiply(q144, AsiticReal(0x1.999999999999ap-1L));
    [[maybe_unused]] const AsiticReal q146 = rounded_140;
    [[maybe_unused]] const AsiticReal q147 = add(q145, q146);
    [[maybe_unused]] const AsiticReal q148 = multiply(q140, AsiticReal(0x1.0000000000000p-1L));
    width = binary64(q148);
    [[maybe_unused]] const AsiticReal q149 = rounded_120;
    [[maybe_unused]] const AsiticReal q150 = subtract(q149, width);
    [[maybe_unused]] const AsiticReal q151 = extended_170;
    rounded_120 = binary64(q150);
    [[maybe_unused]] const AsiticReal q152 = direction;
    [[maybe_unused]] const AsiticReal q153 = multiply(q152, rounded_120);
    [[maybe_unused]] const AsiticReal q154 = add(q151, q153);
    s.outer_end[0] = binary64(q141);
    [[maybe_unused]] const AsiticReal q155 = subtract(q141, q154);
    [[maybe_unused]] const AsiticReal q156 = x87::abs(q155);
    [[maybe_unused]] const AsiticReal q157 = add(q156, q156);
    s.outer_end[1] = binary64(q147);
    [[maybe_unused]] const AsiticReal q158 = technology.metal_heights[metal];
    s.outer_end[2] = binary64(q158);
    s.inner_start[1] = binary64(q142);
    s.inner_start[0] = binary64(q154);
    [[maybe_unused]] const AsiticReal q159 = technology.metal_heights[metal];
    s.inner_start[2] = binary64(q159);
    s.inner_end[0] = binary64(q154);
    s.inner_end[1] = binary64(q147);
    [[maybe_unused]] const AsiticReal q160 = technology.metal_heights[metal];
    s.inner_end[2] = binary64(q160);
    s.endpoints[0] = binary64(q154);
    s.endpoints[1] = binary64(q142);
    [[maybe_unused]] const AsiticReal q161 = technology.metal_heights[metal];
    s.endpoints[2] = binary64(q161);
    s.endpoints[3] = binary64(q154);
    [[maybe_unused]] const AsiticReal q162 = rounded_140;
    s.endpoints[4] = binary64(q162);
    [[maybe_unused]] const AsiticReal q163 = technology.metal_heights[metal];
    s.endpoints[5] = binary64(q163);
    [[maybe_unused]] const AsiticReal q164 = multiply(q157, AsiticReal(0x1.0000000000000p-1L));
    field(s, 0x30) = binary64(q164);
    field(s, 0xb8) = binary64(q164);
    field(s, 0x74) = binary64(q164);
    // Native emission 4: 0x8059843.
    set_metals(s, metal);
    prepend_geometry_segment(target.filaments.first, s, runtime);
}

/// Build the two windings and terminals of a stacked transformer.
void build_3d_transformer(GeometryShape*& head, const GeometryShape& primary,
                          const GeometryShape& secondary, const GeometryTechnology& technology,
                          const SpiralConstructionRuntime& runtime,
                          const Transformer3DHistory& history) {
    prepend_geometry_shape(head, runtime.geometry);
    copy_geometry_shape_fields(*head, primary);
    head->filaments.first = nullptr;
    ConductorSegment s;
    s.group_next_address = s.next_address = 0;
    s.width_count = history.winding[0].width_count;
    s.thickness_count = history.winding[0].thickness_count;
    int metal = 0;
    unsigned terminal_index = 0;
    [[maybe_unused]] double span_x;
    [[maybe_unused]] double span_y;
    [[maybe_unused]] double width;
    [[maybe_unused]] double spacing;
    [[maybe_unused]] double rounded_120;
    [[maybe_unused]] double rounded_130;
    [[maybe_unused]] double rounded_128;
    [[maybe_unused]] double turn;
    [[maybe_unused]] double rounded_138;
    [[maybe_unused]] double rounded_140;
    [[maybe_unused]] double rounded_150;
    [[maybe_unused]] double rounded_148;
    [[maybe_unused]] double rounded_158;
    [[maybe_unused]] AsiticReal extended_1f8;
    [[maybe_unused]] double rounded_160;
    [[maybe_unused]] double rounded_210;
    [[maybe_unused]] AsiticReal extended_1c8;
    [[maybe_unused]] AsiticReal extended_1d4;
    [[maybe_unused]] AsiticReal extended_1e0;
    [[maybe_unused]] AsiticReal extended_1ec;
    [[maybe_unused]] AsiticReal extended_1bc;
    [[maybe_unused]] double rounded_168;
    [[maybe_unused]] double rounded_170;
    [[maybe_unused]] double rounded_178;
    [[maybe_unused]] double rounded_180;
    [[maybe_unused]] double rounded_188;
    [[maybe_unused]] double rounded_198;
    [[maybe_unused]] double rounded_190;
    [[maybe_unused]] double rounded_1a0;
    [[maybe_unused]] double rounded_1a8;
    [[maybe_unused]] double rounded_1b0;
    // Arithmetic region 0x8057d74..0x8057e9b.
    [[maybe_unused]] const AsiticReal q001 = number(*head, 0x70);
    span_x = binary64(q001);
    [[maybe_unused]] const AsiticReal q002 = number(*head, 0x78);
    span_y = binary64(q002);
    [[maybe_unused]] const AsiticReal q003 = number(*head, 0x88);
    width = binary64(q003);
    [[maybe_unused]] const AsiticReal q004 = number(*head, 0x90);
    spacing = binary64(q004);
    [[maybe_unused]] const AsiticReal q005 = AsiticReal(0x1.1b6b599a61ddap+1L);
    [[maybe_unused]] const AsiticReal q006 = width;
    [[maybe_unused]] const AsiticReal q007 = multiply(q005, q006);
    [[maybe_unused]] const AsiticReal q008 = add(q007, spacing);
    rounded_120 = binary64(q006);
    [[maybe_unused]] const AsiticReal q009 = q008;
    [[maybe_unused]] const AsiticReal q010 = add(q009, AsiticReal(0x1.0000000000000p+1L));
    rounded_120 = binary64(q008);
    rounded_120 = binary64(q010);
    [[maybe_unused]] const AsiticReal q011 = width;
    rounded_130 = binary64(q011);
    [[maybe_unused]] const AsiticReal q012 = multiply(q011, AsiticReal(0x1.999999999999ap-1L));
    rounded_130 = binary64(q012);
    rounded_128 = binary64(q012);
    [[maybe_unused]] const AsiticReal q013 = add(q012, AsiticReal(0x1.0000000000000p+1L));
    rounded_128 = binary64(q013);
    metal = integer(primary, 0x68);
    set_metals(s, metal);
    [[maybe_unused]] const AsiticReal q014 = number(primary, 0x88);
    s.width = binary64(q014);
    [[maybe_unused]] const AsiticReal q015 = technology.metals[metal].thickness;
    s.thickness = binary64(q015);
    [[maybe_unused]] const AsiticReal q016 = width;
    field(s, 0x30) = binary64(q016);
    field(s, 0xb8) = binary64(q016);
    field(s, 0x74) = binary64(q016);
    field(s, 0x38) = binary64(q015);
    field(s, 0xc0) = binary64(q015);
    field(s, 0x7c) = binary64(q015);
    turn = 0.;
    [[maybe_unused]] const AsiticReal q017 = turn;
    if (q017 < number(*head, 0x98)) {
        // Arithmetic region 0x8057e9b..0x8057f20.
        [[maybe_unused]] const AsiticReal q018 = span_y;
        rounded_138 = binary64(q018);
        [[maybe_unused]] const AsiticReal q019 = add(q018, rounded_120);
        [[maybe_unused]] const AsiticReal q020 = width;
        [[maybe_unused]] const AsiticReal q021 = subtract(q020, AsiticReal(0x1.0000000000000p+1L));
        [[maybe_unused]] const AsiticReal q022 = multiply(q019, AsiticReal(0x1.0000000000000p-1L));
        rounded_138 = binary64(q022);
        [[maybe_unused]] const AsiticReal q023 = rounded_130;
        rounded_140 = binary64(q023);
        [[maybe_unused]] const AsiticReal q024 = q021;
        [[maybe_unused]] const AsiticReal q025 = multiply(q024, AsiticReal(0x1.0000000000000p-1L));
        rounded_150 = binary64(q021);
        rounded_150 = binary64(q025);
        [[maybe_unused]] const AsiticReal q026 = rounded_138;
        rounded_148 = binary64(q026);
        [[maybe_unused]] const AsiticReal q027 = subtract(q026, rounded_130);
        [[maybe_unused]] const AsiticReal q028 = AsiticReal(0x1.0000000000000p-2L);
        [[maybe_unused]] const AsiticReal q029 = multiply(q021, q028);
        rounded_158 = binary64(q029);
        rounded_148 = binary64(q027);
        bool primary_outer_more;
        do {
            // Arithmetic region 0x8057f20..0x80583c2.
            [[maybe_unused]] const AsiticReal q030 = width;
            [[maybe_unused]] const AsiticReal q031 = add(q030, spacing);
            [[maybe_unused]] const AsiticReal q032 = turn;
            [[maybe_unused]] const AsiticReal q033 = multiply(q031, q032);
            [[maybe_unused]] const AsiticReal q034 = q033;
            [[maybe_unused]] const AsiticReal q035 = add(q034, rounded_150);
            [[maybe_unused]] const AsiticReal q036 = rounded_148;
            s.outer_start[1] = binary64(q036);
            [[maybe_unused]] const AsiticReal q037 = rounded_138;
            s.outer_start[0] = binary64(q033);
            [[maybe_unused]] const AsiticReal q038 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q038);
            s.outer_end[0] = binary64(q033);
            s.outer_end[1] = binary64(q037);
            [[maybe_unused]] const AsiticReal q039 = technology.metal_heights[metal];
            s.outer_end[2] = binary64(q039);
            [[maybe_unused]] const AsiticReal q040 = rounded_148;
            s.inner_start[1] = binary64(q040);
            s.inner_start[0] = binary64(q035);
            [[maybe_unused]] const AsiticReal q041 = technology.metal_heights[metal];
            s.inner_end[0] = binary64(q035);
            [[maybe_unused]] const AsiticReal q042 = q033;
            [[maybe_unused]] const AsiticReal q043 = add(q042, rounded_158);
            [[maybe_unused]] const AsiticReal q044 = rounded_138;
            s.inner_start[2] = binary64(q041);
            s.inner_end[1] = binary64(q044);
            [[maybe_unused]] const AsiticReal q045 = technology.metal_heights[metal];
            s.inner_end[2] = binary64(q045);
            [[maybe_unused]] const AsiticReal q046 = rounded_148;
            s.endpoints[1] = binary64(q046);
            s.endpoints[0] = binary64(q043);
            [[maybe_unused]] const AsiticReal q047 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q047);
            s.endpoints[3] = binary64(q043);
            s.endpoints[4] = binary64(q046);
            [[maybe_unused]] const AsiticReal q048 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q048);
            extended_1f8 = q033;
            // Native conductor emission: 0x8057ff4.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q049 = extended_1f8;
            [[maybe_unused]] const AsiticReal q050 = span_y;
            [[maybe_unused]] const AsiticReal q051 = subtract(q050, q049);
            [[maybe_unused]] const AsiticReal q052 = q049;
            [[maybe_unused]] const AsiticReal q053 = add(q052, width);
            [[maybe_unused]] const AsiticReal q054 = width;
            [[maybe_unused]] const AsiticReal q055 =
                multiply(q054, AsiticReal(0x1.0000000000000p-1L));
            [[maybe_unused]] const AsiticReal q056 = q049;
            [[maybe_unused]] const AsiticReal q057 = add(q056, q055);
            s.outer_start[0] = binary64(q049);
            [[maybe_unused]] const AsiticReal q058 = rounded_138;
            s.outer_start[1] = binary64(q058);
            [[maybe_unused]] const AsiticReal q059 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q059);
            s.outer_end[0] = binary64(q049);
            s.outer_end[1] = binary64(q051);
            [[maybe_unused]] const AsiticReal q060 = technology.metal_heights[metal];
            s.inner_start[1] = binary64(q058);
            [[maybe_unused]] const AsiticReal q061 = q051;
            [[maybe_unused]] const AsiticReal q062 = subtract(q061, width);
            s.outer_end[2] = binary64(q060);
            s.inner_start[0] = binary64(q053);
            [[maybe_unused]] const AsiticReal q063 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q063);
            s.inner_end[0] = binary64(q053);
            rounded_160 = binary64(q051);
            rounded_160 = binary64(q062);
            s.inner_end[1] = binary64(q062);
            [[maybe_unused]] const AsiticReal q064 = technology.metal_heights[metal];
            [[maybe_unused]] const AsiticReal q065 = rounded_138;
            s.endpoints[1] = binary64(q065);
            [[maybe_unused]] const AsiticReal q066 = q051;
            [[maybe_unused]] const AsiticReal q067 = subtract(q066, q055);
            s.inner_end[2] = binary64(q064);
            s.endpoints[0] = binary64(q057);
            [[maybe_unused]] const AsiticReal q068 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q068);
            s.endpoints[3] = binary64(q057);
            rounded_210 = binary64(q051);
            rounded_210 = binary64(q067);
            s.endpoints[4] = binary64(q067);
            [[maybe_unused]] const AsiticReal q069 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q069);
            extended_1c8 = q057;
            extended_1d4 = q053;
            extended_1e0 = q055;
            extended_1ec = q051;
            // Native conductor emission: 0x8058101.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q070 = extended_1f8;
            [[maybe_unused]] const AsiticReal q071 = span_x;
            [[maybe_unused]] const AsiticReal q072 = subtract(q071, q070);
            [[maybe_unused]] const AsiticReal q073 = extended_1ec;
            s.outer_start[0] = binary64(q070);
            s.outer_start[1] = binary64(q073);
            [[maybe_unused]] const AsiticReal q074 = extended_1d4;
            [[maybe_unused]] const AsiticReal q075 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q075);
            s.outer_end[1] = binary64(q073);
            s.outer_end[0] = binary64(q072);
            [[maybe_unused]] const AsiticReal q076 = technology.metal_heights[metal];
            s.inner_start[0] = binary64(q074);
            [[maybe_unused]] const AsiticReal q077 = q072;
            [[maybe_unused]] const AsiticReal q078 = subtract(q077, width);
            [[maybe_unused]] const AsiticReal q079 = extended_1c8;
            [[maybe_unused]] const AsiticReal q080 = extended_1e0;
            [[maybe_unused]] const AsiticReal q081 = rounded_160;
            s.outer_end[2] = binary64(q076);
            s.inner_start[1] = binary64(q081);
            [[maybe_unused]] const AsiticReal q082 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q082);
            s.inner_end[1] = binary64(q081);
            s.inner_end[0] = binary64(q078);
            [[maybe_unused]] const AsiticReal q083 = technology.metal_heights[metal];
            s.endpoints[0] = binary64(q079);
            [[maybe_unused]] const AsiticReal q084 = q072;
            [[maybe_unused]] const AsiticReal q085 = subtract(q084, q080);
            [[maybe_unused]] const AsiticReal q086 = rounded_210;
            s.inner_end[2] = binary64(q083);
            s.endpoints[1] = binary64(q086);
            [[maybe_unused]] const AsiticReal q087 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q087);
            s.endpoints[4] = binary64(q086);
            s.endpoints[3] = binary64(q085);
            [[maybe_unused]] const AsiticReal q088 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q088);
            extended_1bc = q072;
            extended_1c8 = q085;
            extended_1d4 = q078;
            // Native conductor emission: 0x80581f0.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q089 = extended_1bc;
            [[maybe_unused]] const AsiticReal q090 = span_y;
            [[maybe_unused]] const AsiticReal q091 = add(q090, rounded_128);
            [[maybe_unused]] const AsiticReal q092 = extended_1ec;
            [[maybe_unused]] const AsiticReal q093 = extended_1d4;
            [[maybe_unused]] const AsiticReal q094 = extended_1c8;
            s.outer_end[0] = binary64(q089);
            [[maybe_unused]] const AsiticReal q095 = rounded_160;
            [[maybe_unused]] const AsiticReal q096 =
                multiply(q091, AsiticReal(0x1.0000000000000p-1L));
            s.outer_end[1] = binary64(q096);
            [[maybe_unused]] const AsiticReal q097 = technology.metal_heights[metal];
            s.outer_end[2] = binary64(q097);
            s.outer_start[0] = binary64(q089);
            s.outer_start[1] = binary64(q092);
            [[maybe_unused]] const AsiticReal q098 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q098);
            s.inner_end[0] = binary64(q093);
            s.inner_end[1] = binary64(q096);
            [[maybe_unused]] const AsiticReal q099 = technology.metal_heights[metal];
            s.inner_end[2] = binary64(q099);
            s.inner_start[0] = binary64(q093);
            s.inner_start[1] = binary64(q095);
            [[maybe_unused]] const AsiticReal q100 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q100);
            s.endpoints[3] = binary64(q094);
            s.endpoints[4] = binary64(q096);
            [[maybe_unused]] const AsiticReal q101 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q101);
            s.endpoints[0] = binary64(q094);
            [[maybe_unused]] const AsiticReal q102 = rounded_210;
            s.endpoints[1] = binary64(q102);
            [[maybe_unused]] const AsiticReal q103 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q103);
            extended_1e0 = q096;
            // Native conductor emission: 0x80582c5.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q104 = span_x;
            [[maybe_unused]] const AsiticReal q105 = subtract(q104, width);
            [[maybe_unused]] const AsiticReal q106 = extended_1e0;
            [[maybe_unused]] const AsiticReal q107 = q106;
            [[maybe_unused]] const AsiticReal q108 = subtract(q107, rounded_140);
            [[maybe_unused]] const AsiticReal q109 = extended_1f8;
            [[maybe_unused]] const AsiticReal q110 = subtract(q105, q109);
            [[maybe_unused]] const AsiticReal q111 = q110;
            [[maybe_unused]] const AsiticReal q112 = add(q111, rounded_150);
            s.outer_start[1] = binary64(q106);
            s.outer_start[0] = binary64(q110);
            [[maybe_unused]] const AsiticReal q113 = technology.metal_heights[metal];
            s.outer_end[0] = binary64(q110);
            [[maybe_unused]] const AsiticReal q114 = add(q110, rounded_158);
            s.outer_start[2] = binary64(q113);
            s.outer_end[1] = binary64(q108);
            [[maybe_unused]] const AsiticReal q115 = technology.metal_heights[metal];
            s.outer_end[2] = binary64(q115);
            s.inner_start[1] = binary64(q106);
            s.inner_start[0] = binary64(q112);
            [[maybe_unused]] const AsiticReal q116 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q116);
            s.inner_end[0] = binary64(q112);
            s.inner_end[1] = binary64(q108);
            [[maybe_unused]] const AsiticReal q117 = technology.metal_heights[metal];
            s.inner_end[2] = binary64(q117);
            s.endpoints[0] = binary64(q114);
            s.endpoints[1] = binary64(q106);
            [[maybe_unused]] const AsiticReal q118 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q118);
            s.endpoints[3] = binary64(q114);
            s.endpoints[4] = binary64(q106);
            [[maybe_unused]] const AsiticReal q119 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q119);
            // Native conductor emission: 0x8058393.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q120 = AsiticReal(1.L);
            [[maybe_unused]] const AsiticReal q121 = add(q120, turn);
            turn = binary64(q121);
            primary_outer_more = (q121 < number(*head, 0x98));
        } while (primary_outer_more);
    }
    // Arithmetic region 0x80583c2..0x8058408.
    metal = integer(secondary, 0x68);
    set_metals(s, metal);
    turn = 0.;
    [[maybe_unused]] const AsiticReal q122 = turn;
    if (q122 < number(*head, 0x98)) {
        // Arithmetic region 0x8058408..0x8058456.
        [[maybe_unused]] const AsiticReal q123 = span_y;
        rounded_168 = binary64(q123);
        [[maybe_unused]] const AsiticReal q124 = subtract(q123, rounded_128);
        [[maybe_unused]] const AsiticReal q125 = multiply(q124, AsiticReal(0x1.0000000000000p-1L));
        rounded_168 = binary64(q125);
        rounded_170 = binary64(q125);
        [[maybe_unused]] const AsiticReal q126 = add(q125, rounded_130);
        rounded_170 = binary64(q126);
        [[maybe_unused]] const AsiticReal q127 = width;
        rounded_178 = binary64(q127);
        [[maybe_unused]] const AsiticReal q128 = subtract(q127, AsiticReal(0x1.0000000000000p+1L));
        rounded_178 = binary64(q128);
        bool primary_inner_more;
        do {
            // Arithmetic region 0x8058456..0x80587e5.
            [[maybe_unused]] const AsiticReal q129 = span_x;
            [[maybe_unused]] const AsiticReal q130 = subtract(q129, width);
            [[maybe_unused]] const AsiticReal q131 = width;
            [[maybe_unused]] const AsiticReal q132 = add(q131, spacing);
            [[maybe_unused]] const AsiticReal q133 = turn;
            [[maybe_unused]] const AsiticReal q134 = multiply(q132, q133);
            [[maybe_unused]] const AsiticReal q135 = subtract(q130, q134);
            rounded_210 = binary64(q133);
            rounded_210 = binary64(q134);
            [[maybe_unused]] const AsiticReal q136 = rounded_170;
            s.outer_start[1] = binary64(q136);
            [[maybe_unused]] const AsiticReal q137 = rounded_168;
            s.outer_start[0] = binary64(q135);
            [[maybe_unused]] const AsiticReal q138 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q138);
            s.outer_end[0] = binary64(q135);
            s.outer_end[1] = binary64(q137);
            [[maybe_unused]] const AsiticReal q139 = technology.metal_heights[metal];
            s.outer_end[2] = binary64(q139);
            [[maybe_unused]] const AsiticReal q140 = rounded_178;
            [[maybe_unused]] const AsiticReal q141 =
                multiply(q140, AsiticReal(0x1.0000000000000p-1L));
            [[maybe_unused]] const AsiticReal q142 = q135;
            [[maybe_unused]] const AsiticReal q143 = add(q141, q142);
            [[maybe_unused]] const AsiticReal q144 = rounded_170;
            s.inner_start[1] = binary64(q144);
            [[maybe_unused]] const AsiticReal q145 = rounded_168;
            s.inner_start[0] = binary64(q143);
            [[maybe_unused]] const AsiticReal q146 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q146);
            s.inner_end[0] = binary64(q143);
            s.inner_end[1] = binary64(q145);
            [[maybe_unused]] const AsiticReal q147 = technology.metal_heights[metal];
            s.inner_end[2] = binary64(q147);
            [[maybe_unused]] const AsiticReal q148 = AsiticReal(0x1.0000000000000p-2L);
            [[maybe_unused]] const AsiticReal q149 = rounded_178;
            [[maybe_unused]] const AsiticReal q150 = multiply(q148, q149);
            [[maybe_unused]] const AsiticReal q151 = add(q135, q150);
            s.endpoints[0] = binary64(q151);
            [[maybe_unused]] const AsiticReal q152 = rounded_170;
            s.endpoints[1] = binary64(q152);
            [[maybe_unused]] const AsiticReal q153 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q153);
            s.endpoints[3] = binary64(q151);
            s.endpoints[4] = binary64(q152);
            [[maybe_unused]] const AsiticReal q154 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q154);
            // Native conductor emission: 0x805854a.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q155 = span_x;
            [[maybe_unused]] const AsiticReal q156 = subtract(q155, rounded_210);
            [[maybe_unused]] const AsiticReal q157 = rounded_210;
            [[maybe_unused]] const AsiticReal q158 = add(q157, width);
            [[maybe_unused]] const AsiticReal q159 = width;
            [[maybe_unused]] const AsiticReal q160 =
                multiply(q159, AsiticReal(0x1.0000000000000p-1L));
            [[maybe_unused]] const AsiticReal q161 = rounded_210;
            [[maybe_unused]] const AsiticReal q162 = add(q161, q160);
            [[maybe_unused]] const AsiticReal q163 = q156;
            [[maybe_unused]] const AsiticReal q164 = subtract(q163, width);
            [[maybe_unused]] const AsiticReal q165 = q156;
            [[maybe_unused]] const AsiticReal q166 = subtract(q165, q160);
            [[maybe_unused]] const AsiticReal q167 = rounded_168;
            s.outer_start[1] = binary64(q167);
            [[maybe_unused]] const AsiticReal q168 = rounded_210;
            s.outer_start[0] = binary64(q156);
            [[maybe_unused]] const AsiticReal q169 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q169);
            s.outer_end[0] = binary64(q156);
            s.outer_end[1] = binary64(q168);
            [[maybe_unused]] const AsiticReal q170 = technology.metal_heights[metal];
            s.outer_end[2] = binary64(q170);
            [[maybe_unused]] const AsiticReal q171 = rounded_168;
            s.inner_start[1] = binary64(q171);
            s.inner_start[0] = binary64(q164);
            [[maybe_unused]] const AsiticReal q172 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q172);
            s.inner_end[0] = binary64(q164);
            s.inner_end[1] = binary64(q158);
            [[maybe_unused]] const AsiticReal q173 = technology.metal_heights[metal];
            s.inner_end[2] = binary64(q173);
            s.endpoints[0] = binary64(q166);
            s.endpoints[1] = binary64(q171);
            [[maybe_unused]] const AsiticReal q174 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q174);
            s.endpoints[3] = binary64(q166);
            s.endpoints[4] = binary64(q162);
            [[maybe_unused]] const AsiticReal q175 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q175);
            extended_1c8 = q156;
            extended_1d4 = q162;
            extended_1e0 = q158;
            extended_1ec = q166;
            extended_1f8 = q164;
            // Native conductor emission: 0x805864b.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q176 = extended_1c8;
            s.outer_start[0] = binary64(q176);
            [[maybe_unused]] const AsiticReal q177 = rounded_210;
            s.outer_start[1] = binary64(q177);
            [[maybe_unused]] const AsiticReal q178 = extended_1f8;
            [[maybe_unused]] const AsiticReal q179 = extended_1e0;
            [[maybe_unused]] const AsiticReal q180 = extended_1ec;
            [[maybe_unused]] const AsiticReal q181 = extended_1d4;
            [[maybe_unused]] const AsiticReal q182 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q182);
            s.outer_end[0] = binary64(q177);
            s.outer_end[1] = binary64(q177);
            [[maybe_unused]] const AsiticReal q183 = technology.metal_heights[metal];
            s.outer_end[2] = binary64(q183);
            s.inner_start[0] = binary64(q178);
            s.inner_start[1] = binary64(q179);
            [[maybe_unused]] const AsiticReal q184 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q184);
            s.inner_end[0] = binary64(q179);
            s.inner_end[1] = binary64(q179);
            [[maybe_unused]] const AsiticReal q185 = technology.metal_heights[metal];
            s.inner_end[2] = binary64(q185);
            s.endpoints[0] = binary64(q180);
            s.endpoints[1] = binary64(q181);
            [[maybe_unused]] const AsiticReal q186 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q186);
            s.endpoints[3] = binary64(q181);
            s.endpoints[4] = binary64(q181);
            [[maybe_unused]] const AsiticReal q187 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q187);
            // Native conductor emission: 0x80586f8.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q188 = span_y;
            [[maybe_unused]] const AsiticReal q189 = subtract(q188, rounded_120);
            [[maybe_unused]] const AsiticReal q190 = rounded_210;
            s.outer_start[0] = binary64(q190);
            s.outer_start[1] = binary64(q190);
            [[maybe_unused]] const AsiticReal q191 = extended_1e0;
            [[maybe_unused]] const AsiticReal q192 = extended_1d4;
            [[maybe_unused]] const AsiticReal q193 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q193);
            s.outer_end[0] = binary64(q190);
            [[maybe_unused]] const AsiticReal q194 =
                multiply(q189, AsiticReal(0x1.0000000000000p-1L));
            s.outer_end[1] = binary64(q194);
            [[maybe_unused]] const AsiticReal q195 = technology.metal_heights[metal];
            s.outer_end[2] = binary64(q195);
            s.inner_start[0] = binary64(q191);
            s.inner_start[1] = binary64(q191);
            [[maybe_unused]] const AsiticReal q196 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q196);
            s.inner_end[0] = binary64(q191);
            s.inner_end[1] = binary64(q194);
            [[maybe_unused]] const AsiticReal q197 = technology.metal_heights[metal];
            s.inner_end[2] = binary64(q197);
            s.endpoints[0] = binary64(q192);
            s.endpoints[1] = binary64(q192);
            [[maybe_unused]] const AsiticReal q198 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q198);
            s.endpoints[3] = binary64(q192);
            s.endpoints[4] = binary64(q194);
            [[maybe_unused]] const AsiticReal q199 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q199);
            extended_1bc = q194;
            // Native conductor emission: 0x80587b1.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q200 = number(*head, 0x98);
            [[maybe_unused]] const AsiticReal q201 =
                subtract(q200, AsiticReal(0x1.0000000000000p+0L));
            [[maybe_unused]] const AsiticReal q202 = extended_1bc;
            [[maybe_unused]] const AsiticReal q203 = turn;
            if (!(q203 == q201)) {
                emit_transformer_terminal(*head, *head, rounded_210, binary64(q202), 2., -1., metal,
                                          technology, runtime.geometry,
                                          history.terminals ? history.terminals[terminal_index]
                                                            : TransformerTerminalHistory{});
                ++terminal_index;
            }
            // Arithmetic region 0x805881b..0x8058843.
            [[maybe_unused]] const AsiticReal q204 = turn;
            [[maybe_unused]] const AsiticReal q205 = add(q204, AsiticReal(0x1.0000000000000p+0L));
            turn = binary64(q205);
            primary_inner_more = (q205 < number(*head, 0x98));
        } while (primary_inner_more);
    }
    prepend_geometry_shape(head, runtime.geometry);
    copy_geometry_shape_fields(*head, secondary);
    head->filaments.first = nullptr;
    s.width_count = history.winding[1].width_count;
    s.thickness_count = history.winding[1].thickness_count;
    // Arithmetic region 0x8058854..0x8058997.
    [[maybe_unused]] const AsiticReal q206 = AsiticReal(0x1.6a09e667f6ee7p+0L);
    rounded_120 = 0x1.999999999999ap-1;
    [[maybe_unused]] const AsiticReal q207 = add(q206, rounded_120);
    [[maybe_unused]] const AsiticReal q208 = number(*head, 0x70);
    span_x = binary64(q208);
    [[maybe_unused]] const AsiticReal q209 = number(*head, 0x78);
    span_y = binary64(q209);
    [[maybe_unused]] const AsiticReal q210 = number(*head, 0x88);
    width = binary64(q210);
    [[maybe_unused]] const AsiticReal q211 = number(*head, 0x90);
    spacing = binary64(q211);
    [[maybe_unused]] const AsiticReal q212 = multiply(q207, width);
    [[maybe_unused]] const AsiticReal q213 = add(q212, spacing);
    [[maybe_unused]] const AsiticReal q214 = add(q213, AsiticReal(0x1.0000000000000p+1L));
    rounded_180 = 0x1.999999999999ap-1;
    rounded_120 = binary64(q214);
    [[maybe_unused]] const AsiticReal q215 = rounded_180;
    [[maybe_unused]] const AsiticReal q216 = multiply(q215, width);
    rounded_180 = binary64(q216);
    rounded_128 = binary64(q216);
    [[maybe_unused]] const AsiticReal q217 = add(q216, AsiticReal(0x1.0000000000000p+1L));
    rounded_128 = binary64(q217);
    metal = integer(secondary, 0x68);
    set_metals(s, metal);
    [[maybe_unused]] const AsiticReal q218 = number(secondary, 0x88);
    s.width = binary64(q218);
    [[maybe_unused]] const AsiticReal q219 = technology.metals[metal].thickness;
    s.thickness = binary64(q219);
    [[maybe_unused]] const AsiticReal q220 = width;
    field(s, 0x30) = binary64(q220);
    field(s, 0xb8) = binary64(q220);
    field(s, 0x74) = binary64(q220);
    field(s, 0x38) = binary64(q219);
    field(s, 0xc0) = binary64(q219);
    field(s, 0x7c) = binary64(q219);
    turn = 0.;
    [[maybe_unused]] const AsiticReal q221 = turn;
    if (q221 < number(*head, 0x98)) {
        // Arithmetic region 0x8058997..0x80589d3.
        [[maybe_unused]] const AsiticReal q222 = span_y;
        rounded_188 = binary64(q222);
        [[maybe_unused]] const AsiticReal q223 = add(q222, rounded_120);
        [[maybe_unused]] const AsiticReal q224 = multiply(q223, AsiticReal(0x1.0000000000000p-1L));
        rounded_188 = binary64(q224);
        [[maybe_unused]] const AsiticReal q225 = width;
        rounded_198 = binary64(q225);
        [[maybe_unused]] const AsiticReal q226 = multiply(q225, AsiticReal(0x1.0000000000000p-1L));
        rounded_198 = binary64(q226);
        bool secondary_outer_more;
        do {
            // Arithmetic region 0x80589d3..0x8058da5.
            [[maybe_unused]] const AsiticReal q227 = width;
            [[maybe_unused]] const AsiticReal q228 = add(q227, spacing);
            [[maybe_unused]] const AsiticReal q229 = turn;
            [[maybe_unused]] const AsiticReal q230 = span_y;
            [[maybe_unused]] const AsiticReal q231 = multiply(q228, q229);
            [[maybe_unused]] const AsiticReal q232 = subtract(q230, q231);
            [[maybe_unused]] const AsiticReal q233 = q231;
            [[maybe_unused]] const AsiticReal q234 = add(q233, width);
            [[maybe_unused]] const AsiticReal q235 = q231;
            [[maybe_unused]] const AsiticReal q236 = add(q235, rounded_198);
            [[maybe_unused]] const AsiticReal q237 = rounded_188;
            s.outer_start[1] = binary64(q237);
            s.outer_start[0] = binary64(q231);
            [[maybe_unused]] const AsiticReal q238 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q238);
            s.outer_end[0] = binary64(q231);
            s.outer_end[1] = binary64(q232);
            [[maybe_unused]] const AsiticReal q239 = technology.metal_heights[metal];
            s.inner_start[1] = binary64(q237);
            [[maybe_unused]] const AsiticReal q240 = q232;
            [[maybe_unused]] const AsiticReal q241 = subtract(q240, width);
            s.outer_end[2] = binary64(q239);
            s.inner_start[0] = binary64(q234);
            [[maybe_unused]] const AsiticReal q242 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q242);
            s.inner_end[0] = binary64(q234);
            rounded_190 = binary64(q232);
            rounded_190 = binary64(q241);
            s.inner_end[1] = binary64(q241);
            [[maybe_unused]] const AsiticReal q243 = technology.metal_heights[metal];
            s.inner_end[2] = binary64(q243);
            s.endpoints[0] = binary64(q236);
            [[maybe_unused]] const AsiticReal q244 = rounded_188;
            s.endpoints[1] = binary64(q244);
            [[maybe_unused]] const AsiticReal q245 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q245);
            s.endpoints[3] = binary64(q236);
            [[maybe_unused]] const AsiticReal q246 = q232;
            [[maybe_unused]] const AsiticReal q247 = subtract(q246, rounded_198);
            rounded_210 = binary64(q232);
            rounded_210 = binary64(q247);
            s.endpoints[4] = binary64(q247);
            [[maybe_unused]] const AsiticReal q248 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q248);
            extended_1bc = q236;
            extended_1c8 = q234;
            extended_1d4 = q232;
            extended_1f8 = q231;
            // Native conductor emission: 0x8058ae1.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q249 = extended_1f8;
            [[maybe_unused]] const AsiticReal q250 = span_x;
            [[maybe_unused]] const AsiticReal q251 = subtract(q250, q249);
            [[maybe_unused]] const AsiticReal q252 = extended_1d4;
            s.outer_start[0] = binary64(q249);
            s.outer_start[1] = binary64(q252);
            [[maybe_unused]] const AsiticReal q253 = extended_1c8;
            [[maybe_unused]] const AsiticReal q254 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q254);
            s.outer_end[1] = binary64(q252);
            s.outer_end[0] = binary64(q251);
            [[maybe_unused]] const AsiticReal q255 = technology.metal_heights[metal];
            s.inner_start[0] = binary64(q253);
            [[maybe_unused]] const AsiticReal q256 = q251;
            [[maybe_unused]] const AsiticReal q257 = subtract(q256, width);
            [[maybe_unused]] const AsiticReal q258 = extended_1bc;
            [[maybe_unused]] const AsiticReal q259 = rounded_190;
            s.outer_end[2] = binary64(q255);
            s.inner_start[1] = binary64(q259);
            [[maybe_unused]] const AsiticReal q260 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q260);
            s.inner_end[1] = binary64(q259);
            s.inner_end[0] = binary64(q257);
            [[maybe_unused]] const AsiticReal q261 = technology.metal_heights[metal];
            s.endpoints[0] = binary64(q258);
            [[maybe_unused]] const AsiticReal q262 = q251;
            [[maybe_unused]] const AsiticReal q263 = subtract(q262, rounded_198);
            [[maybe_unused]] const AsiticReal q264 = rounded_210;
            s.inner_end[2] = binary64(q261);
            s.endpoints[1] = binary64(q264);
            [[maybe_unused]] const AsiticReal q265 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q265);
            s.endpoints[4] = binary64(q264);
            s.endpoints[3] = binary64(q263);
            [[maybe_unused]] const AsiticReal q266 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q266);
            extended_1bc = q263;
            extended_1c8 = q257;
            extended_1ec = q251;
            // Native conductor emission: 0x8058bcc.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q267 = extended_1ec;
            [[maybe_unused]] const AsiticReal q268 = span_y;
            [[maybe_unused]] const AsiticReal q269 = add(q268, rounded_128);
            [[maybe_unused]] const AsiticReal q270 = extended_1d4;
            [[maybe_unused]] const AsiticReal q271 = extended_1c8;
            [[maybe_unused]] const AsiticReal q272 = extended_1bc;
            s.outer_end[0] = binary64(q267);
            [[maybe_unused]] const AsiticReal q273 = rounded_190;
            [[maybe_unused]] const AsiticReal q274 =
                multiply(q269, AsiticReal(0x1.0000000000000p-1L));
            s.outer_end[1] = binary64(q274);
            [[maybe_unused]] const AsiticReal q275 = technology.metal_heights[metal];
            s.outer_end[2] = binary64(q275);
            s.outer_start[0] = binary64(q267);
            s.outer_start[1] = binary64(q270);
            [[maybe_unused]] const AsiticReal q276 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q276);
            s.inner_end[0] = binary64(q271);
            s.inner_end[1] = binary64(q274);
            [[maybe_unused]] const AsiticReal q277 = technology.metal_heights[metal];
            s.inner_end[2] = binary64(q277);
            s.inner_start[0] = binary64(q271);
            s.inner_start[1] = binary64(q273);
            [[maybe_unused]] const AsiticReal q278 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q278);
            s.endpoints[3] = binary64(q272);
            s.endpoints[4] = binary64(q274);
            [[maybe_unused]] const AsiticReal q279 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q279);
            s.endpoints[0] = binary64(q272);
            [[maybe_unused]] const AsiticReal q280 = rounded_210;
            s.endpoints[1] = binary64(q280);
            [[maybe_unused]] const AsiticReal q281 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q281);
            extended_1e0 = q274;
            // Native conductor emission: 0x8058ca1.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q282 = extended_1e0;
            [[maybe_unused]] const AsiticReal q283 = q282;
            [[maybe_unused]] const AsiticReal q284 = subtract(q283, rounded_180);
            [[maybe_unused]] const AsiticReal q285 = width;
            [[maybe_unused]] const AsiticReal q286 =
                subtract(q285, AsiticReal(0x1.0000000000000p+1L));
            [[maybe_unused]] const AsiticReal q287 = extended_1ec;
            s.outer_start[0] = binary64(q287);
            s.outer_start[1] = binary64(q282);
            [[maybe_unused]] const AsiticReal q288 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q288);
            s.outer_end[0] = binary64(q287);
            [[maybe_unused]] const AsiticReal q289 = span_x;
            s.outer_end[1] = binary64(q284);
            [[maybe_unused]] const AsiticReal q290 = technology.metal_heights[metal];
            s.outer_end[2] = binary64(q290);
            [[maybe_unused]] const AsiticReal q291 = q286;
            [[maybe_unused]] const AsiticReal q292 =
                multiply(q291, AsiticReal(0x1.0000000000000p-1L));
            [[maybe_unused]] const AsiticReal q293 = subtract(q289, q292);
            [[maybe_unused]] const AsiticReal q294 = extended_1f8;
            [[maybe_unused]] const AsiticReal q295 = subtract(q293, q294);
            s.inner_start[1] = binary64(q282);
            s.inner_start[0] = binary64(q295);
            [[maybe_unused]] const AsiticReal q296 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q296);
            s.inner_end[0] = binary64(q295);
            s.inner_end[1] = binary64(q284);
            [[maybe_unused]] const AsiticReal q297 = technology.metal_heights[metal];
            s.inner_end[2] = binary64(q297);
            [[maybe_unused]] const AsiticReal q298 = AsiticReal(0x1.0000000000000p-2L);
            [[maybe_unused]] const AsiticReal q299 = multiply(q286, q298);
            [[maybe_unused]] const AsiticReal q300 = subtract(q287, q299);
            s.endpoints[1] = binary64(q282);
            s.endpoints[0] = binary64(q300);
            [[maybe_unused]] const AsiticReal q301 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q301);
            s.endpoints[3] = binary64(q300);
            s.endpoints[4] = binary64(q282);
            [[maybe_unused]] const AsiticReal q302 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q302);
            // Native conductor emission: 0x8058d76.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q303 = AsiticReal(1.L);
            [[maybe_unused]] const AsiticReal q304 = add(q303, turn);
            turn = binary64(q304);
            secondary_outer_more = (q304 < number(*head, 0x98));
        } while (secondary_outer_more);
    }
    // Arithmetic region 0x8058da5..0x8058ded.
    metal = integer(primary, 0x68);
    set_metals(s, metal);
    turn = 0.;
    [[maybe_unused]] const AsiticReal q305 = turn;
    if (q305 < number(*head, 0x98)) {
        // Arithmetic region 0x8058ded..0x8058e40.
        [[maybe_unused]] const AsiticReal q306 = span_y;
        rounded_1a0 = binary64(q306);
        [[maybe_unused]] const AsiticReal q307 = subtract(q306, rounded_128);
        [[maybe_unused]] const AsiticReal q308 = multiply(q307, AsiticReal(0x1.0000000000000p-1L));
        rounded_1a0 = binary64(q308);
        rounded_1a8 = binary64(q308);
        [[maybe_unused]] const AsiticReal q309 = add(q308, rounded_180);
        rounded_1a8 = binary64(q309);
        [[maybe_unused]] const AsiticReal q310 = width;
        rounded_1b0 = binary64(q310);
        [[maybe_unused]] const AsiticReal q311 = subtract(q310, AsiticReal(0x1.0000000000000p+1L));
        rounded_1b0 = binary64(q311);
        bool secondary_inner_more;
        do {
            // Arithmetic region 0x8058e40..0x80591a9.
            [[maybe_unused]] const AsiticReal q312 = width;
            [[maybe_unused]] const AsiticReal q313 = add(q312, spacing);
            [[maybe_unused]] const AsiticReal q314 = turn;
            [[maybe_unused]] const AsiticReal q315 = span_x;
            [[maybe_unused]] const AsiticReal q316 = multiply(q313, q314);
            [[maybe_unused]] const AsiticReal q317 = subtract(q315, q316);
            [[maybe_unused]] const AsiticReal q318 = rounded_1a8;
            s.outer_start[1] = binary64(q318);
            [[maybe_unused]] const AsiticReal q319 = rounded_1a0;
            s.outer_start[0] = binary64(q317);
            [[maybe_unused]] const AsiticReal q320 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q320);
            s.outer_end[0] = binary64(q317);
            s.outer_end[1] = binary64(q319);
            [[maybe_unused]] const AsiticReal q321 = technology.metal_heights[metal];
            s.outer_end[2] = binary64(q321);
            [[maybe_unused]] const AsiticReal q322 = rounded_1b0;
            [[maybe_unused]] const AsiticReal q323 =
                multiply(q322, AsiticReal(0x1.0000000000000p-1L));
            [[maybe_unused]] const AsiticReal q324 = q317;
            [[maybe_unused]] const AsiticReal q325 = subtract(q324, q323);
            [[maybe_unused]] const AsiticReal q326 = rounded_1a8;
            s.inner_start[1] = binary64(q326);
            [[maybe_unused]] const AsiticReal q327 = rounded_1a0;
            s.inner_start[0] = binary64(q325);
            [[maybe_unused]] const AsiticReal q328 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q328);
            s.inner_end[0] = binary64(q325);
            s.inner_end[1] = binary64(q327);
            [[maybe_unused]] const AsiticReal q329 = technology.metal_heights[metal];
            s.inner_end[2] = binary64(q329);
            [[maybe_unused]] const AsiticReal q330 = AsiticReal(0x1.0000000000000p-2L);
            [[maybe_unused]] const AsiticReal q331 = rounded_1b0;
            [[maybe_unused]] const AsiticReal q332 = multiply(q330, q331);
            [[maybe_unused]] const AsiticReal q333 = q317;
            [[maybe_unused]] const AsiticReal q334 = subtract(q333, q332);
            [[maybe_unused]] const AsiticReal q335 = rounded_1a8;
            s.endpoints[1] = binary64(q335);
            s.endpoints[0] = binary64(q334);
            [[maybe_unused]] const AsiticReal q336 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q336);
            s.endpoints[3] = binary64(q334);
            s.endpoints[4] = binary64(q335);
            [[maybe_unused]] const AsiticReal q337 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q337);
            extended_1d4 = q317;
            extended_1f8 = q316;
            // Native conductor emission: 0x8058f2e.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q338 = extended_1d4;
            [[maybe_unused]] const AsiticReal q339 = q338;
            [[maybe_unused]] const AsiticReal q340 = subtract(q339, width);
            s.outer_start[0] = binary64(q338);
            [[maybe_unused]] const AsiticReal q341 = rounded_1a0;
            s.outer_start[1] = binary64(q341);
            [[maybe_unused]] const AsiticReal q342 = extended_1f8;
            [[maybe_unused]] const AsiticReal q343 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q343);
            s.outer_end[0] = binary64(q338);
            s.outer_end[1] = binary64(q342);
            [[maybe_unused]] const AsiticReal q344 = technology.metal_heights[metal];
            s.inner_start[1] = binary64(q341);
            [[maybe_unused]] const AsiticReal q345 = q342;
            [[maybe_unused]] const AsiticReal q346 = add(q345, width);
            [[maybe_unused]] const AsiticReal q347 = width;
            [[maybe_unused]] const AsiticReal q348 =
                multiply(q347, AsiticReal(0x1.0000000000000p-1L));
            [[maybe_unused]] const AsiticReal q349 = subtract(q338, q348);
            [[maybe_unused]] const AsiticReal q350 = q342;
            [[maybe_unused]] const AsiticReal q351 = add(q348, q350);
            s.outer_end[2] = binary64(q344);
            rounded_210 = binary64(q342);
            s.inner_start[0] = binary64(q340);
            [[maybe_unused]] const AsiticReal q352 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q352);
            s.inner_end[0] = binary64(q340);
            rounded_210 = binary64(q346);
            s.inner_end[1] = binary64(q346);
            [[maybe_unused]] const AsiticReal q353 = technology.metal_heights[metal];
            s.inner_end[2] = binary64(q353);
            s.endpoints[0] = binary64(q349);
            [[maybe_unused]] const AsiticReal q354 = rounded_1a0;
            s.endpoints[1] = binary64(q354);
            [[maybe_unused]] const AsiticReal q355 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q355);
            s.endpoints[3] = binary64(q349);
            s.endpoints[4] = binary64(q351);
            [[maybe_unused]] const AsiticReal q356 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q356);
            extended_1c8 = q351;
            extended_1e0 = q349;
            extended_1ec = q340;
            // Native conductor emission: 0x805901f.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q357 = extended_1d4;
            [[maybe_unused]] const AsiticReal q358 = extended_1f8;
            s.outer_start[0] = binary64(q357);
            s.outer_start[1] = binary64(q358);
            [[maybe_unused]] const AsiticReal q359 = extended_1ec;
            [[maybe_unused]] const AsiticReal q360 = extended_1e0;
            [[maybe_unused]] const AsiticReal q361 = extended_1c8;
            [[maybe_unused]] const AsiticReal q362 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q362);
            s.outer_end[0] = binary64(q358);
            s.outer_end[1] = binary64(q358);
            [[maybe_unused]] const AsiticReal q363 = technology.metal_heights[metal];
            s.outer_end[2] = binary64(q363);
            s.inner_start[0] = binary64(q359);
            [[maybe_unused]] const AsiticReal q364 = rounded_210;
            s.inner_start[1] = binary64(q364);
            [[maybe_unused]] const AsiticReal q365 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q365);
            s.inner_end[0] = binary64(q364);
            s.inner_end[1] = binary64(q364);
            [[maybe_unused]] const AsiticReal q366 = technology.metal_heights[metal];
            s.inner_end[2] = binary64(q366);
            s.endpoints[0] = binary64(q360);
            s.endpoints[1] = binary64(q361);
            [[maybe_unused]] const AsiticReal q367 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q367);
            s.endpoints[3] = binary64(q361);
            s.endpoints[4] = binary64(q361);
            [[maybe_unused]] const AsiticReal q368 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q368);
            // Native conductor emission: 0x80590ce.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q369 = span_y;
            [[maybe_unused]] const AsiticReal q370 = subtract(q369, rounded_120);
            [[maybe_unused]] const AsiticReal q371 = extended_1f8;
            s.outer_start[0] = binary64(q371);
            s.outer_start[1] = binary64(q371);
            [[maybe_unused]] const AsiticReal q372 = extended_1c8;
            [[maybe_unused]] const AsiticReal q373 = technology.metal_heights[metal];
            s.outer_start[2] = binary64(q373);
            s.outer_end[0] = binary64(q371);
            [[maybe_unused]] const AsiticReal q374 = rounded_210;
            [[maybe_unused]] const AsiticReal q375 =
                multiply(q370, AsiticReal(0x1.0000000000000p-1L));
            s.outer_end[1] = binary64(q375);
            [[maybe_unused]] const AsiticReal q376 = technology.metal_heights[metal];
            s.outer_end[2] = binary64(q376);
            s.inner_start[0] = binary64(q374);
            s.inner_start[1] = binary64(q374);
            [[maybe_unused]] const AsiticReal q377 = technology.metal_heights[metal];
            s.inner_start[2] = binary64(q377);
            s.inner_end[0] = binary64(q374);
            s.inner_end[1] = binary64(q375);
            [[maybe_unused]] const AsiticReal q378 = technology.metal_heights[metal];
            s.inner_end[2] = binary64(q378);
            s.endpoints[0] = binary64(q372);
            s.endpoints[1] = binary64(q372);
            [[maybe_unused]] const AsiticReal q379 = technology.metal_heights[metal];
            s.endpoints[2] = binary64(q379);
            s.endpoints[3] = binary64(q372);
            s.endpoints[4] = binary64(q375);
            [[maybe_unused]] const AsiticReal q380 = technology.metal_heights[metal];
            s.endpoints[5] = binary64(q380);
            extended_1bc = q375;
            // Native conductor emission: 0x8059187.
            prepend_geometry_segment(head->filaments.first, s, runtime.geometry);
            [[maybe_unused]] const AsiticReal q381 = extended_1bc;
            [[maybe_unused]] const AsiticReal q382 = AsiticReal(0.L);
            [[maybe_unused]] const AsiticReal q383 = turn;
            if (!(q383 == q382)) {
                emit_transformer_terminal(*head, *head, rounded_210, binary64(q381), 2., 1., metal,
                                          technology, runtime.geometry,
                                          history.terminals ? history.terminals[terminal_index]
                                                            : TransformerTerminalHistory{});
                ++terminal_index;
            }
            // Arithmetic region 0x80591de..0x8059206.
            [[maybe_unused]] const AsiticReal q384 = AsiticReal(1.L);
            [[maybe_unused]] const AsiticReal q385 = add(q384, turn);
            turn = binary64(q385);
            secondary_inner_more = (q385 < number(*head, 0x98));
        } while (secondary_inner_more);
    }
}
} // namespace asitic
