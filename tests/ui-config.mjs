import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CONFIG_STORAGE_KEY,
  CONFIG_SCHEMA_VERSION,
  CONFIG_EXPORT_FORMAT,
  CONFIG_SECTIONS,
  CONFIG_FIELDS,
  CONFIG_FIELDS_BY_DOM_ID,
  CONFIG_PRESETS,
  nearestPowerOfTwo,
  defaultConfig,
  validateField,
  normalizeConfig,
  saveConfig,
  loadConfig,
  resetConfig,
  exportConfigJSON,
  importConfigJSON,
  diffConfigFromDefaults,
  formatConfigSummary,
  readConfigFromDOM,
  applyConfigToDOM,
} from '../web/ui-config.mjs';

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    size: () => map.size,
  };
}

// 1. Schema completeness & integrity
{
  const expectedSections = ['mesh', 'budgets', 'fft', 'eddy', 'technology', 'analysis', 'display'];
  assert.deepEqual(
    CONFIG_SECTIONS.map((s) => s.id),
    expectedSections,
    'CONFIG_SECTIONS must expose all 7 canonical sections'
  );

  const seenKeys = new Set();
  const seenDomIds = new Set();
  const html = readFileSync('web/index.html', 'utf8');

  for (const section of CONFIG_SECTIONS) {
    assert.ok(section.title.length > 0);
    assert.ok(section.fields.length > 0);
    for (const field of section.fields) {
      assert.ok(!seenKeys.has(field.key), `Duplicate config key: ${field.key}`);
      seenKeys.add(field.key);
      assert.ok(['number', 'integer', 'powerOfTwo', 'select', 'boolean'].includes(field.type), `Invalid type for ${field.key}`);

      // Every default must self-validate cleanly without warnings
      const check = validateField(field, field.default);
      assert.equal(check.valid, true, `Default for ${field.key} failed validation: ${check.warning}`);
      assert.equal(check.clamped, false, `Default for ${field.key} was clamped`);
      assert.equal(check.value, field.default);

      if (field.domId !== null) {
        assert.ok(!seenDomIds.has(field.domId), `Duplicate domId: ${field.domId}`);
        seenDomIds.add(field.domId);
        assert.ok(
          html.includes(`id="${field.domId}"`),
          `Config field "${field.key}" references domId="${field.domId}" which does not exist in web/index.html`
        );
      }
    }
  }

  assert.equal(Object.keys(CONFIG_FIELDS).length, seenKeys.size);
  assert.equal(Object.keys(CONFIG_FIELDS_BY_DOM_ID).length, seenDomIds.size);

  // Critical browser-pi2-q.py & filament-budget.mjs default invariants
  const defs = defaultConfig();
  assert.equal(defs.process, 'CMOS');
  assert.equal(defs.filamentLimit, 2048);
  assert.equal(defs.cellLength, 50);
  assert.equal(defs.cellWidth, 1.5);
  assert.equal(defs.cellThickness, 0.5);
  assert.equal(defs.capLength, 50);
  assert.equal(defs.capWidth, 20);
  assert.equal(defs.fftX, 256);
  assert.equal(defs.fftY, 256);
  assert.equal(defs.networkStart, 1);
  assert.equal(defs.networkEnd, 40);
  assert.equal(defs.networkStep, 2);
  assert.equal(defs.physicsMode, true);
}

// 2. Validation, power-of-two snapping, clamping & runtime limits
{
  assert.equal(nearestPowerOfTwo(1), 1);
  assert.equal(nearestPowerOfTwo(64), 64);
  assert.equal(nearestPowerOfTwo(100), 128);
  assert.equal(nearestPowerOfTwo(300), 256);
  assert.equal(nearestPowerOfTwo(0), 1);
  assert.equal(nearestPowerOfTwo(1000, 1, 512), 512);

  const powOk = validateField('fftX', 512);
  assert.equal(powOk.valid, true);
  assert.equal(powOk.value, 512);

  const powSnap = validateField('fftX', 300);
  assert.equal(powSnap.valid, false);
  assert.equal(powSnap.clamped, true);
  assert.equal(powSnap.value, 256);
  assert.match(powSnap.warning, /power of two/i);

  const runtimeLimits = { filaments: 2048, contacts: 512, green_evaluations: 1000000 };
  const filClamped = validateField('filamentLimit', 4096, runtimeLimits);
  assert.equal(filClamped.valid, false);
  assert.equal(filClamped.value, 2048);

  const filOk = validateField('filamentLimit', 2048, runtimeLimits);
  assert.equal(filOk.valid, true);
  assert.equal(filOk.value, 2048);

  const cntClamped = validateField('contactLimit', 1024, runtimeLimits);
  assert.equal(cntClamped.value, 512);

  const nanRes = validateField('cellWidth', 'not-a-number');
  assert.equal(nanRes.valid, false);
  assert.equal(nanRes.value, 1.5);

  const badSelect = validateField('eddyMode', '99');
  assert.equal(badSelect.valid, false);
  assert.equal(badSelect.value, '0');

  const customProc = validateField('process', 'custom');
  assert.equal(customProc.valid, true);
  assert.equal(customProc.value, 'CMOS');

  const boolTrue = validateField('v3dWireframe', 'true');
  assert.equal(boolTrue.valid, true);
  assert.equal(boolTrue.value, true);

  const boolBad = validateField('v3dWireframe', 'maybe');
  assert.equal(boolBad.valid, false);
  assert.equal(boolBad.value, false);
}

// 3. localStorage persistence, corrupt recovery, reset & missing storage
{
  const store = createMemoryStorage();
  const initial = loadConfig(store);
  assert.equal(initial.found, false);
  assert.deepEqual(initial.config, defaultConfig());
  assert.equal(initial.savedAt, null);

  const custom = { ...defaultConfig(), filamentLimit: 3072, fftX: 512, fftY: 512, theme: 'light', v3dZScale: 14 };
  const saved = saveConfig(custom, store);
  assert.equal(saved.ok, true);
  assert.equal(store.size(), 1);

  const loaded = loadConfig(store);
  assert.equal(loaded.found, true);
  assert.equal(loaded.config.filamentLimit, 3072);
  assert.equal(loaded.config.fftX, 512);
  assert.equal(loaded.config.theme, 'light');
  assert.equal(loaded.config.v3dZScale, 14);
  assert.ok(typeof loaded.savedAt === 'string' && loaded.savedAt.length > 0);

  // Reset clears storage and returns defaults
  const reset = resetConfig(store);
  assert.equal(store.size(), 0);
  assert.deepEqual(reset, defaultConfig());
  assert.equal(loadConfig(store).found, false);

  // Corrupt JSON in storage recovers cleanly
  store.setItem(CONFIG_STORAGE_KEY, '{broken json');
  const recovered = loadConfig(store);
  assert.equal(recovered.found, false);
  assert.deepEqual(recovered.config, defaultConfig());
  assert.equal(recovered.warnings.length, 1);

  // Graceful degradation when storage is unavailable or throws
  assert.equal(saveConfig(custom, null).ok, false);
  assert.equal(loadConfig(null).found, false);
  const throwingStore = {
    getItem() { throw Error('SecurityError'); },
    setItem() { throw Error('QuotaExceededError'); },
    removeItem() { throw Error('SecurityError'); },
  };
  assert.equal(saveConfig(custom, throwingStore).ok, false);
  assert.equal(loadConfig(throwingStore).found, false);
  assert.deepEqual(resetConfig(throwingStore), defaultConfig());
}

// 4. Export / Import JSON round-trip & error handling
{
  const modified = {
    ...defaultConfig(),
    cellPolicy: 'automatic',
    cellAlpha: 0.05,
    filamentLimit: 2048,
    contactLimit: 256,
    eddyMode: '1',
    eddyLayerCount: '2',
    v3dZScale: 12.5,
    v3dWireframe: true,
    process: 'gf180mcuD',
  };

  const json = exportConfigJSON(modified, { app: 'reASITIC' });
  const parsed = JSON.parse(json);
  assert.equal(parsed.format, CONFIG_EXPORT_FORMAT);
  assert.equal(parsed.version, CONFIG_SCHEMA_VERSION);
  assert.equal(parsed.app, 'reASITIC');

  const reimported = importConfigJSON(json);
  assert.deepEqual(reimported.config, modified);
  assert.equal(reimported.warnings.length, 0);

  // Import using DOM IDs directly
  const byDomId = importConfigJSON(JSON.stringify({
    'cap-fftx': 512,
    'cap-ffty': 512,
    'filament-limit': 1536,
    'cell-length': 25,
  }));
  assert.equal(byDomId.config.fftX, 512);
  assert.equal(byDomId.config.fftY, 512);
  assert.equal(byDomId.config.filamentLimit, 1536);
  assert.equal(byDomId.config.cellLength, 25);
  assert.equal(byDomId.appliedKeys.length, 4);

  // Import nested workbench snapshot `{ config: {...} }`
  const fromSnapshot = importConfigJSON(JSON.stringify({ workbench: 'reASITIC', config: { gdsLimit: 128, theme: 'light' } }));
  assert.equal(fromSnapshot.config.gdsLimit, 128);
  assert.equal(fromSnapshot.config.theme, 'light');

  // Error cases
  assert.throws(() => importConfigJSON(''), /empty/i);
  assert.throws(() => importConfigJSON('{invalid'), /Invalid config JSON/i);
  assert.throws(() => importConfigJSON('[1,2,3]'), /JSON object/i);
  assert.throws(() => importConfigJSON('{"unknownKey": 123}'), /recognized/i);
}

// 5. Presets & diff tracking
{
  assert.ok(CONFIG_PRESETS.length >= 4);
  for (const preset of CONFIG_PRESETS) {
    const res = normalizeConfig(preset.values);
    assert.equal(res.warnings.length, 0, `Preset ${preset.id} produced warnings: ${res.warnings.join('; ')}`);
  }

  const baseDiffs = diffConfigFromDefaults(defaultConfig());
  assert.equal(baseDiffs.length, 0);

  const highAcc = normalizeConfig(CONFIG_PRESETS.find((p) => p.id === 'high-accuracy').values).config;
  const diffs = diffConfigFromDefaults(highAcc);
  assert.ok(diffs.some((d) => d.key === 'cellPolicy' && d.value === 'automatic'));
  assert.ok(diffs.some((d) => d.key === 'fftX' && d.value === 512));
  assert.ok(diffs.some((d) => d.key === 'filamentLimit' && d.value === 4096));
}

// 6. Active-config summary formatter
{
  const defaultSummary = formatConfigSummary(defaultConfig());
  assert.equal(defaultSummary.modifiedCount, 0);
  assert.equal(defaultSummary.fftSummary, '256×256');
  assert.match(defaultSummary.headline, /FFT 256×256/);
  assert.match(defaultSummary.meshSummary, /Manual 50\/1\.5\/0\.5 µm/);
  assert.equal(defaultSummary.eddySummary, 'Off');
  assert.ok(defaultSummary.pills.some((p) => p.key === 'filamentLimit' && p.modified === false));
  assert.ok(defaultSummary.pills.some((p) => p.key === 'physicsMode' && p.value === '3D Maxwell' && p.modified === false));

  const legacySummary = formatConfigSummary({ ...defaultConfig(), physicsMode: false });
  assert.ok(legacySummary.pills.some((p) => p.key === 'physicsMode' && p.value === 'ASITIC' && p.modified === true));

  const autoSummary = formatConfigSummary({
    ...defaultConfig(),
    cellPolicy: 'automatic',
    cellAlpha: 0.04,
    cellBeta: 0.5,
    fftX: 512,
    fftY: 512,
    filamentLimit: 3072,
    eddyMode: '2',
    eddyLayerCount: '2',
  });
  assert.ok(autoSummary.modifiedCount >= 6);
  assert.match(autoSummary.meshSummary, /AUTOCELL/);
  assert.equal(autoSummary.eddySummary, 'Fold (2L)');
  assert.ok(autoSummary.pills.some((p) => p.key === 'filamentLimit' && p.value === '3072' && p.modified === true));
  assert.match(autoSummary.compactText, /FFT 512×512/);
  assert.match(autoSummary.compactText, /Eddy Fold \(2L\)/);
}

// 7. DOM adapter helpers
{
  const mockNodes = new Map();
  for (const field of Object.values(CONFIG_FIELDS)) {
    if (!field.domId) continue;
    mockNodes.set(
      field.domId,
      field.type === 'boolean' ? { checked: Boolean(field.default) } : { value: String(field.default) }
    );
  }
  const getEl = (id) => mockNodes.get(id) ?? null;

  const target = {
    ...defaultConfig(),
    fftX: 128,
    fftY: 128,
    filamentLimit: 2048,
    snapEnabled: false,
    theme: 'light',
    v3dWireframe: true,
  };
  applyConfigToDOM(target, getEl);
  assert.equal(mockNodes.get('cap-fftx').value, '128');
  assert.equal(mockNodes.get('filament-limit').value, '2048');
  assert.equal(mockNodes.get('snap').checked, false);

  const readBack = readConfigFromDOM(getEl, { theme: 'light', v3dWireframe: true });
  assert.deepEqual(readBack, target);

  // Skip keys respected
  applyConfigToDOM({ ...target, process: 'BiCMOS' }, getEl, { skipKeys: ['process'] });
  assert.equal(mockNodes.get('process').value, 'CMOS');
}

console.log(`Config module: ${CONFIG_SECTIONS.length} sections, ${Object.keys(CONFIG_FIELDS).length} parameters, persistence, JSON round-trip, clamping, presets, summary & DOM sync pass`);
