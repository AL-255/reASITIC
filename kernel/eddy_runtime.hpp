#pragma once
#include "engine.hpp"
#include "asitic/eddy.hpp"

namespace reasitic {
struct EddySession {
    asitic::GreenIntegrationState state;
    asitic::GreenIntegrationWorkspace workspace;
    asitic::WarningSink warnings;
    int mode, layer_count, indices[2];
    unsigned evaluations, limit, status[8];
    bool exceeded;
    unsigned long long sample_hash, value_hash;
};

class EddyScope {
    EddySession* session;
    EddySession* previous;

  public:
    /// Install a temporary eddy-current session for callback dispatch.
    explicit EddyScope(EddySession*);

    /// Restore the prior session and free the temporary one.
    ~EddyScope();
};

/// Validate layer selection and configure integration limits and callbacks.
bool configure_eddy(EddySession&, const EngineView&, int mode, int count, int first, int second,
                    int budget);

/// Build the legacy eddy options for the selected shape type.
asitic::EddyRunOptions eddy_options(EddySession&, const EngineView&, int shape_kind = -1);

/// Append integration counters and layer settings to the JSON result.
char* eddy_metadata(char*, const EddySession&);
} // namespace reasitic
