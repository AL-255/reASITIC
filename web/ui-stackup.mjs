const SVG = 'http://www.w3.org/2000/svg';

function el(doc, tag, attrs = {}, text) {
  const node = doc.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function fmtResistivity(rho) {
  if (!Number.isFinite(rho)) return '—';
  if (rho >= 1e6) return `${rho.toExponential(0)} Ω·cm`;
  if (rho >= 1) return `${Number(rho.toPrecision(3))} Ω·cm`;
  return `${Number(rho.toPrecision(3))} Ω·cm`;
}

/**
 * Render a live technology stackup cross-section SVG.
 * Shows substrate layers (thickness, rho, eps, eddy indicators),
 * metal layers (color-coded to match 2D preview, thickness, height, Rsh),
 * and via connections between metals.
 */
export function renderStackupSVG(svg, technology, {
  colors = ['#e6b85c', '#5eb3f6', '#b78ef6', '#56d697', '#f09362', '#e879a9', '#4fd1c5', '#f5e17b', '#7dd3fc', '#c084fc', '#fb7185', '#a3e635'],
  activeMetal = -1,
  exitMetal = -1,
  eddyLayers = [],
} = {}) {
  if (!svg || !svg.ownerDocument) return;
  const doc = svg.ownerDocument;
  svg.replaceChildren();

  if (!technology || !Array.isArray(technology.dielectric) || !technology.dielectric.length) {
    svg.setAttribute('viewBox', '0 0 320 140');
    svg.append(el(doc, 'text', { x: 160, y: 74, 'text-anchor': 'middle', class: 'svg-muted', 'font-size': 11 }, 'Load a .tek file to view stackup'));
    return;
  }

  const width = 320;
  const metals = technology.metals || [];
  const vias = technology.vias || [];
  const layers = technology.dielectric || [];
  const thicknesses = technology.substrate || [];
  const eddySet = new Set(eddyLayers || technology.eddy_layers || []);

  // Identify the highest metal-bearing dielectric layer so upper passivation/air
  // layers render above the oxide region and substrate layers render below it.
  const oxideIdx = metals.length
    ? Math.min(layers.length - 1, Math.max(1, ...metals.map(m => m.layer)))
    : layers.length - 1;
  const upperCount = Math.max(0, layers.length - 1 - oxideIdx);
  const subCount = Math.max(1, oxideIdx);
  const upperBandH = upperCount >= 3 ? 16 : 18;
  const subBandH = Math.min(34, Math.max(22, Math.floor(68 / subCount)));
  const denseMetals = metals.length >= 9;
  const rowStep = denseMetals ? 20 : 24;
  const topPad = 10;
  const oxideTopY = topPad + upperCount * upperBandH;
  const metalZoneH = Math.max(92, metals.length * rowStep + 22);
  const subStartY = oxideTopY + metalZoneH;
  const totalH = subStartY + subCount * subBandH + 14;

  svg.setAttribute('viewBox', `0 0 ${width} ${totalH}`);

  const leftX = 10;
  const stackW = 186;
  const labelX = leftX + stackW + 6;

  // Upper dielectric / passivation / air layers above the metal-bearing oxide
  for (let idx = layers.length - 1, row = 0; idx > oxideIdx; idx--, row++) {
    const y = topPad + row * upperBandH;
    const d = layers[idx];
    const t = thicknesses[idx];
    const isAir = d.permittivity <= 1.05;
    const kindLabel = isAir ? 'Air' : (d.permittivity >= 6 && d.permittivity <= 8 ? 'SiN' : 'Passiv');
    svg.append(el(doc, 'rect', {
      x: leftX, y: y + 1, width: stackW, height: upperBandH - 2, rx: 2,
      class: isAir ? 'stackup-air' : 'stackup-passiv',
    }));
    svg.append(el(doc, 'text', {
      x: leftX + 6, y: y + upperBandH / 2 + 3, class: 'stackup-tag', 'font-size': 8.5,
    }, `L${idx} ${kindLabel} · ${t} µm · εr=${d.permittivity}`));
    svg.append(el(doc, 'text', {
      x: labelX, y: y + upperBandH / 2 + 3, class: 'stackup-meta', 'font-size': 8.5,
    }, isAir ? 'Ambient' : 'Passivation'));
  }

  // Metal-bearing oxide / BEOL dielectric region
  const topLayer = layers[oxideIdx];
  const topThick = thicknesses[oxideIdx];
  svg.append(el(doc, 'rect', {
    x: leftX, y: oxideTopY, width: stackW, height: metalZoneH, rx: 3,
    class: 'stackup-oxide',
  }));
  svg.append(el(doc, 'text', {
    x: leftX + 6, y: oxideTopY + 11, class: 'stackup-tag', 'font-size': 8.5,
  }, `L${oxideIdx} Oxide · εr=${topLayer.permittivity} · ${topThick} µm`));

  // Substrate layers from top (oxideIdx - 1) down to bottom (0)
  for (let idx = oxideIdx - 1, row = 0; idx >= 0; idx--, row++) {
    const y = subStartY + row * subBandH;
    const d = layers[idx];
    const t = thicknesses[idx];
    const isEddy = eddySet.has(idx);
    svg.append(el(doc, 'rect', {
      x: leftX, y: y + 1, width: stackW, height: subBandH - 2, rx: 2,
      class: isEddy ? 'stackup-sub stackup-sub-eddy' : 'stackup-sub',
    }));
    svg.append(el(doc, 'text', {
      x: leftX + 6, y: y + subBandH / 2 + 3, class: 'stackup-sub-text', 'font-size': 9,
    }, `L${idx} Si · ${t} µm · εr=${d.permittivity}`));
    svg.append(el(doc, 'text', {
      x: labelX, y: y + subBandH / 2 + 3, class: isEddy ? 'stackup-eddy-label' : 'stackup-meta', 'font-size': 8.5,
    }, `${fmtResistivity(d.resistivity)}${isEddy ? ' · EDDY' : ''}`));
  }

  // Position metals evenly in vertical order sorted by layer then height
  const sorted = metals.map((m, i) => ({ ...m, index: i }))
    .sort((a, b) => (a.layer - b.layer) || (a.height - b.height));
  const yMap = new Map();
  const slotSpan = (metalZoneH - 24) / Math.max(1, sorted.length);
  sorted.forEach((m, rank) => {
    const cy = subStartY - 12 - rank * slotSpan - slotSpan * 0.35;
    const maxBarH = denseMetals ? 11 : 13;
    const barH = Math.min(maxBarH, Math.max(6, 5 + Math.log1p(m.thickness) * 5));
    yMap.set(m.index, { y: cy - barH / 2, h: barH, cy });
  });

  // Draw vias connecting metals behind metal bars
  vias.forEach((v, i) => {
    const b = yMap.get(v.bottom);
    const t = yMap.get(v.top);
    if (!b || !t) return;
    const vx = leftX + 34 + (i % 4) * 32;
    const y1 = Math.min(b.cy, t.cy);
    const y2 = Math.max(b.cy, t.cy);
    svg.append(el(doc, 'rect', {
      x: vx - 3, y: y1, width: 6, height: Math.max(2, y2 - y1),
      class: 'stackup-via',
    }));
  });

  // Draw metal bars and labels
  sorted.forEach((m) => {
    const pos = yMap.get(m.index);
    const color = colors[m.index % colors.length];
    const isPrimary = m.index === activeMetal;
    const isExit = m.index === exitMetal;
    const barX = leftX + 12;
    const barW = stackW - 24;

    if (isPrimary || isExit) {
      svg.append(el(doc, 'rect', {
        x: barX - 3, y: pos.y - 2, width: barW + 6, height: pos.h + 4, rx: 3,
        fill: 'none', stroke: color, 'stroke-width': 1.2, 'stroke-dasharray': isExit && !isPrimary ? '3 2' : undefined,
      }));
    }

    svg.append(el(doc, 'rect', {
      x: barX, y: pos.y, width: barW, height: pos.h, rx: 1.5,
      fill: color, 'fill-opacity': isPrimary ? 0.96 : 0.82,
    }));

    // Metal name inside or beside bar
    const nameFontSize = denseMetals ? 7.8 : 8.5;
    svg.append(el(doc, 'text', {
      x: barX + 5, y: pos.cy + 2.8, class: 'stackup-metal-name', 'font-size': nameFontSize,
    }, `${m.name}${isPrimary ? ' ★' : isExit ? ' ↳' : ''}`));

    // Right-side specs: t, d, Rsh
    const metaText = `t=${m.thickness}µm · ${m.sheet_milliohms}mΩ/□`;
    const metaFontSize = metaText.length >= 19 ? 7.4 : denseMetals ? 7.8 : 8.2;
    svg.append(el(doc, 'text', {
      x: labelX, y: pos.cy + 2.8, class: isPrimary || isExit ? 'stackup-meta-active' : 'stackup-meta', 'font-size': metaFontSize,
    }, metaText));
  });
}
