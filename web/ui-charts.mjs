const SVG = 'http://www.w3.org/2000/svg';

function el(doc, tag, attrs = {}, text) {
  const node = doc.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  if (text !== undefined) node.textContent = String(text);
  return node;
}

function fmtAxis(v) {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const a = Math.abs(v);
  if (a >= 10000 || a < 0.001) return v.toExponential(1);
  return Number(v.toPrecision(3)).toString();
}

/**
 * Interactive frequency plot with area fill, gridlines, zero-reference line,
 * peak callout, and hover crosshair readout.
 * IMPORTANT: Plotted data point <circle> elements are appended as DIRECT children
 * of `svg` so existing DOM & Playwright tests querying `svg > circle` or
 * `svg.children.filter(n => n.tag === 'circle')` remain 100% compatible.
 */
export function drawFrequencyPlot(svg, series, {
  scale = 1,
  logarithmic = false,
  emptyText = 'Run a solve or sweep to plot data.',
  yLabel = '',
  unit = '',
  metricKey = null,
  onSelect = null,
  selectedHz = null,
  accentClass = 'plot-line-primary',
  showZero = true,
} = {}) {
  if (!svg || !svg.ownerDocument) return;
  const doc = svg.ownerDocument;
  svg.replaceChildren();

  const W = 620, H = 250;
  const padL = 66, padR = 22, padT = 22, padB = 40;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  if (!series || !series.points?.length) {
    svg.onpointermove = null;
    svg.onpointerleave = null;
    svg.append(el(doc, 'rect', { x: padL, y: padT, width: plotW, height: plotH, rx: 4, class: 'plot-frame' }));
    svg.append(el(doc, 'text', { x: padL + plotW / 2, y: padT + plotH / 2 + 4, 'text-anchor': 'middle', class: 'plot-empty' }, emptyText));
    return;
  }

  const x = (p) => padL + p * plotW;
  const y = (p) => padT + plotH - p * plotH;

  // Frame
  svg.append(el(doc, 'rect', { x: padL, y: padT, width: plotW, height: plotH, rx: 3, class: 'plot-frame' }));

  // Horizontal grid + Y ticks
  for (let i = 0; i <= 4; i++) {
    const frac = i / 4;
    const val = series.yRange[0] + frac * (series.yRange[1] - series.yRange[0]);
    const py = y(frac);
    svg.append(el(doc, 'line', { x1: padL, y1: py, x2: padL + plotW, y2: py, class: 'plot-grid' }));
    svg.append(el(doc, 'text', { x: padL - 8, y: py + 3.5, 'text-anchor': 'end', class: 'plot-tick' }, fmtAxis(val * scale)));
  }

  // Zero reference line if 0 is within range
  if (showZero && series.yRange[0] < 0 && series.yRange[1] > 0) {
    const zFrac = (0 - series.yRange[0]) / (series.yRange[1] - series.yRange[0]);
    const zy = y(zFrac);
    svg.append(el(doc, 'line', { x1: padL, y1: zy, x2: padL + plotW, y2: zy, class: 'plot-zero' }));
  }

  // Vertical grid + X ticks
  for (let i = 0; i <= 4; i++) {
    const frac = i / 4;
    const [a, b] = series.xRange;
    const val = logarithmic && a > 0 && b > 0 ? a * (b / a) ** frac : a + (b - a) * frac;
    const px = x(frac);
    svg.append(el(doc, 'line', { x1: px, y1: padT, x2: px, y2: padT + plotH, class: 'plot-grid-v' }));
    svg.append(el(doc, 'text', { x: px, y: padT + plotH + 17, 'text-anchor': 'middle', class: 'plot-tick' }, fmtAxis(val / 1e9)));
  }

  // Axis labels
  svg.append(el(doc, 'text', { x: padL + plotW / 2, y: H - 6, 'text-anchor': 'middle', class: 'plot-axis-label' }, 'Frequency (GHz)'));
  if (yLabel) {
    svg.append(el(doc, 'text', { x: padL + 4, y: padT - 7, class: 'plot-axis-label' }, yLabel));
  }

  // Area fill under polyline
  if (series.points.length >= 2) {
    const baseY = padT + plotH;
    const firstX = x(series.points[0].x);
    const lastX = x(series.points[series.points.length - 1].x);
    const linePath = series.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.x).toFixed(2)},${y(p.y).toFixed(2)}`).join(' ');
    svg.append(el(doc, 'path', {
      d: `${linePath} L${lastX.toFixed(2)},${baseY} L${firstX.toFixed(2)},${baseY} Z`,
      class: 'plot-area',
    }));
    svg.append(el(doc, 'path', { d: linePath, fill: 'none', class: accentClass }));
  }

  // Crosshair & readout (only used interactively in real browsers)
  const crossV = el(doc, 'line', { x1: padL, y1: padT, x2: padL, y2: padT + plotH, class: 'plot-crosshair', opacity: 0 });
  const crossH = el(doc, 'line', { x1: padL, y1: padT, x2: padL + plotW, y2: padT, class: 'plot-crosshair', opacity: 0 });
  const readoutBg = el(doc, 'rect', { x: padL + 8, y: padT + 6, width: 170, height: 22, rx: 4, class: 'plot-tooltip-bg', opacity: 0 });
  const readoutTx = el(doc, 'text', { x: padL + 16, y: padT + 20, class: 'plot-tooltip-text', opacity: 0 }, '');
  svg.append(crossV, crossH, readoutBg, readoutTx);

  // Direct <circle> children for every sample point
  for (const point of series.points) {
    const ghz = point.sample.frequency_hz / 1e9;
    const rawVal = metricKey && Number.isFinite(point.sample?.[metricKey])
      ? point.sample[metricKey]
      : series.yRange[0] + point.y * (series.yRange[1] - series.yRange[0]);
    const selected = selectedHz !== null && point.sample.frequency_hz === selectedHz;
    const cx = x(point.x);
    const cy = y(point.y);
    const attrs = {
      cx: cx.toFixed(2),
      cy: cy.toFixed(2),
      r: selected ? 5.2 : 3.8,
      class: selected ? 'plot-point plot-point-selected' : 'plot-point',
      ...(onSelect ? { tabindex: 0, role: 'button', 'aria-label': `Inspect ${ghz.toPrecision(5)} GHz sample` } : {}),
    };
    const node = el(doc, 'circle', attrs);
    const valStr = Number.isFinite(rawVal) ? `${(rawVal * scale).toPrecision(5)}${unit ? ' ' + unit : ''}` : '—';
    node.append(el(doc, 'title', {}, `${ghz.toPrecision(5)} GHz · ${valStr}`));
    if (onSelect) {
      node.onclick = () => onSelect(point.sample);
      node.onkeydown = (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(point.sample);
        }
      };
    }
    svg.append(node);
  }

  // Interactive hover crosshair in real browsers
  if (typeof window !== 'undefined' && typeof svg.getBoundingClientRect === 'function') {
    svg.onpointermove = (e) => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width) return;
      const sx = ((e.clientX - rect.left) / rect.width) * W;
      let best = null;
      let bestDist = Infinity;
      for (const pt of series.points) {
        const d = Math.abs(x(pt.x) - sx);
        if (d < bestDist) { bestDist = d; best = pt; }
      }
      if (!best || bestDist > 42) {
        crossV.setAttribute('opacity', '0');
        crossH.setAttribute('opacity', '0');
        readoutBg.setAttribute('opacity', '0');
        readoutTx.setAttribute('opacity', '0');
        return;
      }
      const px = x(best.x), py = y(best.y);
      crossV.setAttribute('x1', px.toFixed(2)); crossV.setAttribute('x2', px.toFixed(2)); crossV.setAttribute('opacity', '1');
      crossH.setAttribute('y1', py.toFixed(2)); crossH.setAttribute('y2', py.toFixed(2)); crossH.setAttribute('opacity', '1');
      const ghz = best.sample.frequency_hz / 1e9;
      const yVal = series.yRange[0] + best.y * (series.yRange[1] - series.yRange[0]);
      const txt = `${ghz.toPrecision(4)} GHz  |  ${(yVal * scale).toPrecision(5)}${unit ? ' ' + unit : ''}`;
      readoutTx.textContent = txt;
      const bx = px > padL + plotW * 0.62 ? px - 184 : px + 10;
      const by = Math.max(padT + 6, Math.min(padT + plotH - 28, py - 26));
      readoutBg.setAttribute('x', bx.toFixed(1));
      readoutBg.setAttribute('y', by.toFixed(1));
      readoutBg.setAttribute('width', String(Math.max(150, txt.length * 6.8 + 18)));
      readoutBg.setAttribute('opacity', '1');
      readoutTx.setAttribute('x', (bx + 9).toFixed(1));
      readoutTx.setAttribute('y', (by + 15).toFixed(1));
      readoutTx.setAttribute('opacity', '1');
    };
    svg.onpointerleave = () => {
      crossV.setAttribute('opacity', '0');
      crossH.setAttribute('opacity', '0');
      readoutBg.setAttribute('opacity', '0');
      readoutTx.setAttribute('opacity', '0');
    };
  }
}

/**
 * Multi-curve plot (e.g., |S11| and |S21| in dB, or L(f) and R(f)).
 * curves: [{ name, className, points: [{ frequency_hz, value }] }]
 */
export function drawMultiCurvePlot(svg, curves, {
  emptyText = 'Run a port sweep to view multi-curve RF plots.',
  yLabel = 'Magnitude (dB)',
  unit = 'dB',
} = {}) {
  if (!svg || !svg.ownerDocument) return;
  const doc = svg.ownerDocument;
  svg.replaceChildren();
  const W = 620, H = 250;
  const padL = 62, padR = 22, padT = 26, padB = 38;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const validCurves = (curves || [])
    .map((c) => ({
      ...c,
      points: (c.points || []).filter((p) => Number.isFinite(p.frequency_hz) && Number.isFinite(p.value))
        .sort((a, b) => a.frequency_hz - b.frequency_hz),
    }))
    .filter((c) => c.points.length > 0);

  if (!validCurves.length) {
    svg.append(el(doc, 'rect', { x: padL, y: padT, width: plotW, height: plotH, rx: 4, class: 'plot-frame' }));
    svg.append(el(doc, 'text', { x: padL + plotW / 2, y: padT + plotH / 2 + 4, 'text-anchor': 'middle', class: 'plot-empty' }, emptyText));
    return;
  }

  const allPts = validCurves.flatMap((c) => c.points);
  const fMin = Math.min(...allPts.map((p) => p.frequency_hz));
  const fMax = Math.max(...allPts.map((p) => p.frequency_hz));
  const yLo = Math.min(...allPts.map((p) => p.value));
  const yHi = Math.max(...allPts.map((p) => p.value));
  const yPad = (yHi - yLo) * 0.12 || Math.abs(yHi) * 0.1 || 1;
  const ymin = yLo - yPad, ymax = yHi + yPad;

  const xOf = (f) => padL + (fMax === fMin ? 0.5 : (f - fMin) / (fMax - fMin)) * plotW;
  const yOf = (v) => padT + plotH - ((v - ymin) / (ymax - ymin)) * plotH;

  svg.append(el(doc, 'rect', { x: padL, y: padT, width: plotW, height: plotH, rx: 3, class: 'plot-frame' }));
  for (let i = 0; i <= 4; i++) {
    const frac = i / 4;
    const py = padT + plotH - frac * plotH;
    const val = ymin + frac * (ymax - ymin);
    svg.append(el(doc, 'line', { x1: padL, y1: py, x2: padL + plotW, y2: py, class: 'plot-grid' }));
    svg.append(el(doc, 'text', { x: padL - 8, y: py + 3.5, 'text-anchor': 'end', class: 'plot-tick' }, fmtAxis(val)));
  }
  for (let i = 0; i <= 4; i++) {
    const frac = i / 4;
    const px = padL + frac * plotW;
    const f = fMin + frac * (fMax - fMin);
    svg.append(el(doc, 'line', { x1: px, y1: padT, x2: px, y2: padT + plotH, class: 'plot-grid-v' }));
    svg.append(el(doc, 'text', { x: px, y: padT + plotH + 17, 'text-anchor': 'middle', class: 'plot-tick' }, fmtAxis(f / 1e9)));
  }

  svg.append(el(doc, 'text', { x: padL + plotW / 2, y: H - 5, 'text-anchor': 'middle', class: 'plot-axis-label' }, 'Frequency (GHz)'));
  svg.append(el(doc, 'text', { x: padL + 4, y: padT - 9, class: 'plot-axis-label' }, yLabel));

  // Legend top right
  let lx = padL + plotW;
  for (let i = validCurves.length - 1; i >= 0; i--) {
    const c = validCurves[i];
    const labelW = c.name.length * 6.5 + 24;
    lx -= labelW;
    svg.append(el(doc, 'line', { x1: lx, y1: padT - 12, x2: lx + 12, y2: padT - 12, class: c.className || 'plot-line-primary' }));
    svg.append(el(doc, 'text', { x: lx + 16, y: padT - 9, class: 'plot-tick' }, c.name));
  }

  for (const c of validCurves) {
    if (c.points.length >= 2) {
      const d = c.points.map((p, i) => `${i ? 'L' : 'M'}${xOf(p.frequency_hz).toFixed(2)},${yOf(p.value).toFixed(2)}`).join(' ');
      svg.append(el(doc, 'path', { d, fill: 'none', class: c.className || 'plot-line-primary' }));
    }
    for (const p of c.points) {
      const dot = el(doc, 'circle', {
        cx: xOf(p.frequency_hz).toFixed(2),
        cy: yOf(p.value).toFixed(2),
        r: 3.3,
        class: c.dotClass || 'plot-point',
      });
      dot.append(el(doc, 'title', {}, `${c.name}: ${(p.frequency_hz / 1e9).toPrecision(4)} GHz · ${p.value.toPrecision(4)} ${unit}`));
      svg.append(dot);
    }
  }
}

/**
 * Interactive RF Smith Chart SVG showing S11 (and optional S22) trajectories.
 * samples: [{ frequency_hz, s11: [re, im], s22?: [re, im], z0?: 50 }]
 */
export function drawSmithChart(svg, samples, {
  emptyText = 'Solve or sweep a 2-port network for Smith Chart',
} = {}) {
  if (!svg || !svg.ownerDocument) return;
  const doc = svg.ownerDocument;
  svg.replaceChildren();

  const W = 300, H = 260;
  const cx = 148, cy = 128, R = 104;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

  // Clip path for unit circle
  const clipId = 'smith-clip';
  const defs = el(doc, 'defs');
  const clip = el(doc, 'clipPath', { id: clipId });
  clip.append(el(doc, 'circle', { cx, cy, r: R }));
  defs.append(clip);
  svg.append(defs);

  // Outer unit circle
  svg.append(el(doc, 'circle', { cx, cy, r: R, class: 'smith-outer' }));

  const gridG = el(doc, 'g', { 'clip-path': `url(#${clipId})` });
  // Real axis
  gridG.append(el(doc, 'line', { x1: cx - R, y1: cy, x2: cx + R, y2: cy, class: 'smith-axis' }));
  // Constant resistance circles: center = (r/(r+1), 0), radius = 1/(r+1)
  for (const r of [0.2, 0.5, 1, 2, 5]) {
    const cr = R / (r + 1);
    const ccx = cx + R * (r / (r + 1));
    gridG.append(el(doc, 'circle', { cx: ccx.toFixed(2), cy, r: cr.toFixed(2), fill: 'none', class: r === 1 ? 'smith-grid-major' : 'smith-grid' }));
  }
  // Constant reactance circles: center = (1, 1/x), radius = 1/|x|
  for (const x of [0.2, 0.5, 1, 2, 5]) {
    const xr = R / x;
    gridG.append(el(doc, 'circle', { cx: cx + R, cy: (cy - xr).toFixed(2), r: xr.toFixed(2), fill: 'none', class: x === 1 ? 'smith-grid-major' : 'smith-grid' }));
    gridG.append(el(doc, 'circle', { cx: cx + R, cy: (cy + xr).toFixed(2), r: xr.toFixed(2), fill: 'none', class: x === 1 ? 'smith-grid-major' : 'smith-grid' }));
  }
  svg.append(gridG);

  // Labels on real axis
  svg.append(el(doc, 'text', { x: cx - R - 5, y: cy + 3, 'text-anchor': 'end', class: 'smith-label' }, '0'));
  svg.append(el(doc, 'text', { x: cx + 2, y: cy + 11, 'text-anchor': 'start', class: 'smith-label' }, '1.0'));
  svg.append(el(doc, 'text', { x: cx + R + 5, y: cy + 3, 'text-anchor': 'start', class: 'smith-label' }, '∞'));
  svg.append(el(doc, 'text', { x: cx, y: cy - R - 6, 'text-anchor': 'middle', class: 'smith-label' }, '+j1'));
  svg.append(el(doc, 'text', { x: cx, y: cy + R + 13, 'text-anchor': 'middle', class: 'smith-label' }, '−j1'));

  const valid = (samples || []).filter((s) => Array.isArray(s.s11) && Number.isFinite(s.s11[0]) && Number.isFinite(s.s11[1]))
    .sort((a, b) => a.frequency_hz - b.frequency_hz);

  if (!valid.length) {
    svg.append(el(doc, 'text', { x: cx, y: H - 6, 'text-anchor': 'middle', class: 'plot-empty' }, emptyText));
    return;
  }

  const mapPt = ([re, im]) => [cx + re * R, cy - im * R];
  const drawTrace = (key, lineClass, dotClass) => {
    const pts = valid.filter((s) => Array.isArray(s[key]) && Number.isFinite(s[key][0]) && Number.isFinite(s[key][1]));
    if (!pts.length) return;
    if (pts.length >= 2) {
      const d = pts.map((s, i) => {
        const [px, py] = mapPt(s[key]);
        return `${i ? 'L' : 'M'}${px.toFixed(2)},${py.toFixed(2)}`;
      }).join(' ');
      svg.append(el(doc, 'path', { d, fill: 'none', class: lineClass }));
    }
    pts.forEach((s, idx) => {
      const [re, im] = s[key];
      const [px, py] = mapPt([re, im]);
      const mag = Math.hypot(re, im);
      const z0 = s.z0 || 50;
      const denom = (1 - re) ** 2 + im ** 2;
      const zr = denom > 1e-12 ? z0 * (1 - re * re - im * im) / denom : Infinity;
      const zx = denom > 1e-12 ? z0 * (2 * im) / denom : Infinity;
      const isEnd = idx === pts.length - 1;
      const dot = el(doc, 'circle', { cx: px.toFixed(2), cy: py.toFixed(2), r: isEnd ? 4.5 : 3.1, class: isEnd ? 'plot-point-selected' : dotClass });
      dot.append(el(doc, 'title', {}, `${key.toUpperCase()} @ ${(s.frequency_hz / 1e9).toPrecision(4)} GHz\nΓ = ${re.toFixed(3)} ${im >= 0 ? '+' : '−'} j${Math.abs(im).toFixed(3)} (|Γ|=${mag.toFixed(3)})\nZ ≈ ${Number.isFinite(zr) ? zr.toFixed(1) : '∞'} ${zx >= 0 ? '+' : '−'} j${Number.isFinite(zx) ? Math.abs(zx).toFixed(1) : '∞'} Ω`));
      svg.append(dot);
    });
  };

  drawTrace('s22', 'plot-line-secondary', 'plot-point-secondary');
  drawTrace('s11', 'plot-line-primary', 'plot-point');

  svg.append(el(doc, 'text', { x: cx, y: H - 4, 'text-anchor': 'middle', class: 'smith-footer' },
    `S11 (${valid.length} pt${valid.length === 1 ? '' : 's'}, Z0=50 Ω)`));
}

/**
 * Q vs L scatter plot for coil optimizer candidates.
 */
export function drawOptimizerScatter(svg, samples, {
  selectedIndex = null,
  onSelect = null,
} = {}) {
  if (!svg || !svg.ownerDocument) return;
  const doc = svg.ownerDocument;
  svg.replaceChildren();

  const W = 540, H = 220;
  const padL = 58, padR = 20, padT = 22, padB = 38;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

  const plotted = (samples || []).filter((s) => !s.error && Number.isFinite(s.pi?.inductance_h) && Number.isFinite(s.pi?.quality_first));
  svg.append(el(doc, 'rect', { x: padL, y: padT, width: plotW, height: plotH, rx: 4, class: 'plot-frame' }));

  if (!plotted.length) {
    svg.append(el(doc, 'text', { x: padL + plotW / 2, y: padT + plotH / 2 + 4, 'text-anchor': 'middle', class: 'plot-empty' }, 'Run coil design search to plot Q1 vs Inductance (nH)'));
    return;
  }

  const ls = plotted.map((s) => s.pi.inductance_h * 1e9);
  const qs = plotted.map((s) => s.pi.quality_first);
  const lLo = Math.min(...ls), lHi = Math.max(...ls);
  const qLo = Math.min(...qs), qHi = Math.max(...qs);
  const lPad = (lHi - lLo) * 0.12 || Math.abs(lHi) * 0.1 || 0.5;
  const qPad = (qHi - qLo) * 0.12 || Math.abs(qHi) * 0.1 || 1;
  const lMin = lLo - lPad, lMax = lHi + lPad;
  const qMin = qLo - qPad, qMax = qHi + qPad;

  const xOf = (l) => padL + ((l - lMin) / (lMax - lMin)) * plotW;
  const yOf = (q) => padT + plotH - ((q - qMin) / (qMax - qMin)) * plotH;

  for (let i = 0; i <= 4; i++) {
    const f = i / 4;
    const py = padT + plotH - f * plotH;
    svg.append(el(doc, 'line', { x1: padL, y1: py, x2: padL + plotW, y2: py, class: 'plot-grid' }));
    svg.append(el(doc, 'text', { x: padL - 8, y: py + 3.5, 'text-anchor': 'end', class: 'plot-tick' }, fmtAxis(qMin + f * (qMax - qMin))));
    const px = padL + f * plotW;
    svg.append(el(doc, 'line', { x1: px, y1: padT, x2: px, y2: padT + plotH, class: 'plot-grid-v' }));
    svg.append(el(doc, 'text', { x: px, y: padT + plotH + 16, 'text-anchor': 'middle', class: 'plot-tick' }, fmtAxis(lMin + f * (lMax - lMin))));
  }

  svg.append(el(doc, 'text', { x: padL + plotW / 2, y: H - 5, 'text-anchor': 'middle', class: 'plot-axis-label' }, 'Inductance L (nH)'));
  svg.append(el(doc, 'text', { x: padL + 4, y: padT - 7, class: 'plot-axis-label' }, 'Port 1 Q'));

  // Best accepted candidate
  const accepted = plotted.filter((s) => s.accepted);
  const best = (accepted.length ? accepted : plotted).reduce((a, b) => (b.pi.quality_first > a.pi.quality_first ? b : a));

  for (const s of plotted) {
    const cx = xOf(s.pi.inductance_h * 1e9);
    const cy = yOf(s.pi.quality_first);
    const isSel = s.index === selectedIndex;
    const isBest = s.index === best.index;
    if (isBest) {
      svg.append(el(doc, 'circle', { cx: cx.toFixed(2), cy: cy.toFixed(2), r: 8.5, fill: 'none', class: 'scatter-best-ring' }));
    }
    const dot = el(doc, 'circle', {
      cx: cx.toFixed(2),
      cy: cy.toFixed(2),
      r: isSel ? 5.5 : s.accepted ? 4.4 : 3.4,
      class: isSel ? 'plot-point-selected' : s.accepted ? 'scatter-accepted' : 'scatter-filtered',
      ...(onSelect ? { tabindex: 0, role: 'button' } : {}),
    });
    dot.append(el(doc, 'title', {}, `#${s.index + 1}: A=${s.descriptor[4].toPrecision(4)} W=${s.descriptor[5].toPrecision(4)} S=${s.descriptor[6].toPrecision(4)} N=${s.descriptor[7].toPrecision(4)}\nL = ${(s.pi.inductance_h * 1e9).toPrecision(5)} nH · Q1 = ${s.pi.quality_first.toPrecision(5)} · ${s.accepted ? 'MATCHED' : 'filtered'}`));
    if (onSelect) dot.onclick = () => onSelect(s.index);
    svg.append(dot);
  }
}
