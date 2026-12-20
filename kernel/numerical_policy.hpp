#pragma once

namespace reasitic {
/// Check whether the solver uses historical arithmetic.
bool reference_numerics();

/// Check whether enhanced physics is active for this solve.
bool physics_mode();

class ReferenceNumericsScope {
    bool saved;

  public:
    /// Save the current reference setting and apply a temporary override.
    explicit ReferenceNumericsScope(bool enabled = true);

    /// Restore the previous arithmetic policy.
    ~ReferenceNumericsScope();

    /// Prevent duplicate restoration of the saved state.
    ReferenceNumericsScope(const ReferenceNumericsScope&) = delete;

    /// Disallow replacing the saved state by assignment.
    ReferenceNumericsScope& operator=(const ReferenceNumericsScope&) = delete;
};

class PhysicsModeScope {
    bool saved;
    bool saved_explicit;

  public:
    /// Temporarily override physics mode and suppress environment lookup.
    explicit PhysicsModeScope(bool enabled = true);

    /// Restore both the physics setting and its explicit override state.
    ~PhysicsModeScope();

    /// Prevent duplicate restoration of the saved state.
    PhysicsModeScope(const PhysicsModeScope&) = delete;

    /// Disallow replacing the saved state by assignment.
    PhysicsModeScope& operator=(const PhysicsModeScope&) = delete;
};
} // namespace reasitic
