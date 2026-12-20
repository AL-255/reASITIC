import { OPT_ADAPTIVE_SWEEP } from './build-options.mjs';

const TWO_PI = 2 * Math.PI;
const SHUNT_THRESHOLD = 1e-10; // 0x1.b7cdfd9d7bdbbp-34
const G0 = 0.02;               // 1 / 50 ohm
const RAD_TO_DEG = 180 / Math.PI;

export const ADAPTIVE_SWEEP_DEFAULTS = Object.freeze({
  minPoints: 6,
  relTol: 5e-4,
  prevWeight: 0.25,
  maxRounds: 8,
  maxWindow: 10,
  exactBatchSize: 6,
});

// --- Overflow-safe complex arithmetic matching legacy::divide ---
function cAdd(a, b) { return [a[0] + b[0], a[1] + b[1]]; }
function cSub(a, b) { return [a[0] - b[0], a[1] - b[1]]; }
function cMul(a, b) { return [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]]; }
function cDiv(a, b) {
  if (Math.abs(b[1]) <= Math.abs(b[0])) {
    const r = b[1] / b[0];
    const d = b[0] + b[1] * r;
    return [(a[0] + a[1] * r) / d, (a[1] - a[0] * r) / d];
  }
  const r = b[0] / b[1];
  const d = b[1] + b[0] * r;
  return [(a[0] * r + a[1]) / d, (a[1] * r - a[0]) / d];
}
function isFiniteComplex(z) {
  return Array.isArray(z) && z.length === 2 && Number.isFinite(z[0]) && Number.isFinite(z[1]);
}
function finiteOrNull(x) {
  return Number.isFinite(x) ? x : null;
}

// --- Native ASITIC two-port record formatters (matching kernel/asitic/two_port_output.cpp) ---
function padRight(str, width) {
  return str.length >= width ? str : str + ' '.repeat(width - str.length);
}
function fmtExp15(v) {
  if (!Number.isFinite(v)) return padRight(String(v), 20);
  const s = v.toExponential(15).replace(/e([+-])(\d)$/, 'e$10$2');
  return padRight(s, 20);
}
function fmtGeneral15(v) {
  if (!Number.isFinite(v)) return padRight(String(v), 20);
  if (v === 0) return padRight(Object.is(v, -0) ? '-0' : '0', 20);
  const abs = Math.abs(v);
  let s;
  if (abs < 1e-4 || abs >= 1e15) {
    s = v.toExponential(14).replace(/\.?0+e/, 'e').replace(/e([+-])(\d)$/, 'e$10$2');
  } else {
    s = Number(v.toPrecision(15)).toString();
  }
  return padRight(s, 20);
}
function fmtFixed2(v) {
  if (!Number.isFinite(v)) return padRight(String(v), 11);
  return padRight(v.toFixed(2), 11);
}
function toPolar(z) {
  return [Math.hypot(z[0], z[1]), Math.atan2(z[1], z[0]) * RAD_TO_DEG];
}

// --- Exact two-port physics formulas matching kernel/pi_shunts.cpp and kernel/asitic/ ---
export function computeTwoPortScattering(y, exactS11 = true) {
  const a = y[1][1], b = y[0][0], y12 = y[0][1], y21 = y[1][0];
  const cross = cMul(y12, y21);
  const plus = [a[0] + G0, a[1]];
  const plusB = [b[0] + G0, b[1]];
  const denom = cSub(cMul(plus, plusB), cross);
  // Exact Maxwell S11 uses (g - y22)*(g + y11) + y12*y21; legacy ASITIC mode uses (g - y22)*(g + y22) + y12*y21.
  const s11 = cDiv(cAdd(cMul([G0 - a[0], -a[1]], exactS11 ? plusB : plus), cross), denom);
  const s12 = cDiv([-2 * G0 * y12[0], -2 * G0 * y12[1]], denom);
  const s21 = cDiv([-2 * G0 * y21[0], -2 * G0 * y21[1]], denom);
  const s22 = cDiv(cAdd(cMul(plus, [G0 - b[0], -b[1]]), cross), denom);
  return [[s11, s12], [s21, s22]];
}

export function computePiMetrics(y, frequencyHz, shunts = null) {
  const angular = TWO_PI * frequencyHz;
  const series = [-y[1][0][0], -y[1][0][1]];
  const first = shunts ? shunts.first : cAdd(y[0][0], y[0][1]);
  const second = shunts ? shunts.second : cAdd(y[1][0], y[1][1]);
  const zs = cDiv([1, 0], series);
  const inductance_h = zs[1] / angular;
  const resistance = zs[0];

  let capacitance_second_f = 0, resistance_second = 1e15;
  if (Math.hypot(second[0], second[1]) > SHUNT_THRESHOLD) {
    const z = cDiv([1, 0], second);
    resistance_second = z[0];
    capacitance_second_f = -1 / (angular * z[1]);
  }
  let capacitance_first_f = 0, resistance_first = 1e15;
  if (Math.hypot(first[0], first[1]) > SHUNT_THRESHOLD) {
    const z = cDiv([1, 0], first);
    resistance_first = z[0];
    capacitance_first_f = -1 / (angular * z[1]);
  }

  const quality_first = -(second[1] + series[1]) / (second[0] + series[0]);
  const quality_second = -(series[1] + first[1]) / (series[0] + first[0]);

  const grounded_first = cDiv([1, 0], cAdd(series, second));
  const grounded_second = cDiv([1, 0], cAdd(series, first));
  let differential, quality_differential;
  if (first[0] === 0 && first[1] === 0 && second[0] === 0 && second[1] === 0) {
    differential = zs;
    quality_differential = zs[1] / zs[0];
  } else {
    const sum = cAdd(first, second);
    const den = cAdd(cMul(series, sum), cMul(first, second));
    differential = cDiv(sum, den);
    quality_differential = (sum[1] * den[0] - sum[0] * den[1]) / (sum[0] * den[0] + sum[1] * den[1]);
  }

  const shuntResistance = (cap, res) => {
    const a = ((angular * inductance_h) / resistance) ** 2;
    const b = (1 / (angular * cap * res)) ** 2;
    const s = (a + 1) * resistance;
    const sh = (1 + b) * res;
    return finiteOrNull((s * sh) / (s + sh));
  };
  const shunt_single = shuntResistance(capacitance_second_f, resistance_second);
  const diffCap = (capacitance_second_f * capacitance_first_f) / (capacitance_second_f + capacitance_first_f);
  const shunt_differential = shuntResistance(diffCap, resistance_second + resistance_first);

  let resonance_hz = null;
  if (capacitance_second_f !== 0 && inductance_h !== 0) {
    const ratio = capacitance_second_f / inductance_h;
    const correction = (1 - resistance * resistance * ratio) / (1 - resistance_second * resistance_second * ratio);
    const base = 1 / (inductance_h * capacitance_second_f);
    const val = correction > 0 ? base * correction : base;
    if (val > 0) resonance_hz = finiteOrNull(Math.sqrt(val) / TWO_PI);
  }

  const pi = {
    frequency_hz: frequencyHz,
    inductance_h: finiteOrNull(inductance_h),
    resistance: finiteOrNull(resistance),
    capacitance_second_f: finiteOrNull(capacitance_second_f),
    capacitance_first_f: finiteOrNull(capacitance_first_f),
    resistance_second: finiteOrNull(resistance_second),
    resistance_first: finiteOrNull(resistance_first),
    quality_first: finiteOrNull(quality_first),
    quality_second: finiteOrNull(quality_second),
    quality_differential: finiteOrNull(quality_differential),
    shunt_single,
    shunt_differential,
  };
  const input_impedance = [
    [finiteOrNull(grounded_first[0]), finiteOrNull(grounded_first[1])],
    [finiteOrNull(grounded_second[0]), finiteOrNull(grounded_second[1])],
    [finiteOrNull(differential[0]), finiteOrNull(differential[1])],
  ];
  return { pi, resonance_hz, input_impedance };
}

export function computeTransformerMetrics(y, frequencyHz) {
  const y11 = y[0][0], y21 = y[1][0], y22 = y[1][1];
  const det = cSub(cMul(y22, y11), cMul(y21, y21));
  const z11 = cDiv(y11, det);
  const z22 = cDiv(y22, det);
  const z12 = cDiv([-y21[0], -y21[1]], det);
  const z21 = [z12[0], z12[1]];
  const omega = TWO_PI * frequencyHz;
  const first_inductance_h = z11[1] / omega;
  const second_inductance_h = z22[1] / omega;
  const first_resistance_ohm = z11[0] - z12[0];
  const second_resistance_ohm = z22[0] - z12[0];
  const ground_resistance_ohm = z12[0];
  const mutual_inductance_h = -z12[1] / omega;
  const coupling = mutual_inductance_h / Math.sqrt(first_inductance_h * second_inductance_h);

  const num = [y22[0] + y11[0] + 2 * y21[0], y22[1] + y11[1] + 2 * y21[1]];
  const diff = cDiv(num, det);
  const g1 = cDiv([1, 0], y22);
  const g2 = cDiv([1, 0], y11);

  return {
    transformer: {
      first_inductance_h: finiteOrNull(first_inductance_h),
      second_inductance_h: finiteOrNull(second_inductance_h),
      first_resistance_ohm: finiteOrNull(first_resistance_ohm),
      second_resistance_ohm: finiteOrNull(second_resistance_ohm),
      ground_resistance_ohm: finiteOrNull(ground_resistance_ohm),
      mutual_inductance_h: finiteOrNull(mutual_inductance_h),
      coupling: finiteOrNull(coupling),
    },
    impedance_matrix: [[z11, z12], [z21, z22]],
    input_impedance: [
      [finiteOrNull(g1[0]), finiteOrNull(g1[1])],
      [finiteOrNull(g2[0]), finiteOrNull(g2[1])],
      [finiteOrNull(diff[0]), finiteOrNull(diff[1])],
    ],
  };
}

function buildTwoPortRecords(templateTwoPort, y, s, model, isTransformer, frequencyHz) {
  const fGhz = frequencyHz * 1e-9;
  const sCells = [s[0][0], s[1][0], s[0][1], s[1][1]];
  const yCells = [y[1][1], y[1][0], y[1][0], y[0][0]];

  const rectRow = (cells, generalLast) => {
    const vals = [fGhz, ...cells.flat()];
    return '\n' + vals.map((v, i) => (generalLast && i === 8 ? fmtGeneral15(v) : fmtExp15(v))).join('  ');
  };
  const polarRow = (cells) => {
    const vals = [fGhz, ...cells.flatMap(toPolar)];
    return '\n' + vals.map((v, i) => (i === 8 ? fmtGeneral15(v) : fmtExp15(v))).join('  ');
  };

  const records = { s: rectRow(sCells, false), y: rectRow(yCells, true) };
  const polar_records = { s: polarRow(sCells), y: polarRow(yCells) };

  if (isTransformer) {
    const t = model;
    const row = '\n' + [
      fGhz,
      (t.first_inductance_h ?? NaN) * 1e9,
      t.first_resistance_ohm ?? NaN,
      (t.second_inductance_h ?? NaN) * 1e9,
      t.second_resistance_ohm ?? NaN,
      (t.mutual_inductance_h ?? NaN) * 1e9,
      t.coupling ?? NaN,
      t.ground_resistance_ohm ?? NaN,
    ].map(fmtFixed2).join('');
    records.trans = row;
    polar_records.trans = row;
  } else {
    const p = model;
    const row = '\n' + [
      fGhz,
      (p.inductance_h ?? NaN) * 1e9,
      p.resistance ?? NaN,
      (p.capacitance_second_f ?? NaN) * 1e15,
      (p.capacitance_first_f ?? NaN) * 1e15,
      p.resistance_second ?? NaN,
      p.resistance_first ?? NaN,
      p.quality_first ?? NaN,
      p.quality_second ?? NaN,
      p.quality_differential ?? NaN,
    ].map(fmtFixed2).join('');
    records.pi = row;
    polar_records.pi = row;
  }

  return {
    reference_ohm: templateTwoPort?.reference_ohm ?? 50,
    scattering_matrix: s.map(row => row.map(z => [finiteOrNull(z[0]), finiteOrNull(z[1])])),
    headers: { ...(templateTwoPort?.headers ?? {}) },
    records,
    polar_headers: { ...(templateTwoPort?.polar_headers ?? {}) },
    polar_records,
  };
}

/**
 * Reconstruct a complete two-port sample summary object from interpolated Y (and optional pi_shunts).
 * Output schema is 100% identical to `portSampleSummary(result)` from the C++ kernel.
 */
export function reconstructTwoPortSample(templateSample, frequencyHz, yMatrix, piShunts = null, options = {}) {
  const isTransformer = Boolean(templateSample.transformer);
  const exactS11 = options?.physicsMode !== undefined ? Boolean(options.physicsMode) : true;
  const sMatrix = computeTwoPortScattering(yMatrix, exactS11);
  const out = {};

  // Preserve template identity & structural metadata in matching property order.
  if ('name' in templateSample) out.name = templateSample.name;
  if ('ground' in templateSample) out.ground = templateSample.ground;
  if ('model' in templateSample) out.model = templateSample.model;
  if ('pads' in templateSample) out.pads = [...templateSample.pads];
  if ('pad_contacts' in templateSample) out.pad_contacts = templateSample.pad_contacts;
  if ('secondary' in templateSample) out.secondary = templateSample.secondary;
  if ('termination_ohm' in templateSample) out.termination_ohm = templateSample.termination_ohm;
  if ('boundary' in templateSample) out.boundary = templateSample.boundary;
  if ('max_width_cells' in templateSample) out.max_width_cells = templateSample.max_width_cells;

  out.frequency_hz = frequencyHz;
  out.contacts = templateSample.contacts;
  out.groups = templateSample.groups;
  out.filaments = templateSample.filaments;
  out.mesh = { ...templateSample.mesh };
  out.matrix = yMatrix.map(row => row.map(z => [z[0], z[1]]));

  let model;
  if (isTransformer) {
    const tm = computeTransformerMetrics(yMatrix, frequencyHz);
    out.transformer = tm.transformer;
    out.impedance_matrix = tm.impedance_matrix;
    out.input_impedance = tm.input_impedance;
    model = tm.transformer;
  } else {
    const pm = computePiMetrics(yMatrix, frequencyHz, piShunts);
    out.pi = pm.pi;
    out.resonance_hz = pm.resonance_hz;
    if (templateSample.pi_shunts && piShunts) {
      out.pi_shunts = {
        first: [piShunts.first[0], piShunts.first[1]],
        second: [piShunts.second[0], piShunts.second[1]],
        precision_bits: templateSample.pi_shunts.precision_bits ?? 128,
      };
    }
    out.input_impedance = pm.input_impedance;
    model = pm.pi;
  }

  out.eddy = templateSample.eddy
    ? {
        mode: templateSample.eddy.mode,
        layer_count: templateSample.eddy.layer_count,
        indices: [...templateSample.eddy.indices],
        evaluations: 0,
        quadrature_status: templateSample.eddy.quadrature_status.map(() => 0),
      }
    : { mode: 0, layer_count: 0, indices: [], evaluations: 0, quadrature_status: [] };

  out.two_port = buildTwoPortRecords(templateSample.two_port, yMatrix, sMatrix, model, isTransformer, frequencyHz);
  if ('green_table_hash' in templateSample) out.green_table_hash = templateSample.green_table_hash;
  if ('dispatch' in templateSample) out.dispatch = templateSample.dispatch;

  return out;
}

// --- Complex Bulirsch-Stoer Rational Interpolation + Floater-Hormann Pole-Free Fallback ---
function evalBulirschStoer(xs, ys, x, maxWindow) {
  const nAll = xs.length;
  const order = Array.from({ length: nAll }, (_, i) => i)
    .sort((a, b) => Math.abs(xs[a] - x) - Math.abs(xs[b] - x));
  if (xs[order[0]] === x) {
    const exact = [ys[order[0]][0], ys[order[0]][1]];
    return { val: exact, prev: exact, pole: false };
  }
  const n = Math.min(nAll, maxWindow);
  const xp = new Float64Array(n);
  const C = new Array(n);
  const D = new Array(n);
  for (let i = 0; i < n; i++) {
    xp[i] = xs[order[i]];
    C[i] = [ys[order[i]][0], ys[order[i]][1]];
    D[i] = [ys[order[i]][0], ys[order[i]][1]];
  }
  const history = [[C[0][0], C[0][1]]];
  let y = history[0];
  let bestIdx = 0;
  let bestStep = Infinity;
  for (let m = 1; m < n; m++) {
    for (let i = 0; i < n - m; i++) {
      const h = (xp[i] - x) / (xp[i + m] - x);
      const w = cSub(C[i + 1], D[i]);
      const t = [D[i][0] * h, D[i][1] * h];
      const dd = cSub(t, C[i + 1]);
      if (!(Math.hypot(dd[0], dd[1]) > 1e-300)) {
        return { val: history[bestIdx], prev: history[Math.max(0, bestIdx - 1)], pole: true };
      }
      const ratio = cDiv(w, dd);
      D[i] = cMul(C[i + 1], ratio);
      C[i] = cMul(t, ratio);
    }
    const dy = C[0];
    y = cAdd(y, dy);
    if (!Number.isFinite(y[0]) || !Number.isFinite(y[1])) {
      return { val: history[bestIdx], prev: history[Math.max(0, bestIdx - 1)], pole: true };
    }
    history.push(y);
    const step = Math.hypot(dy[0], dy[1]);
    if (m >= 2 && step <= bestStep) {
      bestStep = step;
      bestIdx = m;
    } else if (m === 1 && bestIdx === 0) {
      bestStep = step;
      bestIdx = 1;
    }
  }
  const finalStep = Math.hypot(
    history[n - 1][0] - history[n - 2][0],
    history[n - 1][1] - history[n - 2][1],
  );
  const chosen = finalStep <= bestStep * 4 ? n - 1 : bestIdx;
  return { val: history[chosen], prev: history[Math.max(0, chosen - 1)], pole: false };
}

function evalFloaterHormann(xs, ys, x, degree = 3) {
  const n = xs.length;
  const d = Math.min(degree, n - 1);
  let numR = 0, numI = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const diff = x - xs[i];
    if (diff === 0) return [ys[i][0], ys[i][1]];
    const jMin = Math.max(0, i - d);
    const jMax = Math.min(i, n - 1 - d);
    let w = 0;
    for (let j = jMin; j <= jMax; j++) {
      let prod = 1;
      for (let k = j; k <= j + d; k++) {
        if (k !== i) prod *= (xs[i] - xs[k]);
      }
      w += ((j & 1) ? -1 : 1) / prod;
    }
    const t = w / diff;
    numR += t * ys[i][0];
    numI += t * ys[i][1];
    den += t;
  }
  return [numR / den, numI / den];
}

function isValidTwoPortSample(sample) {
  if (!sample || sample.error || sample.model === 'CAP') return false;
  if (sample.automatic_cells) return false;
  if (!sample.pi && !sample.transformer) return false;
  const m = sample.matrix;
  if (!Array.isArray(m) || m.length !== 2 || m[0]?.length !== 2 || m[1]?.length !== 2) return false;
  if (!isFiniteComplex(m[0][0]) || !isFiniteComplex(m[0][1]) || !isFiniteComplex(m[1][0]) || !isFiniteComplex(m[1][1])) return false;
  if (sample.pi_shunts) {
    if (!isFiniteComplex(sample.pi_shunts.first) || !isFiniteComplex(sample.pi_shunts.second)) return false;
  }
  return true;
}

function structurallyCompatible(a, b) {
  if (!a || !b) return false;
  return (
    a.model === b.model &&
    a.name === b.name &&
    a.ground === b.ground &&
    a.secondary === b.secondary &&
    Boolean(a.transformer) === Boolean(b.transformer) &&
    Boolean(a.pi_shunts) === Boolean(b.pi_shunts) &&
    a.contacts === b.contacts &&
    a.groups === b.groups &&
    a.filaments === b.filaments
  );
}

/**
 * Determine whether adaptive variable-step frequency interpolation should be used.
 * Supports both `shouldUseAdaptiveSweep(frequencies, options)` and
 * `shouldUseAdaptiveSweep({ frequencies, target, mode, request, enabled, ... })`.
 */
export function shouldUseAdaptiveSweep(frequenciesOrOptions, maybeOptions = {}) {
  let frequencies, options;
  if (Array.isArray(frequenciesOrOptions)) {
    frequencies = frequenciesOrOptions;
    options = maybeOptions ?? {};
  } else if (frequenciesOrOptions && typeof frequenciesOrOptions === 'object') {
    options = frequenciesOrOptions;
    frequencies = options.frequencies;
  } else {
    return false;
  }
  const enabled = options.enabled ?? OPT_ADAPTIVE_SWEEP ?? true;
  if (!enabled) return false;
  if (options.exact === true || options.request?.exact === true) return false;
  const minPoints = options.minPoints ?? ADAPTIVE_SWEEP_DEFAULTS.minPoints;
  if (!Array.isArray(frequencies) || frequencies.length < minPoints) return false;
  const target = options.target ?? 'network';
  if (target === 'three-port') return false;
  const mode = String(options.mode ?? options.request?.model ?? '').toUpperCase();
  if (mode === 'CAP' || mode === '3PORT' || mode === 'PI3') return false;
  const auto = options.request?.automatic_cells;
  if (auto !== undefined && auto !== null && auto !== false) return false;
  if (options.request?.backing) return false;
  for (let i = 0; i < frequencies.length; i++) {
    if (!Number.isFinite(frequencies[i]) || frequencies[i] <= 0) return false;
    if (i > 0 && frequencies[i] <= frequencies[i - 1]) return false;
  }
  return true;
}

function selectInitialAnchors(frequencies) {
  const n = frequencies.length;
  const k = Math.min(n >= 30 ? 6 : 5, n);
  const chosen = new Set([0, n - 1]);
  const uMin = Math.sqrt(frequencies[0]);
  const uMax = Math.sqrt(frequencies[n - 1]);
  for (let j = 1; j < k - 1; j++) {
    const u = uMin + (uMax - uMin) * (j / (k - 1));
    const fTarget = u * u;
    let best = 1, bestDist = Infinity;
    for (let i = 1; i < n - 1; i++) {
      if (chosen.has(i)) continue;
      const dist = Math.abs(frequencies[i] - fTarget);
      if (dist < bestDist) { bestDist = dist; best = i; }
    }
    chosen.add(best);
  }
  return [...chosen].sort((a, b) => a - b);
}

function makeInterpolator(anchors, frequencies, solved, isTransformer, maxWindow) {
  const fMax = frequencies[frequencies.length - 1];
  const xf = anchors.map(i => frequencies[i] / fMax);
  const xu = anchors.map(i => Math.sqrt(frequencies[i] / fMax));

  if (isTransformer) {
    const y11 = anchors.map(i => solved.get(i).matrix[0][0]);
    const y12 = anchors.map(i => solved.get(i).matrix[0][1]);
    const y21 = anchors.map(i => solved.get(i).matrix[1][0]);
    const y22 = anchors.map(i => solved.get(i).matrix[1][1]);
    const run = (xs, x) => {
      const r11 = evalBulirschStoer(xs, y11, x, maxWindow);
      const r12 = evalBulirschStoer(xs, y12, x, maxWindow);
      const r21 = evalBulirschStoer(xs, y21, x, maxWindow);
      const r22 = evalBulirschStoer(xs, y22, x, maxWindow);
      return {
        hi: { y: [[r11.val, r12.val], [r21.val, r22.val]], shunts: null },
        prev: { y: [[r11.prev, r12.prev], [r21.prev, r22.prev]], shunts: null },
        pole: r11.pole || r12.pole || r21.pole || r22.pole,
      };
    };
    const fallback = (freqHz) => {
      const x = Math.sqrt(freqHz / fMax);
      return {
        y: [
          [evalFloaterHormann(xu, y11, x), evalFloaterHormann(xu, y12, x)],
          [evalFloaterHormann(xu, y21, x), evalFloaterHormann(xu, y22, x)],
        ],
        shunts: null,
      };
    };
    return (freqHz) => ({
      f: run(xf, freqHz / fMax),
      u: run(xu, Math.sqrt(freqHz / fMax)),
      fallback: () => fallback(freqHz),
    });
  }

  // Network (PI2 / PIX / PI4): interpolate Y21, Y12 and frequency-normalized shunts Ysh1/f, Ysh2/f
  // to eliminate low-frequency cancellation in Cs1/Cs2/Rs1/Rs2 while preserving RL and RC poles.
  const y21 = anchors.map(i => solved.get(i).matrix[1][0]);
  const y12 = anchors.map(i => solved.get(i).matrix[0][1]);
  const sh1 = anchors.map((i, k) => {
    const s = solved.get(i);
    const v = s.pi_shunts ? s.pi_shunts.first : cAdd(s.matrix[0][0], s.matrix[0][1]);
    return [v[0] / xf[k], v[1] / xf[k]];
  });
  const sh2 = anchors.map((i, k) => {
    const s = solved.get(i);
    const v = s.pi_shunts ? s.pi_shunts.second : cAdd(s.matrix[1][0], s.matrix[1][1]);
    return [v[0] / xf[k], v[1] / xf[k]];
  });

  const run = (xs, x, fNorm) => {
    const r21 = evalBulirschStoer(xs, y21, x, maxWindow);
    const r12 = evalBulirschStoer(xs, y12, x, maxWindow);
    const rs1 = evalBulirschStoer(xs, sh1, x, maxWindow);
    const rs2 = evalBulirschStoer(xs, sh2, x, maxWindow);
    const mk = (v21, v12, s1, s2) => {
      const vsh1 = [s1[0] * fNorm, s1[1] * fNorm];
      const vsh2 = [s2[0] * fNorm, s2[1] * fNorm];
      return {
        y: [[cSub(vsh1, v12), v12], [v21, cSub(vsh2, v21)]],
        shunts: { first: vsh1, second: vsh2 },
      };
    };
    return {
      hi: mk(r21.val, r12.val, rs1.val, rs2.val),
      prev: mk(r21.prev, r12.prev, rs1.prev, rs2.prev),
      pole: r21.pole || r12.pole || rs1.pole || rs2.pole,
    };
  };

  const fallback = (freqHz) => {
    const fNorm = freqHz / fMax;
    const x = Math.sqrt(fNorm);
    const fy21 = y21.map((v, k) => [v[0] * xf[k], v[1] * xf[k]]);
    const fy12 = y12.map((v, k) => [v[0] * xf[k], v[1] * xf[k]]);
    const p21 = evalFloaterHormann(xu, fy21, x);
    const p12 = evalFloaterHormann(xu, fy12, x);
    const s1 = evalFloaterHormann(xu, sh1, x);
    const s2 = evalFloaterHormann(xu, sh2, x);
    const v21 = [p21[0] / fNorm, p21[1] / fNorm];
    const v12 = [p12[0] / fNorm, p12[1] / fNorm];
    const vsh1 = [s1[0] * fNorm, s1[1] * fNorm];
    const vsh2 = [s2[0] * fNorm, s2[1] * fNorm];
    return {
      y: [[cSub(vsh1, v12), v12], [v21, cSub(vsh2, v21)]],
      shunts: { first: vsh1, second: vsh2 },
    };
  };

  return (freqHz) => {
    const fNorm = freqHz / fMax;
    return {
      f: run(xf, fNorm, fNorm),
      u: run(xu, Math.sqrt(fNorm), fNorm),
      fallback: () => fallback(freqHz),
    };
  };
}

function estimateStateDiff(stA, stB, freqHz, isTransformer, includeShuntRes) {
  let dMax = 0;
  const checkComplex = (u, v) => {
    if (!isFiniteComplex(u) || !isFiniteComplex(v)) { dMax = Infinity; return; }
    const d = Math.hypot(u[0] - v[0], u[1] - v[1]);
    const s = Math.max(Math.hypot(u[0], u[1]), Math.hypot(v[0], v[1]), 1e-12);
    if (d / s > dMax) dMax = d / s;
  };

  checkComplex(stA.y[1][0], stB.y[1][0]);
  checkComplex(stA.y[0][1], stB.y[0][1]);
  if (isTransformer) {
    checkComplex(stA.y[0][0], stB.y[0][0]);
    checkComplex(stA.y[1][1], stB.y[1][1]);
    const tA = computeTransformerMetrics(stA.y, freqHz).transformer;
    const tB = computeTransformerMetrics(stB.y, freqHz).transformer;
    for (const key of [
      'first_inductance_h', 'second_inductance_h',
      'first_resistance_ohm', 'second_resistance_ohm',
      'ground_resistance_ohm', 'mutual_inductance_h', 'coupling',
    ]) {
      const u = tA[key], v = tB[key];
      if (u === null || v === null) { dMax = Infinity; continue; }
      const floor = key === 'coupling' ? 0.05 : key.endsWith('_ohm') ? 1.0 : 1e-15;
      const scale = Math.max(Math.abs(u), Math.abs(v), floor);
      dMax = Math.max(dMax, Math.abs(u - v) / scale);
    }
    return dMax;
  }

  checkComplex(stA.shunts.first, stB.shunts.first);
  checkComplex(stA.shunts.second, stB.shunts.second);
  const pA = computePiMetrics(stA.y, freqHz, stA.shunts).pi;
  const pB = computePiMetrics(stB.y, freqHz, stB.shunts).pi;
  const keys = [
    'inductance_h', 'resistance',
    'capacitance_second_f', 'capacitance_first_f',
    'quality_first', 'quality_second', 'quality_differential',
  ];
  if (includeShuntRes) keys.push('resistance_first', 'resistance_second');
  for (const key of keys) {
    const u = pA[key], v = pB[key];
    if (u === null || v === null) { dMax = Infinity; continue; }
    const floor = key.startsWith('quality_') ? 0.5 : key.startsWith('resistance_') ? 1.0 : 1e-15;
    const scale = Math.max(Math.abs(u), Math.abs(v), floor);
    dMax = Math.max(dMax, Math.abs(u - v) / scale);
  }
  return dMax;
}

function hasResonanceSignChange(sampleA, sampleB, isTransformer) {
  if (isTransformer) {
    return (sampleA.matrix[0][0][1] * sampleB.matrix[0][0][1] < 0) ||
           (sampleA.matrix[1][1][1] * sampleB.matrix[1][1][1] < 0);
  }
  const pa = sampleA.pi, pb = sampleB.pi;
  if (!pa || !pb) return false;
  return (
    (pa.quality_first != null && pb.quality_first != null && pa.quality_first * pb.quality_first < 0) ||
    (pa.quality_second != null && pb.quality_second != null && pa.quality_second * pb.quality_second < 0) ||
    (pa.quality_differential != null && pb.quality_differential != null && pa.quality_differential * pb.quality_differential < 0) ||
    (sampleA.matrix[1][1][1] * sampleB.matrix[1][1][1] < 0) ||
    (sampleA.matrix[0][0][1] * sampleB.matrix[0][0][1] < 0)
  );
}

async function runExactFallback({
  frequencies,
  evaluateBatch,
  onProgress,
  onSample,
  isCancelled,
  yieldTask,
  solved,
  startEmitIndex,
  exactBatchSize,
}) {
  const total = frequencies.length;
  const samples = new Array(total);
  for (const [idx, val] of solved.entries()) samples[idx] = val;

  let nextEmit = startEmitIndex;
  while (nextEmit < total) {
    if (isCancelled()) return { cancelled: true, solvedCount: solved.size, samples };
    // Collect next wave of unsolved indices starting from nextEmit.
    // Solve index 0 solo first so immediate progress/error/cancellation match point-by-point semantics.
    const batch = [];
    const maxBatch = nextEmit === 0 ? 1 : Math.max(1, exactBatchSize);
    for (let i = nextEmit; i < total && batch.length < maxBatch; i++) {
      if (!solved.has(i)) batch.push(i);
    }
    if (batch.length > 0) {
      if (onProgress) {
        onProgress({
          index: batch[0],
          total,
          frequency_hz: frequencies[batch[0]],
          solvedCount: solved.size,
          phase: 'solve',
        });
      }
      const results = await evaluateBatch(batch);
      if (isCancelled()) return { cancelled: true, solvedCount: solved.size, samples };
      for (let k = 0; k < batch.length; k++) {
        const idx = batch[k];
        if (!results || results[k] == null) {
          if (isCancelled()) return { cancelled: true, solvedCount: solved.size, samples };
          throw Error(`Missing solver result for frequency index ${idx}`);
        }
        solved.set(idx, results[k]);
        samples[idx] = results[k];
      }
    }
    while (nextEmit < total && solved.has(nextEmit)) {
      if (isCancelled()) return { cancelled: true, solvedCount: solved.size, samples };
      const done = nextEmit === total - 1;
      if (onSample) {
        await onSample(nextEmit, samples[nextEmit], {
          index: nextEmit,
          total,
          done,
          interpolated: false,
          solvedCount: solved.size,
        });
      }
      nextEmit++;
      if (!done && yieldTask) await yieldTask();
      if (isCancelled()) return { cancelled: true, solvedCount: solved.size, samples };
    }
  }
  return { cancelled: false, solvedCount: solved.size, samples };
}

/**
 * Physics-based variable-step adaptive frequency sweep with parallel batch evaluation.
 */
export async function runAdaptiveSweep(options) {
  const {
    frequencies,
    evaluateBatch,
    onSample,
    onProgress,
    isCancelled = () => false,
    yieldTask = null,
    relTol = ADAPTIVE_SWEEP_DEFAULTS.relTol,
    prevWeight = ADAPTIVE_SWEEP_DEFAULTS.prevWeight,
    maxRounds = ADAPTIVE_SWEEP_DEFAULTS.maxRounds,
    maxWindow = ADAPTIVE_SWEEP_DEFAULTS.maxWindow,
    exactBatchSize = ADAPTIVE_SWEEP_DEFAULTS.exactBatchSize,
  } = options;

  if (!Array.isArray(frequencies) || frequencies.length === 0) {
    return {
      cancelled: false,
      adaptive: false,
      total: 0,
      solvedCount: 0,
      interpolatedCount: 0,
      rounds: 0,
      solvedIndices: [],
      samples: [],
    };
  }
  if (typeof evaluateBatch !== 'function') {
    throw Error('runAdaptiveSweep requires an evaluateBatch(indices) function.');
  }

  const total = frequencies.length;
  const solved = new Map();

  // Bypass adaptive interpolation when disabled or ineligible.
  if (!shouldUseAdaptiveSweep(frequencies, options)) {
    const exact = await runExactFallback({
      frequencies,
      evaluateBatch,
      onProgress,
      onSample,
      isCancelled,
      yieldTask,
      solved,
      startEmitIndex: 0,
      exactBatchSize,
    });
    return {
      cancelled: exact.cancelled,
      adaptive: false,
      total,
      solvedCount: exact.solvedCount,
      interpolatedCount: 0,
      rounds: 0,
      solvedIndices: [...solved.keys()].sort((a, b) => a - b),
      samples: exact.samples,
    };
  }

  // Round 0: emit initial progress for index 0 (matches browser-pi2-q & app-process-loading)
  // and solve the initial coarse variable-step anchors (always includes 0 and total - 1).
  if (onProgress) {
    onProgress({ index: 0, total, frequency_hz: frequencies[0], solvedCount: 0, phase: 'solve' });
  }
  if (isCancelled()) {
    return { cancelled: true, adaptive: true, total, solvedCount: 0, interpolatedCount: 0, rounds: 0, solvedIndices: [], samples: [] };
  }

  const initialAnchors = selectInitialAnchors(frequencies);
  const initialResults = await evaluateBatch(initialAnchors);
  if (isCancelled()) {
    return { cancelled: true, adaptive: true, total, solvedCount: solved.size, interpolatedCount: 0, rounds: 0, solvedIndices: [], samples: [] };
  }

  for (let k = 0; k < initialAnchors.length; k++) {
    const idx = initialAnchors[k];
    if (!initialResults || initialResults[k] == null) {
      if (isCancelled()) {
        return { cancelled: true, adaptive: true, total, solvedCount: solved.size, interpolatedCount: 0, rounds: 0, solvedIndices: [...solved.keys()].sort((a, b) => a - b), samples: [] };
      }
      throw Error(`Missing solver result for anchor index ${idx}`);
    }
    solved.set(idx, initialResults[k]);
  }

  // Emit index 0 immediately and yield so mid-sweep cancellation takes effect before refinement rounds!
  if (onSample) {
    await onSample(0, solved.get(0), {
      index: 0,
      total,
      done: total === 1,
      interpolated: false,
      solvedCount: solved.size,
    });
  }
  if (total > 1 && yieldTask) await yieldTask();
  if (isCancelled()) {
    return {
      cancelled: true,
      adaptive: true,
      total,
      solvedCount: solved.size,
      interpolatedCount: 0,
      rounds: 0,
      solvedIndices: [...solved.keys()].sort((a, b) => a - b),
      samples: [solved.get(0)],
    };
  }

  // Validate anchor smoothness/compatibility (e.g. CAP dispatch, non-finite, or mesh jumps fall back to exact).
  const template = solved.get(0);
  let adaptiveValid = isValidTwoPortSample(template);
  if (adaptiveValid) {
    for (const idx of initialAnchors) {
      const s = solved.get(idx);
      if (!isValidTwoPortSample(s) || !structurallyCompatible(template, s)) {
        adaptiveValid = false;
        break;
      }
    }
  }

  if (!adaptiveValid) {
    const exact = await runExactFallback({
      frequencies,
      evaluateBatch,
      onProgress,
      onSample,
      isCancelled,
      yieldTask,
      solved,
      startEmitIndex: 1,
      exactBatchSize,
    });
    return {
      cancelled: exact.cancelled,
      adaptive: false,
      total,
      solvedCount: exact.solvedCount,
      interpolatedCount: 0,
      rounds: 0,
      solvedIndices: [...solved.keys()].sort((a, b) => a - b),
      samples: exact.samples,
    };
  }

  const isTransformer = Boolean(template.transformer);
  let rounds = 0;

  // Adaptive refinement rounds: test every un-evaluated interval with dual-basis Bulirsch-Stoer
  // (rational in f vs rational in sqrt(f)) + embedded lower-order check + sign-change check.
  while (rounds < maxRounds) {
    if (isCancelled()) {
      return {
        cancelled: true,
        adaptive: true,
        total,
        solvedCount: solved.size,
        interpolatedCount: 0,
        rounds,
        solvedIndices: [...solved.keys()].sort((a, b) => a - b),
        samples: [solved.get(0)],
      };
    }
    const anchors = [...solved.keys()].sort((a, b) => a - b);
    if (anchors.length >= total) break;

    const evalDual = makeInterpolator(anchors, frequencies, solved, isTransformer, maxWindow);
    const toRefine = [];

    for (let k = 0; k < anchors.length - 1; k++) {
      const a = anchors[k], b = anchors[k + 1];
      if (b - a <= 1) continue;
      const testPts = (b - a >= 5)
        ? [a + Math.floor((b - a) / 3), (a + b) >> 1, a + Math.floor((2 * (b - a)) / 3)]
        : [(a + b) >> 1];

      let worst = 0;
      for (const pt of testPts) {
        const dual = evalDual(frequencies[pt]);
        if (dual.f.pole || dual.u.pole) {
          worst = Infinity;
          break;
        }
        const dDual = estimateStateDiff(dual.f.hi, dual.u.hi, frequencies[pt], isTransformer, true);
        const dPrev = Math.min(
          estimateStateDiff(dual.f.hi, dual.f.prev, frequencies[pt], isTransformer, false),
          estimateStateDiff(dual.u.hi, dual.u.prev, frequencies[pt], isTransformer, false),
        );
        const err = Math.max(dDual, prevWeight * dPrev);
        if (err > worst) worst = err;
      }

      const signFlip = (b - a > 2) && hasResonanceSignChange(solved.get(a), solved.get(b), isTransformer);
      if (worst > relTol || signFlip) {
        toRefine.push((a + b) >> 1);
      }
    }

    if (toRefine.length === 0) break;

    rounds++;
    if (onProgress) {
      onProgress({
        index: toRefine[0],
        total,
        frequency_hz: frequencies[toRefine[0]],
        solvedCount: solved.size,
        phase: 'refine',
      });
    }
    const waveResults = await evaluateBatch(toRefine);
    if (isCancelled()) {
      return {
        cancelled: true,
        adaptive: true,
        total,
        solvedCount: solved.size,
        interpolatedCount: 0,
        rounds,
        solvedIndices: [...solved.keys()].sort((a, b) => a - b),
        samples: [solved.get(0)],
      };
    }

    let waveValid = true;
    for (let k = 0; k < toRefine.length; k++) {
      const idx = toRefine[k];
      if (!waveResults || waveResults[k] == null) {
        if (isCancelled()) {
          return {
            cancelled: true,
            adaptive: true,
            total,
            solvedCount: solved.size,
            interpolatedCount: 0,
            rounds,
            solvedIndices: [...solved.keys()].sort((a, b) => a - b),
            samples: [solved.get(0)],
          };
        }
        throw Error(`Missing solver result for refinement index ${idx}`);
      }
      solved.set(idx, waveResults[k]);
      if (!isValidTwoPortSample(waveResults[k]) || !structurallyCompatible(template, waveResults[k])) {
        waveValid = false;
      }
    }

    if (!waveValid) {
      const exact = await runExactFallback({
        frequencies,
        evaluateBatch,
        onProgress,
        onSample,
        isCancelled,
        yieldTask,
        solved,
        startEmitIndex: 1,
        exactBatchSize,
      });
      return {
        cancelled: exact.cancelled,
        adaptive: false,
        total,
        solvedCount: exact.solvedCount,
        interpolatedCount: 0,
        rounds,
        solvedIndices: [...solved.keys()].sort((a, b) => a - b),
        samples: exact.samples,
      };
    }

    if (yieldTask) await yieldTask();
  }

  // Reconstruct all non-anchor points and emit indices 1..total-1 in strictly increasing order.
  const finalAnchors = [...solved.keys()].sort((a, b) => a - b);
  const evalFinal = makeInterpolator(finalAnchors, frequencies, solved, isTransformer, maxWindow);
  const samples = new Array(total);
  samples[0] = solved.get(0);
  let interpolatedCount = 0;

  for (let i = 1; i < total; i++) {
    if (isCancelled()) {
      return {
        cancelled: true,
        adaptive: true,
        total,
        solvedCount: solved.size,
        interpolatedCount,
        rounds,
        solvedIndices: [...solved.keys()].sort((a, b) => a - b),
        samples: samples.slice(0, i),
      };
    }

    let sample;
    let interpolated = false;
    if (solved.has(i)) {
      sample = solved.get(i);
    } else {
      const dual = evalFinal(frequencies[i]);
      let est;
      if (!dual.u.pole) est = dual.u.hi;
      else if (!dual.f.pole) est = dual.f.hi;
      else est = dual.fallback();

      const physicsMode = options?.request?.physics_mode !== undefined ? Boolean(options.request.physics_mode) : true;
      const candidate = reconstructTwoPortSample(template, frequencies[i], est.y, est.shunts, { physicsMode });
      if (isValidTwoPortSample(candidate)) {
        sample = candidate;
        interpolated = true;
        interpolatedCount++;
      } else {
        // Last-resort exact solve for any pathological point.
        const exactRes = await evaluateBatch([i]);
        if (isCancelled()) {
          return {
            cancelled: true,
            adaptive: true,
            total,
            solvedCount: solved.size,
            interpolatedCount,
            rounds,
            solvedIndices: [...solved.keys()].sort((a, b) => a - b),
            samples: samples.slice(0, i),
          };
        }
        sample = exactRes[0];
        solved.set(i, sample);
      }
    }

    samples[i] = sample;
    const done = i === total - 1;
    if (onSample) {
      await onSample(i, sample, {
        index: i,
        total,
        done,
        interpolated,
        solvedCount: solved.size,
      });
    }
    if (!done && yieldTask) await yieldTask();
  }

  return {
    cancelled: false,
    adaptive: true,
    total,
    solvedCount: solved.size,
    interpolatedCount,
    rounds,
    solvedIndices: [...solved.keys()].sort((a, b) => a - b),
    samples,
  };
}
