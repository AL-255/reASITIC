#include "extended_real.hpp"
extern "C" {
void* calloc(__SIZE_TYPE__, __SIZE_TYPE__);
void free(void*);
}
#include "asitic/impedance.hpp"
#include "asitic/numerics.hpp"

namespace asitic {
/// Fill the filament impedance matrix with conductor losses and inductive coupling.
bool fill_filament_impedance(ComplexMatrixView out, const InductanceContext& ctx,
                             const FilamentSettings& settings, WarningSink warnings) {
    using x87::binary64;
    const AsiticReal tau = AsiticReal(0x1.921fb54442d18p+2L);
    const AsiticReal nanosecond = AsiticReal(0x1.12e0be826d695p-30L);
    const AsiticReal eps = AsiticReal(0x1.b7cdfd9d7bdbbp-34L);
    const double omega = binary64(nanosecond * binary64(tau * ctx.frequency));
    int total_filaments = 0;
    for (int i = 0; i < ctx.segment_count; ++i)
        total_filaments += ctx.width_counts[i] * ctx.thickness_counts[i];
    static Filament static_cache[1024];

    struct FilamentCacheGuard {
        Filament* heap = nullptr;

        /// Release the optional heap cache on every exit from the impedance fill.
        ~FilamentCacheGuard() {
            free(heap);
        }
    } cache_guard;

    Filament* cached = static_cache;
    if (total_filaments > 1024) {
        cache_guard.heap = static_cast<Filament*>(
            calloc(static_cast<__SIZE_TYPE__>(total_filaments), sizeof(Filament)));
        cached = cache_guard.heap;
    }
    const bool use_cache = cached != nullptr;
    if (use_cache) {
        int idx = 0;
        for (int i = 0; i < ctx.segment_count; ++i) {
            const int ni = ctx.width_counts[i] * ctx.thickness_counts[i];
            for (int ii = 0; ii < ni; ++ii) {
                build_filament(*ctx.segments[i], cached[idx++], ctx.origin, 0,
                               (ii / ctx.thickness_counts[i]) % ctx.width_counts[i],
                               ii % ctx.thickness_counts[i], 1, ctx.width_counts[i],
                               ctx.thickness_counts[i], settings);
            }
        }
    }
    int row_base = 0;
    for (int i = 0; i < ctx.segment_count; ++i) {
        const int ni = ctx.width_counts[i] * ctx.thickness_counts[i];
        for (int ii = 0; ii < ni; ++ii) {
            const int row = row_base + ii;
            Filament local_a;
            if (!use_cache)
                build_filament(*ctx.segments[i], local_a, ctx.origin, 0,
                               (ii / ctx.thickness_counts[i]) % ctx.width_counts[i],
                               ii % ctx.thickness_counts[i], 1, ctx.width_counts[i],
                               ctx.thickness_counts[i], settings);
            const Filament& a = use_cache ? cached[row] : local_a;
            {
                const AsiticReal length = distance(a.values + 3, a.values);
                double inductance = 0;
                AsiticReal resistance = 0;
                if (eps < length) {
                    const AsiticReal width = a.values[6], thick = a.values[7];
                    const AsiticReal sum = width + thick;
                    inductance = binary64(
                        (length * AsiticReal(0x1.a36e2eb1c432dp-13L)) *
                        ((x87::log((length + length) / sum) + AsiticReal(0x1.004039abf3387p-1L)) +
                         sum / (length * AsiticReal(3.0L))));
                    resistance = ((length / width) * settings.metals[a.metal].resistance) *
                                 ctx.thickness_counts[i];
                }
                out.at(row, row) = {binary64(resistance),
                                    binary64(static_cast<AsiticReal>(omega) * inductance)};
            }
            int column_base = row_base;
            for (int j = i; j < ctx.segment_count; ++j) {
                const int nj = ctx.width_counts[j] * ctx.thickness_counts[j];
                const int jj_start = (j == i) ? (ii + 1) : 0;
                for (int jj = jj_start; jj < nj; ++jj) {
                    const int col = column_base + jj;
                    Filament local_b;
                    if (!use_cache)
                        build_filament(*ctx.segments[j], local_b, ctx.origin, 0,
                                       (jj / ctx.thickness_counts[j]) % ctx.width_counts[j],
                                       jj % ctx.thickness_counts[j], 1, ctx.width_counts[j],
                                       ctx.thickness_counts[j], settings);
                    const Filament& b = use_cache ? cached[col] : local_b;
                    double mutual;
                    const char* message = nullptr;
                    if (segment_mutual(a.values, b.values, &mutual, &message) == -1) {
                        warnings.emit("Error:  CalcMutInd error.");
                        return false;
                    }
                    if (message)
                        warnings.emit(message);
                    out.at(row, col) = {0.0, binary64(static_cast<AsiticReal>(omega) * mutual)};
                }
                column_base += nj;
            }
        }
        row_base += ni;
    }
    return true;
}

/// Sum each filament block into the corresponding pair of conductor groups.
void reduce_filament_impedance(ComplexMatrixView full, ComplexMatrixView reduced,
                               const InductanceContext& ctx) {
    using x87::binary64;
    int row_base = 0, rows = 0;
    /// Count all width and thickness slices in a conductor group.
    const auto group_size = [&](int group) {
        int count = ctx.width_counts[group] * ctx.thickness_counts[group];
        for (int k = 1; k <= ctx.extra_segments[group]; ++k)
            count += ctx.width_counts[group + k] * ctx.thickness_counts[group + k];
        return count;
    };
    for (int i = 0; i < ctx.group_count; ++i) {
        row_base += rows;
        int col_base = 0, cols = 0;
        for (int j = 0; j < ctx.group_count; ++j) {
            col_base += cols;
            ComplexValue& value = reduced.at(i, j);
            value = {0.0, 0.0};
            rows = group_size(i);
            cols = group_size(j);
            for (int r = 0; r < rows; ++r)
                for (int c = 0; c < cols; ++c) {
                    const int row = row_base + r, col = col_base + c;
                    const auto& input = row > col ? full.at(col, row) : full.at(row, col);
                    value.real = binary64(static_cast<AsiticReal>(value.real) + input.real);
                    value.imag = binary64(static_cast<AsiticReal>(value.imag) + input.imag);
                }
        }
    }
}
} // namespace asitic
