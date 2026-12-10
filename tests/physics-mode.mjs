import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { parseTechnology, configureKernel, createGeometry } from '../web/technology.mjs';
import {
  CONFIG_FIELDS,
  defaultConfig,
  validateField,
  saveConfig,
  loadConfig,
  exportConfigJSON,
  importConfigJSON,
  formatConfigSummary,
} from '../web/ui-config.mjs';

const ROOT = resolve('.');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

// Complex arithmetic helpers
const cAdd = (a, b) => [a[0] + b[0], a[1] + b[1]];
const cSub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const cMul = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const cDiv = (a, b) => {
  const d = b[0] * b[0] + b[1] * b[1];
  return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
};
const cAbs2 = (a) => a[0] * a[0] + a[1] * a[1];

// Exact 2x2 Cholesky SPD check for a real symmetric matrix (returns true iff strictly positive definite)
function isSymmetricPositiveDefinite(A) {
  const n = A.length;
  const L = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i][j];
      for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
      if (i === j) {
        if (!(s > 0)) return false;
        L[i][j] = Math.sqrt(s);
      } else {
        L[i][j] = s / L[j][j];
      }
    }
  }
  return true;
}

function canonicalYFromRaw(m) {
  // ASITIC raw matrix swaps Port 1 (node 0 -> y22) and Port 2 (node n -> y11)
  return [[m[1][1], m[1][0]], [m[0][1], m[0][0]]];
}

function exactSFromCanonicalY(Y, z0 = 50) {
  const y0 = [1 / z0, 0];
  const y11 = Y[0][0], y12 = Y[0][1], y21 = Y[1][0], y22 = Y[1][1];
  const d = cSub(cMul(cAdd(y0, y11), cAdd(y0, y22)), cMul(y12, y21));
  const s11 = cDiv(cAdd(cMul(cSub(y0, y11), cAdd(y0, y22)), cMul(y12, y21)), d);
  const s12 = cDiv(cMul([-2 / z0, 0], y12), d);
  const s21 = cDiv(cMul([-2 / z0, 0], y21), d);
  const s22 = cDiv(cAdd(cMul(cAdd(y0, y11), cSub(y0, y22)), cMul(y12, y21)), d);
  return [[s11, s12], [s21, s22]];
}

function maxSigma2x2(S) {
  const a = cAbs2(S[0][0]) + cAbs2(S[1][0]);
  const d = cAbs2(S[0][1]) + cAbs2(S[1][1]);
  const b0 = S[0][0][0] * S[0][1][0] + S[0][0][1] * S[0][1][1] + S[1][0][0] * S[1][1][0] + S[1][0][1] * S[1][1][1];
  const b1 = S[0][0][0] * S[0][1][1] - S[0][0][1] * S[0][1][0] + S[1][0][0] * S[1][1][1] - S[1][0][1] * S[1][1][0];
  const tr = a + d;
  const disc = Math.sqrt(Math.max(0, (a - d) * (a - d) + 4 * (b0 * b0 + b1 * b1)));
  return Math.sqrt(Math.max(0, 0.5 * (tr + disc)));
}

// --- Dual Backend Adapter (dist/asitic.js in CI/WASM, else build/all-geometry-modes-runner) ---
async function createBackend() {
  const wasmJs = resolve(ROOT, 'dist/asitic.js');
  if (existsSync(wasmJs)) {
    const { default: makeKernel } = await import(wasmJs);
    const kernel = await makeKernel();
    kernel._set_potential_memo?.(1);
    return {
      name: 'wasm (dist/asitic.js)',
      async setModes(physics, ref) {
        kernel._set_reference_numerics(ref ? 1 : 0);
        kernel._set_physics_mode(physics ? 1 : 0);
      },
      async setup(tekRelPath, creators, fft) {
        const tech = parseTechnology(readFileSync(resolve(ROOT, tekRelPath), 'utf8'));
        configureKernel(kernel, tech);
        let layout;
        for (let i = 0; i < creators.length; i++) {
          const c = creators[i];
          layout = createGeometry(kernel, c.id, c.keywords, c.answers ?? '', {
            domain: { ...tech.domain, cells_x: fft[0], cells_y: fft[1] },
            append: i > 0,
          });
        }
        return { tech, layout };
      },
      async solveCAP(ctx, device, ground, freqHz, contactCells, fft, unfolded = 0) {
        const { tech } = ctx;
        const ptr = kernel._simulate_capacitance(
          device, ground, freqHz, contactCells[0], contactCells[1],
          tech.domain.x, tech.domain.y, fft[0], fft[1], 1024, unfolded ? 1 : 0,
        );
        const res = JSON.parse(kernel.UTF8ToString(ptr));
        if (res.error) throw Error(res.error);
        return res;
      },
      async solvePI2(ctx, freqHz, cells, fft, eddy) {
        const { tech } = ctx;
        const ptr = kernel._simulate_network(
          0, -1, freqHz,
          cells[0], cells[1], cells[2], cells[3], cells[4],
          tech.domain.x, tech.domain.y, fft[0], fft[1],
          256, 2048,
          eddy[0], eddy[1], eddy[2], eddy[3], 250000,
        );
        const res = JSON.parse(kernel.UTF8ToString(ptr));
        if (res.error) throw Error(res.error);
        return res;
      },
      async probeTwoPortOutput(yFlat, bank, transformer, freqHz, physics, ref) {
        kernel._set_reference_numerics(ref ? 1 : 0);
        kernel._set_physics_mode(physics ? 1 : 0);
        const mem = kernel._malloc(17 * 8);
        try {
          kernel.HEAPF64.set([...yFlat, ...bank], mem / 8);
          return JSON.parse(kernel.UTF8ToString(kernel._probe_two_port_output(mem, mem + 64, transformer ? 1 : 0, freqHz)));
        } finally {
          kernel._free(mem);
        }
      },
      close() {},
    };
  }

  const runnerBin = resolve(ROOT, 'build/all-geometry-modes-runner');
  assert.ok(existsSync(runnerBin), 'Build dist/asitic.js (tools/build.py) or build/all-geometry-modes-runner before running tests/physics-mode.mjs');
  const proc = spawn(runnerBin, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  let buffer = '';
  const waiters = [];
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (waiters.length) waiters.shift()(line);
    }
  });
  const cmd = (line) => new Promise((res) => { waiters.push(res); proc.stdin.write(line + '\n'); });

  return {
    name: 'native (build/all-geometry-modes-runner)',
    async setModes(physics, ref) {
      await cmd(`SET_REF_NUM\t${ref ? 1 : 0}`);
      await cmd(`SET_PHYSICS_MODE\t${physics ? 1 : 0}`);
    },
    async setup(tekRelPath, creators, fft) {
      const tech = parseTechnology(readFileSync(resolve(ROOT, tekRelPath), 'utf8'));
      await cmd('RESET_TECH');
      await cmd('SET_MEMO\t1');
      for (let i = 0; i < tech.substrate.length; i++) {
        await cmd(`SET_SUB\t${i}\t${tech.substrate[i]}`);
        await cmd(`SET_SUB_MAT\t${i}\t${tech.dielectric[i].permittivity}\t${tech.dielectric[i].resistivity}`);
      }
      await cmd('FIN_TECH');
      for (let i = 0; i < tech.metals.length; i++) {
        const m = tech.metals[i];
        await cmd(`SET_METAL\t${i}\t${m.height}\t${m.thickness}\t${m.resistance}\t${m.layer}`);
        await cmd(`SET_LAYER_NAME\t0\t${i}\t${m.name}`);
      }
      for (let i = 0; i < tech.vias.length; i++) {
        const v = tech.vias[i];
        await cmd(`SET_VIA\t${i}\t${v.bottom}\t${v.top}\t${v.width}\t${v.spacing}\t${v.over1}\t${v.over2}\t${v.resistance}`);
        await cmd(`SET_LAYER_NAME\t1\t${i}\t${v.name}`);
      }
      let layout;
      for (let i = 0; i < creators.length; i++) {
        const c = creators[i];
        const raw = await cmd(`CREATE\t${c.id}\t${c.keywords}\t${c.answers ?? ''}\t${tech.domain.x}\t${tech.domain.y}\t${fft[0]}\t${fft[1]}\t0.01\t0\t${i > 0 ? 1 : 0}`);
        layout = JSON.parse(raw);
        if (layout.error) throw Error(layout.error);
      }
      return { tech, layout };
    },
    async solveCAP(ctx, device, ground, freqHz, contactCells, fft, unfolded = 0) {
      const { tech } = ctx;
      const raw = await cmd(`CAP\t${device}\t${ground}\t${freqHz}\t${contactCells[0]}\t${contactCells[1]}\t${tech.domain.x}\t${tech.domain.y}\t${fft[0]}\t${fft[1]}\t1024\t${unfolded ? 1 : 0}`);
      const res = JSON.parse(raw);
      if (res.error) throw Error(res.error);
      return res;
    },
    async solvePI2(ctx, freqHz, cells, fft, eddy) {
      const { tech } = ctx;
      const raw = await cmd(`PI2\t0\t-1\t${freqHz}\t${cells[0]}\t${cells[1]}\t${cells[2]}\t${cells[3]}\t${cells[4]}\t${tech.domain.x}\t${tech.domain.y}\t${fft[0]}\t${fft[1]}\t256\t2048\t${eddy[0]}\t${eddy[1]}\t${eddy[2]}\t${eddy[3]}\t250000`);
      const res = JSON.parse(raw);
      if (res.error) throw Error(res.error);
      return res;
    },
    async probeTwoPortOutput(yFlat, bank, transformer, freqHz, physics, ref) {
      const nativeBin = resolve(ROOT, 'build/native-geometry');
      assert.ok(existsSync(nativeBin), 'Build build/native-geometry (tools/build_native.py)');
      const out = execFileSync(
        nativeBin,
        ['--output', freqHz, transformer ? 1 : 0, ...yFlat, ...bank].map(String),
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            REASITIC_PHYSICS_MODE: physics ? '1' : '0',
            REASITIC_REFERENCE_NUMERICS: ref ? '1' : '0',
          },
        },
      );
      return JSON.parse(out);
    },
    close() { proc.stdin.end(); proc.kill(); },
  };
}

const backend = await createBackend();
try {
  // 0. Kernel default must be physics_mode = true (Enhanced 3D Physics ON by default)
  {
    const ctx = await backend.setup('web/technology/CMOS.tek', [
      { id: 0, keywords: 'NAME=A:LEN=160:WID=160:W=10:S=5:N=3:METAL=M5:EXIT=M4:XORG=176:YORG=176:ORIENT=0:PHASE=1' },
    ], [128, 128]);
    const freqHz = 5e9;
    const cells = [50, 2.5, 1.0, 50, 20];
    const defRes = await backend.solvePI2(ctx, freqHz, cells, [128, 128], [0, 0, 0, 0]);
    await backend.setModes(true, false);
    const explicitOn = await backend.solvePI2(ctx, freqHz, cells, [128, 128], [0, 0, 0, 0]);
    await backend.setModes(false, false);
    const explicitOff = await backend.solvePI2(ctx, freqHz, cells, [128, 128], [0, 0, 0, 0]);
    assert.deepEqual(defRes.matrix, explicitOn.matrix, 'Kernel must default to physics_mode=true');
    assert.notDeepEqual(defRes.matrix, explicitOff.matrix, 'Default physics_mode=true must differ from legacy 1999 ASITIC');
  }

  // 1. BiCMOS MSUB (layer=1) vs M3/M2 (layer=2) cross-layer passivity & symmetry
  {
    await backend.setModes(true, false);
    const ctx = await backend.setup('web/technology/BiCMOS.tek', [
      { id: 0, keywords: 'NAME=A:LEN=120:WID=120:W=10:S=2:N=1.5:METAL=M3:EXIT=M2:XORG=100:YORG=100:ORIENT=0:PHASE=1' },
      { id: 2, keywords: 'NAME=G:LEN=120:WID=20:METAL=MSUB:XORG=100:YORG=260:ORIENT=0:PHASE=1' },
    ], [128, 128]);

    for (const [dev, gnd] of [[0, 1], [1, 0]]) {
      for (const freqHz of [1e8, 5e9, 20e9]) {
        const cap = await backend.solveCAP(ctx, dev, gnd, freqHz, [50, 20], [128, 128], 0);
        assert.ok(cap.capacitance_f > 0, `BiCMOS CAP (${dev} vs ${gnd} @ ${freqHz}): C must be > 0, got ${cap.capacitance_f}`);
        assert.ok(cap.resistance > 0, `BiCMOS CAP (${dev} vs ${gnd} @ ${freqHz}): R must be > 0, got ${cap.resistance}`);
        const Y = cap.matrix;
        const n = Y.length;
        let maxAsym = 0;
        const ReY = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => Y[i][j][0]));
        const ImY = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => Y[i][j][1]));
        for (let i = 0; i < n; i++) {
          for (let j = 0; j < n; j++) {
            maxAsym = Math.max(maxAsym, Math.hypot(Y[i][j][0] - Y[j][i][0], Y[i][j][1] - Y[j][i][1]));
          }
        }
        assert.ok(maxAsym < 1e-12, `BiCMOS CAP matrix asymmetry ${maxAsym}`);
        assert.ok(isSymmetricPositiveDefinite(ReY), `BiCMOS CAP Re(Y) must be strictly SPD (${dev} vs ${gnd} @ ${freqHz})`);
        assert.ok(isSymmetricPositiveDefinite(ImY), `BiCMOS CAP Im(Y) must be strictly SPD (${dev} vs ${gnd} @ ${freqHz})`);
      }
    }
  }

  // 2. T03 1 mOhm-cm CMOS inductive image screening + 1-layer eddy stability
  {
    const ctx = await backend.setup('web/technology/CMOS.tek', [
      { id: 0, keywords: 'NAME=A:LEN=160:WID=160:W=10:S=5:N=3:METAL=M5:EXIT=M4:XORG=176:YORG=176:ORIENT=0:PHASE=1' },
    ], [128, 128]);
    const freqHz = 5e9;
    const w = 2 * Math.PI * freqHz;
    const cells = [50, 2.5, 1.0, 50, 20];

    await backend.setModes(false, false);
    const leg = await backend.solvePI2(ctx, freqHz, cells, [128, 128], [0, 0, 0, 0]);
    const Yleg = canonicalYFromRaw(leg.matrix);
    const ZsLeg = cDiv([1, 0], [-Yleg[1][0][0], -Yleg[1][0][1]]);
    const Lleg = (ZsLeg[1] / w) * 1e9;
    const Rleg = ZsLeg[0];

    await backend.setModes(true, false);
    const physOff = await backend.solvePI2(ctx, freqHz, cells, [128, 128], [0, 0, 0, 0]);
    const phys1L = await backend.solvePI2(ctx, freqHz, cells, [128, 128], [1, 1, 0, 0]);
    const Yp = canonicalYFromRaw(physOff.matrix);
    const ZsP = cDiv([1, 0], [-Yp[1][0][0], -Yp[1][0][1]]);
    const Lp = (ZsP[1] / w) * 1e9;
    const Rp = ZsP[0];
    const Q1p = -Yp[0][0][1] / Yp[0][0][0];
    const Sp = exactSFromCanonicalY(Yp, 50);

    // Inductive image screening (-Delta L) & strong eddy loss (+Delta R) on 1 mOhm-cm p++ Si
    assert.ok(Lp > 0.9 && Lp < 0.80 * Lleg, `Expected strong inductive image screening on T03: L_phys=${Lp.toFixed(3)} nH vs L_leg=${Lleg.toFixed(3)} nH`);
    assert.ok(Rp > 1.8 * Rleg && Rp < 25, `Expected strong eddy resistance on T03: R_phys=${Rp.toFixed(2)} vs R_leg=${Rleg.toFixed(2)} Ohm`);
    assert.ok(Q1p > 1.5 && Q1p < 3.5, `Expected realistic T03 Q1 @ 5 GHz, got ${Q1p.toFixed(3)}`);
    assert.ok(maxSigma2x2(Sp) <= 1.0 + 1e-12, `T03 physics S must be passive, sigma1=${maxSigma2x2(Sp)}`);

    // 1-layer eddy stability: must be finite, positive, and identical to eddy_mode=0 in physics mode
    assert.deepEqual(phys1L.matrix, physOff.matrix, 'Physics mode must be invariant to 1-layer eddy_mode=1 (no legacy 1-layer blow-up)');

    // 3. reference_numerics(1) bit-exact override of physics_mode(1)
    await backend.setModes(false, true);
    const ref0 = await backend.solvePI2(ctx, freqHz, cells, [128, 128], [0, 0, 0, 0]);
    await backend.setModes(true, true);
    const ref1 = await backend.solvePI2(ctx, freqHz, cells, [128, 128], [0, 0, 0, 0]);
    assert.deepEqual(ref1, ref0, 'reference_numerics(1) must force physics_mode() to false bit-for-bit');
  }

  // 4. Exact S11 on strongly asymmetric Y (isolated probe + integrated PI2)
  {
    // Raw ASITIC order: [y11_r, y11_i, y12_r, y12_i, y21_r, y21_i, y22_r, y22_i]
    // where canonical Port 1 = raw y22 and canonical Port 2 = raw y11.
    const yRaw = [0.012, -0.031, -0.004, 0.019, -0.004, 0.019, 0.043, -0.011];
    const bank = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const outPhys = await backend.probeTwoPortOutput(yRaw, bank, false, 5e9, true, false);
    const outLeg = await backend.probeTwoPortOutput(yRaw, bank, false, 5e9, false, false);
    const outRef0 = await backend.probeTwoPortOutput(yRaw, bank, false, 5e9, false, true);
    const outRefOverride = await backend.probeTwoPortOutput(yRaw, bank, false, 5e9, true, true);

    const Ycanon = [[[yRaw[6], yRaw[7]], [yRaw[4], yRaw[5]]], [[yRaw[2], yRaw[3]], [yRaw[0], yRaw[1]]]];
    const Sexact = exactSFromCanonicalY(Ycanon, 50);
    const Sphys = outPhys.scattering_matrix;
    const Sleg = outLeg.scattering_matrix;

    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 2; c++) {
        const err = Math.hypot(Sphys[r][c][0] - Sexact[r][c][0], Sphys[r][c][1] - Sexact[r][c][1]);
        assert.ok(err < 1e-14, `Physics S[${r}][${c}] mismatch: ${err}`);
      }
    }
    const legS11Err = Math.hypot(Sleg[0][0][0] - Sexact[0][0][0], Sleg[0][0][1] - Sexact[0][0][1]);
    assert.ok(legS11Err > 0.05, `Legacy S11 should preserve historical asymmetric discrepancy, got ${legS11Err}`);
    assert.deepEqual(outRefOverride.scattering_matrix, outRef0.scattering_matrix, 'reference_numerics(1) must override S11 back to reference legacy');
  }

  // 5. UI Config, HTML, App & Worker toggle verification
  {
    assert.ok(CONFIG_FIELDS.physicsMode, 'CONFIG_FIELDS.physicsMode must exist');
    assert.equal(CONFIG_FIELDS.physicsMode.default, true, 'physicsMode must default to true');
    assert.equal(defaultConfig().physicsMode, true);
    assert.equal(validateField('physicsMode', true).value, true);
    assert.equal(validateField('physicsMode', false).value, false);

    const storage = createMemoryStorage();
    saveConfig({ ...defaultConfig(), physicsMode: false }, storage);
    assert.equal(loadConfig(storage).config.physicsMode, false);
    const exported = exportConfigJSON({ ...defaultConfig(), physicsMode: false });
    assert.equal(importConfigJSON(exported).config.physicsMode, false);

    const sumOn = formatConfigSummary(defaultConfig()).pills.find((x) => x.key === 'physicsMode');
    const sumOff = formatConfigSummary({ ...defaultConfig(), physicsMode: false }).pills.find((x) => x.key === 'physicsMode');
    assert.equal(sumOn.value, '3D Maxwell');
    assert.equal(sumOn.modified, false);
    assert.equal(sumOff.value, 'ASITIC');
    assert.equal(sumOff.modified, true);

    const html = readFileSync(resolve(ROOT, 'web/index.html'), 'utf8');
    assert.ok(html.includes('id="physics-mode" type="checkbox" checked'), 'web/index.html #physics-mode must be checked by default');
    assert.ok(html.includes('id="cfg-physics-mode" type="checkbox" checked'), 'web/index.html #cfg-physics-mode must be checked by default');
    const forbiddenVendorTag = ['A', 'D', 'S'].join('');
    assert.ok(!new RegExp(`(^|[^a-z])${forbiddenVendorTag}([^a-z]|$)`, 'i').test(html), 'web/index.html must not contain third-party vendor branding');

    const appJs = readFileSync(resolve(ROOT, 'web/app.mjs'), 'utf8');
    assert.ok(appJs.includes("['physics-mode','cfg-physics-mode']"), 'web/app.mjs missing mirrored toggle pair');
    assert.ok(appJs.includes("physics_mode:Boolean($('physics-mode')?.checked)"), 'web/app.mjs missing worker physics_mode forwarding');

    const workerJs = readFileSync(resolve(ROOT, 'web/worker.mjs'), 'utf8');
    assert.ok(workerJs.includes('_set_physics_mode'), 'web/worker.mjs missing _set_physics_mode binding');

    const poolJs = readFileSync(resolve(ROOT, 'web/worker-pool.mjs'), 'utf8');
    assert.ok(poolJs.includes('physicsMode'), 'web/worker-pool.mjs missing physicsMode state sync');
  }

  console.log(`Physics mode (${backend.name}): BiCMOS MSUB-vs-M3 cross-layer passivity, T03 1 mOhm-cm image screening, 1-layer eddy stability, exact asymmetric S11, reference_numerics override, and UI/worker toggle all pass`);
} finally {
  backend.close();
}
