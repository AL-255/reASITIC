#include "numerical_policy.hpp"
#ifndef __EMSCRIPTEN__
extern "C" char* getenv(const char*);
extern "C" int atoi(const char*);
#endif
namespace {
bool reference_mode=false;
bool physics_enabled=false;
bool physics_explicit=false;
bool resolve_physics_mode(){
    if(reference_mode)return false;
#ifndef __EMSCRIPTEN__
    if(!physics_explicit){
        physics_explicit=true;
        if(const char* env=getenv("REASITIC_PHYSICS_MODE"))physics_enabled=atoi(env)!=0;
    }
#endif
    return physics_enabled;
}
}
namespace reasitic {
bool reference_numerics(){return reference_mode;}
bool physics_mode(){return resolve_physics_mode();}
ReferenceNumericsScope::ReferenceNumericsScope(bool enabled):saved(reference_mode){reference_mode=enabled;}
ReferenceNumericsScope::~ReferenceNumericsScope(){reference_mode=saved;}
PhysicsModeScope::PhysicsModeScope(bool enabled):saved(physics_enabled),saved_explicit(physics_explicit){
    physics_enabled=enabled;physics_explicit=true;
}
PhysicsModeScope::~PhysicsModeScope(){physics_enabled=saved;physics_explicit=saved_explicit;}
}
// Explicit diagnostic boundary for retained original arithmetic and matrix
// dimensions. Production uses guarded integrals and consistent node dimensions.
extern "C" void set_reference_numerics(int enabled){reference_mode=enabled!=0;}
extern "C" void set_physics_mode(int enabled){physics_enabled=enabled!=0;physics_explicit=true;}
