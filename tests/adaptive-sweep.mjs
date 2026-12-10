import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { parseTechnology, configureKernel, createGeometry } from '../web/technology.mjs';
import {
  portSampleSummary,
  portSweepRecord,
  portSweepScatteringCSV,
  portSweepMetricsCSV,
  runAdaptivePortSweep,
  shouldUseAdaptiveSweep,
} from '../web/port-sweep.mjs';
import {
  reconstructTwoPortSample,
  ADAPTIVE_SWEEP_DEFAULTS,
} from '../web/adaptive-sweep.mjs';
import { OPT_ADAPTIVE_SWEEP } from '../web/build-options.mjs';

const ROOT = resolve('.');

// --- Solver Backend Adapter (uses dist/asitic.js in CI/WASM, else build/all-geometry-modes-runner) ---
async function createSolverBackend() {
  const wasmJs = resolve(ROOT, 'dist/asitic.js');
  if (existsSync(wasmJs)) {
    const { default: makeKernel } = await import(wasmJs);
    const kernel = await makeKernel();
    kernel._set_potential_memo?.(1);
    return {
      name: 'wasm (dist/asitic.js)',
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
      async solvePI2(ctx, freqHz, cells, fft, eddy, filamentLimit = 2048) {
        const { tech } = ctx;
        const ptr = kernel._simulate_network(
          0, -1, freqHz,
          cells[0], cells[1], cells[2], cells[3], cells[4],
          tech.domain.x, tech.domain.y, fft[0], fft[1],
          256, filamentLimit,
          eddy[0], eddy[1], eddy[2], eddy[3], 250000,
        );
        const res = JSON.parse(kernel.UTF8ToString(ptr));
        if (res.error) throw Error(res.error);
        return res;
      },
      async solveTransformer(ctx, freqHz, cells, fft, eddy, termination = 0) {
        const { tech } = ctx;
        const ptr = kernel._simulate_transformer(
          1, 0, -1, freqHz,
          cells[0], cells[1], cells[2], cells[3], cells[4],
          tech.domain.x, tech.domain.y, fft[0], fft[1],
          256, 2048,
          eddy[0], eddy[1], eddy[2], eddy[3], termination, 250000,
        );
        const res = JSON.parse(kernel.UTF8ToString(ptr));
        if (res.error) throw Error(res.error);
        return res;
      },
      close() {},
    };
  }

  const runnerBin = resolve(ROOT, 'build/all-geometry-modes-runner');
  assert.ok(existsSync(runnerBin), 'Build dist/asitic.js (tools/build.py) or build/all-geometry-modes-runner before running tests/adaptive-sweep.mjs');
  const proc = spawn(runnerBin, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  let buffer = '';
  const waiters = [];
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', chunk => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (waiters.length) waiters.shift()(line);
    }
  });
  const cmd = line => new Promise(res => { waiters.push(res); proc.stdin.write(line + '\n'); });

  return {
    name: 'native (build/all-geometry-modes-runner)',
    async setup(tekRelPath, creators, fft) {
      const tech = parseTechnology(readFileSync(resolve(ROOT, tekRelPath), 'utf8'));
      await cmd('RESET_TECH');
      await cmd('SET_REF_NUM\t0');
      await cmd('SET_MEMO\t1');
      for (let i = 0; i < tech.substrate.length; i++) {
        await cmd(`SET_SUB\t${i}\t${tech.substrate[i]}`);
        await cmd(`SET_SUB_MAT\t${i}\t${tech.dielectric[i].permittivity}\t${tech.dielectric[i].resistivity}`);
      }
      await cmd('FIN_TECH');
      for (let i = 0; i < tech.metals.length; i++) {
        const m = tech.metals[i];
        await cmd(`SET_METAL\t${i}\t${m.height}\t${m.thickness}\t${m.sheet_milliohms}\t${m.layer}`);
        await cmd(`SET_LAYER_NAME\t0\t${i}\t${m.name}`);
      }
      for (let i = 0; i < tech.vias.length; i++) {
        const v = tech.vias[i];
        await cmd(`SET_VIA\t${i}\t${v.from}\t${v.to}\t${v.width}\t${v.spacing}\t${v.margin}\t${v.resistance}\t${v.top_margin ?? v.margin}`);
        if (v.name) await cmd(`SET_LAYER_NAME\t1\t${i}\t${v.name}`);
      }
      for (let i = 0; i < creators.length; i++) {
        const c = creators[i];
        const created = JSON.parse(await cmd(`CREATE\t${c.id}\t${c.keywords}\t${c.answers ?? ''}\t${tech.domain.x}\t${tech.domain.y}\t${fft[0]}\t${fft[1]}\t0.1\t1\t${i > 0 ? 1 : 0}`));
        if (created.error) throw Error('CREATE failed: ' + created.error);
      }
      return { tech };
    },
    async solvePI2(ctx, freqHz, cells, fft, eddy, filamentLimit = 2048) {
      const { tech } = ctx;
      const line = await cmd(`PI2\t0\t-1\t${freqHz}\t${cells.join('\t')}\t${tech.domain.x}\t${tech.domain.y}\t${fft[0]}\t${fft[1]}\t256\t${filamentLimit}\t${eddy.join('\t')}\t250000`);
      const res = JSON.parse(line);
      if (res.error) throw Error(res.error);
      return res;
    },
    async solveTransformer(ctx, freqHz, cells, fft, eddy, termination = 0) {
      const { tech } = ctx;
      const line = await cmd(`TRANS\t1\t0\t-1\t${freqHz}\t${cells.join('\t')}\t${tech.domain.x}\t${tech.domain.y}\t${fft[0]}\t${fft[1]}\t256\t2048\t${eddy.join('\t')}\t${termination}\t250000`);
      const res = JSON.parse(line);
      if (res.error) throw Error(res.error);
      return res;
    },
    close() { proc.kill(); },
  };
}

function relErr(actual, expected, floor = 1e-15) {
  return Math.abs(actual - expected) / Math.max(Math.abs(expected), floor);
}

const backend = await createSolverBackend();
console.log(`Adaptive sweep test suite using ${backend.name} (OPT_ADAPTIVE_SWEEP=${OPT_ADAPTIVE_SWEEP})`);

try {
  // =========================================================================
  // 1. Exact reconstruction parity against C++ kernel (PI2 + CALCTRANS)
  // =========================================================================
  {
    const ctx = await backend.setup(
      'web/technology/CMOS.tek',
      [{ id: 0, keywords: 'NAME=P:LEN=100:WID=90:W=3:S=2:N=2:METAL=M5:EXIT=M4:XORG=0:YORG=0:ORIENT=0:PHASE=1' }],
      [256, 256],
    );
    const refA = await backend.solvePI2(ctx, 5e9, [50, 1.5, 0.5, 50, 20], [256, 256], [0, 0, 0, 0]);
    const refB = await backend.solvePI2(ctx, 15e9, [50, 1.5, 0.5, 50, 20], [256, 256], [0, 0, 0, 0]);
    const recon = reconstructTwoPortSample(refA, refB.frequency_hz, refB.matrix, refB.pi_shunts ?? null);
    const summaryExact = portSampleSummary(refB);
    const summaryRecon = portSampleSummary(recon);

    assert.deepEqual(Object.keys(summaryRecon).sort(), Object.keys(summaryExact).sort(), 'Reconstructed sample keys must match exact portSampleSummary');
    for (const key of Object.keys(summaryExact.pi)) {
      if (summaryExact.pi[key] === null) assert.equal(summaryRecon.pi[key], null);
      else assert.ok(relErr(summaryRecon.pi[key], summaryExact.pi[key]) < 1e-11, `Exact recon pi.${key}: ${summaryRecon.pi[key]} vs ${summaryExact.pi[key]}`);
    }
    assert.ok(relErr(summaryRecon.resonance_hz, summaryExact.resonance_hz) < 1e-11, 'Exact recon resonance_hz');
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 2; j++) {
        assert.ok(relErr(summaryRecon.input_impedance[i][j], summaryExact.input_impedance[i][j]) < 1e-11, `Exact recon input_impedance[${i}][${j}]`);
      }
    }
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 2; j++) {
        for (let k = 0; k < 2; k++) {
          assert.ok(relErr(summaryRecon.two_port.scattering_matrix[i][j][k], summaryExact.two_port.scattering_matrix[i][j][k], 1e-12) < 1e-11, `Exact recon S[${i}][${j}][${k}]`);
        }
      }
    }
    // Check record formatting parses to matching numbers
    for (const param of ['s', 'y', 'pi']) {
      for (const polar of [false, true]) {
        const recKey = polar ? 'polar_records' : 'records';
        const gotNums = summaryRecon.two_port[recKey][param].trim().split(/\s+/).map(Number);
        const wantNums = summaryExact.two_port[recKey][param].trim().split(/\s+/).map(Number);
        assert.equal(gotNums.length, wantNums.length, `Record column count for ${param} polar=${polar}`);
        for (let i = 0; i < wantNums.length; i++) {
          const tol = param === 'pi' ? 0.011 : 1e-10;
          const err = param === 'pi' ? Math.abs(gotNums[i] - wantNums[i]) : relErr(gotNums[i], wantNums[i], 1e-12);
          assert.ok(err <= tol, `Record ${param} polar=${polar} col ${i}: ${gotNums[i]} vs ${wantNums[i]}`);
        }
      }
    }
    // Check CSV & Touchstone exporters work on mixed [exact, recon]
    const pair = [portSampleSummary(refA), summaryRecon];
    assert.ok(portSweepRecord(pair, 's').startsWith('\n# GHZ S RI '));
    assert.ok(portSweepRecord(pair, 'pi').startsWith('\n# GHZ PI'));
    assert.equal(portSweepScatteringCSV(pair).trimEnd().split('\n').length, 1 + 4 * 2);
    assert.equal(portSweepMetricsCSV(pair).trimEnd().split('\n').length, 1 + 2);
    console.log('  [PASS] Exact PI2 reconstruction parity (all Pi/S/Z/records/CSV match < 1e-11)');
  }

  // =========================================================================
  // 2. Real reASITIC Sweeps across CMOS, 532-fil, Multi-fSR, BiCMOS, Eddy, GF180, Transformer
  // =========================================================================
  const SWEEP_CASES = [
    {
      name: 'CMOS default square (20-pt 1..39 GHz)',
      tek: 'web/technology/CMOS.tek',
      creators: [{ id: 0, keywords: 'NAME=P:LEN=100:WID=90:W=3:S=2:N=2:METAL=M5:EXIT=M4:XORG=0:YORG=0:ORIENT=0:PHASE=1' }],
      cells: [50, 1.5, 0.5, 50, 20],
      fft: [256, 256],
      eddy: [0, 0, 0, 0],
      freqsGHz: Array.from({ length: 20 }, (_, i) => 1 + 2 * i),
      maxRelErr: 5e-4,
      minSpeedup: 1.8,
    },
    {
      name: 'CMOS default square (51-pt 1..51 GHz)',
      tek: 'web/technology/CMOS.tek',
      creators: [{ id: 0, keywords: 'NAME=P:LEN=100:WID=90:W=3:S=2:N=2:METAL=M5:EXIT=M4:XORG=0:YORG=0:ORIENT=0:PHASE=1' }],
      cells: [50, 1.5, 0.5, 50, 20],
      fft: [256, 256],
      eddy: [0, 0, 0, 0],
      freqsGHz: Array.from({ length: 51 }, (_, i) => 1 + i),
      maxRelErr: 5e-4,
      minSpeedup: 3.0,
    },
    {
      name: 'CMOS L=150 W=10 S=5 N=4 (532-fil, 20-pt, crosses fSR)',
      tek: 'web/technology/CMOS.tek',
      creators: [{ id: 0, keywords: 'NAME=P:LEN=150:WID=150:W=10:S=5:N=4:METAL=M5:EXIT=M4:XORG=0:YORG=0:ORIENT=0:PHASE=1' }],
      cells: [50, 1.5, 0.5, 50, 20],
      fft: [128, 128],
      eddy: [0, 0, 0, 0],
      freqsGHz: Array.from({ length: 20 }, (_, i) => 1 + 2 * i),
      maxRelErr: 1e-3,
      minSpeedup: 1.3,
    },
    {
      name: 'CMOS large multi-fSR coil (51-pt 0.5..40.5 GHz)',
      tek: 'web/technology/CMOS.tek',
      creators: [{ id: 0, keywords: 'NAME=A:LEN=250:WID=250:W=8:S=4:N=4:METAL=M5:EXIT=M4:XORG=100:YORG=100' }],
      cells: [50, 4, 1, 50, 20],
      fft: [64, 64],
      eddy: [0, 0, 0, 0],
      freqsGHz: Array.from({ length: 51 }, (_, i) => 0.5 + 0.8 * i),
      maxRelErr: 1e-3,
      minSpeedup: 2.0,
    },
    {
      name: 'BiCMOS symsq (20-pt 1..39 GHz, crosses fSR)',
      tek: 'web/technology/BiCMOS.tek',
      creators: [{ id: 16, keywords: 'NAME=A:LEN=140:W=8:S=4:N=2:METAL=m3:EXIT=m2:XORG=100:YORG=100' }],
      cells: [50, 4, 1, 50, 20],
      fft: [128, 128],
      eddy: [0, 0, 0, 0],
      freqsGHz: Array.from({ length: 20 }, (_, i) => 1 + 2 * i),
      maxRelErr: 1e-3,
      minSpeedup: 1.6,
    },
    {
      name: 'BiCMOS sq EDDY TRUE (20-pt 1..39 GHz)',
      tek: 'web/technology/BiCMOS.tek',
      creators: [{ id: 0, keywords: 'NAME=A:LEN=120:WID=120:W=10:S=2:N=1.5:METAL=m3:EXIT=m2:XORG=100:YORG=100' }],
      cells: [50, 5, 1, 50, 20],
      fft: [128, 128],
      eddy: [1, 2, 0, 1],
      freqsGHz: Array.from({ length: 20 }, (_, i) => 1 + 2 * i),
      maxRelErr: 1e-3,
      minSpeedup: 1.8,
    },
    {
      name: 'GF180MCU D 5LM (20-pt 1..39 GHz, crosses fSR)',
      tek: 'web/technology/gf180mcuD.tek',
      creators: [{ id: 0, keywords: 'NAME=A:LEN=140:WID=140:W=8:S=4:N=3:METAL=TM:EXIT=M4:XORG=100:YORG=100' }],
      cells: [50, 4, 1, 50, 20],
      fft: [128, 128],
      eddy: [0, 0, 0, 0],
      freqsGHz: Array.from({ length: 20 }, (_, i) => 1 + 2 * i),
      maxRelErr: 1e-3,
      minSpeedup: 1.6,
    },
    {
      name: 'CMOS CALCTRANS transformer (20-pt 1..39 GHz)',
      tek: 'web/technology/CMOS.tek',
      target: 'transformer',
      creators: [
        { id: 2, keywords: 'NAME=A:LEN=100:WID=40:METAL=M5:XORG=100:YORG=100' },
        { id: 2, keywords: 'NAME=B:LEN=100:WID=40:METAL=M3:XORG=100:YORG=180' },
      ],
      cells: [100, 20, 2, 100, 40],
      fft: [32, 32],
      eddy: [0, 0, 0, 0],
      freqsGHz: Array.from({ length: 20 }, (_, i) => 1 + 2 * i),
      maxRelErr: 1e-3,
      minSpeedup: 1.8,
    },
  ];

  const PI_METRICS = ['inductance_h', 'resistance', 'capacitance_second_f', 'capacitance_first_f', 'quality_first', 'quality_second', 'quality_differential'];
  const TRANS_METRICS = ['first_inductance_h', 'second_inductance_h', 'first_resistance_ohm', 'second_resistance_ohm', 'mutual_inductance_h', 'coupling'];

  for (const c of SWEEP_CASES) {
    const ctx = await backend.setup(c.tek, c.creators, c.fft);
    const frequencies = c.freqsGHz.map(f => f * 1e9);
    const isTrans = c.target === 'transformer';

    // Collect ground-truth exact samples at every frequency point
    const exactSamples = [];
    for (const hz of frequencies) {
      const res = isTrans
        ? await backend.solveTransformer(ctx, hz, c.cells, c.fft, c.eddy, 0)
        : await backend.solvePI2(ctx, hz, c.cells, c.fft, c.eddy);
      exactSamples.push(res);
    }

    // Run adaptive sweep with batch tracking & streaming order assertions
    const emitted = [];
    const batchSizes = [];
    const progressEvents = [];
    const summary = await runAdaptivePortSweep({
      frequencies,
      target: c.target ?? 'network',
      mode: isTrans ? 'CALCTRANS' : 'PI2',
      enabled: true,
      evaluateBatch: async indices => {
        batchSizes.push(indices.length);
        return indices.map(i => exactSamples[i]);
      },
      onProgress: p => progressEvents.push(p),
      onSample: async (index, sample, meta) => {
        assert.equal(index, emitted.length, `${c.name}: out-of-order sample emission`);
        assert.equal(meta.done, index === frequencies.length - 1);
        assert.equal('interpolated' in sample, false, 'interpolated must not be an enumerable key on sample');
        if (index === frequencies.length - 1) {
          assert.equal(meta.interpolated, false, 'Final sample must be exact anchor');
          assert.ok('capacitance_matrix' in sample, 'Final sample must retain full matrices');
        }
        emitted.push(sample);
      },
      yieldTask: () => Promise.resolve(),
    });

    assert.equal(summary.cancelled, false);
    assert.equal(summary.adaptive, true);
    assert.equal(emitted.length, frequencies.length);
    assert.ok(batchSizes[0] >= 5, `${c.name}: initial anchor batch should fan out in parallel`);
    assert.equal(progressEvents[0]?.index, 0, `${c.name}: first progress event must be index 0`);
    assert.ok(summary.solvedIndices.includes(0) && summary.solvedIndices.includes(frequencies.length - 1));

    // Verify accuracy across EVERY single frequency point
    const metrics = isTrans ? TRANS_METRICS : PI_METRICS;
    let worstErr = 0, worstLabel = '';
    for (let i = 0; i < frequencies.length; i++) {
      const got = isTrans ? emitted[i].transformer : emitted[i].pi;
      const want = isTrans ? exactSamples[i].transformer : exactSamples[i].pi;
      for (const m of metrics) {
        const floor = m.startsWith('quality_') ? 0.1 : m === 'coupling' ? 0.05 : 1e-15;
        const err = relErr(got[m], want[m], floor);
        if (err > worstErr) { worstErr = err; worstLabel = `${m}@${c.freqsGHz[i]}GHz`; }
      }
    }

    const speedup = frequencies.length / summary.solvedCount;
    console.log(`  [PASS] ${c.name}: ${summary.solvedCount}/${frequencies.length} solves (${speedup.toFixed(2)}x fewer, ${summary.rounds} refine rounds) | maxErr=${(worstErr * 100).toFixed(4)}% (${worstLabel})`);
    assert.ok(worstErr < c.maxRelErr, `${c.name}: max relative error ${(worstErr * 100).toFixed(4)}% >= ${(c.maxRelErr * 100).toFixed(4)}% (${worstLabel})`);
    assert.ok(speedup >= c.minSpeedup, `${c.name}: speedup ${speedup.toFixed(2)}x < expected ${c.minSpeedup}x`);

    // Verify all sweep exporters succeed on the adaptive output
    const summaries = emitted.map(portSampleSummary);
    assert.ok(portSweepRecord(summaries, 's').startsWith('\n# GHZ S RI '));
    assert.equal(portSweepScatteringCSV(summaries).trimEnd().split('\n').length, 1 + 4 * frequencies.length);
    assert.equal(portSweepMetricsCSV(summaries).trimEnd().split('\n').length, 1 + frequencies.length);
  }

  // =========================================================================
  // 3. Eligibility Guards, Fallbacks, Bypass & Cooperative Cancellation
  // =========================================================================
  {
    const freqs20 = Array.from({ length: 20 }, (_, i) => (1 + 2 * i) * 1e9);
    const freqs5 = Array.from({ length: 5 }, (_, i) => (1 + i) * 1e9);
    const freqs101 = Array.from({ length: 101 }, (_, i) => (1 + i) * 1e9);

    // Both call signatures of shouldUseAdaptiveSweep
    assert.equal(shouldUseAdaptiveSweep(freqs20, { enabled: true }), true);
    assert.equal(shouldUseAdaptiveSweep({ frequencies: freqs20, target: 'network', mode: 'PI2', enabled: true }), true);
    assert.equal(shouldUseAdaptiveSweep(freqs20, { enabled: false }), false);
    assert.equal(shouldUseAdaptiveSweep({ frequencies: freqs20, enabled: false }), false);
    assert.equal(shouldUseAdaptiveSweep(freqs5, { enabled: true }), false);
    assert.equal(shouldUseAdaptiveSweep(freqs20, { exact: true, enabled: true }), false);
    assert.equal(shouldUseAdaptiveSweep(freqs20, { request: { exact: true }, enabled: true }), false);
    assert.equal(shouldUseAdaptiveSweep(freqs20, { target: 'three-port', enabled: true }), false);
    assert.equal(shouldUseAdaptiveSweep(freqs20, { mode: 'CAP', enabled: true }), false);
    assert.equal(shouldUseAdaptiveSweep(freqs20, { mode: 'PI3', enabled: true }), false);
    assert.equal(shouldUseAdaptiveSweep(freqs20, { request: { automatic_cells: { alpha: 0.03, beta: 0.6 } }, enabled: true }), false);
    assert.equal(shouldUseAdaptiveSweep(freqs20, { request: { backing: { captured: true } }, enabled: true }), false);

    // Synthetic smooth RLC Pi generator for fast edge-case tests
    const makeSyntheticPi = hz => {
      const w = 2 * Math.PI * hz;
      const L = 1e-9, R = 2.0, Cs = 30e-15, Rs = 50;
      const zs = [R, w * L];
      const d = zs[0] * zs[0] + zs[1] * zs[1];
      const ys = [zs[0] / d, -zs[1] / d];
      const zsh = [Rs, -1 / (w * Cs)];
      const dsh = zsh[0] * zsh[0] + zsh[1] * zsh[1];
      const ysh = [zsh[0] / dsh, -zsh[1] / dsh];
      const y11 = [ys[0] + ysh[0], ys[1] + ysh[1]];
      const y12 = [-ys[0], -ys[1]];
      const y = [[y11, y12], [y12, y11]];
      return reconstructTwoPortSample({
        name: 'A', ground: 'A', contacts: 10, groups: 10, filaments: 20,
        mesh: { length: 50, width: 2, thickness: 1, contact_length: 50, contact_width: 20, chip_x: 512, chip_y: 512, fft_x: 64, fft_y: 64 },
        eddy: { mode: 0, layer_count: 0, indices: [], evaluations: 0, quadrature_status: [] },
        two_port: { reference_ohm: 50, headers: { s: '\n# GHZ S RI R 50', y: '\n# GHZ Y RI R 1', pi: '\n# GHZ PI' }, polar_headers: { s: '\n# GHZ S MA R 50', y: '\n# GHZ Y MA R 1', pi: '\n# GHZ PI' } },
      }, hz, y, { first: ysh, second: ysh });
    };

    // 3a. OPT_ADAPTIVE_SWEEP = false bypass
    let calls = 0;
    const resOff = await runAdaptivePortSweep({
      frequencies: freqs20,
      enabled: false,
      evaluateBatch: async idxs => { calls += idxs.length; return idxs.map(i => makeSyntheticPi(freqs20[i])); },
    });
    assert.equal(resOff.adaptive, false);
    assert.equal(resOff.solvedCount, 20);
    assert.equal(resOff.interpolatedCount, 0);
    assert.equal(calls, 20);

    // 3b. Short sweep (< 6 pts) exact bypass
    const resShort = await runAdaptivePortSweep({
      frequencies: freqs5,
      enabled: true,
      evaluateBatch: async idxs => idxs.map(i => makeSyntheticPi(freqs5[i])),
    });
    assert.equal(resShort.adaptive, false);
    assert.equal(resShort.solvedCount, 5);
    assert.equal(resShort.interpolatedCount, 0);

    // 3c. Dynamic CAP dispatch fallback
    const resCap = await runAdaptivePortSweep({
      frequencies: freqs20,
      enabled: true,
      evaluateBatch: async idxs => idxs.map(i => ({ model: 'CAP', frequency_hz: freqs20[i], matrix: [[[0, 1e-4], [0, -1e-4]], [[0, -1e-4], [0, 1e-4]]] })),
    });
    assert.equal(resCap.adaptive, false);
    assert.equal(resCap.solvedCount, 20);
    assert.equal(resCap.samples.length, 20);

    // 3d. Non-finite anchor & structural discontinuity fallbacks -> solve all points exactly without crashing
    const resNan = await runAdaptivePortSweep({
      frequencies: freqs20,
      enabled: true,
      evaluateBatch: async idxs => idxs.map(i => {
        const s = makeSyntheticPi(freqs20[i]);
        if (i === 19) s.matrix[0][0] = [NaN, 0];
        return s;
      }),
    });
    assert.equal(resNan.adaptive, false);
    assert.equal(resNan.solvedCount, 20);

    const resMeshJump = await runAdaptivePortSweep({
      frequencies: freqs20,
      enabled: true,
      evaluateBatch: async idxs => idxs.map(i => {
        const s = makeSyntheticPi(freqs20[i]);
        if (i === 19) s.filaments = 999;
        return s;
      }),
    });
    assert.equal(resMeshJump.adaptive, false);
    assert.equal(resMeshJump.solvedCount, 20);

    // 3e. Mid-sweep cancellation right after sample 0 (worker-port-sweep L39-42 contract!)
    let cancelled = false;
    let emittedCount = 0;
    let batchesAfterCancel = 0;
    const resCancel = await runAdaptivePortSweep({
      frequencies: freqs101,
      enabled: true,
      evaluateBatch: async idxs => {
        if (cancelled) batchesAfterCancel++;
        return idxs.map(i => makeSyntheticPi(freqs101[i]));
      },
      onSample: async (index) => {
        emittedCount++;
        if (index === 0) cancelled = true;
      },
      isCancelled: () => cancelled,
      yieldTask: () => new Promise(r => setTimeout(r, 0)),
    });
    assert.equal(resCancel.cancelled, true);
    assert.equal(emittedCount, 1, 'Cancellation after sample 0 must stop before emitting sample 1');
    assert.equal(batchesAfterCancel, 0, 'No refinement batches may launch after cancel');

    // 3f. Error propagation from evaluateBatch
    await assert.rejects(
      () => runAdaptivePortSweep({
        frequencies: freqs20,
        enabled: true,
        evaluateBatch: async () => { throw Error('Port sample 1/20: A contact collapses on the FFT grid'); },
      }),
      /contact collapses/,
    );

    // 3g. Defaults sanity
    assert.equal(ADAPTIVE_SWEEP_DEFAULTS.minPoints, 6);
    assert.equal(ADAPTIVE_SWEEP_DEFAULTS.relTol, 5e-4);

    console.log('  [PASS] Eligibility guards, CAP/NaN fallbacks, OPT_ADAPTIVE_SWEEP=false bypass, mid-sweep cancellation & error propagation');
  }

  console.log('Adaptive sweep: ALL accuracy, speedup, reconstruction parity, fallback & cancellation tests PASSED!');
} finally {
  backend.close();
}
