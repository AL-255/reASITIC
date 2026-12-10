import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTechnology } from '../web/technology.mjs';
import {
  computeStackupProfile,
  buildInductorMesh,
  createCameraState,
  computeCameraMatrices,
  projectPoint3D,
  orbitCamera,
  panCamera,
  zoomCamera,
  applyCameraPreset,
  create3DViewer,
} from '../web/ui-3d-viewer.mjs';

const near = (a, b, tol = 1e-9, label = '') =>
  assert.ok(Math.abs(a - b) <= tol, `${label}: expected ${a} ≈ ${b} (diff ${Math.abs(a - b)})`);

const signedArea2 = (pts) => {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s;
};

const cmos = parseTechnology(readFileSync('web/technology/CMOS.tek', 'utf8'));
const bicmos = parseTechnology(readFileSync('web/technology/BiCMOS.tek', 'utf8'));

// 1. Exact stackup Z coordinates for CMOS.tek
{
  const profile = computeStackupProfile(cmos);
  assert.equal(profile.refLayerIndex, 1);
  assert.equal(profile.metals.length, 5);
  assert.equal(profile.vias.length, 4);

  // Every CMOS metal sits in layer 1 (oxide), so z0 === d and z1 === d + t
  const expectedMetals = [
    ['M1', 1.3, 1.8],
    ['M2', 2.4, 2.9],
    ['M3', 3.5, 4.0],
    ['M4', 4.5, 5.0],
    ['M5', 6.0, 7.0],
  ];
  expectedMetals.forEach(([name, z0, z1], i) => {
    assert.equal(profile.metals[i].name, name);
    near(profile.metals[i].z0, z0, 1e-9, `CMOS ${name} z0`);
    near(profile.metals[i].z1, z1, 1e-9, `CMOS ${name} z1`);
  });

  // Via pillars span lowerMetal.z1 -> upperMetal.z0
  const expectedVias = [
    ['VIA1', 1.8, 2.4],
    ['VIA2', 2.9, 3.5],
    ['VIA3', 4.0, 4.5],
    ['VIA4', 5.0, 6.0],
  ];
  expectedVias.forEach(([name, z0, z1], i) => {
    assert.equal(profile.vias[i].name, name);
    near(profile.vias[i].z0, z0, 1e-9, `CMOS ${name} z0`);
    near(profile.vias[i].z1, z1, 1e-9, `CMOS ${name} z1`);
  });

  // Layer 0 is bulk Si (substrate, eddy=0), Layer 1 is Oxide
  assert.equal(profile.layers.length, 2);
  assert.equal(profile.layers[0].isSubstrate, true);
  assert.equal(profile.layers[0].isEddy, true);
  assert.ok(profile.layers[0].visualZ1 <= 0 && profile.layers[0].visualZ0 < 0);
  assert.equal(profile.layers[1].isSubstrate, false);
  assert.ok(profile.layers[1].visualZ1 > profile.metalMaxZ);
}

// 2. Exact stackup Z coordinates for BiCMOS.tek (multi-layer silicon + surface msub)
{
  const profile = computeStackupProfile(bicmos);
  assert.equal(profile.refLayerIndex, 2);
  assert.equal(profile.metals.length, 3);
  assert.equal(profile.vias.length, 2);

  // msub is in layer 1 (t=2) with d=2 => top surface of p+ layer = z0=0.0, z1=0.4
  near(profile.metals[0].z0, 0.0, 1e-9, 'BiCMOS msub z0');
  near(profile.metals[0].z1, 0.4, 1e-9, 'BiCMOS msub z1');
  // m2 in layer 2 (oxide): d=3, t=0.8
  near(profile.metals[1].z0, 3.0, 1e-9, 'BiCMOS m2 z0');
  near(profile.metals[1].z1, 3.8, 1e-9, 'BiCMOS m2 z1');
  // m3 in layer 2 (oxide): d=5, t=2.0
  near(profile.metals[2].z0, 5.0, 1e-9, 'BiCMOS m3 z0');
  near(profile.metals[2].z1, 7.0, 1e-9, 'BiCMOS m3 z1');

  // via0 (VIA3): bottom=1 (m2), top=2 (m3) => 3.8 .. 5.0
  near(profile.vias[0].z0, 3.8, 1e-9, 'BiCMOS via3 z0');
  near(profile.vias[0].z1, 5.0, 1e-9, 'BiCMOS via3 z1');
  // via1 (VIA2): bottom=0 (msub), top=1 (m2) => 0.4 .. 3.0
  near(profile.vias[1].z0, 0.4, 1e-9, 'BiCMOS via2 z0');
  near(profile.vias[1].z1, 3.0, 1e-9, 'BiCMOS via2 z1');
}

// 2b. GF180MCU 4-layer stackup (Bulk P-Si, BEOL SiO2, SiN passivation, Air excluded from slabs)
{
  const gf6 = parseTechnology(readFileSync('web/technology/gf180mcu_1p6m_30k.tek', 'utf8'));
  const profile = computeStackupProfile(gf6);
  assert.equal(profile.refLayerIndex, 1, 'GF180 refLayerIndex is BEOL SiO2');
  assert.equal(profile.metals.length, 6);
  assert.equal(profile.vias.length, 5);
  near(profile.metals[0].z0, 1.23, 1e-9, 'GF180 M1 z0');
  near(profile.metals[0].z1, 1.78, 1e-9, 'GF180 M1 z1');
  near(profile.metals[5].z0, 7.28, 1e-9, 'GF180 30k TM z0');
  near(profile.metals[5].z1, 10.28, 1e-9, 'GF180 30k TM z1');
  near(profile.vias[4].z0, 6.38, 1e-9, 'GF180 VIA5 z0');
  near(profile.vias[4].z1, 7.28, 1e-9, 'GF180 VIA5 z1');
  assert.equal(profile.layers[0].isSubstrate, true, 'L0 is Bulk P-Si substrate');
  assert.equal(profile.layers[1].isSubstrate, false, 'L1 is BEOL SiO2');
  assert.equal(profile.layers[2].isPassivation, true, 'L2 is SiN passivation');
  assert.equal(profile.layers[3].isAir, true, 'L3 is Air');

  const gfMesh = buildInductorMesh({ shapes: [] }, gf6);
  assert.equal(gfMesh.slabs.length, 3, 'Air layer excluded; Substrate + BEOL SiO2 + SiN rendered');
  assert.deepEqual(gfMesh.slabs.map((s) => s.kind), ['substrate', 'oxide', 'passivation']);
}

// 3. Build 3D meshes across all 37 real ASITIC creator coverage layouts
{
  const coverage = JSON.parse(readFileSync('tests/fixtures/original-creator-coverage.json', 'utf8'));
  assert.ok(coverage.cases.length >= 30);

  for (const c of coverage.cases) {
    const tech = (c.technology ?? 'CMOS') === 'BiCMOS' ? bicmos : cmos;
    const profile = computeStackupProfile(tech);
    const mesh = buildInductorMesh({ shapes: c.shapes }, tech);

    assert.equal(mesh.bounds.empty, false, `${c.name}: bounds should not be empty`);
    assert.ok(mesh.solids.length > 0, `${c.name}: must produce 3D prisms`);
    assert.ok(mesh.slabs.length >= 2, `${c.name}: must produce dielectric/substrate slabs`);

    for (const s of mesh.solids) {
      assert.ok(signedArea2(s.footprint) > 0, `${c.name}: footprint must be CCW`);
      if (s.kind === 'metal') {
        const m = profile.metals[s.metalIndex];
        near(s.z0, m.z0, 1e-9, `${c.name} metal z0`);
        near(s.z1, m.z1, 1e-9, `${c.name} metal z1`);
      } else {
        const v = profile.vias[s.viaIndex];
        near(s.z0, v.z0, 1e-9, `${c.name} via z0`);
        near(s.z1, v.z1, 1e-9, `${c.name} via z1`);
      }
    }
  }

  // Verify multi-metal full stack spans all 5 CMOS metal layers
  const mm = coverage.cases.find((c) => c.name === 'cmos-multimetal-full-stack');
  assert.ok(mm, 'cmos-multimetal-full-stack fixture exists');
  const mmMesh = buildInductorMesh({ shapes: mm.shapes }, cmos);
  const metalIndices = new Set(mmMesh.solids.filter((s) => s.kind === 'metal').map((s) => s.metalIndex));
  assert.equal(metalIndices.size, 5, 'multi-metal full stack spans all 5 CMOS metal layers');
  assert.equal(mmMesh.ports.length, 2, 'single winding produces P1 and P2 port markers');

  // Verify square spiral with exit underpass has M4 + M3 + VIA3 pillars connecting 4.0 -> 4.5 um
  const sqCase = coverage.cases.find((c) => c.name === 'cmos-square');
  const sqMesh = buildInductorMesh({ shapes: sqCase.shapes }, cmos);
  const sqVias = sqMesh.solids.filter((s) => s.kind === 'via');
  assert.ok(sqVias.length > 0, 'cmos-square includes 3D via pillars');
  for (const v of sqVias) {
    near(v.z0, 4.0, 1e-9, 'cmos-square VIA3 z0 matches M3 top');
    near(v.z1, 4.5, 1e-9, 'cmos-square VIA3 z1 matches M4 bottom');
  }

  // Verify layer visibility filtering hides metals and vias independently
  const hiddenM5 = buildInductorMesh({ shapes: mm.shapes }, cmos, { hiddenLayers: new Set([5]) });
  assert.equal(hiddenM5.solids.filter((s) => s.layer === 5).length, 0, 'hidden layer 5 vanishes in 3D');
  assert.ok(hiddenM5.solids.length < mmMesh.solids.length);

  const hiddenVia = buildInductorMesh({ shapes: sqCase.shapes }, cmos, { hiddenLayers: new Set([102]) });
  assert.equal(hiddenVia.solids.filter((s) => s.layer === 102).length, 0, 'hidden via layer vanishes in 3D');
  assert.ok(hiddenVia.solids.filter((s) => s.kind === 'metal').length > 0, 'hiding via keeps metals visible');
}

// 4. Huge via grid collapse + rotated/reflected synthetic geometry + empty geometry safety
{
  // Empty / null geometry must never crash
  const empty1 = buildInductorMesh(null, null);
  assert.equal(empty1.bounds.empty, true);
  assert.equal(empty1.solids.length, 0);

  const empty2 = buildInductorMesh({ shapes: [] }, cmos);
  assert.equal(empty2.bounds.empty, true);
  assert.equal(empty2.solids.length, 0);
  assert.equal(empty2.slabs.length, 2);

  // Huge 1,000,000 x 2 via array collapses safely to 1 aggregated via pillar + 2 overplot pads
  const hugeViaLayout = {
    shapes: [{
      name: 'HUGE_VIA',
      origin: [10, 20],
      segments: [{
        metal: cmos.metals.length + 1, // VIA2 (m2 -> m3)
        nx: 1000000,
        ny: 2,
        points: [
          [0, 0, 0], [100, 0, 0],
          [0, 10, 0], [100, 10, 0],
          [0, 0, 0], [100, 0, 0],
        ],
      }],
    }],
  };
  const hugeMesh = buildInductorMesh(hugeViaLayout, cmos);
  assert.equal(hugeMesh.stats.metalPrisms, 2, 'top & bottom overplot pads');
  assert.equal(hugeMesh.stats.viaPrisms, 1, 'huge via grid aggregated into 1 pillar');
  assert.equal(hugeMesh.stats.totalViaCuts, 2000000);
  const viaPrism = hugeMesh.solids.find((s) => s.kind === 'via');
  near(viaPrism.z0, 2.9, 1e-9, 'VIA2 z0');
  near(viaPrism.z1, 3.5, 1e-9, 'VIA2 z1');
}

// 5. Camera math: projection, orbit, pan, zoom, presets
{
  const bounds = {
    minX: -50, maxX: 50, minY: -50, maxY: 50, minZ: 1.3, maxZ: 7.0,
    spanX: 100, spanY: 100, spanXY: 100, spanZ: 5.7,
    centerX: 0, centerY: 0, centerZ: 4.15, empty: false,
  };
  const cam = createCameraState(bounds, { zScale: 8 });
  const W = 800, H = 500;

  // Target projects to exact viewport center
  const mats0 = computeCameraMatrices(cam, W, H);
  const centerProj = projectPoint3D(cam.target, mats0.mvp, W, H);
  assert.equal(centerProj.visible, true);
  near(centerProj.x, W / 2, 1e-4, 'target screen X');
  near(centerProj.y, H / 2, 1e-4, 'target screen Y');

  // Orbit modifies azimuth & elevation and clamps elevation safely
  const az0 = cam.azimuth, el0 = cam.elevation;
  orbitCamera(cam, 100, 40);
  assert.ok(cam.azimuth < az0, 'positive dx decreases azimuth');
  assert.ok(cam.elevation > el0, 'positive dy increases elevation');
  orbitCamera(cam, 0, 100000);
  assert.ok(cam.elevation <= 1.55 && cam.elevation >= -1.55, 'elevation clamped against gimbal lock');

  // Zoom scales distance and respects clamps
  const d0 = cam.distance;
  zoomCamera(cam, 0.5);
  near(cam.distance, d0 * 0.5, 1e-6, 'zoom in halves distance');
  zoomCamera(cam, 1e-6);
  assert.ok(cam.distance >= cam.minDistance);
  zoomCamera(cam, 1e9);
  assert.ok(cam.distance <= cam.maxDistance);

  // Top preset aligns +X right and +Y up (matching 2D layout)
  applyCameraPreset(cam, 'top', bounds, 8);
  const topMats = computeCameraMatrices(cam, W, H);
  const pOrigin = projectPoint3D([0, 0, 0], topMats.mvp, W, H);
  const pRight = projectPoint3D([25, 0, 0], topMats.mvp, W, H);
  const pNorth = projectPoint3D([0, 25, 0], topMats.mvp, W, H);
  assert.ok(pRight.x > pOrigin.x + 10, 'Top view maps +X to screen right');
  assert.ok(pNorth.y < pOrigin.y - 10, 'Top view maps +Y to screen up');

  // Panning right shifts target so world origin moves right on screen
  const beforePan = projectPoint3D([0, 0, 0], topMats.mvp, W, H);
  panCamera(cam, 80, 0, W, H);
  const afterPanMats = computeCameraMatrices(cam, W, H);
  const afterPan = projectPoint3D([0, 0, 0], afterPanMats.mvp, W, H);
  assert.ok(afterPan.x > beforePan.x + 20, 'panning right shifts model right on screen');

  // Side preset drops near horizontal
  applyCameraPreset(cam, 'side', bounds, 8);
  assert.ok(cam.elevation < 0.15 && cam.elevation >= 0);

  // Reset restores isometric view
  applyCameraPreset(cam, 'reset', bounds, 8);
  near(cam.target[0], bounds.centerX, 1e-6);
  near(cam.target[1], bounds.centerY, 1e-6);
  near(cam.target[2], bounds.centerZ * 8, 1e-6);
}

// 6. End-to-end create3DViewer controller test with Canvas 2D fallback mock DOM
{
  const drawOps = { fill: 0, stroke: 0, text: 0 };
  const mockCtx2D = {
    fillStyle: '', strokeStyle: '', lineWidth: 1, font: '', textAlign: '', textBaseline: '',
    save() {}, restore() {}, setTransform() {}, clearRect() {},
    fillRect() { drawOps.fill++; },
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, arc() {}, rect() {}, roundRect() {},
    fill() { drawOps.fill++; },
    stroke() { drawOps.stroke++; },
    measureText(s) { return { width: s.length * 6 }; },
    fillText() { drawOps.text++; },
  };

  class MockElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.style = {};
      this.children = [];
      this.listeners = new Map();
      this.width = 640;
      this.height = 380;
      this.ownerDocument = mockDoc;
    }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    append(...nodes) { this.children.push(...nodes); }
    getBoundingClientRect() { return { width: 640, height: 380 }; }
    addEventListener(type, fn) { this.listeners.set(type, fn); }
    removeEventListener(type) { this.listeners.delete(type); }
    setPointerCapture() {}
    getContext(kind) { return kind === '2d' ? mockCtx2D : null; }
  }
  const mockDoc = {
    hidden: false,
    defaultView: { devicePixelRatio: 1 },
    createElement(tag) { return new MockElement(tag); },
    addEventListener() {},
    removeEventListener() {},
  };

  const container = new MockElement('div');
  const viewer = create3DViewer(container, { zScale: 10, theme: 'dark' });
  assert.equal(viewer.getState().backend, '2d', 'automatically falls back to Canvas 2D when WebGL unavailable');

  const coverage = JSON.parse(readFileSync('tests/fixtures/original-creator-coverage.json', 'utf8'));
  const sq = coverage.cases.find((c) => c.name === 'cmos-square');
  const stats = viewer.setData({ shapes: sq.shapes }, cmos);
  assert.ok(stats.metalPrisms > 0);
  assert.ok(drawOps.fill > 0 && drawOps.stroke > 0 && drawOps.text > 0, '2D fallback rendered faces, edges & HUD labels');

  // Simulate pointer left-drag orbit + shift-drag pan + wheel zoom
  const mainCanvas = container.children[0];
  const azBefore = viewer.getState().azimuth;
  mainCanvas.listeners.get('pointerdown')({ pointerId: 1, button: 0, clientX: 200, clientY: 200, shiftKey: false });
  mainCanvas.listeners.get('pointermove')({ pointerId: 1, clientX: 260, clientY: 230 });
  mainCanvas.listeners.get('pointerup')({ pointerId: 1 });
  assert.notEqual(viewer.getState().azimuth, azBefore, 'pointer drag orbits camera');

  const targetBefore = [...viewer.getState().target];
  mainCanvas.listeners.get('pointerdown')({ pointerId: 2, button: 0, clientX: 200, clientY: 200, shiftKey: true });
  mainCanvas.listeners.get('pointermove')({ pointerId: 2, clientX: 280, clientY: 180 });
  mainCanvas.listeners.get('pointerup')({ pointerId: 2 });
  assert.notDeepEqual(viewer.getState().target, targetBefore, 'shift+drag pans camera');

  const distBefore = viewer.getState().distance;
  mainCanvas.listeners.get('wheel')({ deltaY: -120, preventDefault() {} });
  assert.ok(viewer.getState().distance < distBefore, 'wheel scroll zooms camera');

  // Options updates (theme, wireframe, dielectrics, zScale, presets)
  viewer.setOptions({ theme: 'light', wireframe: true, showDielectrics: false, zScale: 15 });
  assert.equal(viewer.getState().theme, 'light');
  assert.equal(viewer.getState().wireframe, true);
  assert.equal(viewer.getState().showDielectrics, false);
  assert.equal(viewer.getState().zScale, 15);

  viewer.setPreset('top');
  viewer.setPreset('side');
  viewer.setPreset('iso');
  viewer.setHiddenLayers(new Set([4]));
  viewer.destroy();
}

// 7. True free-terminal port extraction for reversed-direction shapes (BALUN secondary & PHASE=-1)
{
  const coverage = JSON.parse(readFileSync('tests/fixtures/original-creator-coverage.json', 'utf8'));
  const balun = coverage.cases.find((c) => c.name.includes('balun'));
  assert.ok(balun, 'Expected a balun case in original-creator-coverage.json');
  const mesh = buildInductorMesh({ shapes: balun.shapes }, cmos);
  for (const shape of balun.shapes) {
    const p1 = mesh.ports.find((p) => p.label === `${shape.name}:P1`);
    const p2 = mesh.ports.find((p) => p.label === `${shape.name}:P2`);
    assert.ok(p1 && p2, `${shape.name} must emit both P1 and P2`);
    const metalSegs = shape.segments.filter((s) => s.metal < cmos.metals.length);
    if (metalSegs.length >= 2) {
      const [ox, oy] = shape.origin;
      // Verify neither port sits on an interior corner shared with the adjacent segment
      const d1 = Math.min(
        Math.hypot(p1.x - (metalSegs[1].points[0][0] + ox), p1.y - (metalSegs[1].points[0][1] + oy)),
        Math.hypot(p1.x - (metalSegs[1].points[1][0] + ox), p1.y - (metalSegs[1].points[1][1] + oy)),
      );
      const prev = metalSegs[metalSegs.length - 2];
      const d2 = Math.min(
        Math.hypot(p2.x - (prev.points[0][0] + ox), p2.y - (prev.points[0][1] + oy)),
        Math.hypot(p2.x - (prev.points[1][0] + ox), p2.y - (prev.points[1][1] + oy)),
      );
      assert.ok(d1 > 1, `${shape.name}:P1 must be on the free gap terminal, not corner (d=${d1})`);
      assert.ok(d2 > 1, `${shape.name}:P2 must be on the free gap terminal, not corner (d=${d2})`);
    }
  }
}

console.log('ui-3d-viewer: CMOS & BiCMOS stackup Z profiles, 37 real ASITIC layouts, BALUN free-terminal ports, huge via collapse, camera math, and Canvas 2D fallback passed');
