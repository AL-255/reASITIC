#pragma once
namespace reasitic {
bool reference_numerics();
bool physics_mode();
class ReferenceNumericsScope {
    bool saved;
public:
    explicit ReferenceNumericsScope(bool enabled=true);
    ~ReferenceNumericsScope();
    ReferenceNumericsScope(const ReferenceNumericsScope&)=delete;
    ReferenceNumericsScope& operator=(const ReferenceNumericsScope&)=delete;
};
class PhysicsModeScope {
    bool saved;
    bool saved_explicit;
public:
    explicit PhysicsModeScope(bool enabled=true);
    ~PhysicsModeScope();
    PhysicsModeScope(const PhysicsModeScope&)=delete;
    PhysicsModeScope& operator=(const PhysicsModeScope&)=delete;
};
}
