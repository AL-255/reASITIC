#pragma once
#include "asitic/node_equations.hpp"

namespace reasitic {
/// Reduce the folded chain to two ports, reusing cap for the nodal capacitance block.
/// Return false if the endpoint equations do not yield finite admittances.
bool solve_portable_folded_nodes(asitic::ComplexValue* cap, const asitic::ComplexValue* ind, int n,
                                 asitic::TwoPortAdmittance& ports,
                                 const asitic::NodeEquationOptions& options);
} // namespace reasitic
