#include "extended_real.hpp"
#include "asitic/contacts.hpp"
#include "asitic/lapack.hpp"

namespace asitic {
namespace {
using x87::binary64;

/// Copy the text including its terminating null byte.
void text_copy(char* out, const char* in) {
    do {
        *out = *in;
        ++out;
    } while (*in++);
}

/// Compare two null-terminated strings byte for byte.
bool text_equal(const char* a, const char* b) {
    while (*a && *a == *b) {
        ++a;
        ++b;
    }
    return *a == *b;
}

/// Load an origin coordinate from the packed shape header.
double shape_coordinate(const ShapeFilamentList& shape, unsigned offset) {
    double value;
    __builtin_memcpy(&value, shape.prefix + offset, 8);
    return value;
}

/// Read the width of the front conductor edge.
double front_width(const ConductorSegment& s) {
    double value;
    __builtin_memcpy(&value, s.prefix_rest, 8);
    return value;
}

/// Read the metal index of the front conductor edge.
int front_metal(const ConductorSegment& s) {
    int value;
    __builtin_memcpy(&value, s.prefix_rest + 16, 4);
    return value;
}
} // namespace

/// Allocate an empty group at the head of the contact list.
void prepend_potential_group(PotentialContactGroup*& groups, SolverMemory memory) {
    auto* g = static_cast<PotentialContactGroup*>(memory.arrays.get(sizeof(PotentialContactGroup)));
    // This store precedes the original null check.
    g->first = nullptr;
    if (!g)
        lapack::application_fatal_error("501:  Cannot allocate memory");
    g->next = groups;
    groups = g;
}

/// Insert a copy of a potential contact at the front of the list.
void prepend_potential_contact(PotentialContact*& head, const PotentialContact& value,
                               SolverMemory memory) {
    auto* c = static_cast<PotentialContact*>(memory.arrays.get(sizeof(PotentialContact)));
    if (!c)
        lapack::application_fatal_error("505:  Cannot allocate memory");
    const auto* in = reinterpret_cast<const unsigned*>(&value);
    auto* out = reinterpret_cast<unsigned*>(c);
    for (unsigned i = 0; i < 15; ++i)
        out[i] = in[i];
    c->next_address = reinterpret_cast<unsigned>(head);
    head = c;
}

/// Free all contact groups and the contacts they own.
void release_potential_contacts(PotentialContactGroup*& groups, SolverMemory memory) {
    for (auto* g = groups; g;) {
        auto* next = g->next;
        if (g == groups)
            groups = next;
        else {
            auto* previous = groups;
            while (previous->next != g)
                previous = previous->next;
            previous->next = next;
        }
        for (auto* c = g->first; c;) {
            auto* after = reinterpret_cast<PotentialContact*>(c->next_address);
            memory.put(c);
            c = after;
        }
        memory.put(g);
        g = next;
    }
}

/// Reverse the linked group order in place.
void reverse_potential_groups(PotentialContactGroup*& groups) {
    auto* current = groups->next;
    groups->next = nullptr;
    while (current) {
        auto* next = current->next;
        current->next = groups;
        groups = current;
        current = next;
    }
}

/// Initialize or reuse a contact group for the current conductor segment.
bool prepare_potential_contact_group(const ConductorSegment& s, const ShapeFilamentList& shape,
                                     PotentialContactGroup*& current, bool reuse,
                                     PotentialContactGroup*& groups,
                                     const PotentialContactOptions& o, SolverMemory memory,
                                     WarningSink warnings) {
    double length_step = o.length_step, width_step = o.width_step;
    if (s.width_count == -1 && s.thickness_count == -1 && s.metal <= o.metal_count) {
        const AsiticReal x = (static_cast<AsiticReal>(o.width) * AsiticReal(10.L)) / o.nx,
                         y = (static_cast<AsiticReal>(o.height) * AsiticReal(10.L)) / o.ny;
        length_step = binary64(y < x ? x : y);
        width_step = binary64(y < x ? x : y);
    }
    const double ox = shape_coordinate(shape, 0x54), oy = shape_coordinate(shape, 0x5c);
    const double x0 = binary64(static_cast<AsiticReal>(s.endpoints[0]) + ox),
                 x1 = binary64(static_cast<AsiticReal>(ox) + s.endpoints[3]);
    const AsiticReal y0 = static_cast<AsiticReal>(s.endpoints[1]) + oy;
    const double y0_saved = binary64(y0),
                 y1 = binary64(static_cast<AsiticReal>(oy) + s.endpoints[4]);
    if (x0 < 0 || o.width < x0 || x1 < 0 || o.width < x1 || y0 < 0 || o.height < y0 || y1 < 0 ||
        o.height < y1) {
        warnings.emit("Error:  Coordinate out of range.");
        return false;
    }
    if (!reuse) {
        prepend_potential_group(groups, memory);
        current = groups;
    }
    text_copy(current->name, reinterpret_cast<const char*>(shape.prefix));
    const AsiticReal dx = static_cast<AsiticReal>(s.endpoints[3]) - s.endpoints[0],
                     dy = static_cast<AsiticReal>(s.endpoints[4]) - s.endpoints[1],
                     dz = static_cast<AsiticReal>(s.endpoints[5]) - s.endpoints[2];
    const AsiticReal length = x87::sqrt((dx * dx + dy * dy) + dz * dz);
    int along = x87::truncate_int(length / length_step + AsiticReal(0.5L));
    int across =
        x87::truncate_int(static_cast<AsiticReal>(s.width) / width_step + AsiticReal(0.5L));
    if (across < 1)
        across = 1;
    if (along < 1)
        along = 1;
    const AsiticReal pitch = (o.height < o.width ? static_cast<AsiticReal>(o.width) : o.height) /
                             (o.ny > o.nx ? o.nx : o.ny);
    while (static_cast<AsiticReal>(s.width) / across < pitch && across > 0)
        --across;
    while (length / along < pitch && along > 0)
        --along;
    if (across == 0)
        across = 1;
    if (along == 0)
        along = 1;
    current->width_cells = across;
    current->length_cells = along;
    current->start_x = x0;
    current->end_x = x1;
    current->start_y = y0_saved;
    current->end_y = y1;
    current->metal = s.metal;
    return true;
}

/// Subdivide a conductor segment into potential contacts using the requested mesh.
void build_potential_contacts(PotentialContactGroup& g, const ConductorSegment& segment,
                              const PotentialContactOptions& o, SolverMemory memory,
                              PotentialContactHistory history) {
    const AsiticReal dx = static_cast<AsiticReal>(g.end_x) - g.start_x,
                     dy = static_cast<AsiticReal>(g.end_y) - g.start_y;
    const AsiticReal length = x87::sqrt(dx * dx + dy * dy),
                     half = static_cast<AsiticReal>(front_width(segment)) * AsiticReal(0.5L);
    const AsiticReal offset_x = (half * dy) / length;
    const double offset_y = binary64((half * dx) / length);
    const double step_x =
        binary64(static_cast<AsiticReal>(binary64(offset_x + offset_x)) / g.width_cells);
    const double step_y = binary64((static_cast<AsiticReal>(offset_y) + offset_y) / g.width_cells);
    const double cell_width =
        binary64(static_cast<AsiticReal>(front_width(segment)) / g.width_cells);
    const double cell_length = binary64(length / g.length_cells);
    const double along_x = binary64(dx / g.length_cells), along_y = binary64(dy / g.length_cells);
    const double angle = binary64(x87::atan2(dy, dx));
    for (int i = 0; i < g.width_cells; ++i)
        for (int j = 0; j < g.length_cells; ++j) {
            const AsiticReal base_x =
                static_cast<AsiticReal>(
                    binary64(static_cast<AsiticReal>(g.start_x) - binary64(offset_x))) +
                static_cast<AsiticReal>(i) * step_x +
                binary64(static_cast<AsiticReal>(step_x) * AsiticReal(0.5L));
            const AsiticReal base_y = ((static_cast<AsiticReal>(g.start_y) + offset_y) -
                                       binary64(static_cast<AsiticReal>(i) * step_y)) -
                                      binary64(static_cast<AsiticReal>(step_y) * AsiticReal(0.5L));
            const AsiticReal ax = base_x + static_cast<AsiticReal>(j) * along_x,
                             ay = base_y + static_cast<AsiticReal>(j) * along_y;
            const AsiticReal bx = base_x + static_cast<AsiticReal>(j + 1) * along_x;
            const double by = binary64(base_y + static_cast<AsiticReal>(j + 1) * along_y);
            const AsiticReal center_x = x87::abs(ax - bx) * AsiticReal(0.5L) + (ax < bx ? ax : bx);
            const AsiticReal center_y = (ay < by ? ay : by) + x87::abs(ay - by) * AsiticReal(0.5L);
            const bool horizontal =
                x87::abs(angle) < 0x1.921fb54442d18p-1 || 0x1.2d97c7f3321d2p+1 < x87::abs(angle);
            const AsiticReal half_x =
                static_cast<AsiticReal>(horizontal ? cell_length : cell_width) * AsiticReal(0.5L);
            const AsiticReal half_y =
                static_cast<AsiticReal>(horizontal ? cell_width : cell_length) * AsiticReal(0.5L);
            const AsiticReal x0 = horizontal ? -half_x + center_x : center_x - half_x;
            const AsiticReal x1 = half_x + center_x;
            const AsiticReal y0 = horizontal ? center_y - half_y : -half_y + center_y;
            const AsiticReal y1 = center_y + half_y;
            PotentialContact value;
            const double bounds[] = {binary64(x0), binary64(x1), binary64(y0), binary64(y1)};
            __builtin_memcpy(value.prefix, bounds, 32);
            value.x0 = x87::truncate_int((x0 * o.nx) / o.width);
            value.x1 = x87::truncate_int((x1 * o.nx) / o.width);
            value.y0 = x87::truncate_int((y0 * o.ny) / o.height);
            value.y1 = x87::truncate_int((y1 * o.ny) / o.height);
            value.metal = front_metal(segment);
            value.index = history.index;
            value.next_address = 0;
            prepend_potential_contact(g.first, value, memory);
        }
}

/// Prepare contact groups for both shapes in the order required by the potential solver.
bool prepare_potential_contacts(const ShapeFilamentList& first, const ShapeFilamentList& second,
                                PotentialContactGroup*& groups, const PotentialContactOptions& o,
                                SolverMemory memory, PotentialContactHistory history,
                                WarningSink warnings) {
    /// Build the contact groups of each metal segment and its linked branches.
    const auto walk = [&](const ShapeFilamentList& shape) {
        for (auto* s = shape.first; s;
             s = reinterpret_cast<const ConductorSegment*>(s->next_address)) {
            if (s->metal >= o.metal_count)
                continue;
            PotentialContactGroup* current = nullptr;
            if (!prepare_potential_contact_group(*s, shape, current, false, groups, o, memory,
                                                 warnings))
                return false;
            build_potential_contacts(*current, *s, o, memory, history);
            for (auto* extra = reinterpret_cast<const ConductorSegment*>(s->group_next_address);
                 extra;
                 extra = reinterpret_cast<const ConductorSegment*>(extra->group_next_address)) {
                if (!prepare_potential_contact_group(*extra, shape, current, true, groups, o,
                                                     memory, warnings))
                    return false;
                build_potential_contacts(*current, *extra, o, memory, history);
            }
        }
        return true;
    };
    if (!walk(first))
        return false;
    if (!text_equal(reinterpret_cast<const char*>(first.prefix),
                    reinterpret_cast<const char*>(second.prefix)) &&
        !walk(second))
        return false;
    reverse_potential_groups(groups);
    return true;
}
} // namespace asitic
