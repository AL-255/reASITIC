#pragma once
// Compile-time optimization switches for reASITIC (all enabled by default).
// Override any switch with -DREASITIC_OPT_<NAME>=0 at compile time.
// All runtime fast paths are additionally bypassed when
// reasitic::reference_numerics() is true so reference x87/SoftReal paths
// remain bit-exact.

#ifndef REASITIC_OPT_SIMD
#define REASITIC_OPT_SIMD 1
#endif

#ifndef REASITIC_OPT_SPARSE_BLOCKS
#define REASITIC_OPT_SPARSE_BLOCKS 1
#endif

#ifndef REASITIC_OPT_MODAL_CACHE
#define REASITIC_OPT_MODAL_CACHE 1
#endif

#ifndef REASITIC_OPT_POTENTIAL_SPLINE
#define REASITIC_OPT_POTENTIAL_SPLINE 1
#endif

#ifndef REASITIC_OPT_ACTIVE_METALS
#define REASITIC_OPT_ACTIVE_METALS 1
#endif

#ifndef REASITIC_OPT_SPARSE_SOLVER
#define REASITIC_OPT_SPARSE_SOLVER 1
#endif

#ifndef REASITIC_OPT_COMPACT_JSON
#define REASITIC_OPT_COMPACT_JSON 1
#endif
