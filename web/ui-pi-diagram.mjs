const SVG = 'http://www.w3.org/2000/svg';

function el(doc, tag, attrs = {}, text) {
  const node = doc.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function fmt(val, scale = 1, unit = '', digits = 4) {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'Undefined';
  const scaled = val * scale;
  const abs = Math.abs(scaled);
  let text;
  if (abs === 0) text = '0';
  else if (abs >= 1000 || abs < 0.01) text = scaled.toPrecision(digits);
  else text = Number(scaled.toPrecision(digits)).toString();
  return unit ? `${text} ${unit}` : text;
}

function groundSymbol(doc, cx, cy) {
  const g = el(doc, 'g', { class: 'sch-wire' });
  g.append(el(doc, 'line', { x1: cx, y1: cy, x2: cx, y2: cy + 8 }));
  g.append(el(doc, 'line', { x1: cx - 11, y1: cy + 8, x2: cx + 11, y2: cy + 8 }));
  g.append(el(doc, 'line', { x1: cx - 7, y1: cy + 12, x2: cx + 7, y2: cy + 12 }));
  g.append(el(doc, 'line', { x1: cx - 3, y1: cy + 16, x2: cx + 3, y2: cy + 16 }));
  return g;
}

function drawShuntBranch(doc, x, topY, cLabel, cVal, rLabel, rVal, align) {
  const g = el(doc, 'g');
  // Tap wire down to capacitor
  g.append(el(doc, 'line', { x1: x, y1: topY, x2: x, y2: topY + 26, class: 'sch-wire' }));
  // Capacitor plates
  g.append(el(doc, 'line', { x1: x - 11, y1: topY + 26, x2: x + 11, y2: topY + 26, class: 'sch-comp-accent' }));
  g.append(el(doc, 'line', { x1: x - 11, y1: topY + 33, x2: x + 11, y2: topY + 33, class: 'sch-comp-accent' }));
  // Wire to substrate resistor
  g.append(el(doc, 'line', { x1: x, y1: topY + 33, x2: x, y2: topY + 52, class: 'sch-wire' }));
  // Resistor zigzag
  const ry = topY + 52;
  const d = `M${x},${ry} l-6,4 l12,6 l-12,6 l12,6 l-12,6 l6,4`;
  g.append(el(doc, 'path', { d, fill: 'none', class: 'sch-comp' }));
  // Ground
  g.append(groundSymbol(doc, x, ry + 32));

  const tx = align === 'left' ? x - 16 : x + 16;
  const anchor = align === 'left' ? 'end' : 'start';
  g.append(el(doc, 'text', { x: tx, y: topY + 28, 'text-anchor': anchor, class: 'sch-label' }, cLabel));
  g.append(el(doc, 'text', { x: tx, y: topY + 40, 'text-anchor': anchor, class: 'sch-val' }, cVal));
  g.append(el(doc, 'text', { x: tx, y: ry + 14, 'text-anchor': anchor, class: 'sch-label' }, rLabel));
  g.append(el(doc, 'text', { x: tx, y: ry + 26, 'text-anchor': anchor, class: 'sch-val' }, rVal));
  return g;
}

/**
 * Render live annotated Pi-Model equivalent circuit SVG.
 */
export function renderPiDiagramSVG(svg, networkResult) {
  if (!svg || !svg.ownerDocument) return;
  const doc = svg.ownerDocument;
  svg.replaceChildren();
  svg.setAttribute('viewBox', '0 0 460 190');

  const p = networkResult?.pi;
  const hasPi = Boolean(p && networkResult?.model !== 'CAP');

  const topY = 58;
  const p1X = 48;
  const j1X = 114;
  const j2X = 346;
  const p2X = 412;

  // Title / model badge
  const titleText = hasPi
    ? `${networkResult.model ?? 'PI2'} Equivalent Pi-Model · ${fmt(networkResult.frequency_hz, 1e-9, 'GHz', 5)}`
    : networkResult?.model === 'CAP'
      ? `CAP Model · ${fmt(networkResult.frequency_hz, 1e-9, 'GHz', 5)} (2-Port Y/S only)`
      : 'Pi-Model Equivalent Circuit (Run PI2 / PIX / PI3 / PI4)';
  svg.append(el(doc, 'text', { x: 14, y: 18, class: 'sch-title' }, titleText));

  if (hasPi && networkResult.resonance_hz !== undefined) {
    svg.append(el(doc, 'text', { x: 446, y: 18, 'text-anchor': 'end', class: 'sch-badge' },
      `f_SR ≈ ${fmt(networkResult.resonance_hz, 1e-9, 'GHz', 4)}`));
  }

  // Port 1 terminal & lead
  svg.append(el(doc, 'line', { x1: p1X, y1: topY, x2: j1X + 24, y2: topY, class: 'sch-wire' }));
  svg.append(el(doc, 'circle', { cx: p1X, cy: topY, r: 4.5, class: 'sch-port' }));
  svg.append(el(doc, 'text', { x: p1X - 4, y: topY - 12, 'text-anchor': 'middle', class: 'sch-port-text' }, 'PORT 1'));

  // Series Resistor (j1X+24 .. j1X+84)
  const rStart = j1X + 24;
  const rPath = `M${rStart},${topY} l5,-7 l10,14 l10,-14 l10,14 l10,-14 l10,14 l5,-7`;
  svg.append(el(doc, 'path', { d: rPath, fill: 'none', class: 'sch-comp' }));
  svg.append(el(doc, 'text', { x: rStart + 30, y: topY - 17, 'text-anchor': 'middle', class: 'sch-label' }, 'Rs'));
  svg.append(el(doc, 'text', { x: rStart + 30, y: topY + 23, 'text-anchor': 'middle', class: 'sch-val' },
    hasPi ? fmt(p.resistance, 1, 'Ω') : '—'));

  // Connector between R and L
  const lStart = rStart + 60 + 20;
  svg.append(el(doc, 'line', { x1: rStart + 60, y1: topY, x2: lStart, y2: topY, class: 'sch-wire' }));

  // Series Inductor (4 coils: lStart .. lStart+88)
  const coilW = 22;
  let lPath = `M${lStart},${topY}`;
  for (let i = 0; i < 4; i++) {
    lPath += ` a${coilW / 2},11 0 1,1 ${coilW},0`;
  }
  svg.append(el(doc, 'path', { d: lPath, fill: 'none', class: 'sch-comp-primary' }));
  svg.append(el(doc, 'text', { x: lStart + 44, y: topY - 17, 'text-anchor': 'middle', class: 'sch-label' }, 'Ls'));
  svg.append(el(doc, 'text', { x: lStart + 44, y: topY + 23, 'text-anchor': 'middle', class: 'sch-val-primary' },
    hasPi ? fmt(p.inductance_h, 1e9, 'nH') : '—'));

  // Wire from inductor to Port 2
  svg.append(el(doc, 'line', { x1: lStart + 88, y1: topY, x2: p2X, y2: topY, class: 'sch-wire' }));
  svg.append(el(doc, 'circle', { cx: p2X, cy: topY, r: 4.5, class: 'sch-port' }));
  svg.append(el(doc, 'text', { x: p2X + 4, y: topY - 12, 'text-anchor': 'middle', class: 'sch-port-text' }, 'PORT 2'));

  // Junction dots
  svg.append(el(doc, 'circle', { cx: j1X, cy: topY, r: 3, class: 'sch-node' }));
  svg.append(el(doc, 'circle', { cx: j2X, cy: topY, r: 3, class: 'sch-node' }));

  // Shunt branches (Note ASITIC mapping: Cs1=capacitance_second_f, Rs1=resistance_second; Cs2=capacitance_first_f, Rs2=resistance_first)
  svg.append(drawShuntBranch(
    doc, j1X, topY,
    'Cs1', hasPi ? fmt(p.capacitance_second_f, 1e15, 'fF') : '—',
    'Rs1', hasPi ? fmt(p.resistance_second, 1, 'Ω') : '—',
    'left',
  ));
  svg.append(drawShuntBranch(
    doc, j2X, topY,
    'Cs2', hasPi ? fmt(p.capacitance_first_f, 1e15, 'fF') : '—',
    'Rs2', hasPi ? fmt(p.resistance_first, 1, 'Ω') : '—',
    'right',
  ));

  // Center footer annotation for Q factors
  if (hasPi) {
    svg.append(el(doc, 'text', { x: 230, y: 176, 'text-anchor': 'middle', class: 'sch-footer' },
      `Q1 = ${fmt(p.quality_first, 1, '', 4)}   ·   Q2 = ${fmt(p.quality_second, 1, '', 4)}   ·   Qdiff = ${fmt(p.quality_differential, 1, '', 4)}`));
  } else {
    svg.append(el(doc, 'text', { x: 230, y: 176, 'text-anchor': 'middle', class: 'sch-footer' },
      'Shunt branches capture oxide capacitance + conductive substrate loss'));
  }
}

/**
 * Render a coupled transformer schematic SVG for CALCTRANS results.
 */
export function renderTransformerDiagramSVG(svg, transResult) {
  if (!svg || !svg.ownerDocument) return;
  const doc = svg.ownerDocument;
  svg.replaceChildren();
  svg.setAttribute('viewBox', '0 0 420 175');

  const m = transResult?.transformer;
  const hasM = Boolean(m);
  svg.append(el(doc, 'text', { x: 14, y: 18, class: 'sch-title' },
    hasM ? `CALCTRANS Coupled Model · ${transResult.name} ↔ ${transResult.secondary} · ${fmt(transResult.frequency_hz, 1e-9, 'GHz', 5)}`
      : 'Coupled Windings Equivalent Model (Run CALCTRANS)'));

  // Primary side (left)
  const pX = 148;
  svg.append(el(doc, 'line', { x1: 54, y1: 48, x2: pX, y2: 48, class: 'sch-wire' }));
  svg.append(el(doc, 'line', { x1: 54, y1: 128, x2: pX, y2: 128, class: 'sch-wire' }));
  svg.append(el(doc, 'circle', { cx: 54, cy: 48, r: 4, class: 'sch-port' }));
  svg.append(el(doc, 'circle', { cx: 54, cy: 128, r: 4, class: 'sch-port' }));
  let pCoil = `M${pX},48`;
  for (let i = 0; i < 4; i++) pCoil += ' a10,10 0 0,1 0,20';
  svg.append(el(doc, 'path', { d: pCoil, fill: 'none', class: 'sch-comp-primary' }));
  svg.append(el(doc, 'circle', { cx: pX - 10, cy: 56, r: 2.5, class: 'sch-node' }));

  // Secondary side (right)
  const sX = 272;
  svg.append(el(doc, 'line', { x1: sX, y1: 48, x2: 366, y2: 48, class: 'sch-wire' }));
  svg.append(el(doc, 'line', { x1: sX, y1: 128, x2: 366, y2: 128, class: 'sch-wire' }));
  svg.append(el(doc, 'circle', { cx: 366, cy: 48, r: 4, class: 'sch-port' }));
  svg.append(el(doc, 'circle', { cx: 366, cy: 128, r: 4, class: 'sch-port' }));
  let sCoil = `M${sX},48`;
  for (let i = 0; i < 4; i++) sCoil += ' a10,10 0 0,0 0,20';
  svg.append(el(doc, 'path', { d: sCoil, fill: 'none', class: 'sch-comp-accent' }));
  svg.append(el(doc, 'circle', { cx: sX + 10, cy: 56, r: 2.5, class: 'sch-node' }));

  // Coupling arc & core lines
  svg.append(el(doc, 'line', { x1: 205, y1: 48, x2: 205, y2: 128, class: 'sch-core' }));
  svg.append(el(doc, 'line', { x1: 215, y1: 48, x2: 215, y2: 128, class: 'sch-core' }));
  svg.append(el(doc, 'path', { d: 'M164,38 Q210,22 256,38', fill: 'none', class: 'sch-comp-accent', 'stroke-dasharray': '4 3' }));

  // Annotations
  svg.append(el(doc, 'text', { x: 210, y: 26, 'text-anchor': 'middle', class: 'sch-badge' },
    hasM ? `k = ${fmt(m.coupling, 1, '', 4)} · M = ${fmt(m.mutual_inductance_h, 1e9, 'nH')}` : 'k / M'));
  svg.append(el(doc, 'text', { x: 34, y: 84, 'text-anchor': 'start', class: 'sch-label' }, 'PRIMARY'));
  svg.append(el(doc, 'text', { x: 34, y: 98, 'text-anchor': 'start', class: 'sch-val-primary' }, hasM ? `L1 = ${fmt(m.first_inductance_h, 1e9, 'nH')}` : 'L1 = —'));
  svg.append(el(doc, 'text', { x: 34, y: 112, 'text-anchor': 'start', class: 'sch-val' }, hasM ? `R1 = ${fmt(m.first_resistance_ohm, 1, 'Ω')}` : 'R1 = —'));

  svg.append(el(doc, 'text', { x: 386, y: 84, 'text-anchor': 'end', class: 'sch-label' }, 'SECONDARY'));
  svg.append(el(doc, 'text', { x: 386, y: 98, 'text-anchor': 'end', class: 'sch-val-primary' }, hasM ? `L2 = ${fmt(m.second_inductance_h, 1e9, 'nH')}` : 'L2 = —'));
  svg.append(el(doc, 'text', { x: 386, y: 112, 'text-anchor': 'end', class: 'sch-val' }, hasM ? `R2 = ${fmt(m.second_resistance_ohm, 1, 'Ω')}` : 'R2 = —'));

  svg.append(el(doc, 'text', { x: 210, y: 158, 'text-anchor': 'middle', class: 'sch-footer' },
    hasM ? `R_gnd = ${fmt(m.ground_resistance_ohm, 1, 'Ω')}  ·  Term = ${fmt(transResult.termination_ohm, 1, 'Ω')}` : 'Mutual inductance and magnetic coupling factor'));
}
