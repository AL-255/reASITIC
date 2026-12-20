#include "extended_real.hpp"
#ifdef __EMSCRIPTEN__
#include "folded_network.hpp"
#include "numerical_policy.hpp"
#endif
#include "asitic/node_equations.hpp"
#include "asitic/legacy_complex.hpp"

namespace asitic::lapack {
/// Apply the pivot sequence to matrix rows in the specified traversal order.
void swap_general_rows(int columns, ComplexMatrixView a, int first, int last, const int* pivots,
                       int inc) {
    if (inc == 0)
        return;
    int index = inc < 0 ? 1 + (1 - last) * inc : first;
    for (int i = inc < 0 ? last : first; inc < 0 ? i >= first : i <= last;
         i += inc < 0 ? -1 : 1, index += inc) {
        const int p = pivots[index - 1];
        if (p != i)
            swap(columns, &a.at(i - 1, 0), a.stride, &a.at(p - 1, 0), a.stride);
    }
}

/// Solve for one or more right-hand sides using a pivoted LU factorization.
int solve_general(int n, int nrhs, ComplexMatrixView lu, const int* pivots, ComplexMatrixView rhs) {
    const int error = n < 0                          ? 2
                      : nrhs < 0                     ? 3
                      : lu.stride < (n > 1 ? n : 1)  ? 5
                      : rhs.stride < (n > 1 ? n : 1) ? 8
                                                     : 0;
    if (error) {
        argument_error("ZGETRS", error);
        return -error;
    }
    if (n == 0 || nrhs == 0)
        return 0;
    swap_general_rows(nrhs, rhs, 1, n, pivots, 1);
    const ComplexValue unit{1, 0};
    solve_triangular(n, nrhs, unit, lu, false, false, true, rhs);
    solve_triangular(n, nrhs, unit, lu, false, true, false, rhs);
    return 0;
}
} // namespace asitic::lapack

namespace asitic {
namespace {
using x87::binary64;

/// Subtract complex cells with a binary64 store for each component.
ComplexValue difference(ComplexValue a, ComplexValue b) {
    return {binary64(static_cast<AsiticReal>(a.real) - b.real),
            binary64(static_cast<AsiticReal>(a.imag) - b.imag)};
}

/// Add complex cells with a binary64 store for each component.
ComplexValue sum(ComplexValue a, ComplexValue b) {
    return {binary64(static_cast<AsiticReal>(a.real) + b.real),
            binary64(static_cast<AsiticReal>(a.imag) + b.imag)};
}

/// Allocate and clear a complex scratch array.
ComplexValue* zero_array(int n, SolverMemory memory) {
    auto* p = static_cast<ComplexValue*>(memory.arrays.get(static_cast<unsigned>(n) * 16u));
    for (int i = 0; i < n; ++i)
        p[i] = {0, 0};
    return p;
}
} // namespace

/// Multiply a column-major network matrix by a complex vector.
void network_matrix_vector(const ComplexValue* matrix, const ComplexValue* x, ComplexValue* out,
                           int n) {
    for (int i = 0; i < n; ++i) {
        out[i] = {0, 0};
        for (int j = 0; j < n; ++j) {
            const auto a = matrix[i * n + j], b = x[j];
            const AsiticReal real =
                static_cast<AsiticReal>(a.real) * b.real - static_cast<AsiticReal>(a.imag) * b.imag;
            const AsiticReal imag =
                static_cast<AsiticReal>(b.real) * a.imag + static_cast<AsiticReal>(a.real) * b.imag;
            out[i] = {binary64(real + out[i].real), binary64(imag + out[i].imag)};
        }
    }
}

/// Add two node vectors element by element.
void add_network_vectors(const ComplexValue* a, const ComplexValue* b, ComplexValue* out, int n) {
    for (int i = 0; i < n; ++i)
        out[i] = sum(a[i], b[i]);
}

/// Subtract the second node vector from the first.
void subtract_network_vectors(const ComplexValue* a, const ComplexValue* b, ComplexValue* out,
                              int n) {
    for (int i = 0; i < n; ++i)
        out[i] = difference(a[i], b[i]);
}

/// Add corresponding cells of two square network matrices.
void add_network_matrices(const ComplexValue* a, const ComplexValue* b, ComplexValue* out, int n) {
    for (int i = 0; i < n; ++i)
        for (int j = 0; j < n; ++j)
            out[j * n + i] = sum(a[j * n + i], b[j * n + i]);
}

/// Difference neighboring columns and then rows to convert branch terms to nodal form.
void difference_network_matrix(const ComplexValue* a, ComplexValue* out, int n) {
    for (int j = n - 1; j > 0; --j)
        for (int i = 0; i < n; ++i)
            out[j * n + i] = difference(a[j * n + i], a[(j - 1) * n + i]);
    for (int i = 0; i < n; ++i)
        out[i] = a[i];
    for (int i = n - 1; i > 0; --i)
        for (int j = 0; j < n; ++j)
            out[j * n + i] = difference(out[j * n + i], out[j * n + i - 1]);
}

/// Subtract the preceding entry in place while preserving the first element.
void backward_network_difference(ComplexValue* a, int n) {
    for (int i = n - 1; i > 0; --i)
        a[i] = difference(a[i], a[i - 1]);
}

/// Subtract the following entry in place while preserving the last element.
void forward_network_difference(ComplexValue* a, int n) {
    for (int i = 0; i < n - 1; ++i)
        a[i] = difference(a[i], a[i + 1]);
}

/// Factor the node matrix in place and report a failed pivot.
bool factor_network_matrix(ComplexValue* a, int* pivots, int n, WarningSink warnings) {
    const int info = lapack::factor_general(n, n, {a, n}, pivots);
    if (info)
        warnings.emit("Error:  Error in factoring matrix.");
    return info == 0;
}

/// Back-solve the factored node system and report solver errors.
int solve_network_matrix(ComplexValue* a, ComplexValue* b, const int* pivots, int n, int nrhs,
                         WarningSink warnings) {
    if (lapack::solve_general(n, nrhs, {a, n}, pivots, {b, n}))
        warnings.emit("Error:  Error in back-solve routine.");
    return 0;
}

/// Solve the folded node equations for both endpoint drives to obtain port admittances.
bool solve_node_equations(ComplexValue* cap, const ComplexValue* ind, int n,
                          TwoPortAdmittance& output, SolverMemory memory,
                          const NodeEquationOptions& o) {
#ifdef __EMSCRIPTEN__
    if (!reasitic::reference_numerics())
        return reasitic::solve_portable_folded_nodes(cap, ind, n, output, o);
#endif

    if (o.progress) {
        char message[128];
        o.format(message, "Solving node equations...(%dx%d)", n, n);
        o.warnings.emit(message);
    }
    auto* pivots = static_cast<int*>(memory.arrays.get(static_cast<unsigned>(n) * 4u));
    auto* lu = zero_array(n * n, memory);
    auto* drive = zero_array(n, memory);
    auto* bias = zero_array(n, memory);
    auto* current = zero_array(n, memory);
    auto* rhs = zero_array(n, memory);
    /// Free factorization and drive buffers on exit.
    const auto release = [&]() {
        memory.put(lu);
        memory.put(drive);
        memory.put(bias);
        memory.put(current);
        memory.put(rhs);
        memory.put(pivots);
    };
    if (!lu || !drive || !bias || !current || !rhs || !pivots) {
        o.warnings.emit("Error 401:  Out of memory.");
        release();
        return false;
    }
    for (int i = 0; i < n; ++i) {
        ComplexValue acc{0, 0};
        for (int j = 0; j < n; ++j) {
            auto& v = cap[j * n + i];
            acc = sum(acc, v);
            if (i != j)
                v = {binary64(-static_cast<AsiticReal>(v.real)),
                     binary64(-static_cast<AsiticReal>(v.imag))};
        }
        cap[i * n + i] = acc;
    }
    if (o.snapshot)
        o.snapshot("Ycap.out", {cap, n}, n, o.snapshot_user);
    difference_network_matrix(ind, lu, n);
    add_network_matrices(cap, lu, lu, n);
    factor_network_matrix(lu, pivots, n, o.warnings);
    for (int i = 0; i < n; ++i)
        bias[i] = drive[i] = {0, 0};
    drive[0] = {1, 0};
    bias[n - 1] = {0, 0};
    /// Solve the current excitation and recover the branch currents.
    const auto run = [&]() {
        network_matrix_vector(ind, bias, rhs, n);
        backward_network_difference(rhs, n);
        add_network_vectors(rhs, drive, rhs, n);
        solve_network_matrix(lu, rhs, pivots, n, 1, o.warnings);
        const auto first = rhs[0];
        forward_network_difference(rhs, n);
        subtract_network_vectors(rhs, bias, rhs, n);
        network_matrix_vector(ind, rhs, current, n);
        return first;
    };
    const auto a = run();
    const ComplexValue c{binary64(-static_cast<AsiticReal>(current[n - 1].real)),
                         binary64(-static_cast<AsiticReal>(current[n - 1].imag))};
    drive[0] = {0, 0};
    bias[n - 1] = {1, 0};
    const auto b = run();
    const ComplexValue d{binary64(-static_cast<AsiticReal>(current[n - 1].real)),
                         binary64(-static_cast<AsiticReal>(current[n - 1].imag))};
    release();
    output.y22 = legacy::divide(1., a);
    const AsiticReal real =
        (static_cast<AsiticReal>(a.real) * d.real - static_cast<AsiticReal>(a.imag) * d.imag) -
        (static_cast<AsiticReal>(c.real) * b.real - static_cast<AsiticReal>(c.imag) * b.imag);
    const AsiticReal imag =
        (static_cast<AsiticReal>(d.real) * a.imag + static_cast<AsiticReal>(a.real) * d.imag) -
        (static_cast<AsiticReal>(b.real) * c.imag + static_cast<AsiticReal>(c.real) * b.imag);
    output.y11 = legacy::divide(ComplexValue{binary64(real), binary64(imag)}, a);
    output.y12 = output.y21 =
        legacy::divide(ComplexValue{binary64(-static_cast<AsiticReal>(b.real)),
                                    binary64(-static_cast<AsiticReal>(b.imag))},
                       a);
    return true;
}
} // namespace asitic
