#include "opt_config.hpp"
#include "modal_inductance.hpp"
#include "numerical_policy.hpp"
#include "portable_lapack.hpp"

extern "C" {
void* malloc(__SIZE_TYPE__);
void* calloc(__SIZE_TYPE__, __SIZE_TYPE__);
void free(void*);
double sqrt(double);
double log(double);
}

namespace asitic {
int segment_mutual(const double* a, const double* b, double* out, const char** warning = nullptr);
}

namespace {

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

#if REASITIC_OPT_SIMD && (defined(__wasm_simd128__) || defined(__SSE2__))
#define REASITIC_MODAL_USE_SIMD 1
typedef double v2df __attribute__((vector_size(16)));

/// Load two adjacent doubles into a vector.
inline v2df load_v2(const double* p) {
    v2df v;
    __builtin_memcpy(&v, p, 16);
    return v;
}

/// Write both vector lanes to adjacent doubles.
inline void store_v2(double* p, v2df v) {
    __builtin_memcpy(p, &v, 16);
}
#else
#define REASITIC_MODAL_USE_SIMD 0
#endif

/// Diagonalize a real symmetric matrix and accumulate its eigenvectors.
///
/// Symmetric real eigensolver: Householder tridiagonalization (tred2) +
/// implicit QL algorithm with Wilkinson shift (tql2).
/// Input:  A (n x n row-major; only lower triangle r >= c is read; overwritten).
/// Output: d[0..n-1] eigenvalues; QT (n x n row-major) where row k is the
///         k-th unit eigenvector (i.e. QT = Q^T, so A_orig = Q diag(d) Q^T).
/// Returns false if allocation fails or convergence fails.
bool symmetric_eigen(int n, double* A, double* d, double* QT) {
    if (n <= 0)
        return false;
    if (n == 1) {
        d[0] = A[0];
        QT[0] = 1.0;
        return __builtin_isfinite(d[0]);
    }

    // Scale A by max absolute entry to avoid underflow/overflow in Householder norms.
    double max_abs = 0.0;
    for (int i = 0; i < n; ++i) {
        const double* row = A + static_cast<__SIZE_TYPE__>(i) * n;
        for (int j = 0; j <= i; ++j) {
            const double v = fabs_d(row[j]);
            if (v > max_abs)
                max_abs = v;
        }
    }
    if (!__builtin_isfinite(max_abs))
        return false;
    if (max_abs == 0.0) {
        for (int i = 0; i < n; ++i) {
            d[i] = 0.0;
            double* row = QT + static_cast<__SIZE_TYPE__>(i) * n;
            for (int j = 0; j < n; ++j)
                row[j] = (i == j) ? 1.0 : 0.0;
        }
        return true;
    }

    const double inv_scale = 1.0 / max_abs;
    for (int i = 0; i < n; ++i) {
        double* row = A + static_cast<__SIZE_TYPE__>(i) * n;
        for (int j = 0; j <= i; ++j)
            row[j] *= inv_scale;
    }

    ScopedBuf<double> e_buf(static_cast<__SIZE_TYPE__>(n), true);
    ScopedBuf<double> h_buf(static_cast<__SIZE_TYPE__>(n), true);
    if (!e_buf || !h_buf)
        return false;
    double* e = e_buf.ptr;
    double* h_arr = h_buf.ptr;

    // --- Phase 1: Householder tridiagonalization (tred2) ---
    for (int i = n - 1; i >= 1; --i) {
        const int l = i - 1;
        double* row_i = A + static_cast<__SIZE_TYPE__>(i) * n;
        double scale_row = 0.0;
        double h = 0.0;
        if (l > 0) {
            for (int k = 0; k <= l; ++k)
                scale_row += fabs_d(row_i[k]);
            if (scale_row == 0.0) {
                e[i] = row_i[l];
                h_arr[i] = 0.0;
            } else {
                const double inv_sr = 1.0 / scale_row;
                for (int k = 0; k <= l; ++k) {
                    row_i[k] *= inv_sr;
                    h += row_i[k] * row_i[k];
                }
                const double f = row_i[l];
                const double g = (f >= 0.0) ? -sqrt(h) : sqrt(h);
                e[i] = scale_row * g;
                h -= f * g;
                row_i[l] = f - g;

                // p = A_{0..l, 0..l} * v / h, stored in e[0..l].
                for (int j = 0; j <= l; ++j)
                    e[j] = 0.0;
                for (int j = 0; j <= l; ++j) {
                    const double vj = row_i[j];
                    const double* row_j = A + static_cast<__SIZE_TYPE__>(j) * n;
                    double sum = 0.0;
                    int k = 0;
#if REASITIC_MODAL_USE_SIMD
                    v2df vsum = {0.0, 0.0};
                    const v2df vvj = {vj, vj};
                    for (; k + 1 < j; k += 2) {
                        const v2df aj = load_v2(row_j + k);
                        const v2df vi = load_v2(row_i + k);
                        const v2df ek = load_v2(e + k);
                        vsum += aj * vi;
                        store_v2(e + k, ek + aj * vvj);
                    }
                    sum += vsum[0] + vsum[1];
#endif
                    for (; k < j; ++k) {
                        const double ajk = row_j[k];
                        sum += ajk * row_i[k];
                        e[k] += ajk * vj;
                    }
                    e[j] += sum + row_j[j] * vj;
                }

                const double inv_h = 1.0 / h;
                double f_dot = 0.0;
                for (int j = 0; j <= l; ++j) {
                    e[j] *= inv_h;
                    f_dot += e[j] * row_i[j];
                }
                const double hh = f_dot / (h + h);
                for (int j = 0; j <= l; ++j)
                    e[j] -= hh * row_i[j];

                // Symmetric rank-2 update: A_{0..l, 0..l} -= v*w^T + w*v^T.
                for (int j = 0; j <= l; ++j) {
                    const double vj = row_i[j];
                    const double wj = e[j];
                    double* row_j = A + static_cast<__SIZE_TYPE__>(j) * n;
                    int k = 0;
#if REASITIC_MODAL_USE_SIMD
                    const v2df vvj = {vj, vj};
                    const v2df vwj = {wj, wj};
                    for (; k + 1 <= j; k += 2) {
                        const v2df aj = load_v2(row_j + k);
                        const v2df ek = load_v2(e + k);
                        const v2df vi = load_v2(row_i + k);
                        store_v2(row_j + k, aj - (vvj * ek + vwj * vi));
                    }
#endif
                    for (; k <= j; ++k) {
                        row_j[k] -= (vj * e[k] + wj * row_i[k]);
                    }
                }
                h_arr[i] = h;
            }
        } else {
            e[i] = row_i[l];
            h_arr[i] = 0.0;
        }
    }
    e[0] = 0.0;

    // Extract tridiagonal diagonal d and shifted subdiagonal e.
    for (int i = 0; i < n; ++i)
        d[i] = A[static_cast<__SIZE_TYPE__>(i) * n + i];
    for (int i = 0; i < n - 1; ++i)
        e[i] = e[i + 1];
    e[n - 1] = 0.0;

    // --- Phase 2: Accumulate QT = Q_trid^T (row j of QT is column j of Q_trid) ---
    for (int i = 0; i < n; ++i) {
        double* row = QT + static_cast<__SIZE_TYPE__>(i) * n;
        for (int j = 0; j < n; ++j)
            row[j] = (i == j) ? 1.0 : 0.0;
    }
    for (int i = 1; i < n; ++i) {
        if (h_arr[i] == 0.0)
            continue;
        const double inv_h = 1.0 / h_arr[i];
        const double* vi = A + static_cast<__SIZE_TYPE__>(i) * n;
        for (int j = 0; j < i; ++j) {
            double* row_j = QT + static_cast<__SIZE_TYPE__>(j) * n;
            double g = 0.0;
            int k = 0;
#if REASITIC_MODAL_USE_SIMD
            v2df vg = {0.0, 0.0};
            for (; k + 1 < i; k += 2) {
                vg += load_v2(vi + k) * load_v2(row_j + k);
            }
            g += vg[0] + vg[1];
#endif
            for (; k < i; ++k)
                g += vi[k] * row_j[k];
            g *= inv_h;
            k = 0;
#if REASITIC_MODAL_USE_SIMD
            const v2df vgs = {g, g};
            for (; k + 1 < i; k += 2) {
                store_v2(row_j + k, load_v2(row_j + k) - vgs * load_v2(vi + k));
            }
#endif
            for (; k < i; ++k)
                row_j[k] -= g * vi[k];
        }
    }

    // --- Phase 3: Implicit QL algorithm with Wilkinson shift (tql2) ---
    constexpr double macheps = 0x1p-52; // IEEE-754 binary64 machine epsilon
    for (int l = 0; l < n; ++l) {
        int iter = 0;
        for (;;) {
            int m = l;
            for (; m < n - 1; ++m) {
                const double dd = fabs_d(d[m]) + fabs_d(d[m + 1]);
                if (fabs_d(e[m]) <= macheps * dd)
                    break;
            }
            if (m == l)
                break;
            if (++iter > 60)
                return false;

            double g = (d[l + 1] - d[l]) / (2.0 * e[l]);
            double r = hypot_safe(g, 1.0);
            g = d[m] - d[l] + e[l] / (g + (g >= 0.0 ? r : -r));

            double s = 1.0;
            double c = 1.0;
            double p = 0.0;
            bool underflow_break = false;
            for (int i = m - 1; i >= l; --i) {
                const double f = s * e[i];
                const double b = c * e[i];
                r = hypot_safe(f, g);
                e[i + 1] = r;
                if (r == 0.0) {
                    d[i + 1] -= p;
                    e[m] = 0.0;
                    underflow_break = true;
                    break;
                }
                s = f / r;
                c = g / r;
                g = d[i + 1] - p;
                r = (d[i] - g) * s + 2.0 * c * b;
                p = s * r;
                d[i + 1] = g + p;
                g = c * r - b;

                // Apply Givens rotation to contiguous rows i and i+1 of QT.
                double* ri = QT + static_cast<__SIZE_TYPE__>(i) * n;
                double* ri1 = QT + static_cast<__SIZE_TYPE__>(i + 1) * n;
                int k = 0;
#if REASITIC_MODAL_USE_SIMD
                const v2df vc = {c, c};
                const v2df vs = {s, s};
                for (; k + 1 < n; k += 2) {
                    const v2df vx = load_v2(ri + k);
                    const v2df vy = load_v2(ri1 + k);
                    store_v2(ri + k, vc * vx - vs * vy);
                    store_v2(ri1 + k, vs * vx + vc * vy);
                }
#endif
                for (; k < n; ++k) {
                    const double x = ri[k];
                    const double y = ri1[k];
                    ri[k] = c * x - s * y;
                    ri1[k] = s * x + c * y;
                }
            }
            if (underflow_break)
                continue;
            d[l] -= p;
            e[l] = g;
            e[m] = 0.0;
        }
    }

    for (int i = 0; i < n; ++i) {
        d[i] *= max_abs;
        if (!__builtin_isfinite(d[i]))
            return false;
    }
    return true;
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

struct ModalBlock {
    int size = 0;               // F_b
    int active_count = 0;       // C_b
    bool direct_single = false; // Exact 1x1 block bypasses sqrt(R) rounding
    double direct_r = 0.0;
    double direct_l = 0.0;
    int* active_groups = nullptr; // [C_b], strictly ascending global group indices
    double* lambda = nullptr;     // [F_b]
    double* U = nullptr;          // [C_b * F_b], row-major: U[p * F_b + k]
};

/// Release the per-block modal data.
void free_modal_blocks(ModalBlock* blocks, int block_count) {
    if (!blocks)
        return;
    for (int b = 0; b < block_count; ++b) {
        free(blocks[b].active_groups);
        free(blocks[b].lambda);
        free(blocks[b].U);
    }
    free(blocks);
}

/// Evaluate cached eigenmodes at the requested frequency.
bool evaluate_modal_blocks(const ModalBlock* blocks, int block_count, int group_count, double omega,
                           double* output_y, int output_stride) {
    for (int c = 0; c < group_count; ++c) {
        double* col = output_y + static_cast<__SIZE_TYPE__>(c) * output_stride * 2;
        for (int r = 0; r < group_count * 2; ++r)
            col[r] = 0.0;
    }

    int max_block = 0;
    for (int b = 0; b < block_count; ++b) {
        if (blocks[b].size > max_block)
            max_block = blocks[b].size;
    }
    if (max_block <= 0)
        return false;

    double stack_alpha[512];
    double stack_beta[512];
    ScopedBuf<double> heap_alpha, heap_beta;
    double* alpha = stack_alpha;
    double* beta = stack_beta;
    if (max_block > 512) {
        heap_alpha = ScopedBuf<double>(static_cast<__SIZE_TYPE__>(max_block));
        heap_beta = ScopedBuf<double>(static_cast<__SIZE_TYPE__>(max_block));
        if (!heap_alpha || !heap_beta)
            return false;
        alpha = heap_alpha.ptr;
        beta = heap_beta.ptr;
    }

    for (int b = 0; b < block_count; ++b) {
        const ModalBlock& blk = blocks[b];
        const int m = blk.size;
        const int cb = blk.active_count;
        if (m <= 0 || cb <= 0)
            continue;

        if (blk.direct_single) {
            const double R = blk.direct_r;
            const double X = omega * blk.direct_l;
            double re = 0.0;
            double im = 0.0;
            if (fabs_d(X) >= fabs_d(R)) {
                const double r = R / X;
                const double d = r * r * X + X;
                re = r / d;
                im = -1.0 / d;
            } else {
                const double r = X / R;
                const double d = r * r * R + R;
                re = 1.0 / d;
                im = -r / d;
            }
            const int g = blk.active_groups[0];
            double* cell = output_y + (static_cast<__SIZE_TYPE__>(g) * output_stride + g) * 2;
            cell[0] += re;
            cell[1] += im;
            continue;
        }

        const double* lam = blk.lambda;
        for (int k = 0; k < m; ++k) {
            const double x = omega * lam[k];
            const double inv = 1.0 / (1.0 + x * x);
            alpha[k] = inv;
            beta[k] = -x * inv;
        }

        const double* U = blk.U;
        const int* groups = blk.active_groups;
        for (int p = 0; p < cb; ++p) {
            const int gp = groups[p];
            const double* up = U + static_cast<__SIZE_TYPE__>(p) * m;
            for (int q = p; q < cb; ++q) {
                const int gq = groups[q];
                const double* uq = U + static_cast<__SIZE_TYPE__>(q) * m;
                double re = 0.0;
                double im = 0.0;
                int k = 0;
#if REASITIC_MODAL_USE_SIMD
                v2df vre = {0.0, 0.0};
                v2df vim = {0.0, 0.0};
                for (; k + 1 < m; k += 2) {
                    const v2df prod = load_v2(up + k) * load_v2(uq + k);
                    vre += load_v2(alpha + k) * prod;
                    vim += load_v2(beta + k) * prod;
                }
                re += vre[0] + vre[1];
                im += vim[0] + vim[1];
#endif
                for (; k < m; ++k) {
                    const double prod = up[k] * uq[k];
                    re += alpha[k] * prod;
                    im += beta[k] * prod;
                }
                // gp <= gq because active_groups is strictly ascending.
                double* cell = output_y + (static_cast<__SIZE_TYPE__>(gq) * output_stride + gp) * 2;
                cell[0] += re;
                cell[1] += im;
            }
        }
    }

    // Mirror upper triangle to lower triangle and verify finiteness.
    for (int c = 0; c < group_count; ++c) {
        for (int r = 0; r <= c; ++r) {
            const double* upper =
                output_y + (static_cast<__SIZE_TYPE__>(c) * output_stride + r) * 2;
            const double re = upper[0];
            const double im = upper[1];
            if (!__builtin_isfinite(re) || !__builtin_isfinite(im))
                return false;
            if (r < c) {
                double* lower = output_y + (static_cast<__SIZE_TYPE__>(r) * output_stride + c) * 2;
                lower[0] = re;
                lower[1] = im;
            }
        }
    }
    return true;
}

// --- LRU Cache for Frequency-Invariant Modal Inductance ---
#if REASITIC_OPT_MODAL_CACHE
constexpr int kCacheSlots = 4;

struct CacheSlot {
    bool valid = false;
    unsigned long long last_used = 0;
    unsigned long long key_hash = 0;
    unsigned char* key_bytes = nullptr;
    unsigned key_len = 0;
    int group_count = 0;
    int filament_count = 0;
    int block_count = 0;
    ModalBlock* blocks = nullptr;
};

CacheSlot g_cache[kCacheSlots];
unsigned long long g_clock = 0;
#endif

reasitic::ModalCacheStats g_stats{};

#if REASITIC_OPT_MODAL_CACHE
/// Release one cached decomposition and its geometry key.
void free_slot(CacheSlot& s) {
    free(s.key_bytes);
    s.key_bytes = nullptr;
    s.key_len = 0;
    free_modal_blocks(s.blocks, s.block_count);
    s.blocks = nullptr;
    s.block_count = 0;
    s.group_count = 0;
    s.filament_count = 0;
    s.key_hash = 0;
    s.last_used = 0;
    s.valid = false;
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
    double edge_cell_size;
    int max_width_cells;
    int group_count;
    int segment_count;
    int filament_count;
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
bool build_cache_key(const asitic::InductanceContext& ctx, const asitic::FilamentSettings& settings,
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
    hdr.edge_cell_size = norm_zero(settings.edge_cell_size);
    hdr.max_width_cells = settings.max_width_cells;
    hdr.group_count = ctx.group_count;
    hdr.segment_count = ctx.segment_count;
    hdr.filament_count = ctx.filament_count;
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
        const asitic::ConductorSegment& seg = *ctx.segments[i];
        const asitic::MetalLayer& met = settings.metals[seg.metal];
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

/// Look up the decomposition matching a geometry key.
int find_cache_slot(unsigned long long hash, const unsigned char* bytes, unsigned len) {
    for (int i = 0; i < kCacheSlots; ++i) {
        const CacheSlot& s = g_cache[i];
        if (s.valid && s.key_hash == hash && s.key_len == len &&
            __builtin_memcmp(s.key_bytes, bytes, len) == 0) {
            return i;
        }
    }
    return -1;
}

/// Reserve a cache slot for a new geometry and its modal data.
void insert_cache_slot(unsigned long long hash, unsigned char* key_bytes, unsigned key_len,
                       int group_count, int filament_count, int block_count, ModalBlock* blocks) {
    int victim = 0;
    for (int i = 0; i < kCacheSlots; ++i) {
        if (!g_cache[i].valid) {
            victim = i;
            break;
        }
        if (g_cache[i].last_used < g_cache[victim].last_used)
            victim = i;
    }
    if (g_cache[victim].valid)
        free_slot(g_cache[victim]);
    CacheSlot& dst = g_cache[victim];
    dst.valid = true;
    dst.last_used = ++g_clock;
    dst.key_hash = hash;
    dst.key_bytes = key_bytes;
    dst.key_len = key_len;
    dst.group_count = group_count;
    dst.filament_count = filament_count;
    dst.block_count = block_count;
    dst.blocks = blocks;
}
#endif

/// Group coupled filaments into independent blocks and record their offsets.
///
/// Partition F filaments into connected components based on non-orthogonality.
/// Outputs: block_count, block_offsets[0..block_count], block_filaments[0..F-1].
bool partition_blocks(int F, const FilDir* dirs, int& block_count, ScopedBuf<int>& block_offsets,
                      ScopedBuf<int>& block_filaments) {
    block_filaments = ScopedBuf<int>(static_cast<__SIZE_TYPE__>(F));
    if (!block_filaments)
        return false;

#if REASITIC_OPT_SPARSE_BLOCKS
    // Group filaments by unique undirected unit direction first (O(F * D),
    // where D = 2 on square spirals, 4 on octagons) then Union-Find on buckets.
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
            // Zero-length filament is orthogonal to everything -> singleton bucket.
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

/// Solve the independent filament blocks without reusing eigenmodes.
///
/// Block-sparse direct complex symmetric inversion path (no modal eigensolver).
/// Used when REASITIC_OPT_MODAL_CACHE==0 && REASITIC_OPT_SPARSE_BLOCKS==1, or
/// as a clean fallback when a block has degenerate R_dc <= 0.
bool solve_blocks_direct(int C, int block_count, const int* block_offsets,
                         const int* block_filaments, const asitic::Filament* filaments,
                         const FilDir* dirs, const double* R_dc, const double* L_self,
                         const int* fil_group, double omega, double* output_y, int output_stride,
                         asitic::WarningSink warnings) {
    for (int c = 0; c < C; ++c) {
        double* col = output_y + static_cast<__SIZE_TYPE__>(c) * output_stride * 2;
        for (int r = 0; r < C * 2; ++r)
            col[r] = 0.0;
    }

    for (int b = 0; b < block_count; ++b) {
        const int start = block_offsets[b];
        const int m = block_offsets[b + 1] - start;
        const int* bfils = block_filaments + start;

        ScopedBuf<double> Z(static_cast<__SIZE_TYPE__>(m) * static_cast<__SIZE_TYPE__>(m) * 2u,
                            true);
        if (!Z)
            return false;

        for (int c = 0; c < m; ++c) {
            const int fc = bfils[c];
            double* col = Z.ptr + static_cast<__SIZE_TYPE__>(c) * m * 2;
            col[c * 2] = R_dc[fc];
            col[c * 2 + 1] = omega * L_self[fc];
            for (int r = 0; r < c; ++r) {
                const int fr = bfils[r];
                double mutual = 0.0;
#if REASITIC_OPT_SPARSE_BLOCKS
                if (!is_orthogonal(dirs[fr], dirs[fc]))
#endif
                {
                    const char* message = nullptr;
                    if (asitic::segment_mutual(filaments[fr].values, filaments[fc].values, &mutual,
                                               &message) == -1) {
                        return false;
                    }
                    if (message)
                        warnings.emit(message);
                }
                col[r * 2] = 0.0;
                col[r * 2 + 1] = omega * mutual;
            }
        }

        if (!reasitic::portable_invert_symmetric(m, Z.ptr, false))
            return false;

        // Reduce upper-triangle symmetric Z^-1 into upper triangle of output_y.
        for (int c = 0; c < m; ++c) {
            const int gc = fil_group[bfils[c]];
            if (gc < 0)
                continue;
            const double* col = Z.ptr + static_cast<__SIZE_TYPE__>(c) * m * 2;
            double* diag_out = output_y + (static_cast<__SIZE_TYPE__>(gc) * output_stride + gc) * 2;
            diag_out[0] += col[c * 2];
            diag_out[1] += col[c * 2 + 1];
            for (int r = 0; r < c; ++r) {
                const int gr = fil_group[bfils[r]];
                if (gr < 0)
                    continue;
                const double re = col[r * 2];
                const double im = col[r * 2 + 1];
                if (gr == gc) {
                    diag_out[0] += re + re;
                    diag_out[1] += im + im;
                } else {
                    const int lo = gr < gc ? gr : gc;
                    const int hi = gr < gc ? gc : gr;
                    double* cell =
                        output_y + (static_cast<__SIZE_TYPE__>(hi) * output_stride + lo) * 2;
                    cell[0] += re;
                    cell[1] += im;
                }
            }
        }
    }

    for (int c = 0; c < C; ++c) {
        for (int r = 0; r <= c; ++r) {
            const double* upper =
                output_y + (static_cast<__SIZE_TYPE__>(c) * output_stride + r) * 2;
            if (!__builtin_isfinite(upper[0]) || !__builtin_isfinite(upper[1]))
                return false;
            if (r < c) {
                double* lower = output_y + (static_cast<__SIZE_TYPE__>(r) * output_stride + c) * 2;
                lower[0] = upper[0];
                lower[1] = upper[1];
            }
        }
    }
    return true;
}

} // namespace

namespace reasitic {

/// Discard all cached modal decompositions.
void clear_modal_inductance_cache() {
#if REASITIC_OPT_MODAL_CACHE
    for (int i = 0; i < kCacheSlots; ++i) {
        if (g_cache[i].valid)
            free_slot(g_cache[i]);
    }
    g_clock = 0;
#endif
    g_stats = {};
}

/// Return cache activity counters for diagnostics.
ModalCacheStats modal_inductance_cache_stats() {
    ModalCacheStats out = g_stats;
    unsigned entries = 0;
#if REASITIC_OPT_MODAL_CACHE
    for (int i = 0; i < kCacheSlots; ++i) {
        if (g_cache[i].valid)
            ++entries;
    }
#endif
    out.entries = entries;
    return out;
}

/// Attempt the optimized inductance solve and report whether it produced a result.
bool try_solve_inductance_fast(const asitic::InductanceContext& ctx,
                               const asitic::FilamentSettings& settings, int metal_count,
                               double frequency, double* output_y, int output_stride,
                               asitic::WarningSink warnings) {
    if (reference_numerics())
        return false;

#if !REASITIC_OPT_MODAL_CACHE && !REASITIC_OPT_SPARSE_BLOCKS
    (void)ctx;
    (void)settings;
    (void)metal_count;
    (void)frequency;
    (void)output_y;
    (void)output_stride;
    (void)warnings;
    return false;
#else
    if (!output_y || ctx.group_count <= 0 || ctx.segment_count <= 0 || ctx.filament_count <= 0 ||
        output_stride < ctx.group_count || metal_count <= 0 || !settings.metals || !ctx.segments ||
        !ctx.width_counts || !ctx.thickness_counts || !ctx.extra_segments ||
        !__builtin_isfinite(frequency) || frequency <= 0.0) {
        return false;
    }

    const int C = ctx.group_count;
    const int S = ctx.segment_count;
    const int F = ctx.filament_count;

    // Validate segment records and filament count consistency.
    int counted_filaments = 0;
    for (int s = 0; s < S; ++s) {
        if (!ctx.segments[s])
            return false;
        const int met = ctx.segments[s]->metal;
        if (met < 0 || met >= metal_count)
            return false;
        const int wc = ctx.width_counts[s];
        const int tc = ctx.thickness_counts[s];
        if (wc <= 0 || tc <= 0)
            return false;
        counted_filaments += wc * tc;
    }
    if (counted_filaments != F)
        return false;

    // Exact frequency scaling matching build/solver-sources/src/impedance.cpp.
    constexpr double tau = 0x1.921fb54442d18p+2;
    constexpr double nanosecond = 0x1.12e0be826d695p-30;
    const double omega = nanosecond * (tau * frequency);
    if (!__builtin_isfinite(omega))
        return false;

        // --- Fast Cache Lookup (REASITIC_OPT_MODAL_CACHE) ---
#if REASITIC_OPT_MODAL_CACHE
    ScopedBuf<unsigned char> key_bytes;
    unsigned key_len = 0;
    unsigned long long key_hash = 0;
    const bool have_key = build_cache_key(ctx, settings, key_bytes, key_len, key_hash);
    if (have_key) {
        const int slot = find_cache_slot(key_hash, key_bytes.ptr, key_len);
        if (slot >= 0) {
            CacheSlot& hit = g_cache[slot];
            hit.last_used = ++g_clock;
            ++g_stats.hits;
            g_stats.last_blocks = static_cast<unsigned>(hit.block_count);
            g_stats.last_filaments = static_cast<unsigned>(hit.filament_count);
            return evaluate_modal_blocks(hit.blocks, hit.block_count, hit.group_count, omega,
                                         output_y, output_stride);
        }
    }
#endif

    // Map each filament to its conductor group using the exact index rule of
    // build/solver-sources/src/impedance.cpp::reduce_filament_impedance.
    ScopedBuf<int> fil_group(static_cast<__SIZE_TYPE__>(F));
    if (!fil_group)
        return false;
    for (int f = 0; f < F; ++f)
        fil_group[f] = -1;
    {
        int row_base = 0;
        for (int g = 0; g < C; ++g) {
            if (g >= S || ctx.extra_segments[g] < 0 || g + ctx.extra_segments[g] >= S)
                return false;
            int cnt = ctx.width_counts[g] * ctx.thickness_counts[g];
            for (int k = 1; k <= ctx.extra_segments[g]; ++k) {
                cnt += ctx.width_counts[g + k] * ctx.thickness_counts[g + k];
            }
            if (cnt < 0 || row_base + cnt > F)
                return false;
            for (int r = 0; r < cnt; ++r)
                fil_group[row_base + r] = g;
            row_base += cnt;
        }
    }

    // Build all F filaments once and compute directions, R_dc, and L_self.
    ScopedBuf<asitic::Filament> filaments(static_cast<__SIZE_TYPE__>(F));
    ScopedBuf<FilDir> dirs(static_cast<__SIZE_TYPE__>(F));
    ScopedBuf<double> R_dc(static_cast<__SIZE_TYPE__>(F));
    ScopedBuf<double> L_self(static_cast<__SIZE_TYPE__>(F));
    if (!filaments || !dirs || !R_dc || !L_self)
        return false;

    constexpr double eps = 0x1.b7cdfd9d7bdbbp-34;
    bool all_positive_r = true;
    {
        int idx = 0;
        for (int s = 0; s < S; ++s) {
            const int wc = ctx.width_counts[s];
            const int tc = ctx.thickness_counts[s];
            const int n_seg = wc * tc;
            for (int ii = 0; ii < n_seg; ++ii) {
                asitic::Filament& a = filaments[idx];
                asitic::build_filament(*ctx.segments[s], a, ctx.origin, 0, (ii / tc) % wc, ii % tc,
                                       1, wc, tc, settings);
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
                if (!__builtin_isfinite(l_val) || !__builtin_isfinite(r_val))
                    return false;
                L_self[idx] = l_val;
                R_dc[idx] = r_val;
                if (!(r_val > 0.0))
                    all_positive_r = false;
                ++idx;
            }
        }
    }

    // Partition filaments into exact orthogonal connected components.
    int block_count = 0;
    ScopedBuf<int> block_offsets;
    ScopedBuf<int> block_filaments;
    if (!partition_blocks(F, dirs.ptr, block_count, block_offsets, block_filaments))
        return false;

    ++g_stats.misses;
    g_stats.last_blocks = static_cast<unsigned>(block_count);
    g_stats.last_filaments = static_cast<unsigned>(F);

#if REASITIC_OPT_MODAL_CACHE
    if (all_positive_r) {
        ModalBlock* blocks = static_cast<ModalBlock*>(
            calloc(static_cast<__SIZE_TYPE__>(block_count), sizeof(ModalBlock)));
        if (!blocks)
            return false;

        bool modal_ok = true;
        bool warning_emitted = false;
        ScopedBuf<int> group_map(static_cast<__SIZE_TYPE__>(C));
        if (!group_map) {
            free_modal_blocks(blocks, block_count);
            return false;
        }

        for (int b = 0; b < block_count && modal_ok; ++b) {
            const int start = block_offsets[b];
            const int m = block_offsets[b + 1] - start;
            const int* bfils = block_filaments.ptr + start;

            // Identify distinct conductor groups active in this block (strictly ascending).
            for (int g = 0; g < C; ++g)
                group_map[g] = -1;
            int cb = 0;
            for (int idx = 0; idx < m; ++idx) {
                const int g = fil_group[bfils[idx]];
                if (g >= 0 && group_map[g] == -1) {
                    group_map[g] = 1;
                    ++cb;
                }
            }
            if (cb == 0) {
                blocks[b].size = 0;
                blocks[b].active_count = 0;
                continue;
            }

            if (m == 1 && cb == 1) {
                ScopedBuf<int> active_groups(1u);
                if (!active_groups) {
                    modal_ok = false;
                    break;
                }
                for (int g = 0; g < C; ++g) {
                    if (group_map[g] == 1) {
                        active_groups[0] = g;
                        break;
                    }
                }
                blocks[b].size = 1;
                blocks[b].active_count = 1;
                blocks[b].direct_single = true;
                blocks[b].direct_r = R_dc[bfils[0]];
                blocks[b].direct_l = L_self[bfils[0]];
                blocks[b].active_groups = active_groups.release();
                continue;
            }

            ScopedBuf<int> active_groups(static_cast<__SIZE_TYPE__>(cb));
            ScopedBuf<double> inv_sqrt_r(static_cast<__SIZE_TYPE__>(m));
            ScopedBuf<int> local_group(static_cast<__SIZE_TYPE__>(m));
            ScopedBuf<double> A(static_cast<__SIZE_TYPE__>(m) * static_cast<__SIZE_TYPE__>(m));
            ScopedBuf<double> QT(static_cast<__SIZE_TYPE__>(m) * static_cast<__SIZE_TYPE__>(m));
            ScopedBuf<double> lambda(static_cast<__SIZE_TYPE__>(m));
            ScopedBuf<double> U(static_cast<__SIZE_TYPE__>(cb) * static_cast<__SIZE_TYPE__>(m),
                                true);
            if (!active_groups || !inv_sqrt_r || !local_group || !A || !QT || !lambda || !U) {
                modal_ok = false;
                break;
            }

            int pos = 0;
            for (int g = 0; g < C; ++g) {
                if (group_map[g] == 1) {
                    group_map[g] = pos;
                    active_groups[pos++] = g;
                }
            }
            for (int idx = 0; idx < m; ++idx) {
                const int f = bfils[idx];
                inv_sqrt_r[idx] = 1.0 / sqrt(R_dc[f]);
                const int g = fil_group[f];
                local_group[idx] = g >= 0 ? group_map[g] : -1;
            }

            // Fill lower triangle of real symmetric A_b = D_b * L_b * D_b.
            for (int r = 0; r < m; ++r) {
                const int fr = bfils[r];
                const double dr = inv_sqrt_r[r];
                double* row_r = A.ptr + static_cast<__SIZE_TYPE__>(r) * m;
                for (int c = 0; c < r; ++c) {
                    const int fc = bfils[c];
                    double mutual = 0.0;
#if REASITIC_OPT_SPARSE_BLOCKS
                    if (!is_orthogonal(dirs[fc], dirs[fr]))
#endif
                    {
                        // Match original upper-triangle call order (min_fil, max_fil).
                        const int f_lo = fc < fr ? fc : fr;
                        const int f_hi = fc < fr ? fr : fc;
                        const char* message = nullptr;
                        if (asitic::segment_mutual(filaments[f_lo].values, filaments[f_hi].values,
                                                   &mutual, &message) == -1) {
                            free_modal_blocks(blocks, block_count);
                            return false;
                        }
                        if (message) {
                            warning_emitted = true;
                            warnings.emit(message);
                        }
                    }
                    row_r[c] = (dr * inv_sqrt_r[c]) * mutual;
                }
                row_r[r] = (dr * dr) * L_self[fr];
            }

            if (!symmetric_eigen(m, A.ptr, lambda.ptr, QT.ptr)) {
                modal_ok = false;
                break;
            }

            // Build compressed projection U_b = S_b^T * D_b * Q_b (C_b x m, row-major).
            // Row k of QT is column k of Q_b.
            for (int k = 0; k < m; ++k) {
                const double* qk = QT.ptr + static_cast<__SIZE_TYPE__>(k) * m;
                for (int idx = 0; idx < m; ++idx) {
                    const int p = local_group[idx];
                    if (p >= 0) {
                        U[p * m + k] += inv_sqrt_r[idx] * qk[idx];
                    }
                }
            }

            blocks[b].size = m;
            blocks[b].active_count = cb;
            blocks[b].active_groups = active_groups.release();
            blocks[b].lambda = lambda.release();
            blocks[b].U = U.release();
        }

        if (modal_ok) {
            const bool eval_ok =
                evaluate_modal_blocks(blocks, block_count, C, omega, output_y, output_stride);
            if (eval_ok && have_key && !warning_emitted) {
                insert_cache_slot(key_hash, key_bytes.release(), key_len, C, F, block_count,
                                  blocks);
                return true;
            }
            free_modal_blocks(blocks, block_count);
            return eval_ok;
        }
        free_modal_blocks(blocks, block_count);
    }
#endif

    // Direct block-sparse complex symmetric inversion (used when MODAL_CACHE==0
    // or as fallback if a block has non-positive R_dc or eigen bailout).
    return solve_blocks_direct(C, block_count, block_offsets.ptr, block_filaments.ptr,
                               filaments.ptr, dirs.ptr, R_dc.ptr, L_self.ptr, fil_group.ptr, omega,
                               output_y, output_stride, warnings);
#endif
}

} // namespace reasitic
