#pragma once

namespace reasitic {
/// Decide the far-field cutoff using exact dyadic geometry.
bool gmd_farfield_exact(double, double, double, double, double, double);

/// Refine the center separation until it rounds reliably to binary64.
double geometry_radius_big(double, double);

/// Evaluate the nonnegative QUADPACK error ratio raised to the three-halves power.
double error_power_stable(double);

/// Refine the three-halves power until binary64 rounding is determined.
double error_power_big(double);

struct GeometricMeanDistance {
    double distance;
    int cancellation_bits;
    bool reliable;
    int precision_bits;
};

/// Increase precision until the rectangular integral survives cancellation.
///
/// Same rectangular cross-section integral, evaluated with software binary128
/// and adaptive arbitrary precision, with a single binary64 result store.
/// No host libm or x87 calls.
GeometricMeanDistance geometric_mean_distance_big(double, double, double, double, double, double);

/// Compute the geometric mean distance between two rectangular cross sections.
/// The result includes the working precision, cancellation estimate and reliability flag.
GeometricMeanDistance geometric_mean_distance(double, double, double, double, double, double);
} // namespace reasitic
