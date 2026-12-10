// Pure zero-dependency ES module for 2D filament slicing previews and
// RF current concentration heatmap rendering.
//
// Filament longitudinal subdivision and lateral width grading match
// build/solver-sources/src/geometry.cpp, filament_setup.cpp, and filaments.cpp.

const SVG_NS = 'http://www.w3.org/2000/svg';

// High-contrast perceptual Inferno/Magma thermal colormap stops.
// Begins at rich deep indigo (#1d1147) rather than pure black so low-current
// slices remain legible on both dark and light workbench backgrounds.
export const INFERNO_STOPS = Object.freeze([
  Object.freeze([0.00, 29, 17, 71]),    // #1d1147 deep indigo
  Object.freeze([0.15, 66, 10, 104]),   // #420a68 dark violet
  Object.freeze([0.30, 106, 23, 110]),  // #6a176e plum
  Object.freeze([0.45, 147, 38, 103]),  // #932667 magenta
  Object.freeze([0.60, 188, 55, 84]),   // #bc3754 crimson
  Object.freeze([0.72, 221, 81, 58]),   // #dd513a vermilion
  Object.freeze([0.84, 243, 120, 25]),  // #f37819 fiery orange
  Object.freeze([0.93, 252, 165, 10]),  // #fca50a golden
  Object.freeze([1.00, 252, 255, 164]), // #fcffa4 incandescent yellow
]);

function hexByte(v) {
  return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
}

export function infernoColor(t) {
  const x = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
  for (let i = 1; i < INFERNO_STOPS.length; i++) {
    const prev = INFERNO_STOPS[i - 1];
    const next = INFERNO_STOPS[i];
    if (x <= next[0] || i === INFERNO_STOPS.length - 1) {
      const span = next[0] - prev[0];
      const u = span > 0 ? Math.max(0, Math.min(1, (x - prev[0]) / span)) : 0;
      const r = prev[1] + (next[1] - prev[1]) * u;
      const g = prev[2] + (next[2] - prev[2]) * u;
      const b = prev[3] + (next[3] - prev[3]) * u;
      return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`;
    }
  }
  const last = INFERNO_STOPS[INFERNO_STOPS.length - 1];
  return `#${hexByte(last[1])}${hexByte(last[2])}${hexByte(last[3])}`;
}

export function infernoGradientCSS(steps = 9) {
  const count = Math.max(2, Math.trunc(Number.isFinite(steps) ? steps : 9));
  const parts = [];
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    parts.push(`${infernoColor(t)} ${(t * 100).toFixed(1)}%`);
  }
  return `linear-gradient(90deg, ${parts.join(', ')})`;
}

// Physical bottom-to-top Z-order rank matching previewLayerRank in geometry-preview.mjs.
export function filamentLayerRank(metalIndex) {
  return Number.isFinite(metalIndex) ? metalIndex * 2 : 0;
}

function normalizeHiddenLayers(hiddenLayers) {
  if (!hiddenLayers) return null;
  if (hiddenLayers instanceof Set) return hiddenLayers.size ? hiddenLayers : null;
  if (Array.isArray(hiddenLayers) && hiddenLayers.length) return new Set(hiddenLayers);
  return null;
}

export function isMetalVisible(metalIndex, hiddenLayers) {
  const hidden = normalizeHiddenLayers(hiddenLayers);
  if (!hidden) return true;
  return !hidden.has(metalIndex + 1);
}

function collectBranches(branches, out) {
  if (!Array.isArray(branches)) return;
  for (const child of branches) {
    if (!child || typeof child !== 'object') continue;
    out.push(child);
    if (child.branches) collectBranches(child.branches, out);
  }
}

function finitePoint(p) {
  return Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

function edgeLength3D(p0, p1) {
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];
  const dz = (Number.isFinite(p1[2]) ? p1[2] : 0) - (Number.isFinite(p0[2]) ? p0[2] : 0);
  return Math.hypot(dx, dy, dz);
}

// Compute lateral slice parameter intervals [v0, v1] along inner->outer width,
// matching build/solver-sources/src/filament_setup.cpp and filaments.cpp edge grading.
export function computeWidthIntervals(segmentWidth, widthCell, maxWidthCells = 500) {
  if (!(Number.isFinite(segmentWidth) && segmentWidth > 0) ||
      !(Number.isFinite(widthCell) && widthCell > 0) ||
      !(Number.isInteger(maxWidthCells) && maxWidthCells >= 1)) {
    return { intervals: [], ny: 0, graded: false };
  }

  let ny = Math.trunc(segmentWidth / widthCell + 0.5);
  if (ny < 1) ny = 1;
  if (ny > maxWidthCells) ny = maxWidthCells;

  const intervals = [];
  const needsGrading = (segmentWidth / widthCell) > maxWidthCells;

  if (needsGrading) {
    // IEEE-754 binary64 0.4 matches 0x1.999999999999ap-2L in filaments.cpp.
    const edges = Math.trunc(0.4 * ny);
    const middle = maxWidthCells - 2 * edges;
    if (ny >= 3 && edges >= 1 && middle > 0) {
      const edgeSpan = Math.min(segmentWidth * 0.499999, edges * widthCell);
      const edgeFrac = edgeSpan / segmentWidth;
      const midSpan = Math.max(0, segmentWidth - 2 * edgeSpan);
      const midWidth = midSpan / middle;
      const edgeWidth = edgeSpan / edges;

      for (let yi = 0; yi < ny; yi++) {
        if (yi < edges) {
          intervals.push({
            iy: yi,
            v0: (yi / edges) * edgeFrac,
            v1: ((yi + 1) / edges) * edgeFrac,
            width: edgeWidth,
            band: 'inner-edge',
          });
        } else if (yi >= edges + middle) {
          const oi = yi - (edges + middle);
          intervals.push({
            iy: yi,
            v0: (1 - edgeFrac) + (oi / edges) * edgeFrac,
            v1: (1 - edgeFrac) + ((oi + 1) / edges) * edgeFrac,
            width: edgeWidth,
            band: 'outer-edge',
          });
        } else {
          const mi = yi - edges;
          intervals.push({
            iy: yi,
            v0: edgeFrac + (mi / middle) * (1 - 2 * edgeFrac),
            v1: edgeFrac + ((mi + 1) / middle) * (1 - 2 * edgeFrac),
            width: midWidth,
            band: 'middle',
          });
        }
      }
      return { intervals, ny, graded: true, edges, middle };
    }
  }

  const uniformWidth = segmentWidth / ny;
  for (let yi = 0; yi < ny; yi++) {
    intervals.push({
      iy: yi,
      v0: yi / ny,
      v1: (yi + 1) / ny,
      width: uniformWidth,
      band: 'uniform',
    });
  }
  return { intervals, ny, graded: false, edges: 0, middle: ny };
}

function bilerpRibbon(a, b, c, d, ox, oy, u, v) {
  const um = 1 - u;
  const vm = 1 - v;
  return [
    um * vm * a[0] + u * vm * b[0] + um * v * c[0] + u * v * d[0] + ox,
    um * vm * a[1] + u * vm * b[1] + um * v * c[1] + u * v * d[1] + oy,
  ];
}

// Compute exact 2D filament slice quads directly from layout geometry and mesh
// settings (instant geometric preview before any EM solve).
export function buildGeometricFilamentSlices(geometry, technology, meshSettings = {}) {
  const lengthCell = Number(meshSettings?.length ?? meshSettings?.length_cell ?? 50);
  const widthCell = Number(meshSettings?.width ?? meshSettings?.width_cell ?? 1.5);
  const thicknessCell = Number(meshSettings?.thickness ?? meshSettings?.thickness_cell ?? 0.5);
  const trigger = Number(meshSettings?.subdivision_trigger ?? meshSettings?.trigger ?? lengthCell);
  const maxWidthCells = Number(meshSettings?.max_width_cells ?? meshSettings?.maxWidthCells ?? 500);
  const visibleOnly = meshSettings?.visibleOnly !== false;
  const shapeFilter = Number.isInteger(meshSettings?.shapeIndex)
    ? meshSettings.shapeIndex
    : Number.isInteger(meshSettings?.winding)
      ? meshSettings.winding
      : -1;
  const maxSlices = Number.isInteger(meshSettings?.maxSlices) && meshSettings.maxSlices > 0
    ? meshSettings.maxSlices
    : 25000;
  const hidden = normalizeHiddenLayers(meshSettings?.hiddenLayers);

  const empty = (error = null) => ({
    mode: 'geometric',
    slices: [],
    segmentCount: 0,
    topDownCount: 0,
    totalFilaments3D: 0,
    graded: false,
    truncated: false,
    ...(error ? { error } : {}),
  });

  if (!geometry || !Array.isArray(geometry.shapes) || !geometry.shapes.length) {
    return empty();
  }
  if (!(Number.isFinite(lengthCell) && lengthCell > 0) ||
      !(Number.isFinite(widthCell) && widthCell > 0) ||
      !(Number.isFinite(thicknessCell) && thicknessCell > 0) ||
      !(Number.isFinite(trigger) && trigger > 0) ||
      !(Number.isInteger(maxWidthCells) && maxWidthCells >= 1)) {
    return empty('Invalid filament mesh settings.');
  }

  const metals = Array.isArray(technology?.metals) ? technology.metals : null;
  const metalCount = metals ? metals.length : Infinity;
  const limit = Math.min(lengthCell, trigger);

  const slices = [];
  let segmentCount = 0;
  let totalFilaments3D = 0;
  let graded = false;
  let truncated = false;

  for (let shapeIndex = 0; shapeIndex < geometry.shapes.length; shapeIndex++) {
    const shape = geometry.shapes[shapeIndex];
    if (!shape || !Array.isArray(shape.segments)) continue;
    if (visibleOnly && shape.hidden) continue;
    if (shapeFilter >= 0 && shapeIndex !== shapeFilter) continue;

    const ox = Number(shape.origin?.[0] ?? 0);
    const oy = Number(shape.origin?.[1] ?? 0);
    if (!Number.isFinite(ox) || !Number.isFinite(oy)) continue;

    let shapeSegIndex = 0;

    for (const parent of shape.segments) {
      if (!parent || typeof parent !== 'object') continue;
      const group = [parent];
      if (parent.branches) collectBranches(parent.branches, group);

      // Compute group maximum centerline length matching discretize_geometry_segment.
      let maxLen = 0;
      for (const member of group) {
        const pts = member.points;
        if (Array.isArray(pts) && pts.length >= 2 && finitePoint(pts[0]) && finitePoint(pts[1])) {
          const len = edgeLength3D(pts[0], pts[1]);
          if (Number.isFinite(len) && len > maxLen) maxLen = len;
        }
      }

      const nx = limit < maxLen ? Math.max(1, Math.ceil(maxLen / lengthCell)) : 1;

      for (let xi = 0; xi < nx; xi++) {
        const u0 = xi / nx;
        const u1 = (xi + 1) / nx;

        for (const member of group) {
          const metal = member.metal;
          if (!Number.isInteger(metal) || metal < 0 || metal >= metalCount) continue;

          const pts = member.points;
          if (!Array.isArray(pts) || pts.length < 6) continue;
          const c = pts[2], d = pts[3], a = pts[4], b = pts[5];
          if (!finitePoint(a) || !finitePoint(b) || !finitePoint(c) || !finitePoint(d)) continue;

          const segWidth = Number(member.width);
          if (!(Number.isFinite(segWidth) && segWidth > 0)) continue;

          const techMetal = metals?.[metal];
          const rawThk = Number(member.thickness);
          const thickness = Number.isFinite(rawThk) && rawThk > 0
            ? rawThk
            : (Number.isFinite(techMetal?.thickness) && techMetal.thickness > 0 ? techMetal.thickness : 1);

          let nz = Math.trunc(thickness / thicknessCell + 0.5);
          if (nz < 1) nz = 1;

          const widthInfo = computeWidthIntervals(segWidth, widthCell, maxWidthCells);
          if (!widthInfo.ny) continue;
          if (widthInfo.graded) graded = true;

          const segId = shapeSegIndex++;
          segmentCount++;
          totalFilaments3D += widthInfo.ny * nz;

          if (hidden && hidden.has(metal + 1)) continue;

          const metalName = techMetal?.name ?? `M${metal + 1}`;
          const z = Number.isFinite(techMetal?.height) ? techMetal.height : (Number.isFinite(a[2]) ? a[2] : 0);

          for (const iv of widthInfo.intervals) {
            if (slices.length >= maxSlices) {
              truncated = true;
              break;
            }
            const p00 = bilerpRibbon(a, b, c, d, ox, oy, u0, iv.v0);
            const p10 = bilerpRibbon(a, b, c, d, ox, oy, u1, iv.v0);
            const p11 = bilerpRibbon(a, b, c, d, ox, oy, u1, iv.v1);
            const p01 = bilerpRibbon(a, b, c, d, ox, oy, u0, iv.v1);
            const vm = 0.5 * (iv.v0 + iv.v1);
            const c0 = bilerpRibbon(a, b, c, d, ox, oy, u0, vm);
            const c1 = bilerpRibbon(a, b, c, d, ox, oy, u1, vm);
            const length = Math.hypot(c1[0] - c0[0], c1[1] - c0[1]);

            slices.push({
              shapeIndex,
              shapeName: shape.name ?? `S${shapeIndex}`,
              seg: segId,
              xi,
              nx,
              iy: iv.iy,
              ny: widthInfo.ny,
              nz,
              metal,
              layer: metal + 1,
              metalName,
              z,
              width: iv.width,
              thickness,
              length,
              band: iv.band,
              x0: c0[0],
              y0: c0[1],
              x1: c1[0],
              y1: c1[1],
              points: [p00, p10, p11, p01],
            });
          }
        }
      }
    }
  }

  slices.sort((a, b) =>
    (filamentLayerRank(a.metal) - filamentLayerRank(b.metal)) ||
    (a.shapeIndex - b.shapeIndex) ||
    (a.seg - b.seg) ||
    (a.iy - b.iy),
  );

  return {
    mode: 'geometric',
    slices,
    segmentCount,
    topDownCount: slices.length,
    totalFilaments3D,
    graded,
    truncated,
    mesh: {
      length: lengthCell,
      width: widthCell,
      thickness: thicknessCell,
      subdivision_trigger: trigger,
      max_width_cells: maxWidthCells,
    },
  };
}

export function filamentRectPoints(x0, y0, x1, y1, width) {
  if (!Number.isFinite(x0) || !Number.isFinite(y0) ||
      !Number.isFinite(x1) || !Number.isFinite(y1) ||
      !(Number.isFinite(width) && width > 0)) {
    return null;
  }
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-12)) return null;
  const nx = -dy / len;
  const ny = dx / len;
  const half = width * 0.5;
  return [
    [x0 - half * nx, y0 - half * ny],
    [x1 - half * nx, y1 - half * ny],
    [x1 + half * nx, y1 + half * ny],
    [x0 + half * nx, y0 + half * ny],
  ];
}

function parseFilamentEntry(entry) {
  if (Array.isArray(entry) && entry.length >= 16) {
    return {
      x0: Number(entry[0]),
      y0: Number(entry[1]),
      x1: Number(entry[2]),
      y1: Number(entry[3]),
      w: Number(entry[4]),
      t: Number(entry[5]),
      z: Number(entry[6]),
      metal: Math.trunc(Number(entry[7])),
      seg: Math.trunc(Number(entry[8])),
      iy: Math.trunc(Number(entry[9])),
      iz: Math.trunc(Number(entry[10])),
      ny: Math.trunc(Number(entry[11])),
      nz: Math.trunc(Number(entry[12])),
      i_re: Number(entry[13]),
      i_im: Number(entry[14]),
      j_mag: Number(entry[15]),
    };
  }
  if (entry && typeof entry === 'object') {
    return {
      x0: Number(entry.x0),
      y0: Number(entry.y0),
      x1: Number(entry.x1),
      y1: Number(entry.y1),
      w: Number(entry.w ?? entry.width),
      t: Number(entry.t ?? entry.thickness),
      z: Number(entry.z ?? 0),
      metal: Math.trunc(Number(entry.metal)),
      seg: Math.trunc(Number(entry.seg)),
      iy: Math.trunc(Number(entry.iy)),
      iz: Math.trunc(Number(entry.iz ?? 0)),
      ny: Math.trunc(Number(entry.ny ?? 1)),
      nz: Math.trunc(Number(entry.nz ?? 1)),
      i_re: Number(entry.i_re),
      i_im: Number(entry.i_im),
      j_mag: Number(entry.j_mag ?? 0),
    };
  }
  return null;
}

// Aggregate 3D filament currents across thickness slices `iz` into crisp 2D
// top-down (seg, iy) width slices with complex current summation, true volume
// current density |J| (A/µm² & mA/µm²), and crowding ratio Jmax / Javg.
export function aggregateTopDownSlices(filamentResponse, options = {}) {
  const frequencyHz = Number(filamentResponse?.frequency_hz ?? filamentResponse?.frequencyHz ?? NaN);
  const shapeIndex = Number.isInteger(filamentResponse?.shape_index)
    ? filamentResponse.shape_index
    : 0;
  const empty = {
    mode: 'current',
    frequencyHz: Number.isFinite(frequencyHz) ? frequencyHz : null,
    shapeIndex,
    segmentCount: 0,
    filamentCount: 0,
    topDownCount: 0,
    skippedCount: 0,
    minDensity: 0,
    maxDensity: 0,
    avgDensity: 0,
    minDensityMA: 0,
    maxDensityMA: 0,
    avgDensityMA: 0,
    crowdingRatio: 1,
    kernelCrowdingRatio: Number.isFinite(filamentResponse?.crowding_ratio)
      ? filamentResponse.crowding_ratio
      : null,
    slices: [],
  };

  if (!filamentResponse || !Array.isArray(filamentResponse.filaments) || !filamentResponse.filaments.length) {
    return empty;
  }

  const technology = options?.technology ?? null;
  const metals = Array.isArray(technology?.metals) ? technology.metals : null;
  const scaleMode = options?.scaleMode === 'zero' ? 'zero' : 'minmax';

  // Optional geometric slice lookup for exact mitered corner polygons.
  let geomLookup = null;
  if (options?.geometricSlices && Array.isArray(options.geometricSlices)) {
    geomLookup = new Map();
    for (const gs of options.geometricSlices) {
      geomLookup.set(`${gs.metal}:${gs.seg}:${gs.iy}`, gs);
    }
  } else if (options?.geometry && (options?.meshSettings || filamentResponse?.mesh)) {
    const geom = buildGeometricFilamentSlices(options.geometry, technology, {
      ...(options.meshSettings ?? filamentResponse.mesh),
      shapeIndex,
      hiddenLayers: null,
    });
    if (geom.slices.length) {
      geomLookup = new Map();
      for (const gs of geom.slices) {
        geomLookup.set(`${gs.metal}:${gs.seg}:${gs.iy}`, gs);
      }
    }
  }

  const groups = new Map();
  const segmentsSeen = new Set();
  let validFilaments = 0;
  let skippedCount = 0;

  for (const raw of filamentResponse.filaments) {
    const f = parseFilamentEntry(raw);
    if (!f ||
        !Number.isFinite(f.x0) || !Number.isFinite(f.y0) ||
        !Number.isFinite(f.x1) || !Number.isFinite(f.y1) ||
        !(Number.isFinite(f.w) && f.w > 0) ||
        !(Number.isFinite(f.t) && f.t > 0) ||
        !Number.isFinite(f.i_re) || !Number.isFinite(f.i_im) ||
        !Number.isInteger(f.metal) || f.metal < 0 ||
        !Number.isInteger(f.seg) || f.seg < 0 ||
        !Number.isInteger(f.iy) || f.iy < 0) {
      skippedCount++;
      continue;
    }

    validFilaments++;
    segmentsSeen.add(f.seg);
    const key = `${f.metal}:${f.seg}:${f.iy}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        x0: f.x0,
        y0: f.y0,
        x1: f.x1,
        y1: f.y1,
        width: f.w,
        z: Number.isFinite(f.z) ? f.z : 0,
        metal: f.metal,
        seg: f.seg,
        iy: f.iy,
        ny: f.ny > 0 ? f.ny : 1,
        nz: f.nz > 0 ? f.nz : 1,
        iRe: 0,
        iIm: 0,
        totalThickness: 0,
        totalArea: 0,
        subCount: 0,
        maxSubJ: 0,
      };
      groups.set(key, g);
    }

    g.iRe += f.i_re;
    g.iIm += f.i_im;
    g.totalThickness += f.t;
    g.totalArea += f.w * f.t;
    g.subCount += 1;
    if (Number.isFinite(f.z) && f.z > g.z) g.z = f.z;
    if (Number.isFinite(f.j_mag) && f.j_mag > g.maxSubJ) g.maxSubJ = f.j_mag;
  }

  const slices = [];
  let minDensity = Infinity;
  let maxDensity = -Infinity;
  let weightedJSum = 0;
  let weightSum = 0;
  let plainJSum = 0;

  for (const [key, g] of groups.entries()) {
    const length = Math.hypot(g.x1 - g.x0, g.y1 - g.y0);
    let points = null;

    if (geomLookup) {
      const gs = geomLookup.get(key);
      if (gs && gs.ny === g.ny && Array.isArray(gs.points) && gs.points.length === 4) {
        const tol = 0.25 * Math.max(g.width, 0.1);
        const dFwd = Math.hypot(gs.x0 - g.x0, gs.y0 - g.y0) + Math.hypot(gs.x1 - g.x1, gs.y1 - g.y1);
        const dRev = Math.hypot(gs.x0 - g.x1, gs.y0 - g.y1) + Math.hypot(gs.x1 - g.x0, gs.y1 - g.y0);
        if (Math.min(dFwd, dRev) <= tol) {
          points = gs.points;
        }
      }
    }
    if (!points) {
      points = filamentRectPoints(g.x0, g.y0, g.x1, g.y1, g.width);
    }
    if (!points) {
      skippedCount += g.subCount;
      validFilaments -= g.subCount;
      continue;
    }

    const iMag = Math.hypot(g.iRe, g.iIm);
    const iMagMA = iMag * 1000;
    const iPhaseDeg = iMag > 0 ? (Math.atan2(g.iIm, g.iRe) * 180) / Math.PI : 0;
    const jMag = g.totalArea > 0 ? iMag / g.totalArea : g.maxSubJ;
    const jMagMA = jMag * 1000;
    const sheetCurrentMA = g.width > 0 ? iMagMA / g.width : 0;

    if (jMag < minDensity) minDensity = jMag;
    if (jMag > maxDensity) maxDensity = jMag;
    const volume = length * g.totalArea;
    if (volume > 0) {
      weightedJSum += jMag * volume;
      weightSum += volume;
    }
    plainJSum += jMag;

    slices.push({
      shapeIndex,
      seg: g.seg,
      iy: g.iy,
      ny: g.ny,
      nz: Math.max(g.nz, g.subCount),
      metal: g.metal,
      layer: g.metal + 1,
      metalName: metals?.[g.metal]?.name ?? `M${g.metal + 1}`,
      z: g.z,
      width: g.width,
      thickness: g.totalThickness,
      area: g.totalArea,
      length,
      x0: g.x0,
      y0: g.y0,
      x1: g.x1,
      y1: g.y1,
      iRe: g.iRe,
      iIm: g.iIm,
      iMag,
      iMagMA,
      iPhaseDeg,
      jMag,
      jMagMA,
      sheetCurrentMA,
      norm: 0.5,
      color: infernoColor(0.5),
      points,
    });
  }

  if (!slices.length) {
    return { ...empty, skippedCount };
  }

  const avgDensity = weightSum > 0 ? weightedJSum / weightSum : plainJSum / slices.length;
  const crowdingRatio = avgDensity > 0 ? maxDensity / avgDensity : 1;
  const spread = maxDensity - minDensity;
  const isUniform = spread <= Math.max(avgDensity * 1e-3, 1e-12);

  for (const s of slices) {
    let norm;
    if (scaleMode === 'zero') {
      norm = maxDensity > 0 ? Math.max(0, Math.min(1, s.jMag / maxDensity)) : 0;
    } else if (isUniform) {
      norm = 0.5;
    } else {
      norm = Math.max(0, Math.min(1, (s.jMag - minDensity) / spread));
    }
    s.norm = norm;
    s.color = infernoColor(norm);
  }

  // Sort bottom-to-top in physical metal Z-order; within the same metal, draw
  // higher current density on top so hot trace edges stay crisp at corners.
  slices.sort((a, b) =>
    (filamentLayerRank(a.metal) - filamentLayerRank(b.metal)) ||
    (a.jMag - b.jMag) ||
    (a.seg - b.seg) ||
    (a.iy - b.iy),
  );

  return {
    mode: 'current',
    frequencyHz: Number.isFinite(frequencyHz) ? frequencyHz : null,
    shapeIndex,
    segmentCount: Number.isInteger(filamentResponse.segment_count)
      ? filamentResponse.segment_count
      : segmentsSeen.size,
    filamentCount: validFilaments,
    topDownCount: slices.length,
    skippedCount,
    minDensity,
    maxDensity,
    avgDensity,
    minDensityMA: minDensity * 1000,
    maxDensityMA: maxDensity * 1000,
    avgDensityMA: avgDensity * 1000,
    crowdingRatio,
    kernelCrowdingRatio: Number.isFinite(filamentResponse?.crowding_ratio)
      ? filamentResponse.crowding_ratio
      : null,
    slices,
  };
}

function fmtNum(value, digits = 3) {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  if (abs === 0) return '0';
  if (abs >= 1000 || abs < 0.01) return value.toExponential(2);
  return Number(value.toPrecision(digits)).toString();
}

export function formatFrequencyBadge(frequencyHz) {
  if (!(Number.isFinite(frequencyHz) && frequencyHz > 0)) return '—';
  if (frequencyHz >= 1e9) return `${fmtNum(frequencyHz / 1e9, 4)} GHz`;
  if (frequencyHz >= 1e6) return `${fmtNum(frequencyHz / 1e6, 4)} MHz`;
  if (frequencyHz >= 1e3) return `${fmtNum(frequencyHz / 1e3, 4)} kHz`;
  return `${fmtNum(frequencyHz, 4)} Hz`;
}

export function formatSliceTooltip(slice, showCurrent = false) {
  const metal = slice.metalName ?? `M${(slice.metal ?? 0) + 1}`;
  const iyLabel = `${(slice.iy ?? 0) + 1}/${slice.ny ?? 1}`;
  const wLabel = `${fmtNum(slice.width, 3)} µm`;
  if (showCurrent && Number.isFinite(slice.jMagMA) && Number.isFinite(slice.iMagMA)) {
    const phase = Number.isFinite(slice.iPhaseDeg) ? slice.iPhaseDeg.toFixed(1) : '0.0';
    return `${metal} · Slice ${iyLabel} · w ${wLabel} · |I| ${fmtNum(slice.iMagMA, 3)} mA ∠${phase}° · |J| ${fmtNum(slice.jMagMA, 4)} mA/µm²`;
  }
  const zSuffix = slice.nz > 1 ? ` ×${slice.nz}z` : '';
  return `${metal} · Slice ${iyLabel}${zSuffix} · w ${wLabel} · L ${fmtNum(slice.length, 3)} µm`;
}

function createSvgElement(doc, tag, attributes = {}) {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined && value !== null) {
      node.setAttribute(key, String(value));
    }
  }
  return node;
}

// Render filament slice outlines and/or RF current concentration heatmap into
// an SVG group, respecting active layer visibility and physical Z-order.
export function renderFilamentOverlay(svgGroup, data, options = {}) {
  if (!svgGroup || typeof svgGroup.replaceChildren !== 'function' || !svgGroup.ownerDocument) {
    throw Error('renderFilamentOverlay requires a valid SVG group element.');
  }

  const normalized = data && Array.isArray(data.filaments)
    ? aggregateTopDownSlices(data, options)
    : data;

  const hasCurrentData = normalized?.mode === 'current';
  const showFilaments = options.showFilaments ?? true;
  const showCurrent = options.showCurrent ?? hasCurrentData;
  const hidden = normalizeHiddenLayers(options.hiddenLayers);
  const theme = options.theme === 'light' ? 'light' : 'dark';
  const includeTooltips = options.includeTooltips !== false;
  const fillOpacity = Number.isFinite(options.fillOpacity) ? options.fillOpacity : 0.94;
  const scaleMode = options.scaleMode === 'zero' ? 'zero' : 'minmax';

  if (!normalized || !Array.isArray(normalized.slices) || !normalized.slices.length || (!showFilaments && !showCurrent)) {
    svgGroup.replaceChildren();
    return {
      renderedCount: 0,
      skippedCount: normalized?.skippedCount ?? 0,
      layers: [],
      mode: showCurrent && hasCurrentData ? 'current' : 'filaments',
      minDensityMA: 0,
      maxDensityMA: 0,
      avgDensityMA: 0,
      crowdingRatio: 1,
      frequencyHz: normalized?.frequencyHz ?? null,
      filamentCount3D: normalized?.filamentCount ?? normalized?.totalFilaments3D ?? 0,
      topDownCount: 0,
    };
  }

  // Filter by active metal visibility and validate finite polygons.
  const visible = [];
  let skippedCount = normalized.skippedCount ?? 0;
  let minWidth = Infinity;
  let visMinJ = Infinity;
  let visMaxJ = -Infinity;

  for (const s of normalized.slices) {
    if (!s || !Array.isArray(s.points) || s.points.length < 3) {
      skippedCount++;
      continue;
    }
    if (!isMetalVisible(s.metal, hidden)) continue;
    if (s.points.some(pt => !finitePoint(pt))) {
      skippedCount++;
      continue;
    }
    if (Number.isFinite(s.width) && s.width > 0 && s.width < minWidth) minWidth = s.width;
    if (hasCurrentData && Number.isFinite(s.jMag)) {
      if (s.jMag < visMinJ) visMinJ = s.jMag;
      if (s.jMag > visMaxJ) visMaxJ = s.jMag;
    }
    visible.push(s);
  }

  // Enforce physical bottom-to-top Z-order across metals.
  visible.sort((a, b) => {
    const rankDiff = filamentLayerRank(a.metal) - filamentLayerRank(b.metal);
    if (rankDiff !== 0) return rankDiff;
    if (hasCurrentData && showCurrent) {
      const jDiff = (a.jMag ?? 0) - (b.jMag ?? 0);
      if (jDiff !== 0) return jDiff;
    }
    return ((a.seg ?? 0) - (b.seg ?? 0)) || ((a.iy ?? 0) - (b.iy ?? 0));
  });

  const autoStroke = Number.isFinite(minWidth)
    ? Math.max(0.06, Math.min(0.32, minWidth * 0.11))
    : 0.14;
  const strokeWidth = Number.isFinite(options.strokeWidth) && options.strokeWidth > 0
    ? options.strokeWidth
    : autoStroke;

  const outlineStroke = showCurrent && hasCurrentData
    ? (showFilaments
        ? (theme === 'light' ? 'rgba(15,23,42,0.48)' : 'rgba(7,10,18,0.58)')
        : 'none')
    : (theme === 'light' ? 'rgba(15,23,42,0.68)' : 'rgba(241,245,249,0.62)');

  const outlineWidth = showCurrent && hasCurrentData
    ? (showFilaments ? strokeWidth * 0.85 : 0)
    : strokeWidth;

  const doc = svgGroup.ownerDocument;
  const nodes = [];
  const layers = new Set();

  const useCurrentFill = hasCurrentData && showCurrent;
  const globalMinJ = Number.isFinite(normalized.minDensity) ? normalized.minDensity : visMinJ;
  const globalMaxJ = Number.isFinite(normalized.maxDensity) ? normalized.maxDensity : visMaxJ;
  const globalAvgJ = Number.isFinite(normalized.avgDensity) ? normalized.avgDensity : 0;
  const spread = globalMaxJ - globalMinJ;
  const isUniform = spread <= Math.max(globalAvgJ * 1e-3, 1e-12);

  for (const s of visible) {
    layers.add(s.metal + 1);
    const ptsAttr = s.points.map(([x, y]) => `${x},${-y}`).join(' ');
    let fill = 'none';
    if (useCurrentFill) {
      let norm = s.norm;
      if (!Number.isFinite(norm)) {
        if (scaleMode === 'zero') {
          norm = globalMaxJ > 0 ? Math.max(0, Math.min(1, s.jMag / globalMaxJ)) : 0;
        } else if (isUniform) {
          norm = 0.5;
        } else {
          norm = Math.max(0, Math.min(1, (s.jMag - globalMinJ) / spread));
        }
      }
      fill = infernoColor(norm);
    }

    const attrs = {
      points: ptsAttr,
      fill,
      'data-metal': s.metal,
      'data-layer': s.metal + 1,
      'data-seg': s.seg,
      'data-iy': s.iy,
    };
    if (useCurrentFill) {
      attrs['fill-opacity'] = fillOpacity;
      if (outlineStroke !== 'none') {
        attrs.stroke = outlineStroke;
        attrs['stroke-width'] = outlineWidth;
      } else {
        // Hairline same-color stroke prevents subpixel antialiasing seams between slices.
        attrs.stroke = fill;
        attrs['stroke-width'] = Math.min(0.05, autoStroke * 0.4);
      }
    } else {
      // Allow hover tooltips even in Filaments-only outline mode.
      // With non-scaling-stroke, stroke-width is in CSS pixels so 0.75px stays
      // razor-sharp at every zoom level.
      attrs.fill = 'rgba(0,0,0,0)';
      attrs.stroke = outlineStroke;
      attrs['stroke-width'] = Number.isFinite(options.strokeWidth) && options.strokeWidth > 0 ? options.strokeWidth : 0.75;
      attrs['vector-effect'] = 'non-scaling-stroke';
    }

    const poly = createSvgElement(doc, 'polygon', attrs);
    if (includeTooltips) {
      const title = createSvgElement(doc, 'title');
      title.textContent = formatSliceTooltip(s, useCurrentFill);
      poly.append(title);
    }
    nodes.push(poly);
  }

  svgGroup.replaceChildren(...nodes);

  return {
    renderedCount: nodes.length,
    skippedCount,
    layers: [...layers].sort((a, b) => a - b),
    mode: useCurrentFill ? 'current' : 'filaments',
    minDensityMA: hasCurrentData ? (normalized.minDensityMA ?? 0) : 0,
    maxDensityMA: hasCurrentData ? (normalized.maxDensityMA ?? 0) : 0,
    avgDensityMA: hasCurrentData ? (normalized.avgDensityMA ?? 0) : 0,
    crowdingRatio: hasCurrentData ? (normalized.crowdingRatio ?? 1) : 1,
    frequencyHz: normalized.frequencyHz ?? null,
    filamentCount3D: normalized.filamentCount ?? normalized.totalFilaments3D ?? 0,
    topDownCount: nodes.length,
  };
}

// Pure formatter for the floating Current Concentration Legend HUD.
export function formatCurrentLegendData(summary) {
  if (!summary) {
    return { visible: false };
  }
  const isCurrent = summary.mode === 'current';
  const filamentCount = summary.filamentCount ?? summary.filamentCount3D ?? summary.totalFilaments3D ?? 0;
  const sliceCount = summary.topDownCount ?? summary.renderedCount ?? 0;
  return {
    visible: Boolean(isCurrent || summary.loading || summary.error),
    loading: Boolean(summary.loading),
    stale: Boolean(summary.stale),
    error: summary.error ? String(summary.error) : null,
    title: 'Current Concentration |J|',
    minLabel: `${fmtNum(summary.minDensityMA ?? 0, 3)} mA/µm²`,
    maxLabel: `${fmtNum(summary.maxDensityMA ?? 0, 3)} mA/µm²`,
    avgLabel: `${fmtNum(summary.avgDensityMA ?? 0, 3)} mA/µm²`,
    crowdingLabel: Number.isFinite(summary.crowdingRatio)
      ? `${summary.crowdingRatio.toFixed(2)}×`
      : '—',
    frequencyLabel: formatFrequencyBadge(summary.frequencyHz),
    filamentLabel: `${filamentCount} fil · ${sliceCount} slices`,
    gradient: infernoGradientCSS(9),
  };
}

// Populate (or hide) a floating legend container element without innerHTML.
export function renderCurrentLegend(container, summary) {
  if (!container) return null;
  const spec = formatCurrentLegendData(summary);
  if (!spec.visible) {
    container.hidden = true;
    container.replaceChildren?.();
    return spec;
  }

  const doc = container.ownerDocument;
  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  container.hidden = false;
  const children = [];

  const header = el('div', 'current-legend-head');
  header.append(el('span', 'current-legend-title', spec.title));
  if (spec.frequencyLabel && spec.frequencyLabel !== '—') {
    header.append(el('span', 'current-legend-freq', spec.frequencyLabel));
  }
  children.push(header);

  if (spec.loading) {
    children.push(el('div', 'current-legend-status', 'Solving filament currents…'));
  } else if (spec.error) {
    children.push(el('div', 'current-legend-status current-legend-error', spec.error));
  } else {
    const bar = el('div', 'current-legend-bar');
    if (bar.style) bar.style.background = spec.gradient;
    children.push(bar);

    const ticks = el('div', 'current-legend-ticks');
    ticks.append(el('span', 'current-legend-min', spec.minLabel));
    ticks.append(el('span', 'current-legend-max', spec.maxLabel));
    children.push(ticks);

    const meta = el('div', 'current-legend-meta');
    meta.append(el('span', 'current-legend-crowding', `Crowding Jmax/Javg ${spec.crowdingLabel}`));
    meta.append(el('span', 'current-legend-count', spec.filamentLabel));
    children.push(meta);

    if (spec.stale) {
      children.push(el('div', 'current-legend-status', 'Updating…'));
    }
  }

  container.replaceChildren(...children);
  return spec;
}
