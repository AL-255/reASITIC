import { geometryPrimitives, arrayRectangle, segmentRecords } from './gds.mjs';

export const DEFAULT_LAYER_COLORS = [
  '#e6b85c', '#5eb3f6', '#b78ef6', '#56d697',
  '#f09362', '#e879a9', '#4fd1c5', '#f5e17b',
];

const MAX_ELEVATION = 1.545; // ~88.5 deg, prevents gimbal lock at zenith/nadir
const MAX_INDIVIDUAL_VIA_PILLARS = 512;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function hexToRgb01(hex) {
  if (typeof hex !== 'string') return [0.7, 0.78, 0.86];
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16) / 255,
      parseInt(clean[1] + clean[1], 16) / 255,
      parseInt(clean[2] + clean[2], 16) / 255,
    ];
  }
  if (clean.length === 6) {
    return [
      parseInt(clean.slice(0, 2), 16) / 255,
      parseInt(clean.slice(2, 4), 16) / 255,
      parseInt(clean.slice(4, 6), 16) / 255,
    ];
  }
  return [0.7, 0.78, 0.86];
}

function rgb01ToCss([r, g, b], a = 1) {
  const R = clamp(Math.round(r * 255), 0, 255);
  const G = clamp(Math.round(g * 255), 0, 255);
  const B = clamp(Math.round(b * 255), 0, 255);
  return a >= 0.999 ? `rgb(${R},${G},${B})` : `rgba(${R},${G},${B},${a.toFixed(3)})`;
}

function getThemePalette(theme) {
  if (theme === 'light') {
    return {
      bg: [0.960, 0.973, 0.988, 1.0],
      bgCss: '#f5f8fc',
      gridMinor: [0.39, 0.45, 0.55, 0.16],
      gridMajor: [0.28, 0.34, 0.43, 0.28],
      edge: [0.06, 0.09, 0.16, 0.58],
      viaEdge: [0.12, 0.16, 0.24, 0.72],
      substrate: [0.39, 0.46, 0.55, 0.20],
      substrateEddy: [0.49, 0.23, 0.93, 0.18],
      substrateEdge: [0.28, 0.34, 0.43, 0.34],
      oxide: [0.01, 0.52, 0.78, 0.07],
      oxideEdge: [0.01, 0.52, 0.78, 0.25],
      passivation: [0.49, 0.23, 0.93, 0.12],
      passivationEdge: [0.49, 0.23, 0.93, 0.34],
      text: '#0f172a',
      muted: '#475569',
      badgeBg: 'rgba(255,255,255,0.88)',
      badgeBorder: 'rgba(15,23,42,0.18)',
      axisX: '#dc2626',
      axisY: '#059669',
      axisZ: '#0284c7',
      port1: '#0284c7',
      port2: '#059669',
      ambient: 0.42,
      specular: 0.26,
    };
  }
  return {
    bg: [0.035, 0.059, 0.078, 1.0],
    bgCss: '#090f14',
    gridMinor: [0.49, 0.58, 0.66, 0.14],
    gridMajor: [0.49, 0.58, 0.66, 0.26],
    edge: [0.03, 0.05, 0.08, 0.76],
    viaEdge: [0.85, 0.91, 0.98, 0.45],
    substrate: [0.14, 0.22, 0.30, 0.34],
    substrateEddy: [0.45, 0.28, 0.68, 0.32],
    substrateEdge: [0.38, 0.50, 0.63, 0.42],
    oxide: [0.36, 0.65, 0.85, 0.085],
    oxideEdge: [0.36, 0.72, 0.95, 0.28],
    passivation: [0.65, 0.55, 0.98, 0.14],
    passivationEdge: [0.65, 0.55, 0.98, 0.36],
    text: '#e8eff6',
    muted: '#8da3b8',
    badgeBg: 'rgba(11,17,23,0.86)',
    badgeBorder: 'rgba(148,163,184,0.28)',
    axisX: '#f87171',
    axisY: '#34d399',
    axisZ: '#38bdf8',
    port1: '#38bdf8',
    port2: '#34d399',
    ambient: 0.34,
    specular: 0.34,
  };
}

/**
 * Compute physical and visual Z profiles for every layer, metal, and via in a
 * technology stackup.
 *
 * Reference plane z = 0 sits at the substrate/oxide interface (bottom of the
 * first dielectric/oxide layer). For standard stacks where metals reside in
 * that oxide layer, every metal satisfies z0 = metal.height (d) and
 * z1 = metal.height + metal.thickness (d + t).
 */
export function computeStackupProfile(technology) {
  if (!technology) {
    return { refLayerIndex: 0, zRef: 0, layers: [], metals: [], vias: [], metalMinZ: 0, metalMaxZ: 1 };
  }

  const rawDielectrics = technology.dielectric || technology.dielectrics || [];
  const rawThicknesses = technology.substrate || rawDielectrics.map((d) => d.t ?? d.thickness ?? 1);
  const layerCount = Math.max(rawDielectrics.length, rawThicknesses.length);
  const eddySet = new Set(technology.eddy_layers || []);

  const cumBottom = [];
  let acc = 0;
  for (let i = 0; i < layerCount; i++) {
    cumBottom.push(acc);
    const t = Number(rawThicknesses[i] ?? rawDielectrics[i]?.t ?? 1);
    acc += Number.isFinite(t) && t > 0 ? t : 1;
  }

  // First insulator / oxide layer above silicon substrate (layer index >= 1)
  let refLayerIndex = Math.max(0, layerCount - 1);
  for (let i = 1; i < layerCount; i++) {
    const d = rawDielectrics[i] || {};
    const eps = d.permittivity ?? d.eps ?? 11.7;
    const rho = d.resistivity ?? d.rho ?? 1e10;
    if (eps < 8 || rho >= 1e3) {
      refLayerIndex = i;
      break;
    }
  }
  const zRef = cumBottom[refLayerIndex] ?? 0;

  const metals = (technology.metals || []).map((m, index) => {
    const layerIdx = Number.isInteger(m.layer) ? m.layer : refLayerIndex;
    const d = Number(m.height ?? m.d ?? 0);
    const t = Number(m.thickness ?? m.t ?? 0.5);
    const layerBase = cumBottom[layerIdx] ?? zRef;
    const z0 = (layerBase - zRef) + (Number.isFinite(d) ? d : 0);
    const thickness = Number.isFinite(t) && t > 0 ? t : 0.5;
    return {
      index,
      name: (m.name || `M${index + 1}`).toUpperCase(),
      layer: layerIdx,
      d: Number.isFinite(d) ? d : 0,
      t: thickness,
      z0,
      z1: z0 + thickness,
      sheet_milliohms: m.sheet_milliohms ?? m.rsh ?? 0,
    };
  });

  const vias = (technology.vias || []).map((v, index) => {
    const bIdx = Number.isInteger(v.bottom) ? v.bottom : (Number.isInteger(v.layer1) ? v.layer1 : 0);
    const tIdx = Number.isInteger(v.top) ? v.top : (Number.isInteger(v.layer2) ? v.layer2 : Math.min(1, metals.length - 1));
    const mb = metals[bIdx];
    const mt = metals[tIdx];
    let z0 = 0;
    let z1 = 1;
    if (mb && mt) {
      const low = mb.z0 <= mt.z0 ? mb : mt;
      const high = mb.z0 <= mt.z0 ? mt : mb;
      z0 = Math.min(low.z1, high.z0);
      z1 = Math.max(low.z1, high.z0);
      if (z1 - z0 < 1e-6) z1 = z0 + 0.05;
    }
    return {
      index,
      name: (v.name || `VIA${index + 1}`).toUpperCase(),
      bottom: bIdx,
      top: tIdx,
      width: Number(v.width ?? 0.5),
      spacing: Number(v.spacing ?? v.space ?? 0.5),
      z0,
      z1,
    };
  });

  let metalMinZ = metals.length ? Math.min(...metals.map((m) => m.z0)) : 0;
  let metalMaxZ = metals.length ? Math.max(...metals.map((m) => m.z1)) : 5;
  const stackSpan = Math.max(2, metalMaxZ - Math.min(0, metalMinZ));

  // Build physical + clipped visual dielectric/substrate slabs
  const layers = [];
  for (let i = 0; i < layerCount; i++) {
    const d = rawDielectrics[i] || {};
    const t = Number(rawThicknesses[i] ?? d.t ?? 1);
    const thickness = Number.isFinite(t) && t > 0 ? t : 1;
    const z0 = cumBottom[i] - zRef;
    const z1 = z0 + thickness;
    const eps = d.permittivity ?? d.eps ?? 11.7;
    const rho = d.resistivity ?? d.rho ?? 1e10;
    const isSubstrate = i < refLayerIndex;
    const isAir = !isSubstrate && eps <= 1.05 && rho >= 1e5;
    const isPassivation = !isSubstrate && !isAir && i > refLayerIndex;
    layers.push({
      index: i,
      thickness,
      permittivity: eps,
      resistivity: rho,
      isEddy: eddySet.has(i),
      isSubstrate,
      isAir,
      isPassivation,
      z0,
      z1,
      visualZ0: z0,
      visualZ1: z1,
    });
  }

  // Clip huge wafer bulk below z = 0 and huge oxide cap above topmost metal
  // so 700 um bulk Si doesn't dwarf 6-10 um metal stackups.
  const bulkCap = Math.max(2.0, stackSpan * 0.38);
  const oxideTopCap = metalMaxZ + Math.max(1.2, stackSpan * 0.25);

  let cursorBelow = 0;
  for (let i = refLayerIndex - 1; i >= 0; i--) {
    const layer = layers[i];
    const visThick = Math.min(layer.thickness, i === 0 ? bulkCap : Math.max(1.2, bulkCap * 0.5));
    layer.visualZ1 = cursorBelow;
    layer.visualZ0 = cursorBelow - visThick;
    cursorBelow = layer.visualZ0;
  }

  let cursorAbove = 0;
  for (let i = refLayerIndex; i < layers.length; i++) {
    const layer = layers[i];
    if (layer.isAir) {
      layer.visualZ0 = cursorAbove;
      layer.visualZ1 = cursorAbove;
      continue;
    }
    if (layer.isPassivation) {
      layer.visualZ0 = cursorAbove;
      layer.visualZ1 = cursorAbove + Math.min(layer.thickness, Math.max(1.0, stackSpan * 0.18));
      cursorAbove = layer.visualZ1;
    } else {
      layer.visualZ0 = Math.max(cursorAbove, layer.z0);
      const nextIsSolid = i + 1 < layers.length && !layers[i + 1].isAir;
      const cap = nextIsSolid ? layer.z1 : Math.min(layer.z1, Math.max(oxideTopCap, layer.visualZ0 + 1.0));
      layer.visualZ1 = Math.max(layer.visualZ0, cap);
      cursorAbove = layer.visualZ1;
    }
  }

  return { refLayerIndex, zRef, layers, metals, vias, metalMinZ, metalMaxZ };
}

function ensureCCW(points) {
  let area2 = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return area2 < 0 ? [...points].reverse() : points;
}

function footprintValid(points) {
  if (!Array.isArray(points) || points.length < 3) return false;
  let area2 = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (!Number.isFinite(a[0]) || !Number.isFinite(a[1])) return false;
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(area2) > 1e-10;
}

/**
 * Convert an ASITIC layout + parsed technology into a structured 3D scene
 * containing exact metal prisms, 3D via pillars, translucent dielectric/substrate
 * slabs, port markers, and bounding box.
 */
export function buildInductorMesh(layout, technology, {
  colors = DEFAULT_LAYER_COLORS,
  hiddenLayers = null,
  showDielectrics = true,
  showPorts = true,
  maxViaCutsPerArray = MAX_INDIVIDUAL_VIA_PILLARS,
} = {}) {
  const stackup = computeStackupProfile(technology);
  const hidden = hiddenLayers instanceof Set ? hiddenLayers : new Set(hiddenLayers || []);
  const solids = [];
  const ports = [];
  const activeLayers = new Set();

  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;

  const includeXY = (pts) => {
    for (const [x, y] of pts) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  };
  const includeZ = (z0, z1) => {
    if (z0 < minZ) minZ = z0;
    if (z1 > maxZ) maxZ = z1;
  };

  let metalPrisms = 0;
  let viaPrisms = 0;
  let totalViaCuts = 0;

  if (layout && Array.isArray(layout.shapes) && layout.shapes.length && technology?.metals?.length) {
    for (const p of geometryPrimitives(layout, technology, { visibleOnly: true })) {
      activeLayers.add(p.layer);
      if (hidden.has(p.layer)) continue;

      const color = colors[(p.layer - 1) % colors.length];
      if (p.kind === 'polygon') {
        const metalIndex = p.layer - 1;
        const mInfo = stackup.metals[metalIndex];
        if (!mInfo || !footprintValid(p.points)) continue;
        const footprint = ensureCCW(p.points);
        includeXY(footprint);
        includeZ(mInfo.z0, mInfo.z1);
        solids.push({
          kind: 'metal',
          layer: p.layer,
          metalIndex,
          name: mInfo.name,
          footprint,
          z0: mInfo.z0,
          z1: mInfo.z1,
          color,
        });
        metalPrisms++;
        continue;
      }

      if (p.kind === 'via-array') {
        const viaIndex = p.layer - 100;
        const vInfo = stackup.vias[viaIndex];
        if (!vInfo) continue;
        const cutCount = p.nx * p.ny;
        totalViaCuts += cutCount;

        if (cutCount <= maxViaCutsPerArray && p.pitch !== 0) {
          for (let ix = 0; ix < p.nx; ix++) {
            for (let iy = 0; iy < p.ny; iy++) {
              const rect = arrayRectangle(
                p,
                ix * p.pitch,
                iy * p.pitch,
                ix * p.pitch + p.width,
                iy * p.pitch + p.width,
              );
              if (!footprintValid(rect)) continue;
              const footprint = ensureCCW(rect);
              includeXY(footprint);
              includeZ(vInfo.z0, vInfo.z1);
              solids.push({
                kind: 'via',
                layer: p.layer,
                viaIndex,
                name: vInfo.name,
                footprint,
                z0: vInfo.z0,
                z1: vInfo.z1,
                color,
              });
              viaPrisms++;
            }
          }
        } else {
          // Collapse huge or zero-pitch via grids into an exact bounding pillar
          // so million-cut grids remain instant in 3D.
          const x0 = Math.min(0, (p.nx - 1) * p.pitch);
          const y0 = Math.min(0, (p.ny - 1) * p.pitch);
          const x1 = Math.max(0, (p.nx - 1) * p.pitch) + p.width;
          const y1 = Math.max(0, (p.ny - 1) * p.pitch) + p.width;
          const rect = arrayRectangle(p, x0, y0, x1, y1);
          if (footprintValid(rect)) {
            const footprint = ensureCCW(rect);
            includeXY(footprint);
            includeZ(vInfo.z0, vInfo.z1);
            solids.push({
              kind: 'via',
              layer: p.layer,
              viaIndex,
              name: vInfo.name,
              footprint,
              z0: vInfo.z0,
              z1: vInfo.z1,
              color,
              aggregatedCuts: cutCount,
            });
            viaPrisms++;
          }
        }
      }
    }

    // Extract 3D port terminal markers (first & last visible metal endpoints per shape)
    if (showPorts) {
      for (const shape of layout.shapes) {
        if (shape.hidden) continue;
        const ox = shape.origin?.[0] ?? 0;
        const oy = shape.origin?.[1] ?? 0;
        const recs = [...segmentRecords(shape.segments || [])].filter(
          (s) => s.metal < technology.metals.length
            && !hidden.has(s.metal + 1)
            && Array.isArray(s.points)
            && s.points.length >= 2,
        );
        if (!recs.length) continue;

        const first = recs[0];
        const last = recs[recs.length - 1];
        const m1 = stackup.metals[first.metal];
        const m2 = stackup.metals[last.metal];
        const p1 = first.points[0];
        const p2 = last.points[1];
        if (p1 && m1 && Number.isFinite(p1[0]) && Number.isFinite(p1[1])) {
          ports.push({
            label: `${shape.name}:P1`,
            shapeName: shape.name,
            portIndex: 1,
            x: p1[0] + ox,
            y: p1[1] + oy,
            z: m1.z1,
          });
        }
        if (p2 && m2 && Number.isFinite(p2[0]) && Number.isFinite(p2[1])) {
          ports.push({
            label: `${shape.name}:P2`,
            shapeName: shape.name,
            portIndex: 2,
            x: p2[0] + ox,
            y: p2[1] + oy,
            z: m2.z1,
          });
        }
      }
    }
  }

  const hasGeometry = Number.isFinite(minX) && Number.isFinite(minY);
  if (!hasGeometry) {
    const dx = technology?.domain?.x ?? 200;
    const dy = technology?.domain?.y ?? 200;
    minX = 0; maxX = dx;
    minY = 0; maxY = dy;
    minZ = 0; maxZ = Math.max(1, stackup.metalMaxZ || 5);
  }

  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const spanXY = Math.max(spanX, spanY);
  const spanZ = Math.max(0.5, maxZ - minZ);
  const centerX = (minX + maxX) * 0.5;
  const centerY = (minY + maxY) * 0.5;
  const centerZ = (minZ + maxZ) * 0.5;

  // Translucent dielectric & substrate slabs centered around the inductor footprint
  const slabs = [];
  if (showDielectrics && stackup.layers.length) {
    const pad = Math.max(10, spanXY * 0.18);
    const sx0 = minX - pad;
    const sx1 = maxX + pad;
    const sy0 = minY - pad;
    const sy1 = maxY + pad;
    const slabFootprint = [[sx0, sy0], [sx1, sy0], [sx1, sy1], [sx0, sy1]];

    for (const layer of stackup.layers) {
      if (layer.isAir || !(layer.visualZ1 > layer.visualZ0 + 1e-6)) continue;
      slabs.push({
        kind: layer.isSubstrate ? 'substrate' : (layer.isPassivation ? 'passivation' : 'oxide'),
        layerIndex: layer.index,
        isEddy: layer.isEddy,
        footprint: slabFootprint,
        z0: layer.visualZ0,
        z1: layer.visualZ1,
        physicalZ0: layer.z0,
        physicalZ1: layer.z1,
        thickness: layer.thickness,
        permittivity: layer.permittivity,
        resistivity: layer.resistivity,
      });
    }
  }

  const slabMinZ = slabs.length ? Math.min(...slabs.map((s) => s.z0)) : minZ;
  const slabMaxZ = slabs.length ? Math.max(...slabs.map((s) => s.z1)) : maxZ;

  const bounds = {
    minX, maxX, minY, maxY, minZ, maxZ,
    slabMinZ, slabMaxZ,
    spanX, spanY, spanXY, spanZ,
    centerX, centerY, centerZ,
    empty: !hasGeometry,
  };

  return {
    stackup,
    bounds,
    solids,
    slabs,
    ports,
    layers: [...activeLayers].sort((a, b) => a - b),
    stats: {
      metalPrisms,
      viaPrisms,
      totalPrisms: solids.length,
      totalViaCuts,
      slabCount: slabs.length,
      portCount: ports.length,
    },
  };
}

// ---------- Vector & 4x4 Column-Major Matrix Math ----------

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]);
  return len > 1e-12 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 0, 1];
}

function mat4Multiply(a, b) {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    const c4 = col * 4;
    const b0 = b[c4], b1 = b[c4 + 1], b2 = b[c4 + 2], b3 = b[c4 + 3];
    out[c4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[c4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[c4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[c4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

function mat4Perspective(fovRad, aspect, near, far) {
  const t = 1 / Math.tan(fovRad * 0.5);
  const nf = 1 / (near - far);
  const out = new Float32Array(16);
  out[0] = t / Math.max(1e-4, aspect);
  out[5] = t;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

function mat4LookAt(eye, target, up) {
  const f = normalize3([target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]]);
  const r = normalize3(cross3(f, up));
  const u = cross3(r, f);
  const out = new Float32Array(16);
  out[0] = r[0]; out[4] = r[1]; out[8] = r[2]; out[12] = -dot3(r, eye);
  out[1] = u[0]; out[5] = u[1]; out[9] = u[2]; out[13] = -dot3(u, eye);
  out[2] = -f[0]; out[6] = -f[1]; out[10] = -f[2]; out[14] = dot3(f, eye);
  out[3] = 0; out[7] = 0; out[11] = 0; out[15] = 1;
  return { view: out, right: r, up: u, forward: f };
}

// ---------- Camera State & Controls ----------

export function createCameraState(bounds, { zScale = 8, fovDeg = 36 } = {}) {
  const b = bounds || { centerX: 0, centerY: 0, centerZ: 2, spanXY: 120, spanZ: 5 };
  const fullSpanZ = Number.isFinite(b.slabMaxZ) && Number.isFinite(b.slabMinZ)
    ? Math.max(b.spanZ || 2, (b.slabMaxZ - b.slabMinZ) * 0.85)
    : (b.spanZ || 2);
  const scaledSpanZ = fullSpanZ * zScale;
  const radius = Math.max(12, Math.hypot(b.spanXY * 0.58, scaledSpanZ * 0.52));
  const fovRad = (fovDeg * Math.PI) / 180;
  const distance = (radius / Math.sin(fovRad * 0.5)) * 1.04;
  return {
    azimuth: -Math.PI * 0.34, // Front-right isometric viewing angle
    elevation: Math.PI * 0.19, // ~34 deg elevation
    distance,
    target: [b.centerX, b.centerY, b.centerZ * zScale],
    fovDeg,
    minDistance: Math.max(2, radius * 0.15),
    maxDistance: Math.max(2000, radius * 16),
  };
}

export function applyCameraPreset(camera, preset, bounds, zScale = 8) {
  const fresh = createCameraState(bounds, { zScale, fovDeg: camera.fovDeg ?? 36 });
  if (preset === 'reset' || preset === 'iso') {
    Object.assign(camera, fresh);
  } else if (preset === 'top') {
    camera.target = [...fresh.target];
    camera.distance = fresh.distance * 0.96;
    camera.azimuth = -Math.PI * 0.5;
    camera.elevation = MAX_ELEVATION;
  } else if (preset === 'side') {
    camera.target = [...fresh.target];
    camera.distance = fresh.distance * 0.92;
    camera.azimuth = -Math.PI * 0.5;
    camera.elevation = 0.08; // Slight tilt so stack depth & coil both read cleanly
  }
  return camera;
}

export function computeCameraMatrices(camera, width, height) {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const aspect = w / h;
  const ce = Math.cos(camera.elevation);
  const se = Math.sin(camera.elevation);
  const ca = Math.cos(camera.azimuth);
  const sa = Math.sin(camera.azimuth);
  const eye = [
    camera.target[0] + camera.distance * ce * ca,
    camera.target[1] + camera.distance * ce * sa,
    camera.target[2] + camera.distance * se,
  ];
  const { view, right, up, forward } = mat4LookAt(eye, camera.target, [0, 0, 1]);
  const fovRad = ((camera.fovDeg ?? 36) * Math.PI) / 180;
  const near = Math.max(0.05, camera.distance * 0.004);
  const far = Math.max(near + 100, camera.distance * 25);
  const proj = mat4Perspective(fovRad, aspect, near, far);
  const mvp = mat4Multiply(proj, view);
  return { eye, view, proj, mvp, right, up, forward, near, far, fovRad };
}

export function projectPoint3D(point, mvp, width, height) {
  const [x, y, z] = point;
  const cx = mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12];
  const cy = mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13];
  const cz = mvp[2] * x + mvp[6] * y + mvp[10] * z + mvp[14];
  const cw = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
  if (cw <= 1e-6) return { x: 0, y: 0, ndcZ: 2, w: cw, visible: false };
  const ndcX = cx / cw;
  const ndcY = cy / cw;
  const ndcZ = cz / cw;
  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (0.5 - ndcY * 0.5) * height,
    ndcX,
    ndcY,
    ndcZ,
    w: cw,
    visible: ndcZ >= -1.05 && ndcZ <= 1.05,
  };
}

export function orbitCamera(camera, dx, dy, sensitivity = 0.0075) {
  camera.azimuth -= dx * sensitivity;
  camera.elevation = clamp(camera.elevation + dy * sensitivity, -MAX_ELEVATION, MAX_ELEVATION);
  return camera;
}

export function panCamera(camera, dx, dy, width, height) {
  const { right, up, fovRad } = computeCameraMatrices(camera, width, height);
  const worldPerPixel = (2 * camera.distance * Math.tan(fovRad * 0.5)) / Math.max(1, height);
  const tx = -dx * worldPerPixel;
  const ty = dy * worldPerPixel;
  camera.target[0] += right[0] * tx + up[0] * ty;
  camera.target[1] += right[1] * tx + up[1] * ty;
  camera.target[2] += right[2] * tx + up[2] * ty;
  return camera;
}

export function zoomCamera(camera, factor) {
  if (!Number.isFinite(factor) || factor <= 0) return camera;
  camera.distance = clamp(camera.distance * factor, camera.minDistance ?? 1, camera.maxDistance ?? 1e5);
  return camera;
}

// ---------- Geometry Packing (Shared by WebGL & Canvas 2D) ----------

function pushPrismToBuffers(footprint, z0, z1, rgba, edgeRgba, triPos, triNrm, triCol, linePos, lineCol) {
  const n = footprint.length;
  if (n < 3) return;
  const [r, g, b, a] = rgba;
  const [er, eg, eb, ea] = edgeRgba;

  const pushTri = (p0, p1, p2, nx, ny, nz) => {
    triPos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
    triNrm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    triCol.push(r, g, b, a, r, g, b, a, r, g, b, a);
  };

  const pushEdge = (p0, p1) => {
    linePos.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2]);
    lineCol.push(er, eg, eb, ea, er, eg, eb, ea);
  };

  // Top face (+Z) and Bottom face (-Z) via triangle fan (all footprints are convex quads)
  const t0 = [footprint[0][0], footprint[0][1], z1];
  const b0 = [footprint[0][0], footprint[0][1], z0];
  for (let i = 1; i < n - 1; i++) {
    const ti = [footprint[i][0], footprint[i][1], z1];
    const tj = [footprint[i + 1][0], footprint[i + 1][1], z1];
    pushTri(t0, ti, tj, 0, 0, 1);

    const bi = [footprint[i][0], footprint[i][1], z0];
    const bj = [footprint[i + 1][0], footprint[i + 1][1], z0];
    pushTri(b0, bj, bi, 0, 0, -1);
  }

  // Side walls + crisp 3D outline edges
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const pA = footprint[i];
    const pB = footprint[j];
    const ex = pB[0] - pA[0];
    const ey = pB[1] - pA[1];
    const len = Math.hypot(ex, ey);
    if (len < 1e-10) continue;
    const nx = ey / len;
    const ny = -ex / len;

    const vb0 = [pA[0], pA[1], z0];
    const vb1 = [pB[0], pB[1], z0];
    const vt1 = [pB[0], pB[1], z1];
    const vt0 = [pA[0], pA[1], z1];

    pushTri(vb0, vb1, vt1, nx, ny, 0);
    pushTri(vb0, vt1, vt0, nx, ny, 0);

    pushEdge(vb0, vb1);
    pushEdge(vt0, vt1);
    pushEdge(vb0, vt0);
  }
}

function buildGridLines(bounds, palette) {
  const pos = [];
  const col = [];
  const span = Math.max(20, bounds.spanXY * 1.45);
  const rawStep = span / 12;
  const pow = 10 ** Math.floor(Math.log10(Math.max(1e-3, rawStep)));
  const step = ([1, 2, 5, 10].find((m) => m * pow >= rawStep) || 10) * pow;

  const half = Math.ceil((span * 0.55) / step) * step;
  const cx = Math.round(bounds.centerX / step) * step;
  const cy = Math.round(bounds.centerY / step) * step;
  const xMin = cx - half, xMax = cx + half;
  const yMin = cy - half, yMax = cy + half;
  const z = -0.02;

  for (let x = xMin; x <= xMax + step * 0.01; x += step) {
    const major = Math.abs(Math.round(x / step)) % 5 === 0;
    const c = major ? palette.gridMajor : palette.gridMinor;
    pos.push(x, yMin, z, x, yMax, z);
    col.push(c[0], c[1], c[2], c[3], c[0], c[1], c[2], c[3]);
  }
  for (let y = yMin; y <= yMax + step * 0.01; y += step) {
    const major = Math.abs(Math.round(y / step)) % 5 === 0;
    const c = major ? palette.gridMajor : palette.gridMinor;
    pos.push(xMin, y, z, xMax, y, z);
    col.push(c[0], c[1], c[2], c[3], c[0], c[1], c[2], c[3]);
  }
  return { pos: new Float32Array(pos), col: new Float32Array(col), count: pos.length / 3 };
}

function buildPortPinGeometry(mesh, zScale, palette) {
  const triPos = [], triNrm = [], triCol = [];
  const linePos = [], lineCol = [];
  if (!mesh.ports.length) {
    return {
      triPos: new Float32Array(0), triNrm: new Float32Array(0), triCol: new Float32Array(0), triCount: 0,
      linePos: new Float32Array(0), lineCol: new Float32Array(0), lineCount: 0,
    };
  }
  const span = Math.max(15, mesh.bounds.spanXY);
  const pinRadius = clamp(span * 0.013, 0.7, 4.0);
  const pinHeight = clamp(span * 0.075, 4.0, 26.0);

  for (const port of mesh.ports) {
    const rgb = hexToRgb01(port.portIndex === 1 ? palette.port1 : palette.port2);
    const zBase = port.z * zScale;
    const zTop = zBase + pinHeight;

    // Vertical pin stem
    linePos.push(port.x, port.y, zBase, port.x, port.y, zTop);
    lineCol.push(rgb[0], rgb[1], rgb[2], 1, rgb[0], rgb[1], rgb[2], 1);

    // Small octagonal / diamond marker cap at pin top
    const diamond = [
      [port.x + pinRadius, port.y],
      [port.x, port.y + pinRadius],
      [port.x - pinRadius, port.y],
      [port.x, port.y - pinRadius],
    ];
    pushPrismToBuffers(
      diamond,
      zTop - pinRadius * 0.65,
      zTop + pinRadius * 0.65,
      [rgb[0], rgb[1], rgb[2], 1.0],
      palette.edge,
      triPos, triNrm, triCol, linePos, lineCol,
    );
  }

  return {
    triPos: new Float32Array(triPos),
    triNrm: new Float32Array(triNrm),
    triCol: new Float32Array(triCol),
    triCount: triPos.length / 3,
    linePos: new Float32Array(linePos),
    lineCol: new Float32Array(lineCol),
    lineCount: linePos.length / 3,
  };
}

function packSceneGeometry(mesh, zScale, theme, wireframe) {
  const palette = getThemePalette(theme);
  const solidTriPos = [], solidTriNrm = [], solidTriCol = [];
  const solidLinePos = [], solidLineCol = [];

  for (const prism of mesh.solids) {
    const rgb = hexToRgb01(prism.color);
    const edgeColor = wireframe
      ? [rgb[0], rgb[1], rgb[2], 0.95]
      : (prism.kind === 'via' ? palette.viaEdge : palette.edge);
    pushPrismToBuffers(
      prism.footprint,
      prism.z0 * zScale,
      prism.z1 * zScale,
      [rgb[0], rgb[1], rgb[2], 1.0],
      edgeColor,
      solidTriPos, solidTriNrm, solidTriCol, solidLinePos, solidLineCol,
    );
  }

  const slabTriPos = [], slabTriNrm = [], slabTriCol = [];
  const slabLinePos = [], slabLineCol = [];
  for (const slab of mesh.slabs) {
    const fill = slab.kind === 'substrate'
      ? (slab.isEddy ? palette.substrateEddy : palette.substrate)
      : (slab.kind === 'passivation' ? palette.passivation : palette.oxide);
    const edge = slab.kind === 'substrate'
      ? palette.substrateEdge
      : (slab.kind === 'passivation' ? palette.passivationEdge : palette.oxideEdge);
    pushPrismToBuffers(
      slab.footprint,
      slab.z0 * zScale,
      slab.z1 * zScale,
      fill,
      edge,
      slabTriPos, slabTriNrm, slabTriCol, slabLinePos, slabLineCol,
    );
  }

  const grid = buildGridLines(mesh.bounds, palette);
  const portPins = buildPortPinGeometry(mesh, zScale, palette);

  return {
    palette,
    solids: {
      triPos: new Float32Array(solidTriPos),
      triNrm: new Float32Array(solidTriNrm),
      triCol: new Float32Array(solidTriCol),
      triCount: solidTriPos.length / 3,
      linePos: new Float32Array(solidLinePos),
      lineCol: new Float32Array(solidLineCol),
      lineCount: solidLinePos.length / 3,
    },
    slabs: {
      triPos: new Float32Array(slabTriPos),
      triNrm: new Float32Array(slabTriNrm),
      triCol: new Float32Array(slabTriCol),
      triCount: slabTriPos.length / 3,
      linePos: new Float32Array(slabLinePos),
      lineCol: new Float32Array(slabLineCol),
      lineCount: slabLinePos.length / 3,
    },
    grid,
    portPins,
  };
}

// ---------- WebGL1/2 Hardware Depth-Buffered Backend ----------

const SOLID_VS = `
attribute vec3 a_pos;
attribute vec3 a_normal;
attribute vec4 a_color;
uniform mat4 u_mvp;
varying vec3 v_normal;
varying vec3 v_pos;
varying vec4 v_color;
void main() {
  gl_Position = u_mvp * vec4(a_pos, 1.0);
  v_normal = a_normal;
  v_pos = a_pos;
  v_color = a_color;
}
`;

const SOLID_FS = `
precision mediump float;
varying vec3 v_normal;
varying vec3 v_pos;
varying vec4 v_color;
uniform vec3 u_lightDir1;
uniform vec3 u_lightDir2;
uniform vec3 u_eyePos;
uniform float u_ambient;
uniform float u_specular;
void main() {
  vec3 N = normalize(v_normal);
  vec3 V = normalize(u_eyePos - v_pos);
  float diff1 = max(dot(N, u_lightDir1), 0.0);
  float diff2 = max(dot(N, u_lightDir2), 0.0);
  float hemi = (N.z * 0.5 + 0.5) * 0.14;
  float shade = u_ambient + diff1 * 0.58 + diff2 * 0.22 + hemi;
  vec3 H = normalize(u_lightDir1 + V);
  float spec = pow(max(dot(N, H), 0.0), 26.0) * u_specular;
  vec3 rgb = min(v_color.rgb * shade + vec3(spec), vec3(1.0));
  gl_FragColor = vec4(rgb, v_color.a);
}
`;

const LINE_VS = `
attribute vec3 a_pos;
attribute vec4 a_color;
uniform mat4 u_mvp;
varying vec4 v_color;
void main() {
  gl_Position = u_mvp * vec4(a_pos, 1.0);
  v_color = a_color;
}
`;

const LINE_FS = `
precision mediump float;
varying vec4 v_color;
void main() {
  gl_FragColor = v_color;
}
`;

function compileShader(gl, type, src) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`WebGL shader compile failed: ${info}`);
  }
  return shader;
}

function createProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`WebGL program link failed: ${info}`);
  }
  return program;
}

function createWebGLBackend(canvas) {
  const opts = { antialias: true, alpha: false, depth: true, preserveDrawingBuffer: true };
  let gl = null;
  let kind = null;
  try {
    gl = canvas.getContext('webgl2', opts);
    if (gl) kind = 'webgl2';
    else {
      gl = canvas.getContext('webgl', opts) || canvas.getContext('experimental-webgl', opts);
      if (gl) kind = 'webgl';
    }
  } catch {
    return null;
  }
  if (!gl) return null;

  let solidProg, lineProg;
  try {
    solidProg = createProgram(gl, SOLID_VS, SOLID_FS);
    lineProg = createProgram(gl, LINE_VS, LINE_FS);
  } catch {
    return null;
  }

  const solidLoc = {
    pos: gl.getAttribLocation(solidProg, 'a_pos'),
    nrm: gl.getAttribLocation(solidProg, 'a_normal'),
    col: gl.getAttribLocation(solidProg, 'a_color'),
    mvp: gl.getUniformLocation(solidProg, 'u_mvp'),
    light1: gl.getUniformLocation(solidProg, 'u_lightDir1'),
    light2: gl.getUniformLocation(solidProg, 'u_lightDir2'),
    eye: gl.getUniformLocation(solidProg, 'u_eyePos'),
    ambient: gl.getUniformLocation(solidProg, 'u_ambient'),
    specular: gl.getUniformLocation(solidProg, 'u_specular'),
  };
  const lineLoc = {
    pos: gl.getAttribLocation(lineProg, 'a_pos'),
    col: gl.getAttribLocation(lineProg, 'a_color'),
    mvp: gl.getUniformLocation(lineProg, 'u_mvp'),
  };

  const mkBuf = () => gl.createBuffer();
  const bufs = {
    solidTriPos: mkBuf(), solidTriNrm: mkBuf(), solidTriCol: mkBuf(),
    solidLinePos: mkBuf(), solidLineCol: mkBuf(),
    slabTriPos: mkBuf(), slabTriNrm: mkBuf(), slabTriCol: mkBuf(),
    slabLinePos: mkBuf(), slabLineCol: mkBuf(),
    gridPos: mkBuf(), gridCol: mkBuf(),
    pinTriPos: mkBuf(), pinTriNrm: mkBuf(), pinTriCol: mkBuf(),
    pinLinePos: mkBuf(), pinLineCol: mkBuf(),
  };

  let counts = {
    solidTri: 0, solidLine: 0, slabTri: 0, slabLine: 0,
    grid: 0, pinTri: 0, pinLine: 0,
  };

  const upload = (buf, data) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  };

  const bindAttr = (loc, buf, size) => {
    if (loc < 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
  };

  const l1 = normalize3([0.48, -0.38, 0.79]);
  const l2 = normalize3([-0.62, 0.54, 0.57]);

  return {
    kind,
    upload(packed) {
      upload(bufs.solidTriPos, packed.solids.triPos);
      upload(bufs.solidTriNrm, packed.solids.triNrm);
      upload(bufs.solidTriCol, packed.solids.triCol);
      upload(bufs.solidLinePos, packed.solids.linePos);
      upload(bufs.solidLineCol, packed.solids.lineCol);
      counts.solidTri = packed.solids.triCount;
      counts.solidLine = packed.solids.lineCount;

      upload(bufs.slabTriPos, packed.slabs.triPos);
      upload(bufs.slabTriNrm, packed.slabs.triNrm);
      upload(bufs.slabTriCol, packed.slabs.triCol);
      upload(bufs.slabLinePos, packed.slabs.linePos);
      upload(bufs.slabLineCol, packed.slabs.lineCol);
      counts.slabTri = packed.slabs.triCount;
      counts.slabLine = packed.slabs.lineCount;

      upload(bufs.gridPos, packed.grid.pos);
      upload(bufs.gridCol, packed.grid.col);
      counts.grid = packed.grid.count;

      upload(bufs.pinTriPos, packed.portPins.triPos);
      upload(bufs.pinTriNrm, packed.portPins.triNrm);
      upload(bufs.pinTriCol, packed.portPins.triCol);
      upload(bufs.pinLinePos, packed.portPins.linePos);
      upload(bufs.pinLineCol, packed.portPins.lineCol);
      counts.pinTri = packed.portPins.triCount;
      counts.pinLine = packed.portPins.lineCount;
    },

    draw(mats, packed, options) {
      const { palette } = packed;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(palette.bg[0], palette.bg[1], palette.bg[2], 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);

      // 1. Reference ground grid (z = 0)
      if (options.showGrid && counts.grid > 0) {
        gl.useProgram(lineProg);
        gl.uniformMatrix4fv(lineLoc.mvp, false, mats.mvp);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        bindAttr(lineLoc.pos, bufs.gridPos, 3);
        bindAttr(lineLoc.col, bufs.gridCol, 4);
        gl.drawArrays(gl.LINES, 0, counts.grid);
      }

      // 2. Opaque metallic solids (hardware Z-buffered)
      if (!options.wireframe && counts.solidTri > 0) {
        gl.disable(gl.BLEND);
        gl.enable(gl.POLYGON_OFFSET_FILL);
        gl.polygonOffset(1.0, 1.0);
        gl.useProgram(solidProg);
        gl.uniformMatrix4fv(solidLoc.mvp, false, mats.mvp);
        gl.uniform3fv(solidLoc.light1, l1);
        gl.uniform3fv(solidLoc.light2, l2);
        gl.uniform3fv(solidLoc.eye, mats.eye);
        gl.uniform1f(solidLoc.ambient, palette.ambient);
        gl.uniform1f(solidLoc.specular, palette.specular);
        bindAttr(solidLoc.pos, bufs.solidTriPos, 3);
        bindAttr(solidLoc.nrm, bufs.solidTriNrm, 3);
        bindAttr(solidLoc.col, bufs.solidTriCol, 4);
        gl.drawArrays(gl.TRIANGLES, 0, counts.solidTri);
        gl.disable(gl.POLYGON_OFFSET_FILL);
      }

      // 3. Crisp 3D edge outlines (or full wireframe)
      if (counts.solidLine > 0) {
        gl.useProgram(lineProg);
        gl.uniformMatrix4fv(lineLoc.mvp, false, mats.mvp);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        bindAttr(lineLoc.pos, bufs.solidLinePos, 3);
        bindAttr(lineLoc.col, bufs.solidLineCol, 4);
        gl.drawArrays(gl.LINES, 0, counts.solidLine);
      }

      // 4. 3D port marker pins
      if (options.showPorts && (counts.pinTri > 0 || counts.pinLine > 0)) {
        if (counts.pinTri > 0) {
          gl.disable(gl.BLEND);
          gl.useProgram(solidProg);
          gl.uniformMatrix4fv(solidLoc.mvp, false, mats.mvp);
          gl.uniform3fv(solidLoc.light1, l1);
          gl.uniform3fv(solidLoc.light2, l2);
          gl.uniform3fv(solidLoc.eye, mats.eye);
          gl.uniform1f(solidLoc.ambient, 0.55);
          gl.uniform1f(solidLoc.specular, 0.35);
          bindAttr(solidLoc.pos, bufs.pinTriPos, 3);
          bindAttr(solidLoc.nrm, bufs.pinTriNrm, 3);
          bindAttr(solidLoc.col, bufs.pinTriCol, 4);
          gl.drawArrays(gl.TRIANGLES, 0, counts.pinTri);
        }
        if (counts.pinLine > 0) {
          gl.useProgram(lineProg);
          gl.uniformMatrix4fv(lineLoc.mvp, false, mats.mvp);
          bindAttr(lineLoc.pos, bufs.pinLinePos, 3);
          bindAttr(lineLoc.col, bufs.pinLineCol, 4);
          gl.drawArrays(gl.LINES, 0, counts.pinLine);
        }
      }

      // 5. Translucent dielectric & substrate slabs (depth-tested, depthMask off)
      if (options.showDielectrics && counts.slabTri > 0) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        gl.enable(gl.CULL_FACE);

        gl.useProgram(solidProg);
        gl.uniformMatrix4fv(solidLoc.mvp, false, mats.mvp);
        gl.uniform3fv(solidLoc.light1, l1);
        gl.uniform3fv(solidLoc.light2, l2);
        gl.uniform3fv(solidLoc.eye, mats.eye);
        gl.uniform1f(solidLoc.ambient, 0.60);
        gl.uniform1f(solidLoc.specular, 0.04);
        bindAttr(solidLoc.pos, bufs.slabTriPos, 3);
        bindAttr(solidLoc.nrm, bufs.slabTriNrm, 3);
        bindAttr(solidLoc.col, bufs.slabTriCol, 4);

        // Back faces first, then front faces for clean volumetric translucency
        gl.cullFace(gl.FRONT);
        gl.drawArrays(gl.TRIANGLES, 0, counts.slabTri);
        gl.cullFace(gl.BACK);
        gl.drawArrays(gl.TRIANGLES, 0, counts.slabTri);
        gl.disable(gl.CULL_FACE);

        if (counts.slabLine > 0) {
          gl.useProgram(lineProg);
          gl.uniformMatrix4fv(lineLoc.mvp, false, mats.mvp);
          bindAttr(lineLoc.pos, bufs.slabLinePos, 3);
          bindAttr(lineLoc.col, bufs.slabLineCol, 4);
          gl.drawArrays(gl.LINES, 0, counts.slabLine);
        }
        gl.depthMask(true);
      }
    },

    destroy() {
      for (const buf of Object.values(bufs)) gl.deleteBuffer(buf);
      gl.deleteProgram(solidProg);
      gl.deleteProgram(lineProg);
    },
  };
}

// ---------- Canvas 2D Painter's-Algorithm Fallback Backend ----------

function createCanvas2DBackend(canvas) {
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return null;
  const l1 = normalize3([0.48, -0.38, 0.79]);
  const l2 = normalize3([-0.62, 0.54, 0.57]);

  return {
    kind: '2d',
    upload() {},
    draw(mats, packed, options) {
      const w = canvas.width;
      const h = canvas.height;
      const { palette } = packed;
      ctx.save();
      ctx.fillStyle = palette.bgCss;
      ctx.fillRect(0, 0, w, h);

      const proj = (x, y, z) => projectPoint3D([x, y, z], mats.mvp, w, h);
      const drawSegments = (pos, col, count, lineWidth = 1) => {
        ctx.lineWidth = lineWidth;
        for (let i = 0; i < count; i += 2) {
          const i3 = i * 3;
          const a = proj(pos[i3], pos[i3 + 1], pos[i3 + 2]);
          const b = proj(pos[i3 + 3], pos[i3 + 4], pos[i3 + 5]);
          if (!a.visible && !b.visible) continue;
          const i4 = i * 4;
          ctx.strokeStyle = rgb01ToCss([col[i4], col[i4 + 1], col[i4 + 2]], col[i4 + 3]);
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      };

      // 1. Reference grid
      if (options.showGrid && packed.grid.count > 0) {
        drawSegments(packed.grid.pos, packed.grid.col, packed.grid.count, 1);
      }

      // 2. Collect triangles for painter's sort (far to near by view-space depth)
      const faces = [];
      const collectTris = (triPos, triNrm, triCol, triCount, isSlab, strokeCss) => {
        for (let i = 0; i < triCount; i += 3) {
          const i3 = i * 3;
          const p0 = [triPos[i3], triPos[i3 + 1], triPos[i3 + 2]];
          const p1 = [triPos[i3 + 3], triPos[i3 + 4], triPos[i3 + 5]];
          const p2 = [triPos[i3 + 6], triPos[i3 + 7], triPos[i3 + 8]];
          const n = [triNrm[i3], triNrm[i3 + 1], triNrm[i3 + 2]];

          // Backface cull opaque faces for speed and clean look
          const cx = (p0[0] + p1[0] + p2[0]) / 3;
          const cy = (p0[1] + p1[1] + p2[1]) / 3;
          const cz = (p0[2] + p1[2] + p2[2]) / 3;
          const vx = mats.eye[0] - cx, vy = mats.eye[1] - cy, vz = mats.eye[2] - cz;
          if (!isSlab && (n[0] * vx + n[1] * vy + n[2] * vz) <= 0) continue;

          const s0 = proj(p0[0], p0[1], p0[2]);
          const s1 = proj(p1[0], p1[1], p1[2]);
          const s2 = proj(p2[0], p2[1], p2[2]);
          if (!s0.visible && !s1.visible && !s2.visible) continue;

          const depth = (s0.w + s1.w + s2.w) / 3;
          const diff1 = Math.max(0, n[0] * l1[0] + n[1] * l1[1] + n[2] * l1[2]);
          const diff2 = Math.max(0, n[0] * l2[0] + n[1] * l2[1] + n[2] * l2[2]);
          const hemi = (n[2] * 0.5 + 0.5) * 0.14;
          const shade = (isSlab ? 0.65 : palette.ambient) + diff1 * 0.56 + diff2 * 0.22 + hemi;

          const i4 = i * 4;
          const fill = rgb01ToCss([
            Math.min(1, triCol[i4] * shade),
            Math.min(1, triCol[i4 + 1] * shade),
            Math.min(1, triCol[i4 + 2] * shade),
          ], triCol[i4 + 3]);

          faces.push({ s0, s1, s2, depth, fill, strokeCss, isSlab });
        }
      };

      if (options.showDielectrics) {
        collectTris(packed.slabs.triPos, packed.slabs.triNrm, packed.slabs.triCol, packed.slabs.triCount, true, null);
      }
      if (!options.wireframe) {
        collectTris(packed.solids.triPos, packed.solids.triNrm, packed.solids.triCol, packed.solids.triCount, false, null);
      }
      if (options.showPorts) {
        collectTris(packed.portPins.triPos, packed.portPins.triNrm, packed.portPins.triCol, packed.portPins.triCount, false, null);
      }

      // Draw far-to-near (larger view distance w first)
      faces.sort((a, b) => b.depth - a.depth);
      for (const f of faces) {
        ctx.fillStyle = f.fill;
        ctx.beginPath();
        ctx.moveTo(f.s0.x, f.s0.y);
        ctx.lineTo(f.s1.x, f.s1.y);
        ctx.lineTo(f.s2.x, f.s2.y);
        ctx.closePath();
        ctx.fill();
      }

      // Crisp 3D outlines
      if (packed.solids.lineCount > 0) {
        drawSegments(packed.solids.linePos, packed.solids.lineCol, packed.solids.lineCount, options.wireframe ? 1.25 : 0.85);
      }
      if (options.showDielectrics && packed.slabs.lineCount > 0) {
        drawSegments(packed.slabs.linePos, packed.slabs.lineCol, packed.slabs.lineCount, 0.9);
      }
      if (options.showPorts && packed.portPins.lineCount > 0) {
        drawSegments(packed.portPins.linePos, packed.portPins.lineCol, packed.portPins.lineCount, 1.5);
      }

      ctx.restore();
    },
    destroy() {},
  };
}

// ---------- 2D Overlay (Port Labels + Orientation Axis Triad) ----------

function drawOverlay(ctx, width, height, dpr, mats, mesh, zScale, options) {
  if (!ctx) return;
  const palette = getThemePalette(options.theme);
  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  // Port terminal label chips
  if (options.showPorts && mesh?.ports?.length) {
    const span = Math.max(15, mesh.bounds.spanXY);
    const pinHeight = clamp(span * 0.075, 4.0, 26.0);
    ctx.font = '700 10.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    ctx.textBaseline = 'middle';
    for (const port of mesh.ports) {
      const screen = projectPoint3D([port.x, port.y, port.z * zScale + pinHeight * 1.15], mats.mvp, width, height);
      if (!screen.visible) continue;
      if (screen.x < -40 || screen.x > width + 40 || screen.y < -20 || screen.y > height + 20) continue;
      const color = port.portIndex === 1 ? palette.port1 : palette.port2;
      const textW = ctx.measureText(port.label).width;
      const padX = 5;
      const boxW = textW + padX * 2;
      const boxH = 16;
      const bx = screen.x + 6;
      const by = screen.y - boxH * 0.5;

      ctx.fillStyle = palette.badgeBg;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(bx, by, boxW, boxH, 4);
      else ctx.rect(bx, by, boxW, boxH);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = color;
      ctx.fillText(port.label, bx + padX, screen.y + 0.5);
    }
  }

  // Orientation XYZ axis triad (bottom-left corner)
  const originX = 44;
  const originY = Math.max(48, height - 42);
  const axisLen = 24;
  const axes = [
    { label: 'X', vec: [1, 0, 0], color: palette.axisX },
    { label: 'Y', vec: [0, 1, 0], color: palette.axisY },
    { label: zScale > 1.05 ? `Z ×${Number(zScale.toFixed(1))}` : 'Z', vec: [0, 0, 1], color: palette.axisZ },
  ].map((a) => ({
    ...a,
    sx: dot3(a.vec, mats.right),
    sy: -dot3(a.vec, mats.up),
    depth: dot3(a.vec, mats.forward),
  }));

  // Draw further-away axes first
  axes.sort((a, b) => b.depth - a.depth);

  // Subtle compass ring backdrop
  ctx.fillStyle = palette.badgeBg;
  ctx.strokeStyle = palette.badgeBorder;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(originX, originY, axisLen + 11, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const a of axes) {
    const ex = originX + a.sx * axisLen;
    const ey = originY + a.sy * axisLen;
    ctx.strokeStyle = a.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(originX, originY);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    ctx.fillStyle = a.color;
    ctx.beginPath();
    ctx.arc(ex, ey, 2.4, 0, Math.PI * 2);
    ctx.fill();

    const lx = originX + a.sx * (axisLen + 10);
    const ly = originY + a.sy * (axisLen + 10);
    ctx.fillText(a.label, lx, ly);
  }

  // Empty geometry hint
  if (mesh?.bounds?.empty) {
    ctx.font = '600 12px Inter, system-ui, sans-serif';
    ctx.fillStyle = palette.muted;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Generate a layout to inspect 3D layer stackup', width * 0.5, height * 0.5);
  }

  ctx.restore();
}

// ---------- Interactive 3D Viewer Controller ----------

/**
 * Mount an interactive 3D inductor stackup visualizer into `container`.
 *
 * Interactions:
 * - Left pointer drag (or 1-finger touch): 3D orbit rotation (azimuth + elevation)
 * - Right drag / Shift+drag / Middle drag (or 2-finger drag): 3D pan
 * - Mouse wheel / 2-finger pinch: smooth zoom
 */
export function create3DViewer(container, initialOptions = {}) {
  if (!container) throw new Error('create3DViewer requires a DOM container element');
  const doc = container.ownerDocument;
  const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null);

  const options = {
    colors: initialOptions.colors || DEFAULT_LAYER_COLORS,
    zScale: clamp(Number(initialOptions.zScale ?? 8), 1, 25),
    autoRotate: Boolean(initialOptions.autoRotate ?? false),
    showDielectrics: initialOptions.showDielectrics !== false,
    showPorts: initialOptions.showPorts !== false,
    showGrid: initialOptions.showGrid !== false,
    wireframe: Boolean(initialOptions.wireframe ?? false),
    theme: initialOptions.theme === 'light' ? 'light' : 'dark',
    force2D: Boolean(initialOptions.force2D ?? false),
    onStateChange: typeof initialOptions.onStateChange === 'function' ? initialOptions.onStateChange : null,
  };

  // Mount main 3D canvas + transparent crisp 2D HUD overlay canvas
  const isCanvasContainer = container.tagName?.toUpperCase?.() === 'CANVAS';
  let mainCanvas = isCanvasContainer ? container : doc.createElement('canvas');
  let overlayCanvas = isCanvasContainer ? null : doc.createElement('canvas');

  if (!isCanvasContainer) {
    container.replaceChildren();
    if (container.style) {
      if (!container.style.position) container.style.position = 'relative';
      container.style.touchAction = 'none';
    }
    mainCanvas.className = 'viewer-3d-canvas';
    Object.assign(mainCanvas.style, {
      display: 'block', width: '100%', height: '100%', cursor: 'grab', touchAction: 'none',
    });
    overlayCanvas.className = 'viewer-3d-overlay';
    Object.assign(overlayCanvas.style, {
      position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none',
    });
    container.append(mainCanvas, overlayCanvas);
  }

  let backend = options.force2D ? null : createWebGLBackend(mainCanvas);
  if (!backend) backend = createCanvas2DBackend(mainCanvas);
  const overlayCtx = overlayCanvas ? overlayCanvas.getContext?.('2d') : (backend?.kind === '2d' ? mainCanvas.getContext?.('2d') : null);

  let currentLayout = null;
  let currentTechnology = null;
  let hiddenLayers = new Set();
  let mesh = buildInductorMesh(null, null, options);
  let packed = packSceneGeometry(mesh, options.zScale, options.theme, options.wireframe);
  let camera = createCameraState(mesh.bounds, { zScale: options.zScale });

  let cssWidth = 600;
  let cssHeight = 360;
  let dpr = 1;
  let destroyed = false;
  let dirtyGeometry = true;
  let rafId = null;
  let lastFrameTime = 0;

  // Pointer & multitouch state
  const activePointers = new Map();
  let dragMode = null; // 'orbit' | 'pan' | 'pinch'
  let lastX = 0;
  let lastY = 0;
  let lastPinchDist = 0;

  function notifyChange() {
    if (options.onStateChange) options.onStateChange(api.getState());
  }

  function rebuildGeometry() {
    mesh = buildInductorMesh(currentLayout, currentTechnology, {
      colors: options.colors,
      hiddenLayers,
      showDielectrics: options.showDielectrics,
      showPorts: options.showPorts,
    });
    packed = packSceneGeometry(mesh, options.zScale, options.theme, options.wireframe);
    backend?.upload(packed);
    dirtyGeometry = false;
  }

  function syncSize() {
    const rect = (isCanvasContainer ? mainCanvas : container).getBoundingClientRect?.() || { width: 600, height: 360 };
    const w = Math.max(1, Math.round(rect.width || 600));
    const h = Math.max(1, Math.round(rect.height || 360));
    const nextDpr = Math.min(2, Number(win?.devicePixelRatio) || 1);
    if (w === cssWidth && h === cssHeight && nextDpr === dpr && mainCanvas.width === Math.round(w * nextDpr)) {
      return false;
    }
    cssWidth = w;
    cssHeight = h;
    dpr = nextDpr;
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    mainCanvas.width = pw;
    mainCanvas.height = ph;
    if (overlayCanvas) {
      overlayCanvas.width = pw;
      overlayCanvas.height = ph;
    }
    return true;
  }

  function renderFrame() {
    if (destroyed) return;
    if (dirtyGeometry) rebuildGeometry();
    const rect = (isCanvasContainer ? mainCanvas : container).getBoundingClientRect?.();
    if (rect && (rect.width < 2 || rect.height < 2)) return;
    syncSize();
    const mats = computeCameraMatrices(camera, cssWidth, cssHeight);
    backend?.draw(mats, packed, options);
    if (overlayCtx) {
      drawOverlay(overlayCtx, cssWidth, cssHeight, dpr, mats, mesh, options.zScale, options);
    }
  }

  function stopLoop() {
    if (rafId !== null && win?.cancelAnimationFrame) {
      win.cancelAnimationFrame(rafId);
    }
    rafId = null;
    lastFrameTime = 0;
  }

  function tick(ts) {
    if (destroyed || !options.autoRotate) {
      rafId = null;
      return;
    }
    const hiddenDoc = doc?.hidden === true;
    const rect = (isCanvasContainer ? mainCanvas : container).getBoundingClientRect?.();
    const visibleBox = !rect || (rect.width >= 2 && rect.height >= 2);
    if (!hiddenDoc && visibleBox && !dragMode) {
      const dt = lastFrameTime ? Math.min(0.05, Math.max(0, (ts - lastFrameTime) / 1000)) : 0.016;
      camera.azimuth += dt * 0.48;
      renderFrame();
    }
    lastFrameTime = ts;
    if (win?.requestAnimationFrame) {
      rafId = win.requestAnimationFrame(tick);
    }
  }

  function ensureLoop() {
    if (options.autoRotate && rafId === null && !destroyed && win?.requestAnimationFrame) {
      lastFrameTime = 0;
      rafId = win.requestAnimationFrame(tick);
    } else if (!options.autoRotate) {
      stopLoop();
    }
  }

  // ---------- Pointer / Wheel / Touch Handlers ----------

  const onContextMenu = (e) => {
    e.preventDefault();
  };

  const onPointerDown = (e) => {
    if (destroyed) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    mainCanvas.setPointerCapture?.(e.pointerId);

    if (activePointers.size === 2) {
      const [p1, p2] = [...activePointers.values()];
      dragMode = 'pinch';
      lastX = (p1.x + p2.x) * 0.5;
      lastY = (p1.y + p2.y) * 0.5;
      lastPinchDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      return;
    }

    const isPan = e.button === 1 || e.button === 2 || e.shiftKey || e.ctrlKey || e.metaKey;
    dragMode = isPan ? 'pan' : 'orbit';
    lastX = e.clientX;
    lastY = e.clientY;
    if (mainCanvas.style) mainCanvas.style.cursor = 'grabbing';
  };

  const onPointerMove = (e) => {
    if (destroyed || !activePointers.has(e.pointerId)) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size >= 2) {
      const [p1, p2] = [...activePointers.values()];
      const cx = (p1.x + p2.x) * 0.5;
      const cy = (p1.y + p2.y) * 0.5;
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      panCamera(camera, cx - lastX, cy - lastY, cssWidth, cssHeight);
      if (lastPinchDist > 4 && dist > 4) {
        zoomCamera(camera, lastPinchDist / dist);
      }
      lastX = cx;
      lastY = cy;
      lastPinchDist = dist;
      renderFrame();
      return;
    }

    if (!dragMode) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;

    if (dragMode === 'pan') {
      panCamera(camera, dx, dy, cssWidth, cssHeight);
    } else {
      orbitCamera(camera, dx, dy);
    }
    renderFrame();
  };

  const onPointerUp = (e) => {
    activePointers.delete(e.pointerId);
    if (activePointers.size === 1) {
      const [remaining] = [...activePointers.values()];
      dragMode = 'orbit';
      lastX = remaining.x;
      lastY = remaining.y;
    } else if (activePointers.size === 0) {
      dragMode = null;
      if (mainCanvas.style) mainCanvas.style.cursor = 'grab';
    }
  };

  const onWheel = (e) => {
    if (destroyed) return;
    e.preventDefault();
    const delta = clamp(e.deltaY, -240, 240);
    zoomCamera(camera, Math.exp(delta * 0.0013));
    renderFrame();
  };

  const onDoubleClick = () => {
    applyCameraPreset(camera, 'reset', mesh.bounds, options.zScale);
    renderFrame();
    notifyChange();
  };

  mainCanvas.addEventListener?.('contextmenu', onContextMenu);
  mainCanvas.addEventListener?.('pointerdown', onPointerDown);
  mainCanvas.addEventListener?.('pointermove', onPointerMove);
  mainCanvas.addEventListener?.('pointerup', onPointerUp);
  mainCanvas.addEventListener?.('pointercancel', onPointerUp);
  mainCanvas.addEventListener?.('wheel', onWheel, { passive: false });
  mainCanvas.addEventListener?.('dblclick', onDoubleClick);

  let resizeObserver = null;
  if (typeof ResizeObserver !== 'undefined' && !isCanvasContainer) {
    resizeObserver = new ResizeObserver(() => {
      if (!destroyed && syncSize()) renderFrame();
    });
    resizeObserver.observe(container);
  }

  const onVisibilityChange = () => {
    if (doc?.hidden) lastFrameTime = 0;
  };
  doc?.addEventListener?.('visibilitychange', onVisibilityChange);

  syncSize();
  rebuildGeometry();
  renderFrame();
  ensureLoop();

  const api = {
    setData(layout, technology, { hiddenLayers: nextHidden, resetCamera = true } = {}) {
      currentLayout = layout || null;
      currentTechnology = technology || null;
      if (nextHidden !== undefined) {
        hiddenLayers = nextHidden instanceof Set ? new Set(nextHidden) : new Set(nextHidden || []);
      }
      rebuildGeometry();
      if (resetCamera) {
        camera = createCameraState(mesh.bounds, { zScale: options.zScale, fovDeg: camera.fovDeg });
      }
      renderFrame();
      notifyChange();
      return mesh.stats;
    },

    setHiddenLayers(nextHidden) {
      hiddenLayers = nextHidden instanceof Set ? new Set(nextHidden) : new Set(nextHidden || []);
      rebuildGeometry();
      renderFrame();
      notifyChange();
    },

    setOptions(patch = {}) {
      let needRebuild = false;
      const oldZScale = options.zScale;

      if (patch.colors && Array.isArray(patch.colors) && patch.colors.length) {
        options.colors = patch.colors;
        needRebuild = true;
      }
      if (patch.zScale !== undefined && Number.isFinite(Number(patch.zScale))) {
        const next = clamp(Number(patch.zScale), 1, 25);
        if (next !== options.zScale) {
          options.zScale = next;
          // Keep vertical focus centered smoothly as zScale changes
          if (oldZScale > 0) {
            camera.target[2] = (camera.target[2] / oldZScale) * next;
          }
          needRebuild = true;
        }
      }
      if (patch.showDielectrics !== undefined) {
        const next = Boolean(patch.showDielectrics);
        if (next !== options.showDielectrics) {
          options.showDielectrics = next;
          needRebuild = true;
        }
      }
      if (patch.showPorts !== undefined) {
        const next = Boolean(patch.showPorts);
        if (next !== options.showPorts) {
          options.showPorts = next;
          needRebuild = true;
        }
      }
      if (patch.showGrid !== undefined) {
        options.showGrid = Boolean(patch.showGrid);
      }
      if (patch.wireframe !== undefined) {
        const next = Boolean(patch.wireframe);
        if (next !== options.wireframe) {
          options.wireframe = next;
          needRebuild = true;
        }
      }
      if (patch.theme !== undefined) {
        const next = patch.theme === 'light' ? 'light' : 'dark';
        if (next !== options.theme) {
          options.theme = next;
          needRebuild = true;
        }
      }
      if (patch.autoRotate !== undefined) {
        options.autoRotate = Boolean(patch.autoRotate);
        ensureLoop();
      }

      if (needRebuild) rebuildGeometry();
      renderFrame();
      notifyChange();
    },

    setPreset(preset) {
      applyCameraPreset(camera, preset, mesh.bounds, options.zScale);
      renderFrame();
      notifyChange();
    },

    zoomBy(factor) {
      zoomCamera(camera, factor);
      renderFrame();
    },

    resize() {
      syncSize();
      renderFrame();
    },

    render() {
      renderFrame();
    },

    getState() {
      return {
        backend: backend?.kind || 'none',
        azimuth: camera.azimuth,
        elevation: camera.elevation,
        distance: camera.distance,
        target: [...camera.target],
        zScale: options.zScale,
        autoRotate: options.autoRotate,
        showDielectrics: options.showDielectrics,
        showPorts: options.showPorts,
        showGrid: options.showGrid,
        wireframe: options.wireframe,
        theme: options.theme,
        stats: { ...mesh.stats },
        bounds: { ...mesh.bounds },
      };
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      stopLoop();
      resizeObserver?.disconnect();
      doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
      mainCanvas.removeEventListener?.('contextmenu', onContextMenu);
      mainCanvas.removeEventListener?.('pointerdown', onPointerDown);
      mainCanvas.removeEventListener?.('pointermove', onPointerMove);
      mainCanvas.removeEventListener?.('pointerup', onPointerUp);
      mainCanvas.removeEventListener?.('pointercancel', onPointerUp);
      mainCanvas.removeEventListener?.('wheel', onWheel);
      mainCanvas.removeEventListener?.('dblclick', onDoubleClick);
      backend?.destroy();
    },
  };

  return api;
}
