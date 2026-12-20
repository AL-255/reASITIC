// In-memory files for the original Green-table cache protocol. Enable only
// when an embedding caller explicitly requests reuse. Each arithmetic mode
// owns an isolated bounded LRU pool; the filename's rounded frequency is never
// the key. The Green-table FNV-1a hash is computed once per write and reused.
constexpr unsigned max_memo_slots = 16u;
constexpr unsigned max_memo_pool_bytes = 64u * 1024u * 1024u;

struct PotentialMemoKey {
    int nx, ny, metals, layers;
    double frequency, chip_x, chip_y;
    unsigned char metal[32 * 236], substrate[32 * 40];
};

struct PotentialMemoEntry {
    PotentialMemoKey key;
    unsigned char* data;
    unsigned size;
    unsigned long long last_used, table_hash;
    bool valid, has_hash;
};

struct PotentialMemoPool {
    PotentialMemoEntry entries[max_memo_slots];
    unsigned total_bytes;
};

PotentialMemoPool potential_pools[3]{};
bool potential_memo_enabled = false;
unsigned potential_memo_hits = 0, potential_memo_misses = 0, potential_memo_writes = 0;
unsigned long long potential_memo_tick = 0;

/// Fold a byte range into a running 64-bit FNV-1a hash.
inline unsigned long long fnv1a_bytes(const unsigned char* data, unsigned bytes,
                                      unsigned long long hash = 14695981039346656037ULL) {
    for (unsigned i = 0; i < bytes; ++i) {
        hash ^= data[i];
        hash *= 1099511628211ULL;
    }
    return hash;
}

struct PotentialMemoFile {
    PotentialMemoKey key{};
    PotentialMemoPool* pool = nullptr;
    PotentialMemoEntry* active_entry = nullptr;
    unsigned char* pending = nullptr;
    unsigned position = 0, capacity = 0, header_bytes = 0;
    bool writing = false, failed = false, enabled = false;

    /// Build a potential table key from the stack, frequency and grid parameters.
    PotentialMemoFile(const reasitic::EngineView& engine, double frequency, double x, double y,
                      int nx, int ny) {
        const unsigned long long pairs =
            static_cast<unsigned long long>(engine.metal_count) * (engine.metal_count + 1) / 2;
        const unsigned long long cells =
            (static_cast<unsigned long long>(nx) + 1) * (static_cast<unsigned long long>(ny) + 1) +
            2ULL * nx + 2ULL * ny;
        const unsigned header = 16u + static_cast<unsigned>(engine.substrate_count) * 40u +
                                static_cast<unsigned>(engine.metal_count) * 236u;
        const unsigned long long total = header + pairs * cells * 16ULL;
        // Production uses a consistent rectangular layout. The historical
        // diagnostic still needs padding not represented by the file protocol.
        enabled = potential_memo_enabled && (nx == ny || !reasitic::reference_numerics()) &&
                  total <= max_memo_pool_bytes;
        if (!enabled)
            return;
        capacity = static_cast<unsigned>(total);
        header_bytes = header;
        key.nx = nx;
        key.ny = ny;
        key.metals = engine.metal_count;
        key.layers = engine.substrate_count;
        key.frequency = frequency;
        key.chip_x = x;
        key.chip_y = y;
        __builtin_memcpy(key.metal, engine.metals,
                         static_cast<unsigned>(engine.metal_count) * 236u);
        __builtin_memcpy(key.substrate, engine.substrate,
                         static_cast<unsigned>(engine.substrate_count) * 40u);
        pool =
            &potential_pools[reasitic::reference_numerics() ? 2
                                                            : (reasitic::physics_mode() ? 1 : 0)];
    }

    /// Free any write buffer that was never committed.
    ~PotentialMemoFile() {
        free(pending);
    }

    /// Release a cached table and deduct its storage from the pool.
    static void evict_entry(PotentialMemoPool& p, PotentialMemoEntry& e) {
        if (!e.valid)
            return;
        free(e.data);
        if (p.total_bytes >= e.size)
            p.total_bytes -= e.size;
        else
            p.total_bytes = 0;
        e = {};
    }

    /// Find the least recently used valid table for eviction.
    static PotentialMemoEntry* find_lru(PotentialMemoPool& p) {
        PotentialMemoEntry* oldest = nullptr;
        for (unsigned i = 0; i < max_memo_slots; ++i) {
            auto& e = p.entries[i];
            if (e.valid && (!oldest || e.last_used < oldest->last_used))
                oldest = &e;
        }
        return oldest;
    }

    /// Look up a readable table or begin buffering a replacement.
    static void* open(const char*, const char* mode, void* user) {
        auto& file = *static_cast<PotentialMemoFile*>(user);
        file.position = 0;
        if (*mode == 'r') {
            file.writing = false;
            file.active_entry = nullptr;
            for (unsigned i = 0; i < max_memo_slots; ++i) {
                auto& e = file.pool->entries[i];
                if (e.valid && __builtin_memcmp(&file.key, &e.key, sizeof(file.key)) == 0) {
                    e.last_used = ++potential_memo_tick;
                    file.active_entry = &e;
                    ++potential_memo_hits;
                    return &file;
                }
            }
            ++potential_memo_misses;
            return nullptr;
        }
        free(file.pending);
        file.pending = static_cast<unsigned char*>(calloc(1, file.capacity));
        file.writing = true;
        file.failed = !file.pending;
        return file.pending ? &file : nullptr;
    }

    /// Copy complete records from the active table and advance the cursor.
    static unsigned read(void* data, unsigned size, unsigned count, void* handle, void*) {
        auto& file = *static_cast<PotentialMemoFile*>(handle);
        if (!size || !file.active_entry || file.position > file.active_entry->size)
            return 0;
        const unsigned available = (file.active_entry->size - file.position) / size;
        if (count > available)
            count = available;
        __builtin_memcpy(data, file.active_entry->data + file.position, size * count);
        file.position += size * count;
        return count;
    }

    /// Append records to the pending table within the cache budget.
    static unsigned write(const void* data, unsigned size, unsigned count, void* handle, void*) {
        auto& file = *static_cast<PotentialMemoFile*>(handle);
        if (!size || file.position > file.capacity ||
            count > (file.capacity - file.position) / size) {
            file.failed = true;
            return 0;
        }
        __builtin_memcpy(file.pending + file.position, data, size * count);
        file.position += size * count;
        return count;
    }

    /// Publish a completed write and evict older tables as needed.
    static int close(void* handle, void*) {
        auto& file = *static_cast<PotentialMemoFile*>(handle);
        if (file.writing && !file.failed && file.position == file.capacity) {
            auto& p = *file.pool;
            PotentialMemoEntry* target = nullptr;
            for (unsigned i = 0; i < max_memo_slots; ++i) {
                if (p.entries[i].valid &&
                    __builtin_memcmp(&file.key, &p.entries[i].key, sizeof(file.key)) == 0) {
                    target = &p.entries[i];
                    evict_entry(p, *target);
                    break;
                }
            }
            while (p.total_bytes + file.capacity > max_memo_pool_bytes) {
                auto* victim = find_lru(p);
                if (!victim)
                    break;
                evict_entry(p, *victim);
            }
            if (!target) {
                for (unsigned i = 0; i < max_memo_slots; ++i)
                    if (!p.entries[i].valid) {
                        target = &p.entries[i];
                        break;
                    }
                if (!target) {
                    target = find_lru(p);
                    if (target)
                        evict_entry(p, *target);
                }
            }
            if (target) {
                target->data = file.pending;
                file.pending = nullptr;
                target->size = file.capacity;
                target->key = file.key;
                target->last_used = ++potential_memo_tick;
                target->table_hash =
                    fnv1a_bytes(target->data + file.header_bytes, target->size - file.header_bytes);
                target->valid = true;
                target->has_hash = true;
                p.total_bytes += file.capacity;
                file.active_entry = target;
                ++potential_memo_writes;
            }
        }
        return 0;
    }

    /// Check whether the active table already has a computed digest.
    bool has_cached_hash() const {
        return active_entry && active_entry->has_hash;
    }

    /// Return the digest after a successful has_cached_hash check.
    unsigned long long cached_hash() const {
        return active_entry->table_hash;
    }

    /// Expose the in-memory cache through the legacy file callback interface.
    PotentialCacheFiles files() {
        return {open, read, write, close, sprintf, this};
    }
};
