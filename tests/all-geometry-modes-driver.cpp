// Persistent native C++ driver for tests/all-geometry-modes.py.
// Supports arbitrary CMOS/BiCMOS technologies, all 12 ASITIC geometry creators,
// all analysis modes (IND/RESIS/RESISHF/LMAT/EDDY/CAP/PI2/PIX/PI3/PI4/2PORT/
// CALCTRANS/3PORT/SELFRES), and both portable (ref=0) and x87 reference (ref=1).
extern "C" {
typedef struct _IO_FILE FILE;
extern FILE* stdin;
extern FILE* stdout;
char* fgets(char*, int, FILE*);
int puts(const char*);
int printf(const char*, ...);
int fflush(FILE*);
double strtod(const char*, char**);
int atoi(const char*);
int strcmp(const char*, const char*);

void reset_technology();
void set_substrate(int, double);
void set_substrate_material(int, double, double);
void finalize_technology();
void set_metal(int, double, double, double, int);
void set_layer_name(int, int, const char*);
void set_via(int, int, int, double, double, double, double, double);
void set_reference_numerics(int);
void set_physics_mode(int);
void set_potential_memo(int);
int set_max_width_cells(int);
double normalize_value(double, int, double, int);
const char* create_geometry(int, const char*, const char*, double, double, int, int, double, int,
                            int);
const char* analyze(double);
const char* simulate(int, double, double, double, double, double, int);
const char* simulate_capacitance(int, int, double, double, double, double, double, int, int, int,
                                 int);
const char* simulate_eddy(int, double, double, double, double, double, int, int, int, int, int,
                          int);
const char* simulate_network(int, int, double, double, double, double, double, double, double,
                             double, int, int, int, int, int, int, int, int, int);
const char* simulate_pi3(int, int, double, double, double, double, double, double, double, double,
                         int, int, int, int, int, int, int, int, int);
const char* simulate_extended_network(int, int, double, double, double, double, double, double,
                                      double, double, int, int, int, int, int, int, int, int, int);
const char* simulate_pad_network(int, int, int, int, double, double, double, double, double, double,
                                 double, double, int, int, int, int, int, int, int, int, int);
const char* simulate_transformer(int, int, int, double, double, double, double, double, double,
                                 double, double, int, int, int, int, int, int, int, int, double,
                                 int);
const char* simulate_three_port(int, int, int, int, double, double, double, double, double, double,
                                double, double, int, int, int, int, int, int, int, int, int);
const char* self_resonance_plan(double, double, double, int, int, int, int, const double*, int);
}

static char buf[65536];
static char unesc_buf[8192];
static char* a[32];

/// Decode escaped newlines in the command stream.
static const char* unescape_nl(const char* src) {
    char* dst = unesc_buf;
    for (; *src && (dst - unesc_buf) < static_cast<int>(sizeof(unesc_buf)) - 2; ++src) {
        if (src[0] == '\\' && src[1] == 'n') {
            *dst++ = '\n';
            ++src;
        } else
            *dst++ = *src;
    }
    *dst = 0;
    return unesc_buf;
}

/// Process line-oriented geometry and solver commands while retaining session state.
int main() {
    while (fgets(buf, sizeof(buf), stdin)) {
        int n = 0;
        char* p = buf;
        a[n++] = p;
        for (; *p; ++p) {
            if (*p == '\n' || *p == '\r') {
                *p = 0;
                break;
            }
            if (*p == '\t' && n < 32) {
                *p = 0;
                a[n++] = p + 1;
            }
        }
        if (!a[0][0])
            continue;
        const char* cmd = a[0];
        if (strcmp(cmd, "RESET_TECH") == 0) {
            reset_technology();
            puts("OK");
        } else if (strcmp(cmd, "SET_SUB") == 0) {
            set_substrate(atoi(a[1]), strtod(a[2], nullptr));
            puts("OK");
        } else if (strcmp(cmd, "SET_SUB_MAT") == 0) {
            set_substrate_material(atoi(a[1]), strtod(a[2], nullptr), strtod(a[3], nullptr));
            puts("OK");
        } else if (strcmp(cmd, "FIN_TECH") == 0) {
            finalize_technology();
            puts("OK");
        } else if (strcmp(cmd, "SET_METAL") == 0) {
            set_metal(atoi(a[1]), strtod(a[2], nullptr), strtod(a[3], nullptr),
                      strtod(a[4], nullptr), atoi(a[5]));
            puts("OK");
        } else if (strcmp(cmd, "SET_LAYER_NAME") == 0) {
            set_layer_name(atoi(a[1]), atoi(a[2]), a[3]);
            puts("OK");
        } else if (strcmp(cmd, "SET_VIA") == 0) {
            set_via(atoi(a[1]), atoi(a[2]), atoi(a[3]), strtod(a[4], nullptr),
                    strtod(a[5], nullptr), strtod(a[6], nullptr), strtod(a[7], nullptr),
                    strtod(a[8], nullptr));
            puts("OK");
        } else if (strcmp(cmd, "SET_REF_NUM") == 0) {
            set_reference_numerics(atoi(a[1]));
            puts("OK");
        } else if (strcmp(cmd, "SET_PHYSICS_MODE") == 0) {
            set_physics_mode(atoi(a[1]));
            puts("OK");
        } else if (strcmp(cmd, "SET_MEMO") == 0) {
            set_potential_memo(atoi(a[1]));
            puts("OK");
        } else if (strcmp(cmd, "SET_MAXNW") == 0) {
            printf("%d\n", set_max_width_cells(atoi(a[1])));
        } else if (strcmp(cmd, "NORM") == 0) {
            printf("%.17g\n", normalize_value(strtod(a[1], nullptr), atoi(a[2]),
                                              strtod(a[3], nullptr), atoi(a[4])));
        } else if (strcmp(cmd, "CREATE") == 0) {
            const char* ans = unescape_nl(a[3]);
            puts(create_geometry(atoi(a[1]), a[2], ans, strtod(a[4], nullptr),
                                 strtod(a[5], nullptr), atoi(a[6]), atoi(a[7]),
                                 strtod(a[8], nullptr), atoi(a[9]), atoi(a[10])));
        } else if (strcmp(cmd, "ANALYZE") == 0) {
            puts(analyze(strtod(a[1], nullptr)));
        } else if (strcmp(cmd, "SIM") == 0) {
            puts(simulate(atoi(a[1]), strtod(a[2], nullptr), strtod(a[3], nullptr),
                          strtod(a[4], nullptr), strtod(a[5], nullptr), strtod(a[6], nullptr),
                          atoi(a[7])));
        } else if (strcmp(cmd, "CAP") == 0) {
            puts(simulate_capacitance(atoi(a[1]), atoi(a[2]), strtod(a[3], nullptr),
                                      strtod(a[4], nullptr), strtod(a[5], nullptr),
                                      strtod(a[6], nullptr), strtod(a[7], nullptr), atoi(a[8]),
                                      atoi(a[9]), atoi(a[10]), atoi(a[11])));
        } else if (strcmp(cmd, "EDDY") == 0) {
            puts(simulate_eddy(atoi(a[1]), strtod(a[2], nullptr), strtod(a[3], nullptr),
                               strtod(a[4], nullptr), strtod(a[5], nullptr), strtod(a[6], nullptr),
                               atoi(a[7]), atoi(a[8]), atoi(a[9]), atoi(a[10]), atoi(a[11]),
                               atoi(a[12])));
        } else if (strcmp(cmd, "PI2") == 0 || strcmp(cmd, "PI3") == 0 || strcmp(cmd, "PIX") == 0) {
            auto fn = (strcmp(cmd, "PI2") == 0)   ? simulate_network
                      : (strcmp(cmd, "PI3") == 0) ? simulate_pi3
                                                  : simulate_extended_network;
            puts(fn(atoi(a[1]), atoi(a[2]), strtod(a[3], nullptr), strtod(a[4], nullptr),
                    strtod(a[5], nullptr), strtod(a[6], nullptr), strtod(a[7], nullptr),
                    strtod(a[8], nullptr), strtod(a[9], nullptr), strtod(a[10], nullptr),
                    atoi(a[11]), atoi(a[12]), atoi(a[13]), atoi(a[14]), atoi(a[15]), atoi(a[16]),
                    atoi(a[17]), atoi(a[18]), atoi(a[19])));
        } else if (strcmp(cmd, "PAD") == 0) {
            puts(simulate_pad_network(
                atoi(a[1]), atoi(a[2]), atoi(a[3]), atoi(a[4]), strtod(a[5], nullptr),
                strtod(a[6], nullptr), strtod(a[7], nullptr), strtod(a[8], nullptr),
                strtod(a[9], nullptr), strtod(a[10], nullptr), strtod(a[11], nullptr),
                strtod(a[12], nullptr), atoi(a[13]), atoi(a[14]), atoi(a[15]), atoi(a[16]),
                atoi(a[17]), atoi(a[18]), atoi(a[19]), atoi(a[20]), atoi(a[21])));
        } else if (strcmp(cmd, "TRANS") == 0) {
            puts(simulate_transformer(
                atoi(a[1]), atoi(a[2]), atoi(a[3]), strtod(a[4], nullptr), strtod(a[5], nullptr),
                strtod(a[6], nullptr), strtod(a[7], nullptr), strtod(a[8], nullptr),
                strtod(a[9], nullptr), strtod(a[10], nullptr), strtod(a[11], nullptr), atoi(a[12]),
                atoi(a[13]), atoi(a[14]), atoi(a[15]), atoi(a[16]), atoi(a[17]), atoi(a[18]),
                atoi(a[19]), strtod(a[20], nullptr), atoi(a[21])));
        } else if (strcmp(cmd, "THREE") == 0) {
            puts(simulate_three_port(
                atoi(a[1]), atoi(a[2]), atoi(a[3]), atoi(a[4]), strtod(a[5], nullptr),
                strtod(a[6], nullptr), strtod(a[7], nullptr), strtod(a[8], nullptr),
                strtod(a[9], nullptr), strtod(a[10], nullptr), strtod(a[11], nullptr),
                strtod(a[12], nullptr), atoi(a[13]), atoi(a[14]), atoi(a[15]), atoi(a[16]),
                atoi(a[17]), atoi(a[18]), atoi(a[19]), atoi(a[20]), atoi(a[21])));
        } else if (strcmp(cmd, "SELFRES") == 0) {
            // a[1..8]: first, second, step, diff, fast, ignored_iter, limit, count; a[9]: space-separated 9*count doubles
            static double history[102 * 9];
            int count = (n > 8) ? atoi(a[8]) : 0;
            if (count > 101)
                count = 101;
            if (count > 0 && n > 9) {
                char* cur = a[9];
                for (int i = 0; i < count * 9; ++i) {
                    char* next = nullptr;
                    history[i] = strtod(cur, &next);
                    cur = next;
                }
            }
            puts(self_resonance_plan(strtod(a[1], nullptr), strtod(a[2], nullptr),
                                     strtod(a[3], nullptr), atoi(a[4]), atoi(a[5]), atoi(a[6]),
                                     atoi(a[7]), count > 0 ? history : nullptr, count));
        } else if (strcmp(cmd, "QUIT") == 0)
            break;
        else
            puts("{\"error\":\"unknown cmd\"}");
        fflush(stdout);
    }
    return 0;
}

asm(".text\n.global _start\n_start:\n"
    "xorl %ebp,%ebp\npopl %esi\nmovl %esp,%ecx\nandl $-16,%esp\n"
    "pushl %eax\npushl %esp\npushl %edx\npushl $0\npushl $0\npushl %ecx\npushl %esi\npushl $main\n"
    "call __libc_start_main\nhlt\n");
