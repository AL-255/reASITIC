#include "opt_config.hpp"
#include "filament_current.hpp"
#include "engine.hpp"
#include "filament_policy.hpp"
#include "numerical_policy.hpp"
#include "solver_limits.hpp"
#include "json.hpp"
#include "portable_lapack.hpp"
#include "asitic/shape_construction.hpp"
#include "asitic/impedance.hpp"
#include "asitic/solver.hpp"
#include "asitic/numerics.hpp"
#ifdef __EMSCRIPTEN__
#include "x87_port.hpp"
using Real = SoftReal;
#else
#include "x87.hpp"
using Real = long double;
#endif

extern "C" {
void* malloc(__SIZE_TYPE__);
void* calloc(__SIZE_TYPE__, __SIZE_TYPE__);
void free(void*);
int sprintf(char*, const char*, ...);
double sqrt(double);
double log(double);
void abort();
}

using namespace asitic;

namespace {

char* g_filament_current_result = nullptr;

/// Return the magnitude of a real scalar.
inline double fabs_d(double x) {
    return x < 0.0 ? -x : x;
}

/// Canonicalize signed zero before building cache keys.
inline double norm_zero(double x) {
    return x == 0.0 ? 0.0 : x;
}

/// Compute the Euclidean norm with scaling to avoid intermediate overflow.
inline double hypot_safe(double a, double b) {
    a = fabs_d(a);
    b = fabs_d(b);
    if (a > b) {
        const double r = b / a;
        return a * sqrt(1.0 + r * r);
    }
    if (b > 0.0) {
        const double r = a / b;
        return b * sqrt(1.0 + r * r);
    }
    return 0.0;
}

template <typename T> struct ScopedBuf {
    T* ptr = nullptr;
    /// Start with an empty buffer.
    ScopedBuf() = default;

    /// Allocate storage for count elements with optional zero initialization.
    explicit ScopedBuf(__SIZE_TYPE__ count, bool zero = false) {
        if (count > 0) {
            ptr = static_cast<T*>(zero ? calloc(count, sizeof(T)) : malloc(count * sizeof(T)));
        }
    }

    /// Free the owned array.
    ~ScopedBuf() {
        free(ptr);
    }

    /// Prevent two buffers from owning the same allocation.
    ScopedBuf(const ScopedBuf&) = delete;
    /// Disallow copying the allocation through assignment.
    ScopedBuf& operator=(const ScopedBuf&) = delete;

    /// Take ownership of the source array and empty the source.
    ScopedBuf(ScopedBuf&& other) noexcept : ptr(other.ptr) {
        other.ptr = nullptr;
    }

    /// Replace the owned array by transferring it from another buffer.
    ScopedBuf& operator=(ScopedBuf&& other) noexcept {
        if (this != &other) {
            free(ptr);
            ptr = other.ptr;
            other.ptr = nullptr;
        }
        return *this;
    }

    /// Detach the array and transfer responsibility for freeing it to the caller.
    T* release() {
        T* p = ptr;
        ptr = nullptr;
        return p;
    }

    /// Test whether storage was allocated.
    explicit operator bool() const {
        return ptr != nullptr;
    }

    /// Access an element by index without checking bounds.
    T& operator[](int i) const {
        return ptr[i];
    }
};

struct alignas(8) Allocation {
    Allocation* prev;
    Allocation* next;
    unsigned pad[2];
};

struct Workspace {
    Allocation* allocations = nullptr;

    /// Free all allocations still owned by this solve.
    ~Workspace() {
        while (allocations) {
            auto* p = allocations;
            allocations = p->next;
            free(p);
        }
    }

    /// Allocate scratch storage and link it into the workspace.
    static void* get(unsigned bytes, void* user) {
        auto& work = *static_cast<Workspace*>(user);
        auto* node = static_cast<Allocation*>(calloc(1, sizeof(Allocation) + bytes + 16));
        if (!node)
            abort();
        node->prev = nullptr;
        node->next = work.allocations;
        if (work.allocations)
            work.allocations->prev = node;
        work.allocations = node;
        return node + 1;
    }

    /// Unlink and free one workspace allocation.
    static void put(void* pointer, void* user) {
        if (!pointer)
            return;
        auto& work = *static_cast<Workspace*>(user);
        auto* node = static_cast<Allocation*>(pointer) - 1;
        if (node->prev)
            node->prev->next = node->next;
        else
            work.allocations = node->next;
        if (node->next)
            node->next->prev = node->prev;
        free(node);
    }

    /// Bind the solver allocation callbacks to this workspace.
    SolverMemory memory() {
        return {{get, this}, put};
    }
};

/// Follow the next conductor link stored in the legacy segment record.
const ConductorSegment* next_seg(const ConductorSegment* s) {
    return reinterpret_cast<const ConductorSegment*>(s->next_address);
}

/// Abort when the native filament solver requests termination.
void terminate_abort(int, void*) {
    abort();
}

struct FilDir {
    double dx, dy, dz;
    double ux, uy, uz;
    double len;
};

/// Test filament directions for orthogonality within the coupling tolerance.
inline bool is_orthogonal(const FilDir& a, const FilDir& b) {
    constexpr double eps = 0x1.b7cdfd9d7bdbbp-34;
    const double raw = a.dx * b.dx + a.dy * b.dy + a.dz * b.dz;
    if (!(raw > eps) && !(raw < -eps))
        return true;
    const double udot = a.ux * b.ux + a.uy * b.uy + a.uz * b.uz;
    return fabs_d(udot) < 1e-14;
}

/// Find the representative of a filament component and compress the path.
int uf_find(int* parent, int x) {
    while (parent[x] != x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
    }
    return x;
}

/// Merge two connected filament components.
void uf_union(int* parent, int a, int b) {
    a = uf_find(parent, a);
    b = uf_find(parent, b);
    if (a != b)
        parent[b] = a;
}

/// Group coupled filaments into independent blocks and record their offsets.
bool partition_blocks(int F, const FilDir* dirs, int& block_count, ScopedBuf<int>& block_offsets,
                      ScopedBuf<int>& block_filaments) {
    block_filaments = ScopedBuf<int>(static_cast<__SIZE_TYPE__>(F));
    if (!block_filaments)
        return false;

#if REASITIC_OPT_SPARSE_BLOCKS
    constexpr double eps = 0x1.b7cdfd9d7bdbbp-34;
    ScopedBuf<double> bx(static_cast<__SIZE_TYPE__>(F));
    ScopedBuf<double> by(static_cast<__SIZE_TYPE__>(F));
    ScopedBuf<double> bz(static_cast<__SIZE_TYPE__>(F));
    ScopedBuf<unsigned char> b_zero(static_cast<__SIZE_TYPE__>(F));
    ScopedBuf<int> fil_bucket(static_cast<__SIZE_TYPE__>(F));
    if (!bx || !by || !bz || !b_zero || !fil_bucket)
        return false;

    int D = 0;
    for (int f = 0; f < F; ++f) {
        if (dirs[f].len <= eps) {
            bx[D] = by[D] = bz[D] = 0.0;
            b_zero[D] = 1;
            fil_bucket[f] = D++;
            continue;
        }
        int found = -1;
        for (int d = 0; d < D; ++d) {
            if (b_zero[d])
                continue;
            const double dot = fabs_d(dirs[f].ux * bx[d] + dirs[f].uy * by[d] + dirs[f].uz * bz[d]);
            if (1.0 - dot < 1e-14) {
                found = d;
                break;
            }
        }
        if (found >= 0) {
            fil_bucket[f] = found;
        } else {
            bx[D] = dirs[f].ux;
            by[D] = dirs[f].uy;
            bz[D] = dirs[f].uz;
            b_zero[D] = 0;
            fil_bucket[f] = D++;
        }
    }

    ScopedBuf<int> parent(static_cast<__SIZE_TYPE__>(D));
    if (!parent)
        return false;
    for (int d = 0; d < D; ++d)
        parent[d] = d;
    for (int a = 0; a < D; ++a) {
        if (b_zero[a])
            continue;
        for (int b = a + 1; b < D; ++b) {
            if (b_zero[b])
                continue;
            const double dot = fabs_d(bx[a] * bx[b] + by[a] * by[b] + bz[a] * bz[b]);
            if (dot >= 1e-14)
                uf_union(parent.ptr, a, b);
        }
    }

    ScopedBuf<int> root_to_block(static_cast<__SIZE_TYPE__>(D));
    if (!root_to_block)
        return false;
    for (int d = 0; d < D; ++d)
        root_to_block[d] = -1;
    int B = 0;
    for (int f = 0; f < F; ++f) {
        const int r = uf_find(parent.ptr, fil_bucket[f]);
        if (root_to_block[r] < 0)
            root_to_block[r] = B++;
    }

    ScopedBuf<int> counts(static_cast<__SIZE_TYPE__>(B), true);
    if (!counts)
        return false;
    for (int f = 0; f < F; ++f) {
        const int blk = root_to_block[uf_find(parent.ptr, fil_bucket[f])];
        ++counts[blk];
    }

    block_offsets = ScopedBuf<int>(static_cast<__SIZE_TYPE__>(B + 1));
    if (!block_offsets)
        return false;
    block_offsets[0] = 0;
    for (int b = 0; b < B; ++b)
        block_offsets[b + 1] = block_offsets[b] + counts[b];

    ScopedBuf<int> cursor(static_cast<__SIZE_TYPE__>(B));
    if (!cursor)
        return false;
    for (int b = 0; b < B; ++b)
        cursor[b] = block_offsets[b];
    for (int f = 0; f < F; ++f) {
        const int blk = root_to_block[uf_find(parent.ptr, fil_bucket[f])];
        block_filaments[cursor[blk]++] = f;
    }
    block_count = B;
    return true;
#else
    (void)dirs;
    block_count = 1;
    block_offsets = ScopedBuf<int>(2);
    if (!block_offsets)
        return false;
    block_offsets[0] = 0;
    block_offsets[1] = F;
    for (int f = 0; f < F; ++f)
        block_filaments[f] = f;
    return true;
#endif
}

/// Invert a complex symmetric block and optionally reflect its stored triangle.
bool invert_symmetric_inplace(int n, double* mat, bool mirror, SolverMemory memory,
                              WarningSink warnings) {
    if (n <= 0 || !mat)
        return false;
    if (n == 1) {
        const double r = mat[0];
        const double x = mat[1];
        if (!__builtin_isfinite(r) || !__builtin_isfinite(x) || (r == 0.0 && x == 0.0))
            return false;
        double re = 0.0, im = 0.0;
        if (fabs_d(x) >= fabs_d(r)) {
            const double q = r / x;
            const double d = q * q * x + x;
            re = q / d;
            im = -1.0 / d;
        } else {
            const double q = x / r;
            const double d = q * q * r + r;
            re = 1.0 / d;
            im = -q / d;
        }
        if (!__builtin_isfinite(re) || !__builtin_isfinite(im))
            return false;
        mat[0] = re;
        mat[1] = im;
        return true;
    }
#if defined(__EMSCRIPTEN__) || defined(REASITIC_PORTABLE_LAPACK) || defined(REASITIC_PORTABLE_MODAL)
    if (reasitic::portable_invert_symmetric(n, mat, mirror))
        return true;
#endif
    static_assert(sizeof(ComplexValue) == 16, "ComplexValue must be two contiguous doubles");
    ComplexMatrix cm{};
    cm.data = reinterpret_cast<ComplexValue*>(mat);
    cm.elements = n * n;
    cm.vector_reference = 1;
    cm.rows = n;
    cm.columns = n;
    cm.stride = n;
    cm.matrix_reference = 1;
    return invert_matrix_allocated(cm, mirror, memory, warnings);
}

struct FilMeta {
    int group;
    int seg;
    int iy;
    int iz;
    int ny;
    int nz;
    double geom_w;
    double phys_z;
    double base_z;
};

struct BlockStrip {
    int offset; // start index in block_filaments[start..start+m]
    int nz;     // number of contiguous iz slices (0..nz-1)
    int metal;
    double base_z;
    bool planar; // dz == 0
};

// Single-slot cache for frequency-independent per-block inductance matrices L_b
// and filament geometry/resistance data. Cleared on layout reset.
struct FilamentCache {
    bool valid = false;
    unsigned long long key_hash = 0;
    unsigned char* key_bytes = nullptr;
    unsigned key_len = 0;
    int C = 0;
    int S = 0;
    int F = 0;
    int block_count = 0;
    Filament* filaments = nullptr;
    FilMeta* meta = nullptr;
    double* R_dc = nullptr;
    int* block_offsets = nullptr;
    int* block_filaments = nullptr;
    double** L_blocks = nullptr; // upper-triangle packed or m x m col-major real L per block
};

FilamentCache g_cache{};

/// Free the cached filament blocks and reset their metadata.
void clear_filament_cache() {
    if (g_cache.L_blocks) {
        for (int b = 0; b < g_cache.block_count; ++b)
            free(g_cache.L_blocks[b]);
        free(g_cache.L_blocks);
    }
    free(g_cache.key_bytes);
    free(g_cache.filaments);
    free(g_cache.meta);
    free(g_cache.R_dc);
    free(g_cache.block_offsets);
    free(g_cache.block_filaments);
    g_cache = {};
}

/// Hash the bytes of the serialized geometry key with FNV-1a.
unsigned long long fnv1a_64(const unsigned char* data, unsigned len) {
    unsigned long long h = 14695981039346656037ULL;
    for (unsigned i = 0; i < len; ++i) {
        h ^= data[i];
        h *= 1099511628211ULL;
    }
    return h;
}

struct KeyHeader {
    double origin0;
    double origin1;
    double width_cell;
    double thickness_cell;
    int max_width_cells;
    int C;
    int S;
    int F;
    int sparse_blocks;
    int physics_mode;
};

struct KeySegment {
    double inner_start[3];
    double inner_end[3];
    double outer_start[3];
    double outer_end[3];
    double width;
    double thickness;
    double metal_thickness;
    double metal_resistance;
    int metal;
};

/// Encode the discretized geometry and mesh settings for cache lookup.
bool build_cache_key(const InductanceContext& ctx, double width_cell, double thickness_cell,
                     int max_width_cells, const MetalLayer* metals,
                     ScopedBuf<unsigned char>& out_bytes, unsigned& out_len,
                     unsigned long long& out_hash) {
    const unsigned C = static_cast<unsigned>(ctx.group_count);
    const unsigned S = static_cast<unsigned>(ctx.segment_count);
    const unsigned len = static_cast<unsigned>(sizeof(KeyHeader)) +
                         (C + 2u * S) * static_cast<unsigned>(sizeof(int)) +
                         S * static_cast<unsigned>(sizeof(KeySegment));
    out_bytes = ScopedBuf<unsigned char>(len, true);
    if (!out_bytes)
        return false;
    unsigned char* p = out_bytes.ptr;

    KeyHeader hdr{};
    hdr.origin0 = norm_zero(ctx.origin[0]);
    hdr.origin1 = norm_zero(ctx.origin[1]);
    hdr.width_cell = norm_zero(width_cell);
    hdr.thickness_cell = norm_zero(thickness_cell);
    hdr.max_width_cells = max_width_cells;
    hdr.C = ctx.group_count;
    hdr.S = ctx.segment_count;
    hdr.F = ctx.filament_count;
    hdr.sparse_blocks = REASITIC_OPT_SPARSE_BLOCKS ? 1 : 0;
    hdr.physics_mode = reasitic::physics_mode() ? 1 : 0;
    __builtin_memcpy(p, &hdr, sizeof(hdr));
    p += sizeof(hdr);

    __builtin_memcpy(p, ctx.extra_segments, C * sizeof(int));
    p += C * sizeof(int);
    __builtin_memcpy(p, ctx.width_counts, S * sizeof(int));
    p += S * sizeof(int);
    __builtin_memcpy(p, ctx.thickness_counts, S * sizeof(int));
    p += S * sizeof(int);

    for (int i = 0; i < ctx.segment_count; ++i) {
        const ConductorSegment& seg = *ctx.segments[i];
        const MetalLayer& met = metals[seg.metal];
        KeySegment ks{};
        for (int k = 0; k < 3; ++k) {
            ks.inner_start[k] = norm_zero(seg.inner_start[k]);
            ks.inner_end[k] = norm_zero(seg.inner_end[k]);
            ks.outer_start[k] = norm_zero(seg.outer_start[k]);
            ks.outer_end[k] = norm_zero(seg.outer_end[k]);
        }
        ks.width = norm_zero(seg.width);
        ks.thickness = norm_zero(seg.thickness);
        ks.metal_thickness = norm_zero(met.thickness);
        ks.metal_resistance = norm_zero(met.resistance);
        ks.metal = seg.metal;
        __builtin_memcpy(p, &ks, sizeof(ks));
        p += sizeof(ks);
    }

    out_len = len;
    out_hash = fnv1a_64(out_bytes.ptr, len);
    return true;
}

/// Populate one block with self and mutual filament inductances.
///
/// Fill upper triangle of m x m real symmetric inductance matrix L_b (column-major)
/// exploiting exact |iz1 - iz2| z-translation invariance across same-metal planar strips.
bool fill_block_inductance(int m, const int* bfils, const Filament* filaments, const FilMeta* meta,
                           const FilDir* dirs, const double* L_self, double* Lb,
                           WarningSink warnings, bool& warning_emitted) {
    // Identify contiguous (seg, iy) strips along iz = 0..nz-1 inside this block.
    ScopedBuf<BlockStrip> strips(static_cast<__SIZE_TYPE__>(m));
    if (!strips)
        return false;
    int U = 0;
    {
        int i = 0;
        while (i < m) {
            const int f0 = bfils[i];
            const FilMeta& m0 = meta[f0];
            int len = 1;
            if (m0.iz == 0 && m0.nz > 1 && i + m0.nz <= m) {
                bool contiguous = true;
                for (int k = 1; k < m0.nz; ++k) {
                    const FilMeta& mk = meta[bfils[i + k]];
                    if (mk.seg != m0.seg || mk.iy != m0.iy || mk.iz != k || mk.nz != m0.nz) {
                        contiguous = false;
                        break;
                    }
                }
                if (contiguous)
                    len = m0.nz;
            }
            strips[U++] = {i, len, filaments[f0].metal, m0.base_z, dirs[f0].dz == 0.0};
            i += len;
        }
    }

    // Small stack buffer for Toeplitz M[0..nz-1]; falls back to heap if nz > 64.
    double stack_m[64];
    ScopedBuf<double> heap_m;
    int heap_m_cap = 0;

    for (int v = 0; v < U; ++v) {
        const BlockStrip& sv = strips[v];
        const int off_v = sv.offset;
        const int nzv = sv.nz;
        const int fv0 = bfils[off_v];

        // Diagonal strip (u == v): self + intra-strip mutuals.
        for (int iz = 0; iz < nzv; ++iz) {
            const int c = off_v + iz;
            Lb[static_cast<__SIZE_TYPE__>(c) * m + c] = L_self[bfils[c]];
        }
        if (nzv > 1 && sv.planar) {
            // Exact Toeplitz along iz: M(iz1, iz2) depends only on |iz2 - iz1|.
            for (int d = 1; d < nzv; ++d) {
                double mutual = 0.0;
                const int f_lo = bfils[off_v];
                const int f_hi = bfils[off_v + d];
                const char* message = nullptr;
                if (segment_mutual(filaments[f_lo].values, filaments[f_hi].values, &mutual,
                                   &message) == -1) {
                    return false;
                }
                if (message) {
                    warning_emitted = true;
                    warnings.emit(message);
                }
                for (int iz1 = 0; iz1 + d < nzv; ++iz1) {
                    const int r = off_v + iz1;
                    const int c = off_v + iz1 + d;
                    Lb[static_cast<__SIZE_TYPE__>(c) * m + r] = mutual;
                }
            }
        } else {
            for (int iz2 = 1; iz2 < nzv; ++iz2) {
                const int c = off_v + iz2;
                const int fc = bfils[c];
                for (int iz1 = 0; iz1 < iz2; ++iz1) {
                    const int r = off_v + iz1;
                    const int fr = bfils[r];
                    double mutual = 0.0;
                    const int f_lo = fr < fc ? fr : fc;
                    const int f_hi = fr < fc ? fc : fr;
                    const char* message = nullptr;
                    if (segment_mutual(filaments[f_lo].values, filaments[f_hi].values, &mutual,
                                       &message) == -1) {
                        return false;
                    }
                    if (message) {
                        warning_emitted = true;
                        warnings.emit(message);
                    }
                    Lb[static_cast<__SIZE_TYPE__>(c) * m + r] = mutual;
                }
            }
        }

        // Off-diagonal strips (u < v): all r in strip u satisfy r < c for all c in strip v.
        for (int u = 0; u < v; ++u) {
            const BlockStrip& su = strips[u];
            const int off_u = su.offset;
            const int nzu = su.nz;
            const int fu0 = bfils[off_u];

#if REASITIC_OPT_SPARSE_BLOCKS
            if (is_orthogonal(dirs[fu0], dirs[fv0])) {
                // Entire strip-pair is orthogonal -> L is identically zero.
                continue;
            }
#endif

            if (nzu > 1 && nzu == nzv && su.metal == sv.metal && su.base_z == sv.base_z &&
                su.planar && sv.planar) {
                // Exact symmetric Toeplitz in |iz1 - iz2|: only nzu evaluations instead of nzu^2!
                double* mvals = stack_m;
                if (nzu > 64) {
                    if (nzu > heap_m_cap) {
                        heap_m = ScopedBuf<double>(static_cast<__SIZE_TYPE__>(nzu));
                        if (!heap_m)
                            return false;
                        heap_m_cap = nzu;
                    }
                    mvals = heap_m.ptr;
                }
                for (int d = 0; d < nzu; ++d) {
                    const int fr = bfils[off_u];
                    const int fc = bfils[off_v + d];
                    const int f_lo = fr < fc ? fr : fc;
                    const int f_hi = fr < fc ? fc : fr;
                    double mutual = 0.0;
                    const char* message = nullptr;
                    if (segment_mutual(filaments[f_lo].values, filaments[f_hi].values, &mutual,
                                       &message) == -1) {
                        return false;
                    }
                    if (message) {
                        warning_emitted = true;
                        warnings.emit(message);
                    }
                    mvals[d] = mutual;
                }
                for (int iz2 = 0; iz2 < nzv; ++iz2) {
                    double* col = Lb + static_cast<__SIZE_TYPE__>(off_v + iz2) * m;
                    for (int iz1 = 0; iz1 < nzu; ++iz1) {
                        const int d = iz1 >= iz2 ? (iz1 - iz2) : (iz2 - iz1);
                        col[off_u + iz1] = mvals[d];
                    }
                }
            } else {
                for (int iz2 = 0; iz2 < nzv; ++iz2) {
                    const int c = off_v + iz2;
                    const int fc = bfils[c];
                    double* col = Lb + static_cast<__SIZE_TYPE__>(c) * m;
                    for (int iz1 = 0; iz1 < nzu; ++iz1) {
                        const int r = off_u + iz1;
                        const int fr = bfils[r];
                        const int f_lo = fr < fc ? fr : fc;
                        const int f_hi = fr < fc ? fc : fr;
                        double mutual = 0.0;
                        const char* message = nullptr;
                        if (segment_mutual(filaments[f_lo].values, filaments[f_hi].values, &mutual,
                                           &message) == -1) {
                            return false;
                        }
                        if (message) {
                            warning_emitted = true;
                            warnings.emit(message);
                        }
                        col[r] = mutual;
                    }
                }
            }
        }
    }
    return true;
}

} // namespace

namespace reasitic {

/// Release the previous filament current output buffer.
void release_filament_current_result() {
    free(g_filament_current_result);
    g_filament_current_result = nullptr;
    clear_filament_cache();
}

/// Solve for individual filament currents and serialize the current distribution.
const char* simulate_filament_currents_impl(int shape_index, double frequency, double length_cell,
                                            double width_cell, double thickness_cell,
                                            int max_width_cells, int filament_limit) {
    free(g_filament_current_result);
    g_filament_current_result = nullptr;
    clear_diagnostics();

    const auto engine = engine_view();
    if (shape_index < 0 || !__builtin_isfinite(frequency) || frequency <= 0.0 ||
        !__builtin_isfinite(length_cell) || length_cell <= 0.0 || !__builtin_isfinite(width_cell) ||
        width_cell <= 0.0 || !__builtin_isfinite(thickness_cell) || thickness_cell <= 0.0 ||
        max_width_cells < 0 || !dense_filament_count_fits(filament_limit)) {
        static char error[256];
        sprintf(error,
                "{\"error\":\"Use a positive frequency and mesh cells, non-negative "
                "max_width_cells, and a filament limit from 1 to %d\"}",
                maximum_solver_filaments);
        return error;
    }
    if (engine.metal_count <= 0 || !engine.metals) {
        return "{\"error\":\"Load a valid technology before solving filament currents\"}";
    }
    const int effective_max_width = max_width_cells > 0 ? max_width_cells : engine.max_width_cells;
    if (effective_max_width <= 0) {
        return "{\"error\":\"Use a positive max_width_cells value\"}";
    }

    auto* source = engine.shapes;
    for (int i = 0; source && i < shape_index; ++i)
        source = source->next;
    if (!source)
        return "{\"error\":\"Generate a layout and select a valid winding\"}";

    if (!bounded_solver_clone(*source, length_cell, length_cell, filament_limit)) {
        return "{\"error\":\"Longitudinal mesh exceeds the selected filament limit; increase the "
               "length cell or the limit\"}";
    }

    Workspace work;
    const auto memory = work.memory();
    GeometryRuntime runtime{memory, engine.warnings, terminate_abort, nullptr};
    GeometryShape* clones = nullptr;
    auto* shape = clone_geometry_shape(clones, *source, {length_cell, length_cell}, runtime);

    int conductors = 0;
    for (auto* s = const_cast<ConductorSegment*>(shape->filaments.first); s;
         s = const_cast<ConductorSegment*>(next_seg(s))) {
        if (s->metal < engine.metal_count) {
            ++conductors;
            for (auto* b = s; b; b = reinterpret_cast<ConductorSegment*>(b->group_next_address)) {
                b->width_count = b->thickness_count = 0;
                if (b->metal < engine.metal_count) {
                    if (Real(b->thickness) / thickness_cell + Real(.5) > filament_limit)
                        return "{\"error\":\"Thickness mesh exceeds the selected filament limit\"}";
                    if (Real(b->width) / width_cell + Real(.5) > 2147483647.L)
                        return "{\"error\":\"Width mesh exceeds the native integer range\"}";
                }
            }
        }
    }
    if (!conductors)
        return "{\"error\":\"Filament solver requires at least one metal conductor\"}";

    InductanceContext ctx{};
    ctx.shape = &shape->filaments;
    ctx.frequency = frequency;
    const auto* shape_bytes = reinterpret_cast<const unsigned char*>(&shape->filaments);
    ctx.origin[0] = *reinterpret_cast<const double*>(shape_bytes + 0x54);
    ctx.origin[1] = *reinterpret_cast<const double*>(shape_bytes + 0x5c);

    if (!setup_filament_groups(ctx, engine.metal_count, memory.arrays, engine.warnings) ||
        !index_conductor_segments(ctx, engine.metal_count, memory.arrays, engine.warnings) ||
        !set_filament_counts(ctx, width_cell, thickness_cell, effective_max_width, memory.arrays,
                             engine.warnings)) {
        return "{\"error\":\"Could not prepare the original filament context\"}";
    }
    if (ctx.group_count <= 0 || ctx.segment_count <= 0 || ctx.filament_count <= 0) {
        return "{\"error\":\"Filament context is empty\"}";
    }
    if (ctx.filament_count > filament_limit) {
        static char error[256];
        sprintf(error,
                "{\"error\":\"Cross-section mesh exceeds the selected filament limit (%d filaments "
                "> %d limit); increase width/thickness cells or the limit\"}",
                ctx.filament_count, filament_limit);
        return error;
    }
    if (!valid_width_grading<Real>(ctx, width_cell, effective_max_width)) {
        return "{\"error\":\"MAXNW edge grading produces a nonfinite width; use at least three "
               "width cells or a larger width cell size\"}";
    }

    const int C = ctx.group_count;
    const int S = ctx.segment_count;
    const int F = ctx.filament_count;

    constexpr double tau = 0x1.921fb54442d18p+2;         // 2 * pi
    constexpr double nanosecond = 0x1.12e0be826d695p-30; // 1e-9 (nH -> H)
    constexpr double eps = 0x1.b7cdfd9d7bdbbp-34;
    const double omega = nanosecond * (tau * frequency);
    if (!__builtin_isfinite(omega))
        return "{\"error\":\"Nonfinite angular frequency\"}";

    // Check single-slot geometry/mesh inductance cache before recomputing mutuals.
    ScopedBuf<unsigned char> key_bytes;
    unsigned key_len = 0;
    unsigned long long key_hash = 0;
    const bool have_key = build_cache_key(ctx, width_cell, thickness_cell, effective_max_width,
                                          engine.metals, key_bytes, key_len, key_hash);
    const bool cache_hit = have_key && g_cache.valid && g_cache.key_hash == key_hash &&
                           g_cache.key_len == key_len &&
                           __builtin_memcmp(g_cache.key_bytes, key_bytes.ptr, key_len) == 0;

    // Local buffers used only on cache miss (transferred to g_cache if cacheable).
    ScopedBuf<Filament> local_filaments;
    ScopedBuf<FilMeta> local_meta;
    ScopedBuf<double> local_R_dc;
    ScopedBuf<int> local_block_offsets;
    ScopedBuf<int> local_block_filaments;
    ScopedBuf<double*> local_L_blocks;
    int block_count = 0;

    struct LocalLReleaser {
        double** ptrs = nullptr;
        int count = 0;

        ~LocalLReleaser() {
            if (!ptrs)
                return;
            for (int i = 0; i < count; ++i)
                free(ptrs[i]);
        }
    } local_l_guard;

    const Filament* filaments_ptr = nullptr;
    const FilMeta* meta_ptr = nullptr;
    const double* R_dc_ptr = nullptr;
    const int* block_offsets_ptr = nullptr;
    const int* block_filaments_ptr = nullptr;
    double* const* L_blocks_ptr = nullptr;

    if (cache_hit) {
        block_count = g_cache.block_count;
        filaments_ptr = g_cache.filaments;
        meta_ptr = g_cache.meta;
        R_dc_ptr = g_cache.R_dc;
        block_offsets_ptr = g_cache.block_offsets;
        block_filaments_ptr = g_cache.block_filaments;
        L_blocks_ptr = g_cache.L_blocks;
    } else {
        ScopedBuf<int> seg_to_group(static_cast<__SIZE_TYPE__>(S));
        if (!seg_to_group)
            return "{\"error\":\"Out of memory allocating segment map\"}";
        {
            int seg_cursor = 0;
            for (int g = 0; g < C; ++g) {
                const int extra = ctx.extra_segments[g];
                if (extra < 0 || seg_cursor + 1 + extra > S) {
                    return "{\"error\":\"Invalid conductor group structure\"}";
                }
                for (int k = 0; k <= extra; ++k)
                    seg_to_group[seg_cursor + k] = g;
                seg_cursor += 1 + extra;
            }
            if (seg_cursor != S)
                return "{\"error\":\"Conductor group segment mismatch\"}";
        }

        local_filaments = ScopedBuf<Filament>(static_cast<__SIZE_TYPE__>(F));
        local_meta = ScopedBuf<FilMeta>(static_cast<__SIZE_TYPE__>(F));
        local_R_dc = ScopedBuf<double>(static_cast<__SIZE_TYPE__>(F));
        ScopedBuf<FilDir> dirs(static_cast<__SIZE_TYPE__>(F));
        ScopedBuf<double> L_self(static_cast<__SIZE_TYPE__>(F));
        if (!local_filaments || !local_meta || !local_R_dc || !dirs || !L_self) {
            return "{\"error\":\"Out of memory allocating filament arrays\"}";
        }

        const FilamentSettings settings{width_cell, effective_max_width, engine.metals};
        int idx = 0;
        for (int s = 0; s < S; ++s) {
            const ConductorSegment& seg = *ctx.segments[s];
            if (seg.metal < 0 || seg.metal >= engine.metal_count) {
                return "{\"error\":\"Invalid conductor metal index\"}";
            }
            const int wc = ctx.width_counts[s];
            const int tc = ctx.thickness_counts[s];
            if (wc <= 0 || tc <= 0)
                return "{\"error\":\"Invalid filament counts\"}";
            const int n_seg = wc * tc;
            if (idx + n_seg > F)
                return "{\"error\":\"Filament count overflow\"}";

            const bool graded = Real(seg.width) / width_cell > effective_max_width;
            int edges = 0;
            int middle = 0;
            double mid_geom_w = 0.0;
            if (graded) {
                edges = static_cast<int>(Real(0x1.999999999999ap-2L) * wc);
                middle = effective_max_width - 2 * edges;
                mid_geom_w = (seg.width - 2.0 * width_cell * static_cast<double>(edges)) /
                             static_cast<double>(middle);
            }

            const int grp = seg_to_group[s];
            for (int ii = 0; ii < n_seg; ++ii) {
                const int iy = (ii / tc) % wc;
                const int iz = ii % tc;
                Filament& a = local_filaments[idx];
                build_filament(seg, a, ctx.origin, 0, iy, iz, 1, wc, tc, settings);

                double geom_w = a.values[6];
                if (graded && iy >= edges && iy <= effective_max_width - edges - 1) {
                    geom_w = mid_geom_w;
                }
                const double base_z = seg.inner_start[2];
                const double phys_z = base_z + (static_cast<double>(iz) + 0.5) * a.values[7];
                local_meta[idx] = {grp, s, iy, iz, wc, tc, geom_w, phys_z, base_z};

                const double dx = a.values[0] - a.values[3];
                const double dy = a.values[1] - a.values[4];
                const double dz = a.values[2] - a.values[5];
                const double len = sqrt(dx * dx + dy * dy + dz * dz);
                if (len > 0.0) {
                    const double inv_len = 1.0 / len;
                    dirs[idx] = {dx, dy, dz, dx * inv_len, dy * inv_len, dz * inv_len, len};
                } else {
                    dirs[idx] = {0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0};
                }

                double l_val = 0.0;
                double r_val = 0.0;
                if (eps < len) {
                    const double width = a.values[6];
                    const double thick = a.values[7];
                    const double sum = width + thick;
                    l_val = (len * 0x1.a36e2eb1c432dp-13) *
                            ((log((len + len) / sum) + 0x1.004039abf3387p-1) + sum / (len * 3.0));
                    r_val = ((len / width) * settings.metals[a.metal].resistance) * tc;
                }
                if (!__builtin_isfinite(l_val) || !__builtin_isfinite(r_val)) {
                    return "{\"error\":\"Filament impedance produced nonfinite self terms\"}";
                }
                L_self[idx] = l_val;
                local_R_dc[idx] = r_val;
                ++idx;
            }
        }
        if (idx != F)
            return "{\"error\":\"Filament enumeration count mismatch\"}";

        if (!partition_blocks(F, dirs.ptr, block_count, local_block_offsets,
                              local_block_filaments)) {
            return "{\"error\":\"Out of memory partitioning filament blocks\"}";
        }

        local_L_blocks = ScopedBuf<double*>(static_cast<__SIZE_TYPE__>(block_count), true);
        if (!local_L_blocks)
            return "{\"error\":\"Out of memory allocating inductance block table\"}";
        local_l_guard.ptrs = local_L_blocks.ptr;
        local_l_guard.count = block_count;

        bool warning_emitted = false;
        for (int b = 0; b < block_count; ++b) {
            const int start = local_block_offsets[b];
            const int m = local_block_offsets[b + 1] - start;
            if (m <= 0)
                continue;
            double* Lb = static_cast<double*>(calloc(
                static_cast<__SIZE_TYPE__>(m) * static_cast<__SIZE_TYPE__>(m), sizeof(double)));
            if (!Lb)
                return "{\"error\":\"Out of memory allocating block inductance matrix\"}";
            local_L_blocks[b] = Lb;
            if (!fill_block_inductance(m, local_block_filaments.ptr + start, local_filaments.ptr,
                                       local_meta.ptr, dirs.ptr, L_self.ptr, Lb, engine.warnings,
                                       warning_emitted)) {
                return "{\"error\":\"Mutual inductance evaluation failed\"}";
            }
        }

        if (have_key && !warning_emitted) {
            clear_filament_cache();
            g_cache.valid = true;
            g_cache.key_hash = key_hash;
            g_cache.key_bytes = key_bytes.release();
            g_cache.key_len = key_len;
            g_cache.C = C;
            g_cache.S = S;
            g_cache.F = F;
            g_cache.block_count = block_count;
            g_cache.filaments = local_filaments.release();
            g_cache.meta = local_meta.release();
            g_cache.R_dc = local_R_dc.release();
            g_cache.block_offsets = local_block_offsets.release();
            g_cache.block_filaments = local_block_filaments.release();
            g_cache.L_blocks = local_L_blocks.release();
            local_l_guard.ptrs = nullptr;
            local_l_guard.count = 0;

            filaments_ptr = g_cache.filaments;
            meta_ptr = g_cache.meta;
            R_dc_ptr = g_cache.R_dc;
            block_offsets_ptr = g_cache.block_offsets;
            block_filaments_ptr = g_cache.block_filaments;
            L_blocks_ptr = g_cache.L_blocks;
        } else {
            filaments_ptr = local_filaments.ptr;
            meta_ptr = local_meta.ptr;
            R_dc_ptr = local_R_dc.ptr;
            block_offsets_ptr = local_block_offsets.ptr;
            block_filaments_ptr = local_block_filaments.ptr;
            L_blocks_ptr = local_L_blocks.ptr;
        }
    }

    // Build frequency-dependent Z_b(omega) = R_dc + j*omega*L_b, invert to Y_b = (Z_b)^-1,
    // and reduce into Y_cond = S^T Y_fil S.
    ScopedBuf<double*> Y_blocks(static_cast<__SIZE_TYPE__>(block_count), true);
    ScopedBuf<double> Y_cond(static_cast<__SIZE_TYPE__>(C) * static_cast<__SIZE_TYPE__>(C) * 2u,
                             true);
    if (!Y_blocks || !Y_cond) {
        return "{\"error\":\"Out of memory allocating solver matrices\"}";
    }

    struct YBlockReleaser {
        double** ptrs;
        int count;

        ~YBlockReleaser() {
            if (!ptrs)
                return;
            for (int i = 0; i < count; ++i)
                free(ptrs[i]);
        }
    } y_block_guard{Y_blocks.ptr, block_count};

    for (int b = 0; b < block_count; ++b) {
        const int start = block_offsets_ptr[b];
        const int m = block_offsets_ptr[b + 1] - start;
        if (m <= 0)
            continue;
        const int* bfils = block_filaments_ptr + start;
        const double* Lb = L_blocks_ptr[b];

        double* Zb = static_cast<double*>(calloc(
            static_cast<__SIZE_TYPE__>(m) * static_cast<__SIZE_TYPE__>(m) * 2u, sizeof(double)));
        if (!Zb)
            return "{\"error\":\"Out of memory allocating block impedance matrix\"}";
        Y_blocks[b] = Zb;

        for (int c = 0; c < m; ++c) {
            const double* lcol = Lb + static_cast<__SIZE_TYPE__>(c) * m;
            double* zcol = Zb + static_cast<__SIZE_TYPE__>(c) * m * 2;
            for (int r = 0; r < c; ++r) {
                zcol[r * 2] = 0.0;
                zcol[r * 2 + 1] = omega * lcol[r];
            }
            zcol[c * 2] = R_dc_ptr[bfils[c]];
            zcol[c * 2 + 1] = omega * lcol[c];
        }

        if (!invert_symmetric_inplace(m, Zb, true, memory, engine.warnings)) {
            return "{\"error\":\"Filament impedance block matrix is singular\"}";
        }

        for (int c = 0; c < m; ++c) {
            const int gc = meta_ptr[bfils[c]].group;
            const double* col = Zb + static_cast<__SIZE_TYPE__>(c) * m * 2;
            double* diag_out = Y_cond.ptr + (static_cast<__SIZE_TYPE__>(gc) * C + gc) * 2;
            diag_out[0] += col[c * 2];
            diag_out[1] += col[c * 2 + 1];
            for (int r = 0; r < c; ++r) {
                const int gr = meta_ptr[bfils[r]].group;
                const double re = col[r * 2];
                const double im = col[r * 2 + 1];
                if (gr == gc) {
                    diag_out[0] += re + re;
                    diag_out[1] += im + im;
                } else {
                    const int lo = gr < gc ? gr : gc;
                    const int hi = gr < gc ? gc : gr;
                    double* cell = Y_cond.ptr + (static_cast<__SIZE_TYPE__>(hi) * C + lo) * 2;
                    cell[0] += re;
                    cell[1] += im;
                }
            }
        }
    }

    for (int c = 0; c < C; ++c) {
        for (int r = 0; r <= c; ++r) {
            const double* cell = Y_cond.ptr + (static_cast<__SIZE_TYPE__>(c) * C + r) * 2;
            if (!__builtin_isfinite(cell[0]) || !__builtin_isfinite(cell[1])) {
                return "{\"error\":\"Reduced conductor admittance is nonfinite\"}";
            }
        }
    }
    if (!invert_symmetric_inplace(C, Y_cond.ptr, true, memory, engine.warnings)) {
        return "{\"error\":\"Reduced conductor admittance matrix is singular\"}";
    }

    // Excite winding with unit series current I_seg = (1, 1, ..., 1)^T:
    // V_seg = Z_cond * I_seg.
    ScopedBuf<double> V_re(static_cast<__SIZE_TYPE__>(C), true);
    ScopedBuf<double> V_im(static_cast<__SIZE_TYPE__>(C), true);
    if (!V_re || !V_im)
        return "{\"error\":\"Out of memory allocating segment voltages\"}";

    for (int c = 0; c < C; ++c) {
        const double* col = Y_cond.ptr + static_cast<__SIZE_TYPE__>(c) * C * 2;
        for (int r = 0; r < C; ++r) {
            V_re[r] += col[r * 2];
            V_im[r] += col[r * 2 + 1];
        }
    }
    for (int g = 0; g < C; ++g) {
        if (!__builtin_isfinite(V_re[g]) || !__builtin_isfinite(V_im[g])) {
            return "{\"error\":\"Segment voltage solution is nonfinite\"}";
        }
    }

    // Recover exact complex current in every individual filament: I_fil = Y_fil * S * V_seg.
    ScopedBuf<double> I_re(static_cast<__SIZE_TYPE__>(F), true);
    ScopedBuf<double> I_im(static_cast<__SIZE_TYPE__>(F), true);
    if (!I_re || !I_im)
        return "{\"error\":\"Out of memory allocating filament currents\"}";

    int max_block = 0;
    for (int b = 0; b < block_count; ++b) {
        const int m = block_offsets_ptr[b + 1] - block_offsets_ptr[b];
        if (m > max_block)
            max_block = m;
    }
    ScopedBuf<double> tmp_re(static_cast<__SIZE_TYPE__>(max_block));
    ScopedBuf<double> tmp_im(static_cast<__SIZE_TYPE__>(max_block));
    if (!tmp_re || !tmp_im)
        return "{\"error\":\"Out of memory allocating block current scratch\"}";

    for (int b = 0; b < block_count; ++b) {
        const int start = block_offsets_ptr[b];
        const int m = block_offsets_ptr[b + 1] - start;
        if (m <= 0)
            continue;
        const int* bfils = block_filaments_ptr + start;
        const double* Yb = Y_blocks[b];

        for (int r = 0; r < m; ++r) {
            tmp_re[r] = 0.0;
            tmp_im[r] = 0.0;
        }
        for (int c = 0; c < m; ++c) {
            const int gc = meta_ptr[bfils[c]].group;
            const double vr = V_re[gc];
            const double vi = V_im[gc];
            const double* col = Yb + static_cast<__SIZE_TYPE__>(c) * m * 2;
            for (int r = 0; r < m; ++r) {
                const double yr = col[r * 2];
                const double yi = col[r * 2 + 1];
                tmp_re[r] += yr * vr - yi * vi;
                tmp_im[r] += yr * vi + yi * vr;
            }
        }
        for (int r = 0; r < m; ++r) {
            const int f = bfils[r];
            I_re[f] = tmp_re[r];
            I_im[f] = tmp_im[r];
        }
    }

    // Compute per-filament current densities J = |I| / (w_eff * t) in A/um^2 and global stats.
    ScopedBuf<double> J_mag(static_cast<__SIZE_TYPE__>(F));
    if (!J_mag)
        return "{\"error\":\"Out of memory allocating density array\"}";

    double min_density = 0.0;
    double max_density = 0.0;
    double sum_j_area = 0.0;
    double sum_area = 0.0;
    bool have_density = false;

    for (int f = 0; f < F; ++f) {
        if (!__builtin_isfinite(I_re[f]) || !__builtin_isfinite(I_im[f])) {
            return "{\"error\":\"Filament current solution is nonfinite\"}";
        }
        const double i_mag = hypot_safe(I_re[f], I_im[f]);
        const double eff_area = filaments_ptr[f].values[6] * filaments_ptr[f].values[7];
        const double j = eff_area > 0.0 ? (i_mag / eff_area) : 0.0;
        if (!__builtin_isfinite(j))
            return "{\"error\":\"Filament current density is nonfinite\"}";
        J_mag[f] = j;
        if (!have_density) {
            min_density = max_density = j;
            have_density = true;
        } else {
            if (j < min_density)
                min_density = j;
            if (j > max_density)
                max_density = j;
        }
        if (eff_area > 0.0) {
            sum_j_area += j * eff_area;
            sum_area += eff_area;
        }
    }

    const double avg_density = sum_area > 0.0 ? (sum_j_area / sum_area) : 0.0;
    const double crowding_ratio = avg_density > 0.0 ? (max_density / avg_density) : 1.0;

    // Serialize compact JSON: each filament is a 16-element numeric array.
    const unsigned capacity = static_cast<unsigned>(F) * 448u + 16384u;
    g_filament_current_result = static_cast<char*>(calloc(1, capacity));
    if (!g_filament_current_result) {
        return "{\"error\":\"Could not allocate filament current output\"}";
    }
    char* out = g_filament_current_result;
    out += sprintf(out, "{\"name\":");
    out = json_string(out, reinterpret_cast<const char*>(shape->filaments.prefix));
    out += sprintf(out,
                   ",\"frequency_hz\":%.17g,\"shape_index\":%d,\"group_count\":%d,\"segment_"
                   "count\":%d,\"filament_count\":%d,"
                   "\"max_density\":%.15g,\"min_density\":%.15g,\"avg_density\":%.15g,\"crowding_"
                   "ratio\":%.15g,"
                   "\"mesh\":{\"length\":%.17g,\"width\":%.17g,\"thickness\":%.17g,\"max_width_"
                   "cells\":%d},\"filaments\":[",
                   frequency, shape_index, C, S, F, norm_zero(max_density), norm_zero(min_density),
                   norm_zero(avg_density), norm_zero(crowding_ratio), length_cell, width_cell,
                   thickness_cell, effective_max_width);

    for (int f = 0; f < F; ++f) {
        const Filament& a = filaments_ptr[f];
        const FilMeta& m = meta_ptr[f];
        out += sprintf(
            out,
            "%s[%.12g,%.12g,%.12g,%.12g,%.12g,%.12g,%.12g,%d,%d,%d,%d,%d,%d,%.15g,%.15g,%.15g]",
            f ? "," : "", norm_zero(a.values[0]), norm_zero(a.values[1]), norm_zero(a.values[3]),
            norm_zero(a.values[4]), norm_zero(m.geom_w), norm_zero(a.values[7]),
            norm_zero(m.phys_z), a.metal, m.seg, m.iy, m.iz, m.ny, m.nz, norm_zero(I_re[f]),
            norm_zero(I_im[f]), norm_zero(J_mag[f]));
    }
    sprintf(out, "]}");
    return g_filament_current_result;
}

} // namespace reasitic
