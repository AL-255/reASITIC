#pragma once
#include "asitic/potential.hpp"
#include "asitic/potential_tables.hpp"

namespace reasitic {
/// The same layered Green model in binary64 arithmetic. Historical instruction
/// rounding remains available through the explicit reference-numerics boundary.
void generate_portable_potential_tables(int source, int target,
                                        const asitic::PotentialTableGeometry& geometry,
                                        asitic::PotentialTableOutput output,
                                        asitic::SolverMemory memory, asitic::WarningSink status);

/// Ewald open-wafer low-k Hankel integral for physics_mode() contact potentials.
asitic::ComplexValue portable_potential_low_k(const asitic::PotentialContact& a,
                                              const asitic::PotentialContact& b,
                                              const asitic::PotentialGeometry& geometry);
} // namespace reasitic
