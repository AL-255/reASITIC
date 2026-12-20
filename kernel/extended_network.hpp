#pragma once
#include "asitic/extended_node.hpp"

namespace reasitic {
/// Solve the extended chain and optionally record its current and voltage profiles.
/// On failure, emit a warning and mark all four port admittances as NaN.
void solve_portable_extended_nodes(const asitic::ComplexMatrix& cap,
                                   const asitic::ComplexMatrix& impedance,
                                   asitic::TwoPortAdmittance& ports, asitic::SolverMemory memory,
                                   const asitic::ExtendedNodeOptions& options);
} // namespace reasitic
