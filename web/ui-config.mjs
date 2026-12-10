/**
 * reASITIC Configuration Schema, Persistence, Validation & Summary Module
 *
 * Zero-dependency ES module shared between the Workbench and the dedicated
 * Config Page. Safe to import in browser, Node.js, and minimal mock-DOM tests.
 */

export const CONFIG_STORAGE_KEY = 'reasitic-config-v1';
export const CONFIG_SCHEMA_VERSION = 1;
export const CONFIG_EXPORT_FORMAT = 'reASITIC-config';

export const PROCESS_OPTIONS = Object.freeze([
  { value: 'CMOS', label: 'Sample CMOS · 5 metals', group: 'Reference Processes' },
  { value: 'BiCMOS', label: 'Sample BiCMOS · 3 metals', group: 'Reference Processes' },
  { value: 'ihp_sg13g2', label: 'IHP SG13G2 · 130nm BiCMOS · 7M (TM2 3µm)', group: 'Foundry RF & CMOS PDKs' },
  { value: 'ihp_sg13cmos5l', label: 'IHP SG13CMOS5L · 130nm CMOS · 5M (TM1 2µm)', group: 'Foundry RF & CMOS PDKs' },
  { value: 'sky130A', label: 'SkyWater SKY130A · 130nm CMOS · 6M', group: 'Foundry RF & CMOS PDKs' },
  { value: 'sky130B', label: 'SkyWater SKY130B · 130nm + ReRAM · 6M', group: 'Foundry RF & CMOS PDKs' },
  { value: 'icsprout55', label: 'ICsprout ICS55 · 55nm CMOS · 7M (TM + RDL)', group: 'Foundry RF & CMOS PDKs' },
  { value: 'gf180mcuA', label: 'GF180MCU A · 3M · 30kÅ TM (MIM)', group: 'GF180MCU PDK Variants (open_pdks)' },
  { value: 'gf180mcuB', label: 'GF180MCU B · 4M · 11kÅ TM (MIM)', group: 'GF180MCU PDK Variants (open_pdks)' },
  { value: 'gf180mcuC', label: 'GF180MCU C · 5M · 9kÅ TM (MIM)', group: 'GF180MCU PDK Variants (open_pdks)' },
  { value: 'gf180mcuD', label: 'GF180MCU D · 5M · 11kÅ TM (MIM)', group: 'GF180MCU PDK Variants (open_pdks)' },
  { value: 'gf180mcu_1p2m_30k', label: 'GF180MCU 1P2M · 30kÅ TM', group: 'GF180MCU BEOL Options (inter_specs_3)' },
  { value: 'gf180mcu_1p3m_6k', label: 'GF180MCU 1P3M · 6kÅ TM', group: 'GF180MCU BEOL Options (inter_specs_3)' },
  { value: 'gf180mcu_1p3m_9k', label: 'GF180MCU 1P3M · 9kÅ TM', group: 'GF180MCU BEOL Options (inter_specs_3)' },
  { value: 'gf180mcu_1p3m_11k', label: 'GF180MCU 1P3M · 11kÅ TM', group: 'GF180MCU BEOL Options (inter_specs_3)' },
  { value: 'gf180mcu_1p4m_9k', label: 'GF180MCU 1P4M · 9kÅ TM (MIM)', group: 'GF180MCU BEOL Options (inter_specs_3)' },
  { value: 'gf180mcu_1p4m_30k', label: 'GF180MCU 1P4M · 30kÅ TM (MIM)', group: 'GF180MCU BEOL Options (inter_specs_3)' },
  { value: 'gf180mcu_1p5m_30k', label: 'GF180MCU 1P5M · 30kÅ TM (MIM)', group: 'GF180MCU BEOL Options (inter_specs_3)' },
  { value: 'gf180mcu_1p6m_9k', label: 'GF180MCU 1P6M · 9kÅ TM (MIM)', group: 'GF180MCU BEOL Options (inter_specs_3)' },
  { value: 'gf180mcu_1p6m_11k', label: 'GF180MCU 1P6M · 11kÅ TM (MIM)', group: 'GF180MCU BEOL Options (inter_specs_3)' },
  { value: 'gf180mcu_1p6m_30k', label: 'GF180MCU 1P6M · 30kÅ TM (MIM)', group: 'GF180MCU BEOL Options (inter_specs_3)' },
  { value: 'ihp_openint_m4tm2', label: 'IHP OpenIntM4TM2 · 4M Interposer (TM2 3µm)', group: 'Silicon Interposer' },
  { value: 'freepdk45', label: 'FreePDK45 · 45nm Predictive · 10M', group: 'Predictive & Academic PDKs' },
  { value: 'freepdk3d45', label: 'FreePDK3D45 · 45nm 3D Tier · 11M', group: 'Predictive & Academic PDKs' },
  { value: 'asap7', label: 'ASAP7 · 7nm FinFET · 9M', group: 'Predictive & Academic PDKs' },
]);

export const CONFIG_SECTIONS = Object.freeze([
  Object.freeze({
    id: 'mesh',
    title: 'Mesh & Discretization',
    badge: 'LMAT / CAP',
    description: 'Cross-section filament cells, contact subdivision sizes, AUTOCELL frequency scaling, and MAXNW cap.',
    fields: Object.freeze([
      Object.freeze({
        key: 'cellPolicy',
        domId: 'cell-policy',
        label: 'Cell sizing policy',
        type: 'select',
        default: 'manual',
        options: [
          { value: 'manual', label: 'Manual cells' },
          { value: 'automatic', label: 'AUTOCELL · frequency dependent' },
        ],
        description: 'Manual uses fixed cell dimensions; AUTOCELL scales conductor & contact cells with skin depth at each frequency.',
      }),
      Object.freeze({
        key: 'cellAlpha',
        domId: 'cell-alpha',
        label: 'AUTOCELL alpha',
        type: 'number',
        default: 0.03,
        min: 0.000001,
        max: 100,
        step: 'any',
        description: 'Skin-depth fraction used by AUTOCELL when computing width/thickness filament cells.',
      }),
      Object.freeze({
        key: 'cellBeta',
        domId: 'cell-beta',
        label: 'AUTOCELL beta',
        type: 'number',
        default: 0.6,
        min: 0.000001,
        max: 100,
        step: 'any',
        description: 'Geometric growth factor used by AUTOCELL for automatic length/contact discretization.',
      }),
      Object.freeze({
        key: 'cellLength',
        domId: 'cell-length',
        label: 'Length cell',
        unit: 'µm',
        type: 'number',
        default: 50,
        min: 0.000001,
        max: 1000000,
        step: 'any',
        workbenchVisible: true,
        description: 'Maximum segment length before splitting along trace axis (LMAT / PI2).',
      }),
      Object.freeze({
        key: 'cellWidth',
        domId: 'cell-width',
        label: 'Width cell',
        unit: 'µm',
        type: 'number',
        default: 1.5,
        min: 0.000001,
        max: 1000000,
        step: 'any',
        workbenchVisible: true,
        description: 'Lateral filament width cell size for current crowding and proximity effects.',
      }),
      Object.freeze({
        key: 'cellThickness',
        domId: 'cell-thickness',
        label: 'Thickness cell',
        unit: 'µm',
        type: 'number',
        default: 0.5,
        min: 0.000001,
        max: 1000000,
        step: 'any',
        workbenchVisible: true,
        description: 'Vertical filament thickness cell size for skin-effect current distribution.',
      }),
      Object.freeze({
        key: 'cellTrigger',
        domId: 'cell-trigger',
        label: 'Subdivision trigger',
        unit: 'µm',
        type: 'number',
        default: 50,
        min: 0.000001,
        max: 1000000,
        step: 'any',
        description: 'Minimum segment length threshold that triggers longitudinal subdivision.',
      }),
      Object.freeze({
        key: 'capLength',
        domId: 'cap-length',
        label: 'Contact length',
        unit: 'µm',
        type: 'number',
        default: 50,
        min: 0.000001,
        max: 1000000,
        step: 'any',
        workbenchVisible: true,
        description: 'Electrostatic contact patch length along trace for layered capacitance (CAP / PI2).',
      }),
      Object.freeze({
        key: 'capWidth',
        domId: 'cap-width',
        label: 'Contact width',
        unit: 'µm',
        type: 'number',
        default: 20,
        min: 0.000001,
        max: 1000000,
        step: 'any',
        workbenchVisible: true,
        description: 'Electrostatic contact patch width across trace for layered capacitance (CAP / PI2).',
      }),
      Object.freeze({
        key: 'maxWidthCells',
        domId: 'max-width-cells',
        label: 'MAXNW limit',
        type: 'integer',
        default: 500,
        min: 1,
        max: 2147483647,
        step: 1,
        description: 'Maximum width subdivisions per segment (native ASITIC MAXNW cap).',
      }),
    ]),
  }),

  Object.freeze({
    id: 'budgets',
    title: 'Solver Budgets & Limits',
    badge: 'MEMORY / CPU',
    description: 'Upper bounds for filament impedance matrices, capacitance contacts, Green evaluations, sweeps, and GDS export.',
    fields: Object.freeze([
      Object.freeze({
        key: 'filamentLimit',
        domId: 'filament-limit',
        label: 'Filament budget',
        type: 'integer',
        default: 2048,
        min: 1,
        max: 4096,
        runtimeLimitKey: 'filaments',
        step: 1,
        presets: [256, 512, 1024, 2048, 4096],
        description: 'Maximum cross-section filaments admitted into the dense complex impedance matrix (default 2048, max 4096).',
      }),
      Object.freeze({
        key: 'contactLimit',
        domId: 'contact-limit',
        label: 'Contact budget',
        type: 'integer',
        default: 128,
        min: 1,
        max: 1024,
        runtimeLimitKey: 'contacts',
        step: 1,
        presets: [64, 128, 256, 512, 1024],
        description: 'Maximum electrostatic contacts admitted into the layered capacitance matrix.',
      }),
      Object.freeze({
        key: 'greenBudget',
        domId: 'green-budget',
        label: 'Green evaluation budget',
        type: 'integer',
        default: 250000,
        min: 1,
        max: 10000000,
        runtimeLimitKey: 'green_evaluations',
        step: 1000,
        presets: [50000, 250000, 1000000, 5000000],
        description: 'Maximum Sommerfeld / Green-function quadrature evaluations for substrate eddy currents.',
      }),
      Object.freeze({
        key: 'gdsLimit',
        domId: 'gds-limit',
        label: 'GDSII export limit',
        unit: 'MiB',
        type: 'integer',
        default: 64,
        min: 1,
        max: 512,
        step: 1,
        presets: [32, 64, 128, 256, 512],
        description: 'Maximum byte budget for generated GDSII stream downloads.',
      }),
      Object.freeze({
        key: 'selfresBudget',
        domId: 'selfres-budget',
        label: 'SELFRES sample budget',
        type: 'integer',
        default: 101,
        min: 1,
        max: 101,
        runtimeLimitKey: 'port_samples',
        step: 1,
        description: 'Maximum frequency evaluations permitted during numerical self-resonance search.',
      }),
      Object.freeze({
        key: 'optLimit',
        domId: 'opt-limit',
        label: 'Optimizer candidate budget',
        type: 'integer',
        default: 100,
        min: 1,
        max: 1000,
        step: 1,
        description: 'Maximum coil geometries evaluated per SWEEP / SWEEPMM optimization run.',
      }),
    ]),
  }),

  Object.freeze({
    id: 'fft',
    title: 'FFT & Potential Grid',
    badge: 'GREEN TABLE',
    description: 'Power-of-two FFT resolution for layered substrate Green tables and CAP matrix terminal folding.',
    fields: Object.freeze([
      Object.freeze({
        key: 'fftX',
        domId: 'cap-fftx',
        label: 'X FFT cells',
        type: 'powerOfTwo',
        default: 256,
        min: 1,
        max: 2147483647,
        presets: [32, 64, 128, 256, 512, 1024],
        workbenchVisible: true,
        description: 'Power-of-two FFT grid cells along X (must resolve minimum trace width without contact collapse).',
      }),
      Object.freeze({
        key: 'fftY',
        domId: 'cap-ffty',
        label: 'Y FFT cells',
        type: 'powerOfTwo',
        default: 256,
        min: 1,
        max: 2147483647,
        presets: [32, 64, 128, 256, 512, 1024],
        workbenchVisible: true,
        description: 'Power-of-two FFT grid cells along Y (shares 128 MiB Green-table memory cap with X FFT).',
      }),
      Object.freeze({
        key: 'capMode',
        domId: 'cap-mode',
        label: 'CAP terminal matrix',
        type: 'select',
        default: 'folded',
        options: [
          { value: 'folded', label: 'CAP folding' },
          { value: 'unfolded', label: 'Unfolded' },
        ],
        description: 'Folded computes total two-terminal capacitance; unfolded exports the raw segment admittance matrix.',
      }),
    ]),
  }),

  Object.freeze({
    id: 'eddy',
    title: 'Eddy Current & Substrate',
    badge: 'SUBSTRATE',
    description: 'Magnetically induced substrate eddy-current calculation mode and active lossy dielectric layer indices.',
    fields: Object.freeze([
      Object.freeze({
        key: 'physicsMode',
        domId: 'physics-mode',
        label: 'Enhanced 3D Physics (ADS-verified)',
        type: 'boolean',
        default: false,
        description: 'Enables Maxwell-derived 3D conducting-slab & open-wafer electrostatics, exact thickness-filament Z-spacing & GMD, 3D layered-substrate TE Sommerfeld eddy currents, and exact 2-port S11. Off preserves 1999 ASITIC parity.',
      }),
      Object.freeze({
        key: 'eddyMode',
        domId: 'eddy-mode',
        label: 'Eddy calculation mode',
        type: 'select',
        default: '0',
        options: [
          { value: '0', label: 'Off' },
          { value: '1', label: 'On · native selection' },
          { value: '2', label: 'Segment folding' },
        ],
        description: 'Select Off for fast solves, On for native eddy-current modeling, or Segment folding for symmetric coils.',
      }),
      Object.freeze({
        key: 'eddyLayerCount',
        domId: 'eddy-layer-count',
        label: 'Active eddy layers',
        type: 'select',
        default: '1',
        options: [
          { value: '0', label: '0 layers' },
          { value: '1', label: '1 layer' },
          { value: '2', label: '2 layers' },
        ],
        description: 'Number of substrate layers included in eddy-current evaluation (0–2).',
      }),
      Object.freeze({
        key: 'eddyLayer1',
        domId: 'eddy-layer-1',
        label: 'Eddy layer 1 index',
        type: 'integer',
        default: 0,
        min: 0,
        max: 64,
        step: 1,
        description: 'Technology dielectric layer index for the primary eddy-current substrate layer.',
      }),
      Object.freeze({
        key: 'eddyLayer2',
        domId: 'eddy-layer-2',
        label: 'Eddy layer 2 index',
        type: 'integer',
        default: 1,
        min: 0,
        max: 64,
        step: 1,
        description: 'Technology dielectric layer index for the secondary eddy-current substrate layer.',
      }),
    ]),
  }),

  Object.freeze({
    id: 'technology',
    title: 'Technology & Geometry Grid',
    badge: 'PDK / SNAP',
    description: 'Active process stackup (.tek) selection and layout coordinate snapping precision.',
    fields: Object.freeze([
      Object.freeze({
        key: 'process',
        domId: 'process',
        label: 'Process technology',
        type: 'select',
        default: 'CMOS',
        options: PROCESS_OPTIONS,
        workbenchVisible: true,
        description: 'Built-in reference or open-source PDK process stackup loaded on startup.',
      }),
      Object.freeze({
        key: 'snapGrid',
        domId: 'snap-grid',
        label: 'Layout snap grid',
        unit: 'µm',
        type: 'number',
        default: 0.1,
        min: 0.000001,
        max: 1000,
        step: 'any',
        description: 'Coordinate manufacturing grid resolution used during geometry generation and edits.',
      }),
      Object.freeze({
        key: 'snapEnabled',
        domId: 'snap',
        label: 'Snap vertices to grid',
        type: 'boolean',
        default: true,
        description: 'Snap all generated polygon vertices and vias onto the manufacturing grid.',
      }),
    ]),
  }),

  Object.freeze({
    id: 'analysis',
    title: 'Analysis, Sweep & Optimizer Defaults',
    badge: 'RF SWEEP',
    description: 'Default frequencies, sweep ranges, port models, export formats, and loaded-port terminations.',
    fields: Object.freeze([
      Object.freeze({
        key: 'capFrequency',
        domId: 'cap-frequency',
        label: 'Network / CAP frequency',
        unit: 'GHz',
        type: 'number',
        default: 2,
        min: 0.000001,
        max: 10000,
        step: 'any',
        description: 'Default single-point analysis frequency for PI2/PI3/PIX/PI4, CAP, CALCTRANS, and 3PORT.',
      }),
      Object.freeze({
        key: 'estimateFrequency',
        domId: 'frequency',
        label: 'Conductor / LMAT frequency',
        unit: 'GHz',
        type: 'number',
        default: 2,
        min: 0.000001,
        max: 1000,
        step: 'any',
        description: 'Default frequency for fast IND/RESISHF estimates and single-point LMAT filament solves.',
      }),
      Object.freeze({
        key: 'networkModel',
        domId: 'network-model',
        label: 'Combined network model',
        type: 'select',
        default: 'PI2',
        options: [
          { value: 'PI2', label: 'PI2 · folded network' },
          { value: 'PI3', label: 'PI3 · explicit ground' },
          { value: 'PIX', label: 'PIX · extended nodes' },
          { value: 'PI4', label: 'PI4 · pad deembed' },
        ],
        description: 'Default distributed network solver formulation.',
      }),
      Object.freeze({
        key: 'networkQDefinition',
        domId: 'network-q-definition',
        label: 'Port Q definition',
        type: 'select',
        default: 'quality_first',
        options: [
          { value: 'quality_first', label: 'Port 1 Q · single-ended' },
          { value: 'quality_second', label: 'Port 2 Q · single-ended' },
          { value: 'quality_differential', label: 'Differential Q' },
        ],
        description: 'Default quality-factor definition shown in KPI cards and Q(f) plots.',
      }),
      Object.freeze({
        key: 'networkStart',
        domId: 'network-start',
        label: 'Network sweep start',
        unit: 'GHz',
        type: 'number',
        default: 1,
        min: 0,
        max: 10000,
        step: 'any',
        workbenchVisible: true,
        description: 'Default starting frequency for PI2 Q and native port sweeps.',
      }),
      Object.freeze({
        key: 'networkEnd',
        domId: 'network-end',
        label: 'Network sweep stop',
        unit: 'GHz',
        type: 'number',
        default: 40,
        min: 0,
        max: 10000,
        step: 'any',
        workbenchVisible: true,
        description: 'Default stop frequency for PI2 Q and native port sweeps.',
      }),
      Object.freeze({
        key: 'networkStep',
        domId: 'network-step',
        label: 'Network sweep step',
        unit: 'GHz',
        type: 'number',
        default: 2,
        min: 0,
        max: 10000,
        step: 'any',
        workbenchVisible: true,
        description: 'Default frequency step increment for PI2 Q and native port sweeps.',
      }),
      Object.freeze({
        key: 'networkParameter',
        domId: 'network-parameter',
        label: '2-Port export parameter',
        type: 'select',
        default: 's',
        options: [
          { value: 's', label: 'S · scattering, 50 Ω' },
          { value: 'y', label: 'Y · admittance' },
          { value: 'pi', label: 'Pi model' },
        ],
        description: 'Default parameter set for native 2-port text record export.',
      }),
      Object.freeze({
        key: 'networkFormat',
        domId: 'network-format',
        label: '2-Port export format',
        type: 'select',
        default: 'rect',
        options: [
          { value: 'rect', label: 'Rectangular (Re / Im)' },
          { value: 'polar', label: 'Polar (Mag ∠ Deg)' },
        ],
        description: 'Default complex number format for Touchstone .s2p and native records.',
      }),
      Object.freeze({
        key: 'lmatStart',
        domId: 'sweep-start',
        label: 'LMAT sweep start',
        unit: 'GHz',
        type: 'number',
        default: 0.1,
        min: 0.000001,
        max: 10000,
        step: 'any',
        description: 'Default starting frequency for conductor-only LMAT sweeps.',
      }),
      Object.freeze({
        key: 'lmatStop',
        domId: 'sweep-stop',
        label: 'LMAT sweep stop',
        unit: 'GHz',
        type: 'number',
        default: 10,
        min: 0.000001,
        max: 10000,
        step: 'any',
        description: 'Default stopping frequency for conductor-only LMAT sweeps.',
      }),
      Object.freeze({
        key: 'lmatCount',
        domId: 'sweep-count',
        label: 'LMAT sweep samples',
        type: 'integer',
        default: 9,
        min: 2,
        max: 101,
        step: 1,
        description: 'Number of frequency points in a conductor-only LMAT sweep (2–101).',
      }),
      Object.freeze({
        key: 'frequencyScale',
        domId: 'frequency-scale',
        label: 'LMAT sweep scale',
        type: 'select',
        default: 'log',
        options: [
          { value: 'log', label: 'Logarithmic' },
          { value: 'linear', label: 'Linear' },
        ],
        description: 'Spacing and X-axis scale for LMAT frequency sweeps.',
      }),
      Object.freeze({
        key: 'transTermination',
        domId: 'trans-termination',
        label: 'Transformer ground term.',
        unit: 'Ω',
        type: 'number',
        default: 0,
        min: -1e9,
        max: 1e9,
        step: 'any',
        description: 'Default ground termination resistance for coupled windings (CALCTRANS).',
      }),
      Object.freeze({
        key: 'transStart',
        domId: 'trans-start',
        label: 'Transformer sweep start',
        unit: 'GHz',
        type: 'number',
        default: 0.1,
        min: 0,
        max: 10000,
        step: 'any',
        description: 'Default starting frequency for CALCTRANS sweeps.',
      }),
      Object.freeze({
        key: 'transEnd',
        domId: 'trans-end',
        label: 'Transformer sweep stop',
        unit: 'GHz',
        type: 'number',
        default: 1,
        min: 0,
        max: 10000,
        step: 'any',
        description: 'Default stop frequency for CALCTRANS sweeps.',
      }),
      Object.freeze({
        key: 'transStep',
        domId: 'trans-step',
        label: 'Transformer sweep step',
        unit: 'GHz',
        type: 'number',
        default: 0.1,
        min: 0,
        max: 10000,
        step: 'any',
        description: 'Default step size for CALCTRANS sweeps.',
      }),
      Object.freeze({
        key: 'threeStart',
        domId: 'three-start',
        label: '3-Port sweep start',
        unit: 'GHz',
        type: 'number',
        default: 0.1,
        min: 0,
        max: 10000,
        step: 'any',
        description: 'Default starting frequency for 3PORT sweeps.',
      }),
      Object.freeze({
        key: 'threeEnd',
        domId: 'three-end',
        label: '3-Port sweep stop',
        unit: 'GHz',
        type: 'number',
        default: 1,
        min: 0,
        max: 10000,
        step: 'any',
        description: 'Default stop frequency for 3PORT sweeps.',
      }),
      Object.freeze({
        key: 'threeStep',
        domId: 'three-step',
        label: '3-Port sweep step',
        unit: 'GHz',
        type: 'number',
        default: 0.1,
        min: 0,
        max: 10000,
        step: 'any',
        description: 'Default step size for 3PORT sweeps.',
      }),
      Object.freeze({
        key: 'selfresStart',
        domId: 'selfres-start',
        label: 'SELFRES start',
        unit: 'GHz',
        type: 'number',
        default: 1,
        min: 0.000001,
        max: 10000,
        step: 'any',
        description: 'Lower frequency bracket for self-resonance search.',
      }),
      Object.freeze({
        key: 'selfresEnd',
        domId: 'selfres-end',
        label: 'SELFRES end',
        unit: 'GHz',
        type: 'number',
        default: 40,
        min: 0.000001,
        max: 10000,
        step: 'any',
        description: 'Upper frequency bracket for self-resonance search.',
      }),
      Object.freeze({
        key: 'selfresStep',
        domId: 'selfres-step',
        label: 'SELFRES tolerance step',
        unit: 'GHz',
        type: 'number',
        default: 0.01,
        min: 0.000000001,
        max: 1000,
        step: 'any',
        description: 'Frequency convergence tolerance for numerical SELFRES.',
      }),
      Object.freeze({
        key: 'selfresMode',
        domId: 'selfres-mode',
        label: 'SELFRES excitation',
        type: 'select',
        default: 'single',
        options: [
          { value: 'single', label: 'Single-ended' },
          { value: 'differential', label: 'Differential' },
        ],
        description: 'Single-ended (Port 2 grounded) or differential self-resonance definition.',
      }),
      Object.freeze({
        key: 'optSearchKind',
        domId: 'opt-search-kind',
        label: 'Optimizer search command',
        type: 'select',
        default: 'SWEEP',
        options: [
          { value: 'SWEEP', label: 'SWEEP · square / polygon' },
          { value: 'SWEEPMM', label: 'SWEEPMM · multi-metal' },
        ],
        description: 'Default ASITIC optimizer engine used in the Design Optimizer tab.',
      }),
      Object.freeze({
        key: 'loadedReal',
        domId: 'loaded-real',
        label: '2PZIN default load R',
        unit: 'Ω',
        type: 'number',
        default: 50,
        min: -1e9,
        max: 1e9,
        step: 'any',
        description: 'Default real load resistance for loaded input impedance (2PZIN).',
      }),
      Object.freeze({
        key: 'loadedImag',
        domId: 'loaded-imag',
        label: '2PZIN default load X',
        unit: 'Ω',
        type: 'number',
        default: 0,
        min: -1e9,
        max: 1e9,
        step: 'any',
        description: 'Default imaginary load reactance for loaded input impedance (2PZIN).',
      }),
    ]),
  }),

  Object.freeze({
    id: 'display',
    title: '3D Visualizer & Display Preferences',
    badge: 'UI / 3D',
    description: 'Color theme, 2D/3D viewport defaults, stackup Z-exaggeration, dielectric rendering, and RF plot modes.',
    fields: Object.freeze([
      Object.freeze({
        key: 'theme',
        domId: null,
        label: 'Color theme',
        type: 'select',
        default: 'dark',
        options: [
          { value: 'dark', label: 'Dark · Precision EDA' },
          { value: 'light', label: 'Light · High Contrast' },
        ],
        description: 'Workbench visual theme applied to panels, SVG plots, and the 3D WebGL viewport.',
      }),
      Object.freeze({
        key: 'viewMode',
        domId: null,
        label: 'Default viewport mode',
        type: 'select',
        default: '2d',
        options: [
          { value: '2d', label: '2D planar GDS layout' },
          { value: '3d', label: '3D layer-stack visualizer' },
        ],
        description: 'Choose whether the main layout viewport opens in 2D planar or interactive 3D stackup mode.',
      }),
      Object.freeze({
        key: 'v3dZScale',
        domId: 'v3d-zscale',
        label: '3D Z-axis exaggeration',
        unit: '×',
        type: 'number',
        default: 8,
        min: 1,
        max: 25,
        step: 0.5,
        description: 'Vertical thickness scaling factor in the 3D stackup viewer (1× to 25×).',
      }),
      Object.freeze({
        key: 'v3dDielectrics',
        domId: null,
        label: '3D translucent dielectrics',
        type: 'boolean',
        default: true,
        description: 'Render translucent substrate, oxide, and passivation layers in 3D view.',
      }),
      Object.freeze({
        key: 'v3dWireframe',
        domId: null,
        label: '3D wireframe outlines',
        type: 'boolean',
        default: false,
        description: 'Display wireframe outlines across metal traces and vias in 3D view.',
      }),
      Object.freeze({
        key: 'v3dAutoRotate',
        domId: null,
        label: '3D continuous auto-rotate',
        type: 'boolean',
        default: false,
        description: 'Slowly orbit the 3D camera continuously while the 3D viewport is active.',
      }),
      Object.freeze({
        key: 'showGrid',
        domId: null,
        label: 'Show coordinate grid',
        type: 'boolean',
        default: true,
        description: 'Display background reference grid in both 2D and 3D layout viewports.',
      }),
      Object.freeze({
        key: 'showPorts',
        domId: null,
        label: 'Show port terminal markers',
        type: 'boolean',
        default: true,
        description: 'Overlay P1/P2 port markers on generated windings in 2D and 3D views.',
      }),
      Object.freeze({
        key: 'rfPlotMode',
        domId: 'rf-plot-mode',
        label: 'Secondary RF sweep plot',
        type: 'select',
        default: 'sparam',
        options: [
          { value: 'sparam', label: '|S11| / |S21| (dB)' },
          { value: 'inductance', label: 'Inductance L(f) · nH' },
          { value: 'resistance', label: 'Resistance R(f) · Ω' },
        ],
        description: 'Default curve displayed in the secondary RF sweep chart.',
      }),
      Object.freeze({
        key: 'matrixViewKind',
        domId: 'matrix-view-kind',
        label: 'Matrix table parameter',
        type: 'select',
        default: 's',
        options: [
          { value: 's', label: 'S-Parameters (50 Ω)' },
          { value: 'y', label: 'Y-Parameters (Admittance)' },
          { value: 'z', label: 'Z-Parameters (Impedance)' },
        ],
        description: 'Default two-port matrix representation shown in the Network tab.',
      }),
      Object.freeze({
        key: 'matrixViewFormat',
        domId: 'matrix-view-format',
        label: 'Matrix complex format',
        type: 'select',
        default: 'rect',
        options: [
          { value: 'rect', label: 'Re + j Im' },
          { value: 'polar', label: 'Mag ∠ Deg' },
          { value: 'magdb', label: 'dB ∠ Deg' },
        ],
        description: 'Complex formatting for S/Y/Z matrix cells.',
      }),
    ]),
  }),
]);

export const CONFIG_FIELDS = Object.freeze(
  Object.fromEntries(
    CONFIG_SECTIONS.flatMap((section) =>
      section.fields.map((field) => [field.key, Object.freeze({ ...field, sectionId: section.id, sectionTitle: section.title })])
    )
  )
);

export const CONFIG_FIELDS_BY_DOM_ID = Object.freeze(
  Object.fromEntries(
    Object.values(CONFIG_FIELDS)
      .filter((field) => typeof field.domId === 'string' && field.domId.length > 0)
      .map((field) => [field.domId, field])
  )
);

export const CONFIG_PRESETS = Object.freeze([
  Object.freeze({
    id: 'standard',
    label: 'ASITIC Standard',
    description: 'Balanced default mesh (50/1.5/0.5 µm), 256×256 FFT, eddy currents off.',
    values: Object.freeze({
      cellPolicy: 'manual',
      cellLength: 50,
      cellWidth: 1.5,
      cellThickness: 0.5,
      cellTrigger: 50,
      capLength: 50,
      capWidth: 20,
      fftX: 256,
      fftY: 256,
      eddyMode: '0',
      maxWidthCells: 500,
    }),
  }),
  Object.freeze({
    id: 'high-accuracy',
    label: 'High Accuracy (Large Coil)',
    description: 'Finer 512×512 FFT grid, AUTOCELL skin-depth sizing, and raised filament/contact budgets.',
    values: Object.freeze({
      cellPolicy: 'automatic',
      cellAlpha: 0.03,
      cellBeta: 0.6,
      fftX: 512,
      fftY: 512,
      filamentLimit: 4096,
      contactLimit: 512,
      greenBudget: 1000000,
      eddyMode: '0',
    }),
  }),
  Object.freeze({
    id: 'fast-explore',
    label: 'Fast Sweep / Exploration',
    description: 'Coarser manual cells and 256×256 FFT for rapid multi-point sweeps and layout iteration.',
    values: Object.freeze({
      cellPolicy: 'manual',
      cellLength: 100,
      cellWidth: 4,
      cellThickness: 1,
      cellTrigger: 100,
      capLength: 80,
      capWidth: 30,
      fftX: 256,
      fftY: 256,
      eddyMode: '0',
    }),
  }),
  Object.freeze({
    id: 'substrate-eddy',
    label: 'Substrate Eddy Current',
    description: 'Enables native substrate eddy current loss modeling with 1M Green-function budget.',
    values: Object.freeze({
      eddyMode: '1',
      eddyLayerCount: '1',
      greenBudget: 1000000,
      fftX: 256,
      fftY: 256,
    }),
  }),
]);

export function nearestPowerOfTwo(value, min = 1, max = 2147483647) {
  const lo = Math.max(1, Math.floor(min));
  const hi = Math.max(lo, Math.floor(max));
  const clamped = Math.max(lo, Math.min(hi, Math.round(value)));
  if (clamped <= 1) return 1;
  // Find nearest power of two <= hi and >= lo
  const exp = Math.round(Math.log2(clamped));
  let candidate = 2 ** Math.max(0, Math.min(30, exp));
  while (candidate > hi && candidate > 1) candidate /= 2;
  while (candidate < lo && candidate * 2 <= hi) candidate *= 2;
  return Math.max(1, Math.round(candidate));
}

export function defaultConfig(runtimeLimits = null) {
  const out = {};
  for (const field of Object.values(CONFIG_FIELDS)) {
    let val = field.default;
    if (runtimeLimits && field.runtimeLimitKey && Number.isInteger(runtimeLimits[field.runtimeLimitKey])) {
      const cap = runtimeLimits[field.runtimeLimitKey];
      if (typeof val === 'number' && val > cap) val = cap;
    }
    out[field.key] = val;
  }
  return out;
}

export function resolveFieldMax(field, runtimeLimits = null) {
  let max = field.max;
  if (runtimeLimits && field.runtimeLimitKey && Number.isInteger(runtimeLimits[field.runtimeLimitKey])) {
    max = runtimeLimits[field.runtimeLimitKey];
  }
  return max;
}

export function validateField(fieldOrKey, rawValue, runtimeLimits = null) {
  const field = typeof fieldOrKey === 'string' ? CONFIG_FIELDS[fieldOrKey] : fieldOrKey;
  if (!field) {
    return { value: rawValue, valid: false, clamped: false, warning: `Unknown parameter "${String(fieldOrKey)}".` };
  }

  const effectiveMax = resolveFieldMax(field, runtimeLimits);

  if (field.type === 'boolean') {
    if (typeof rawValue === 'boolean') return { value: rawValue, valid: true, clamped: false, warning: null };
    if (rawValue === 'true' || rawValue === 1 || rawValue === '1') return { value: true, valid: true, clamped: false, warning: null };
    if (rawValue === 'false' || rawValue === 0 || rawValue === '0') return { value: false, valid: true, clamped: false, warning: null };
    return {
      value: field.default,
      valid: false,
      clamped: true,
      warning: `${field.label} expects a boolean; reverted to ${field.default}.`,
    };
  }

  if (field.type === 'select') {
    const str = rawValue === null || rawValue === undefined ? '' : String(rawValue);
    if (Array.isArray(field.options) && field.options.length > 0) {
      const allowed = field.options.some((opt) => String(opt.value) === str);
      if (allowed) return { value: str, valid: true, clamped: false, warning: null };
      // Allow 'custom' for process technology when user imported a .tek file
      if (field.key === 'process' && str === 'custom') {
        return { value: field.default, valid: true, clamped: true, warning: null };
      }
      return {
        value: field.default,
        valid: false,
        clamped: true,
        warning: `${field.label} value "${str}" is unsupported; reverted to "${field.default}".`,
      };
    }
    return { value: str, valid: true, clamped: false, warning: null };
  }

  const parsed = typeof rawValue === 'number' ? rawValue : typeof rawValue === 'string' && rawValue.trim() !== '' ? Number(rawValue) : NaN;
  if (!Number.isFinite(parsed)) {
    const fallback = typeof effectiveMax === 'number' && field.default > effectiveMax ? effectiveMax : field.default;
    return {
      value: fallback,
      valid: false,
      clamped: true,
      warning: `${field.label} must be a finite number; reverted to ${fallback}.`,
    };
  }

  if (field.type === 'powerOfTwo') {
    const lo = field.min ?? 1;
    const hi = effectiveMax ?? 2147483647;
    const isExactPow2 = Number.isInteger(parsed) && parsed >= lo && parsed <= hi && (parsed & (parsed - 1)) === 0;
    if (isExactPow2) return { value: parsed, valid: true, clamped: false, warning: null };
    const snapped = nearestPowerOfTwo(parsed, lo, hi);
    return {
      value: snapped,
      valid: false,
      clamped: true,
      warning: `${field.label} adjusted from ${parsed} to nearest valid power of two (${snapped}).`,
    };
  }

  if (field.type === 'integer') {
    const rounded = Math.round(parsed);
    const lo = field.min ?? -2147483648;
    const hi = effectiveMax ?? 2147483647;
    const clamped = Math.max(lo, Math.min(hi, rounded));
    const wasAdjusted = clamped !== parsed;
    return {
      value: clamped,
      valid: !wasAdjusted,
      clamped: wasAdjusted,
      warning: wasAdjusted ? `${field.label} adjusted from ${parsed} to ${clamped} (range ${lo}–${hi}).` : null,
    };
  }

  // Generic floating-point number
  const lo = field.min ?? -Infinity;
  const hi = effectiveMax ?? Infinity;
  const clamped = Math.max(lo, Math.min(hi, parsed));
  const wasAdjusted = clamped !== parsed;
  return {
    value: clamped,
    valid: !wasAdjusted,
    clamped: wasAdjusted,
    warning: wasAdjusted ? `${field.label} clamped from ${parsed} to ${clamped} (range ${lo}–${hi}).` : null,
  };
}

export function normalizeConfig(partial = {}, runtimeLimits = null) {
  const base = defaultConfig(runtimeLimits);
  const warnings = [];
  let appliedKeys = [];

  if (partial && typeof partial === 'object' && !Array.isArray(partial)) {
    for (const [rawKey, rawValue] of Object.entries(partial)) {
      const field = CONFIG_FIELDS[rawKey] || CONFIG_FIELDS_BY_DOM_ID[rawKey];
      if (!field) {
        warnings.push(`Ignored unrecognized config key "${rawKey}".`);
        continue;
      }
      const res = validateField(field, rawValue, runtimeLimits);
      base[field.key] = res.value;
      appliedKeys.push(field.key);
      if (res.warning) warnings.push(res.warning);
    }
  }

  return { config: base, appliedKeys, warnings };
}

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage;
  } catch {
    return null;
  }
  return null;
}

export function saveConfig(config, storage, runtimeLimits = null) {
  const store = resolveStorage(storage);
  const { config: normalized, warnings } = normalizeConfig(config, runtimeLimits);
  if (!store || typeof store.setItem !== 'function') {
    return { ok: false, config: normalized, warnings, error: 'Storage unavailable.' };
  }
  try {
    const payload = {
      format: CONFIG_EXPORT_FORMAT,
      version: CONFIG_SCHEMA_VERSION,
      savedAt: new Date().toISOString(),
      values: normalized,
    };
    store.setItem(CONFIG_STORAGE_KEY, JSON.stringify(payload));
    return { ok: true, config: normalized, warnings };
  } catch (error) {
    return { ok: false, config: normalized, warnings, error: error?.message || 'Unable to persist configuration.' };
  }
}

export function loadConfig(storage, runtimeLimits = null) {
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== 'function') {
    return { found: false, config: defaultConfig(runtimeLimits), warnings: [], savedAt: null };
  }
  let raw = null;
  try {
    raw = store.getItem(CONFIG_STORAGE_KEY);
  } catch {
    return { found: false, config: defaultConfig(runtimeLimits), warnings: ['Unable to read saved configuration.'], savedAt: null };
  }
  if (!raw) {
    return { found: false, config: defaultConfig(runtimeLimits), warnings: [], savedAt: null };
  }
  try {
    const parsed = JSON.parse(raw);
    const values = parsed && typeof parsed === 'object' && parsed.values && typeof parsed.values === 'object' ? parsed.values : parsed;
    const { config, warnings } = normalizeConfig(values, runtimeLimits);
    return {
      found: true,
      config,
      warnings,
      savedAt: typeof parsed?.savedAt === 'string' ? parsed.savedAt : null,
    };
  } catch {
    return {
      found: false,
      config: defaultConfig(runtimeLimits),
      warnings: ['Saved configuration was corrupted and reset to defaults.'],
      savedAt: null,
    };
  }
}

export function resetConfig(storage, runtimeLimits = null) {
  const store = resolveStorage(storage);
  try {
    if (store && typeof store.removeItem === 'function') store.removeItem(CONFIG_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
  return defaultConfig(runtimeLimits);
}

export function exportConfigJSON(config, meta = {}, runtimeLimits = null) {
  const { config: normalized } = normalizeConfig(config, runtimeLimits);
  const payload = {
    format: CONFIG_EXPORT_FORMAT,
    version: CONFIG_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    ...(meta && typeof meta === 'object' ? meta : {}),
    values: normalized,
  };
  return JSON.stringify(payload, null, 2) + '\n';
}

export function importConfigJSON(jsonText, runtimeLimits = null) {
  if (typeof jsonText !== 'string' || !jsonText.trim()) {
    throw Error('Config JSON is empty.');
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (error) {
    throw Error(`Invalid config JSON: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Error('Config JSON must be a JSON object.');
  }
  let source = parsed;
  if (parsed.values && typeof parsed.values === 'object' && !Array.isArray(parsed.values)) {
    source = parsed.values;
  } else if (parsed.config && typeof parsed.config === 'object' && !Array.isArray(parsed.config)) {
    source = parsed.config;
  }
  const { config, appliedKeys, warnings } = normalizeConfig(source, runtimeLimits);
  if (appliedKeys.length === 0) {
    throw Error('Config JSON did not contain any recognized reASITIC parameters.');
  }
  return { config, appliedKeys, warnings };
}

export function diffConfigFromDefaults(config, runtimeLimits = null) {
  const defaults = defaultConfig(runtimeLimits);
  const { config: normalized } = normalizeConfig(config, runtimeLimits);
  const diffs = [];
  for (const field of Object.values(CONFIG_FIELDS)) {
    if (normalized[field.key] !== defaults[field.key]) {
      diffs.push({
        key: field.key,
        label: field.label,
        sectionId: field.sectionId,
        sectionTitle: field.sectionTitle,
        value: normalized[field.key],
        defaultValue: defaults[field.key],
      });
    }
  }
  return diffs;
}

function formatCompactCount(n) {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1000000) return `${Number((n / 1000000).toPrecision(3))}M`;
  if (n >= 10000) return `${Number((n / 1000).toPrecision(3))}k`;
  return String(n);
}

function formatCompactNum(n) {
  if (!Number.isFinite(n)) return '—';
  return Number(n.toPrecision(4)).toString();
}

export function formatConfigSummary(config, runtimeLimits = null) {
  const { config: c } = normalizeConfig(config, runtimeLimits);
  const defaults = defaultConfig(runtimeLimits);
  const diffs = diffConfigFromDefaults(c, runtimeLimits);

  const fftSummary = `${c.fftX}×${c.fftY}`;
  const meshSummary =
    c.cellPolicy === 'automatic'
      ? `AUTOCELL (α=${formatCompactNum(c.cellAlpha)}, β=${formatCompactNum(c.cellBeta)})`
      : `Manual ${formatCompactNum(c.cellLength)}/${formatCompactNum(c.cellWidth)}/${formatCompactNum(c.cellThickness)} µm`;
  const contactSummary =
    c.cellPolicy === 'automatic'
      ? 'Auto contacts'
      : `Contact ${formatCompactNum(c.capLength)}/${formatCompactNum(c.capWidth)} µm`;

  const eddyModeLabels = { '0': 'Off', '1': `On (${c.eddyLayerCount}L)`, '2': `Fold (${c.eddyLayerCount}L)` };
  const eddySummary = eddyModeLabels[String(c.eddyMode)] ?? 'Off';

  const pills = [
    {
      key: 'filamentLimit',
      label: 'Filaments',
      value: formatCompactCount(c.filamentLimit),
      modified: c.filamentLimit !== defaults.filamentLimit,
    },
    {
      key: 'contactLimit',
      label: 'Contacts',
      value: formatCompactCount(c.contactLimit),
      modified: c.contactLimit !== defaults.contactLimit,
    },
    {
      key: 'greenBudget',
      label: 'Green',
      value: formatCompactCount(c.greenBudget),
      modified: c.greenBudget !== defaults.greenBudget,
    },
    {
      key: 'cellPolicy',
      label: 'Mesh',
      value: c.cellPolicy === 'automatic' ? 'AUTOCELL' : 'Manual',
      modified:
        c.cellPolicy !== defaults.cellPolicy ||
        c.cellLength !== defaults.cellLength ||
        c.cellWidth !== defaults.cellWidth ||
        c.cellThickness !== defaults.cellThickness ||
        c.cellTrigger !== defaults.cellTrigger,
    },
    {
      key: 'physicsMode',
      label: 'Physics',
      value: c.physicsMode ? '3D ADS' : 'ASITIC',
      modified: Boolean(c.physicsMode) !== Boolean(defaults.physicsMode),
    },
    {
      key: 'eddyMode',
      label: 'Eddy',
      value: eddySummary,
      modified: c.eddyMode !== defaults.eddyMode,
    },
    {
      key: 'maxWidthCells',
      label: 'MAXNW',
      value: formatCompactCount(c.maxWidthCells),
      modified: c.maxWidthCells !== defaults.maxWidthCells,
    },
    {
      key: 'gdsLimit',
      label: 'GDS',
      value: `${c.gdsLimit} MiB`,
      modified: c.gdsLimit !== defaults.gdsLimit,
    },
  ];

  const headline = `FFT ${fftSummary} · ${meshSummary}`;
  const compactText = `FFT ${fftSummary} | ${meshSummary} | ${contactSummary} | Fil ${formatCompactCount(c.filamentLimit)} · Cnt ${formatCompactCount(c.contactLimit)} · Grn ${formatCompactCount(c.greenBudget)} | Eddy ${eddySummary}`;

  return {
    headline,
    fftSummary,
    meshSummary,
    contactSummary,
    eddySummary,
    modifiedCount: diffs.length,
    pills,
    compactText,
  };
}

export function readConfigFromDOM(getEl, extraState = {}, runtimeLimits = null) {
  const raw = { ...(extraState || {}) };
  if (typeof getEl === 'function') {
    for (const field of Object.values(CONFIG_FIELDS)) {
      if (!field.domId) continue;
      const el = getEl(field.domId);
      if (!el) continue;
      if (field.type === 'boolean') {
        raw[field.key] = Boolean(el.checked);
      } else {
        raw[field.key] = el.value;
      }
    }
  }
  return normalizeConfig(raw, runtimeLimits).config;
}

export function applyConfigToDOM(config, getEl, options = {}) {
  const { config: c } = normalizeConfig(config, options.runtimeLimits ?? null);
  const skipKeys = new Set(options.skipKeys || []);
  if (typeof getEl === 'function') {
    for (const field of Object.values(CONFIG_FIELDS)) {
      if (!field.domId || skipKeys.has(field.key)) continue;
      const el = getEl(field.domId);
      if (!el) continue;
      if (field.type === 'boolean') {
        el.checked = Boolean(c[field.key]);
      } else {
        el.value = String(c[field.key]);
      }
    }
  }
  return c;
}
