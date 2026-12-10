import assert from 'node:assert/strict';
import {
  INFERNO_STOPS,
  infernoColor,
  infernoGradientCSS,
  filamentLayerRank,
  isMetalVisible,
  computeWidthIntervals,
  buildGeometricFilamentSlices,
  filamentRectPoints,
  aggregateTopDownSlices,
  formatFrequencyBadge,
  formatSliceTooltip,
  renderFilamentOverlay,
  formatCurrentLegendData,
  renderCurrentLegend,
} from '../web/ui-filaments.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';

// Lightweight mock DOM matching tests/geometry-preview.mjs.
function createMockDocument() {
  const doc = {
    createElementNS(ns, tag) {
      assert.equal(ns, SVG_NS);
      return new MockElement(tag, doc);
    },
    createElement(tag) {
      return new MockElement(tag, doc);
    },
  };
  return doc;
}

class MockElement {
  constructor(tag, ownerDocument) {
    this.tag = tag;
    this.attrs = {};
    this.children = [];
    this.style = {};
    this.className = '';
    this.textContent = '';
    this.hidden = false;
    this.ownerDocument = ownerDocument;
  }
  setAttribute(k, v) {
    this.attrs[k] = String(v);
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.children = [...nodes];
  }
}

const near = (a, b, tol = 1e-9, label = '') =>
  assert.ok(Math.abs(a - b) <= tol, `${label}: ${a} vs ${b}`);

// 1. Colormap endpoints, monotonicity, clamping, and gradient CSS.
assert.equal(INFERNO_STOPS.length, 9);
assert.equal(infernoColor(0), '#1d1147', 'Inferno t=0 endpoint');
assert.equal(infernoColor(-5), '#1d1147', 'Inferno negative clamp');
assert.equal(infernoColor(NaN), '#1d1147', 'Inferno NaN guard');
assert.equal(infernoColor(1), '#fcffa4', 'Inferno t=1 endpoint');
assert.equal(infernoColor(5), '#fcffa4', 'Inferno >1 clamp');
assert.match(infernoColor(0.5), /^#[0-9a-f]{6}$/);
assert.ok(infernoGradientCSS().startsWith('linear-gradient(90deg, #1d1147 0.0%'));
assert.ok(infernoGradientCSS().includes('#fcffa4 100.0%'));

// 2. Width interval grading parity with build/solver-sources/src/filaments.cpp.
{
  // Uniform case: W=10, width_cell=1.5 -> ny = trunc(10/1.5 + 0.5) = 7 <= 500
  const u = computeWidthIntervals(10, 1.5, 500);
  assert.equal(u.ny, 7);
  assert.equal(u.graded, false);
  assert.equal(u.intervals.length, 7);
  near(u.intervals[0].v0, 0);
  near(u.intervals[6].v1, 1);
  const sumW = u.intervals.reduce((s, iv) => s + iv.width, 0);
  near(sumW, 10, 1e-9, 'Uniform widths sum');
  u.intervals.forEach(iv => near(iv.width, 10 / 7, 1e-9, 'Uniform slice width'));

  // MAXNW edge-graded case: W=24, width_cell=1.5, max_width_cells=5
  // -> ny=5, edges=trunc(0.4*5)=2, middle=5-4=1
  // Edge widths = 1.5, middle width = 24 - 4*1.5 = 18.0
  const g = computeWidthIntervals(24, 1.5, 5);
  assert.equal(g.ny, 5);
  assert.equal(g.graded, true);
  assert.equal(g.edges, 2);
  assert.equal(g.middle, 1);
  assert.deepEqual(
    g.intervals.map(iv => iv.band),
    ['inner-edge', 'inner-edge', 'middle', 'outer-edge', 'outer-edge'],
  );
  near(g.intervals[0].width, 1.5, 1e-9, 'Inner edge 0 width');
  near(g.intervals[1].width, 1.5, 1e-9, 'Inner edge 1 width');
  near(g.intervals[2].width, 18.0, 1e-9, 'Middle width');
  near(g.intervals[3].width, 1.5, 1e-9, 'Outer edge 0 width');
  near(g.intervals[4].width, 1.5, 1e-9, 'Outer edge 1 width');
  near(g.intervals[0].v0, 0);
  near(g.intervals[4].v1, 1);
  for (let i = 1; i < g.intervals.length; i++) {
    near(g.intervals[i].v0, g.intervals[i - 1].v1, 1e-12, 'Watertight graded intervals');
  }

  // Invalid inputs guard
  assert.equal(computeWidthIntervals(0, 1.5, 500).ny, 0);
  assert.equal(computeWidthIntervals(10, NaN, 500).ny, 0);
  assert.equal(computeWidthIntervals(10, 1.5, 0).ny, 0);
}

// 3. Geometric filament slicing: longitudinal subdivision, vias skipped, multi-metal Z-order, branches.
const mockTech = {
  metals: [
    { name: 'M1', height: 1, thickness: 0.5 },
    { name: 'M2', height: 3, thickness: 1.0 },
    { name: 'M3', height: 6, thickness: 2.0 },
  ],
  vias: [
    { name: 'VIA1', bottom: 0, top: 1, width: 1, spacing: 1 },
  ],
};

function makeRectSegment(metal, x0, y0, x1, y1, width, thickness) {
  const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
  const nx = -dy / len, ny = dx / len, h = width / 2;
  const p0 = [x0, y0, 0], p1 = [x1, y1, 0];
  const outer0 = [x0 + h * nx, y0 + h * ny, 0];
  const outer1 = [x1 + h * nx, y1 + h * ny, 0];
  const inner0 = [x0 - h * nx, y0 - h * ny, 0];
  const inner1 = [x1 - h * nx, y1 - h * ny, 0];
  return {
    metal,
    width,
    thickness,
    nx: 0,
    ny: 0,
    points: [p0, p1, outer0, outer1, inner0, inner1],
  };
}

{
  // Put M3 before M1 to verify Z-order sorting puts M1 before M3; include a via (metal=3) to verify vias are skipped.
  const layout = {
    shapes: [
      {
        name: 'COIL',
        origin: [10, 20],
        segments: [
          makeRectSegment(2, 0, 0, 120, 0, 10, 2.0), // L=120 -> nx=ceil(120/50)=3, ny=trunc(10/2.5+0.5)=4, nz=trunc(2/0.5+0.5)=4
          makeRectSegment(0, 0, 0, 40, 0, 6, 0.5),   // L=40 -> nx=1, ny=trunc(6/2.5+0.5)=2, nz=1
          { metal: 3, width: 2, thickness: 0, nx: 2, ny: 2, points: [[0,0,0],[2,0,0],[0,2,0],[2,2,0],[0,0,0],[2,0,0]] }, // VIA1 skipped
        ],
      },
      {
        name: 'HIDDEN',
        hidden: true,
        origin: [0, 0],
        segments: [makeRectSegment(1, 0, 0, 30, 0, 4, 1.0)],
      },
    ],
  };

  const geom = buildGeometricFilamentSlices(layout, mockTech, {
    length: 50,
    width: 2.5,
    thickness: 0.5,
    max_width_cells: 500,
  });

  assert.equal(geom.mode, 'geometric');
  assert.equal(geom.segmentCount, 3 + 1); // 3 longitudinal splits for M3 + 1 for M1 (via + hidden shape skipped)
  assert.equal(geom.topDownCount, 3 * 4 + 1 * 2); // 14 top-down slices
  assert.equal(geom.totalFilaments3D, 3 * 4 * 4 + 1 * 2 * 1); // 50 3D filaments
  assert.equal(geom.truncated, false);

  // Verify bottom-to-top Z-order: M1 (rank 0) strictly before M3 (rank 4).
  assert.equal(geom.slices[0].metal, 0);
  assert.equal(geom.slices[1].metal, 0);
  for (let i = 2; i < geom.slices.length; i++) {
    assert.equal(geom.slices[i].metal, 2);
  }
  // Verify origin translation applied.
  const m1Slice0 = geom.slices[0];
  near(m1Slice0.x0, 10, 1e-9, 'Origin X applied');
  near(m1Slice0.x1, 50, 1e-9, 'Origin X end applied');
  near(m1Slice0.y0, 18.5, 1e-9, 'Inner slice center Y');
  near(m1Slice0.width, 3.0, 1e-9, 'M1 slice width');

  // Verify hiddenLayers filtering in builder.
  const filtered = buildGeometricFilamentSlices(layout, mockTech, {
    length: 50,
    width: 2.5,
    thickness: 0.5,
    hiddenLayers: new Set([1]), // Hide M1 (GDS layer 1)
  });
  assert.equal(filtered.topDownCount, 12);
  assert.ok(filtered.slices.every(s => s.metal === 2));
}

// 4. Complex current aggregation across thickness slices iz into 2D top-down (seg, iy).
{
  // Segment 0 on M2 (metal=1): ny=2, nz=2 (total 4 filaments)
  // Slice iy=0: iz=0 has I = 0.20 + j0.10 A, iz=1 has I = 0.20 + j0.10 A -> sum I = 0.40 + j0.20 A
  //   |I| = hypot(0.4, 0.2) = 0.4472135955 A = 447.2136 mA
  //   w = 2 um, t_each = 0.5 um -> total area = 2 * 1.0 = 2.0 um^2
  //   |J| = 0.4472135955 / 2.0 = 0.2236067977 A/um^2 = 223.6068 mA/um^2
  // Slice iy=1: iz=0 has I = 0.30 - j0.10 A, iz=1 has I = 0.30 - j0.10 A -> sum I = 0.60 - j0.20 A
  //   (Notice total segment current = (0.4+0.6) + j(0.2-0.2) = 1.0 + j0.0 A!)
  //   |I| = hypot(0.6, -0.2) = 0.632455532 A = 632.4555 mA
  //   |J| = 0.632455532 / 2.0 = 0.316227766 A/um^2 = 316.2278 mA/um^2
  // Segment 1 on M1 (metal=0): ny=1, nz=1, low density |J| = 0.05 A/um^2
  const response = {
    name: 'SQ',
    frequency_hz: 1.5e10,
    shape_index: 0,
    segment_count: 2,
    filament_count: 5,
    crowding_ratio: 2.1,
    filaments: [
      // M2 seg=0 iy=0 iz=0 & iz=1 (put M2 before M1 to test Z-order sorting!)
      [0, 1, 50, 1, 2, 0.5, 3.25, 1, 0, 0, 0, 2, 2, 0.20, 0.10, 0.2236067977],
      [0, 1, 50, 1, 2, 0.5, 3.75, 1, 0, 0, 1, 2, 2, 0.20, 0.10, 0.2236067977],
      // M2 seg=0 iy=1 iz=0 & iz=1
      [0, 3, 50, 3, 2, 0.5, 3.25, 1, 0, 1, 0, 2, 2, 0.30, -0.10, 0.316227766],
      [0, 3, 50, 3, 2, 0.5, 3.75, 1, 0, 1, 1, 2, 2, 0.30, -0.10, 0.316227766],
      // M1 seg=1 iy=0 iz=0
      [0, 0, 50, 0, 4, 0.5, 1.25, 0, 1, 0, 0, 1, 1, 0.10, 0.00, 0.05],
      // Corrupt/non-finite tuple should be skipped safely!
      [NaN, 0, 50, 0, 2, 0.5, 1.25, 0, 2, 0, 0, 1, 1, 0.1, 0, 0.1],
      [0, 0, 0, 0, 2, 0.5, 1.25, 0, 3, 0, 0, 1, 1, 0.1, 0, 0.1], // zero-length segment skipped
    ],
  };

  const agg = aggregateTopDownSlices(response, { technology: mockTech });
  assert.equal(agg.mode, 'current');
  assert.equal(agg.frequencyHz, 1.5e10);
  assert.equal(agg.topDownCount, 3);
  assert.equal(agg.skippedCount, 2);

  // Z-order check: M1 (metal=0) must come first, then M2 slices sorted ascending by |J|
  assert.equal(agg.slices[0].metal, 0);
  assert.equal(agg.slices[1].metal, 1);
  assert.equal(agg.slices[2].metal, 1);
  assert.ok(agg.slices[1].jMag < agg.slices[2].jMag);

  const s0 = agg.slices[1]; // seg=0, iy=0
  near(s0.iRe, 0.40, 1e-12, 'Aggregated I_re');
  near(s0.iIm, 0.20, 1e-12, 'Aggregated I_im');
  near(s0.iMagMA, Math.hypot(0.4, 0.2) * 1000, 1e-9, 'Aggregated |I| mA');
  near(s0.jMag, Math.hypot(0.4, 0.2) / 2.0, 1e-9, 'Aggregated |J| A/um^2');
  near(s0.jMagMA, (Math.hypot(0.4, 0.2) / 2.0) * 1000, 1e-6, 'Aggregated |J| mA/um^2');
  near(s0.iPhaseDeg, Math.atan2(0.2, 0.4) * 180 / Math.PI, 1e-9, 'Aggregated phase deg');
  assert.equal(s0.nz, 2);

  const s1 = agg.slices[2]; // seg=0, iy=1 (hottest)
  near(s1.norm, 1.0, 1e-9, 'Max density maps to norm=1');
  assert.equal(s1.color, '#fcffa4');
  near(agg.slices[0].norm, 0.0, 1e-9, 'Min density maps to norm=0');
  assert.equal(agg.slices[0].color, '#1d1147');
  assert.ok(agg.crowdingRatio > 1.5, 'Crowding ratio reflects concentration');

  // Verify phase cancellation across iz (opposite-phase currents cancel cleanly!)
  const cancelResp = {
    frequency_hz: 1e10,
    filaments: [
      [0, 0, 10, 0, 2, 0.5, 1, 0, 0, 0, 0, 1, 2, 0.5, 0.5, 0.707],
      [0, 0, 10, 0, 2, 0.5, 1.5, 0, 0, 0, 1, 1, 2, 0.5, -0.5, 0.707],
    ],
  };
  const cancelAgg = aggregateTopDownSlices(cancelResp);
  near(cancelAgg.slices[0].iRe, 1.0, 1e-12, 'Complex sum real');
  near(cancelAgg.slices[0].iIm, 0.0, 1e-12, 'Complex sum imag cancels');
  near(cancelAgg.slices[0].iMag, 1.0, 1e-12, 'Complex sum magnitude');
  near(cancelAgg.slices[0].norm, 0.5, 1e-9, 'Uniform single-slice norm=0.5');

  // 5. SVG overlay rendering: Z-order, layer filtering, tooltips, SVG -y flip, Current vs Filaments modes.
  const doc = createMockDocument();
  const group = doc.createElementNS(SVG_NS, 'g');
  const stats = renderFilamentOverlay(group, agg, {
    showFilaments: true,
    showCurrent: true,
    theme: 'dark',
  });
  assert.equal(stats.renderedCount, 3);
  assert.equal(stats.mode, 'current');
  assert.deepEqual(stats.layers, [1, 2]);
  assert.equal(group.children.length, 3);

  // Verify Z-order in rendered DOM (metal 0 before metal 1).
  assert.equal(group.children[0].attrs['data-metal'], '0');
  assert.equal(group.children[1].attrs['data-metal'], '1');
  assert.equal(group.children[2].attrs['data-metal'], '1');
  assert.equal(group.children[0].attrs.fill, '#1d1147');
  assert.equal(group.children[2].attrs.fill, '#fcffa4');

  // Verify tooltip format on hottest slice.
  const tip = group.children[2].children[0].textContent;
  assert.ok(tip.includes('M2'), tip);
  assert.ok(tip.includes('Slice 2/2'), tip);
  assert.ok(tip.includes('mA'), tip);
  assert.ok(tip.includes('mA/µm²'), tip);

  // Verify SVG Y-negation: y=3, w=2 -> y in [2, 4] -> SVG y in [-2, -4].
  assert.ok(group.children[2].attrs.points.includes('0,-2') || group.children[2].attrs.points.includes('0,-4'));

  // Layer filtering: hide M1 (GDS layer 1) -> only 2 M2 slices remain.
  const filteredStats = renderFilamentOverlay(group, agg, {
    showFilaments: false,
    showCurrent: true,
    hiddenLayers: new Set([1]),
  });
  assert.equal(filteredStats.renderedCount, 2);
  assert.deepEqual(filteredStats.layers, [2]);
  assert.ok(group.children.every(n => n.attrs['data-metal'] === '1'));

  // Filaments-only outline mode (no heatmap fill).
  const outlineStats = renderFilamentOverlay(group, agg, {
    showFilaments: true,
    showCurrent: false,
    theme: 'light',
  });
  assert.equal(outlineStats.mode, 'filaments');
  assert.equal(group.children[0].attrs.fill, 'rgba(0,0,0,0)');
  assert.ok(group.children[0].attrs.stroke.includes('15,23,42'));

  // Both toggles off -> empties SVG group.
  const offStats = renderFilamentOverlay(group, agg, {
    showFilaments: false,
    showCurrent: false,
  });
  assert.equal(offStats.renderedCount, 0);
  assert.equal(group.children.length, 0);

  // 6. Floating Current Concentration Legend formatting & DOM rendering.
  const legendData = formatCurrentLegendData(agg);
  assert.equal(legendData.visible, true);
  assert.equal(legendData.frequencyLabel, '15 GHz');
  assert.ok(legendData.minLabel.includes('mA/µm²'));
  assert.ok(legendData.maxLabel.includes('mA/µm²'));
  assert.ok(legendData.crowdingLabel.endsWith('×'));
  assert.ok(legendData.filamentLabel.includes('5 fil'));

  const legendBox = doc.createElement('div');
  renderCurrentLegend(legendBox, agg);
  assert.equal(legendBox.hidden, false);
  assert.equal(legendBox.children.length, 4);

  renderCurrentLegend(legendBox, null);
  assert.equal(legendBox.hidden, true);
  assert.equal(legendBox.children.length, 0);
}

// 7. Empty / null / non-finite guards.
{
  assert.equal(buildGeometricFilamentSlices(null, null, {}).slices.length, 0);
  assert.equal(buildGeometricFilamentSlices({ shapes: [] }, mockTech, {}).slices.length, 0);
  assert.ok(buildGeometricFilamentSlices({ shapes: [{ segments: [] }] }, mockTech, { length: -1 }).error);
  assert.equal(aggregateTopDownSlices(null).slices.length, 0);
  assert.equal(aggregateTopDownSlices({ filaments: [] }).slices.length, 0);
  assert.equal(filamentRectPoints(0, 0, 0, 0, 2), null);
  assert.equal(filamentRectPoints(NaN, 0, 10, 0, 2), null);
  assert.equal(formatFrequencyBadge(NaN), '—');
  assert.equal(formatFrequencyBadge(5e8), '500 MHz');
  assert.equal(filamentLayerRank(0), 0);
  assert.equal(filamentLayerRank(4), 8);
  assert.equal(isMetalVisible(0, new Set([1])), false);
  assert.equal(isMetalVisible(0, new Set([2])), true);
  assert.ok(formatSliceTooltip({ metal: 0, iy: 0, ny: 3, width: 1.5, length: 20, nz: 2 }, false).includes('M1'));
}

console.log('UI filaments: colormap, MAXNW edge grading, longitudinal slicing, iz complex aggregation, Z-order, layer filtering, legend & guards verified');
