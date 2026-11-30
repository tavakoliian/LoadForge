// LoadForge — Charts & Metrics (Agent 4)
// Hand-rolled SVG charts, no chart library.
// export createCharts(container) -> { pushSample(snapshot), pinRun(), unpin() }
//
// Snapshot expected from the engine (called every 250ms):
//   { now, offered, goodput, lost, p50, p95, p99,
//     failuresByReason: { error, shed, timeout, ... }, trace }
// trace (optional): { totalMs, hops: [{ label, waitingMs, workingMs }] }
//   — also accepts an array of hops, or { segments: [...] }.
// Visual identity: dark elegant, teal -> violet accent, mono numbers.
// Four panels: LATENCY | THROUGHPUT | FAILURES | Request trace — ONE REQUEST

const WINDOW_MS = 60_000;
const MAX_POINTS = 240; // 60s / 250ms
const CHART_W = 520;
const CHART_H = 176;
const PAD = { l: 40, r: 16, t: 16, b: 28 };

const COLORS = {
  bg: '#0A0F1E', surface: '#111A2E', surface2: '#151F36', border: '#232F4D',
  text: '#E6EAF2', dim: '#93A0B8', faint: '#64748B',
  teal: '#2DD4BF', violet: '#8B5CF6', violetLight: '#A78BFA',
  ok: '#34D399', warn: '#FBBF24', danger: '#FB7185',
};

const REASON_ORDER = [
  'error', 'shed', 'timeout', 'no-route', 'depth', 'throttled',
  'rejected', 'crashed', 'partitioned', 'region-down',
  'conn-refused', 'unauthorized', 'packet-loss', 'lost',
];
const REASON_COLORS = {
  error: '#FB7185', shed: '#8B5CF6', timeout: '#FBBF24', 'no-route': '#94A3B8',
  depth: '#64748B', throttled: '#2DD4BF', rejected: '#F472B6', crashed: '#EF4444',
  partitioned: '#38BDF8', 'region-down': '#A78BFA', 'conn-refused': '#FB923C',
  unauthorized: '#E879F9', 'packet-loss': '#60A5FA', lost: '#F87171',
};

function fmt(n) {
  if (n == null || Number.isNaN(n)) return 'n/a';
  if (Math.abs(n) >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k';
  if (Math.abs(n) >= 100) return String(Math.round(n));
  if (Math.abs(n) >= 10) return n.toFixed(1).replace(/\.0$/, '');
  return n.toFixed(1).replace(/\.0$/, '');
}
function fmtMs(n) { return n == null || Number.isNaN(n) ? 'n/a' : `${fmt(n)}ms`; }
function fmtRate(n) { return n == null || Number.isNaN(n) ? 'n/a' : `${fmt(n)}/s`; }
function esc(s) { return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

// Nice 1/2/5 x 10^n step for 4-5 grid lines, min step 1.
function niceStep(max) {
  if (!max || max <= 0) return 1;
  const raw = max / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (m * mag >= raw) return Math.max(1, m * mag);
  return Math.max(1, 10 * mag);
}

function el(tag, attrs = {}, parent) {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
}
function linePath(pts, xFor, yFor) {
  return pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xFor(p).toFixed(1)},${yFor(p).toFixed(1)}`).join(' ');
}
function areaPath(pts, xFor, yFor, baseY) {
  if (!pts.length) return '';
  return linePath(pts, xFor, yFor) + ` L${xFor(pts[pts.length - 1]).toFixed(1)},${baseY} L${xFor(pts[0]).toFixed(1)},${baseY} Z`;
}

function normalizeTrace(trace) {
  if (!trace) return null;
  const hops = Array.isArray(trace) ? trace : (trace.hops || trace.segments || trace.nodes || null);
  if (!hops || !hops.length) return null;
  const norm = hops.map((h, i) => ({
    label: h.label || h.name || h.node || h.kind || `Hop ${i + 1}`,
    waiting: Number(h.waitingMs ?? h.waiting ?? h.queueMs ?? 0) || 0,
    working: Number(h.workingMs ?? h.working ?? h.serviceMs ?? h.durationMs ?? 0) || 0,
  }));
  const total = trace.totalMs ?? trace.total ?? norm.reduce((a, h) => a + h.waiting + h.working, 0);
  return { totalMs: total, hops: norm };
}

export function createCharts(container) {
  container.classList.add('lf-charts');
  container.innerHTML = '';

  const samples = [];          // trailing 60s, one per pushSample (~250ms)
  let pinned = null;           // deep copy of samples at pin time
  let hoverIdx = -1;           // -1 = show latest

  // ---- sticky Y-axis state, one per chart ----
  function makeAxis() { return { ceil: 0, belowSince: null }; }
  const axes = { latency: makeAxis(), throughput: makeAxis(), failures: makeAxis() };
  function sticky(axis, observed, nowMs) {
    if (observed > axis.ceil) { axis.ceil = observed; axis.belowSince = null; return axis.ceil; }
    if (observed < axis.ceil / 2) {
      if (axis.belowSince == null) axis.belowSince = nowMs;
      else if (nowMs - axis.belowSince >= 5000) { axis.ceil = Math.max(observed * 2, 1); axis.belowSince = null; }
    } else axis.belowSince = null;
    return axis.ceil;
  }

  // ---- panel scaffolding ----
  function makePanel(title, sub) {
    const panel = document.createElement('section');
    panel.className = 'lf-chart-panel';
    panel.innerHTML = `
      <header class="lf-chart-head">
        <div class="lf-chart-title"><span>${esc(title)}</span>${sub ? `<span class="lf-chart-sub">${esc(sub)}</span>` : ''}</div>
        <div class="lf-chart-big"><span class="lf-big-value">n/a</span><span class="lf-big-unit"></span></div>
      </header>
      <div class="lf-chart-body">
        <svg class="lf-chart-svg" viewBox="0 0 ${CHART_W} ${CHART_H}" preserveAspectRatio="none"
             role="img" aria-label="${esc(title)} chart, last 60 seconds"></svg>
        <div class="lf-chart-empty">Waiting for traffic</div>
        <div class="lf-chart-tip" hidden></div>
      </div>
      <footer class="lf-chart-legend"></footer>`;
    container.appendChild(panel);
    return {
      root: panel,
      big: panel.querySelector('.lf-big-value'),
      unit: panel.querySelector('.lf-big-unit'),
      svg: panel.querySelector('.lf-chart-svg'),
      empty: panel.querySelector('.lf-chart-empty'),
      tip: panel.querySelector('.lf-chart-tip'),
      legend: panel.querySelector('.lf-chart-legend'),
    };
  }

  const latency = makePanel('LATENCY', 'p50 · p95 · p99');
  const throughput = makePanel('THROUGHPUT', 'offered · succeeded · lost');
  const failures = makePanel('FAILURES', 'by reason · 60s');
  const tracePanel = makePanel('REQUEST TRACE', 'ONE REQUEST');

  const panels = [latency, throughput, failures];

  // ---- shared SVG frame: grid + x ticks + y ticks ----
  function drawFrame(svg, ceil, xFor) {
    svg.innerHTML = '';
    const step = niceStep(ceil);
    const top = Math.max(ceil, step);
    const yFor = (v) => PAD.t + (1 - v / top) * (CHART_H - PAD.t - PAD.b);
    // horizontal gridlines + y labels (overlay scale: keep text crisp via vector-effect)
    for (let v = 0; v <= top + 1e-9; v += step) {
      const y = yFor(v);
      el('line', { x1: PAD.l, x2: CHART_W - PAD.r, y1: y, y2: y, stroke: COLORS.border, 'stroke-width': 1, opacity: 0.7 }, svg);
      const t = el('text', { x: PAD.l - 6, y: y + 4, 'text-anchor': 'end', fill: COLORS.dim, 'font-size': 11, 'font-family': 'ui-monospace, monospace' }, svg);
      t.textContent = fmt(v);
    }
    // x ticks: -60s, -40s, -20s, now
    const now = samples.length ? samples[samples.length - 1].t : Date.now();
    for (const [label, ms] of [['-60s', now - 60000], ['-40s', now - 40000], ['-20s', now - 20000], ['now', now]]) {
      const x = xFor({ t: ms });
      const t = el('text', { x, y: CHART_H - 8, 'text-anchor': 'middle', fill: COLORS.dim, 'font-size': 11, 'font-family': 'ui-monospace, monospace' }, svg);
      t.textContent = label;
    }
    return yFor;
  }
  function xForFactory() {
    const end = samples.length ? samples[samples.length - 1].t : Date.now();
    const start = end - WINDOW_MS;
    return (p) => PAD.l + ((p.t - start) / WINDOW_MS) * (CHART_W - PAD.l - PAD.r);
  }
  function drawHoverGuide(svg, x, yFor, ceil) {
    el('line', { x1: x, x2: x, y1: PAD.t, y2: CHART_H - PAD.b, stroke: COLORS.dim, 'stroke-width': 1, 'stroke-dasharray': '3 3' }, svg);
  }
  function drawDot(svg, x, y, color, r = 3.5) {
    el('circle', { cx: x, cy: y, r, fill: COLORS.surface, stroke: color, 'stroke-width': 2 }, svg);
  }

  function current() { return hoverIdx >= 0 ? samples[hoverIdx] : samples[samples.length - 1]; }

  // ---- LATENCY ----
  function renderLatency() {
    const s = current();
    const maxObs = Math.max(1, ...samples.map((p) => p.p99 ?? 0), ...(pinned || []).map((p) => p.p99 ?? 0));
    const ceil = sticky(axes.latency, maxObs, s ? s.t : Date.now());
    const xFor = xForFactory();
    const yFor = drawFrame(latency.svg, ceil, xFor);
    const has = samples.length > 0;
    latency.empty.style.display = has ? 'none' : 'flex';
    latency.big.textContent = s ? fmt(s.p99) : 'n/a';
    latency.unit.textContent = 'p99 ms';
    latency.big.style.color = !s ? COLORS.dim : s.p99 > 500 ? COLORS.danger : s.p99 > 200 ? COLORS.warn : COLORS.text;
    latency.legend.innerHTML = has
      ? `<span><i style="background:${COLORS.faint}"></i>p50 ${fmtMs(s.p50)}</span>
         <span><i style="background:${COLORS.teal}"></i>p95 ${fmtMs(s.p95)}</span>
         <span><i style="background:${COLORS.violetLight}"></i>p99 ${fmtMs(s.p99)}</span>
         ${pinned ? '<span class="lf-pinned-tag"><i style="background:transparent;border-top:2px dashed ' + COLORS.violetLight + ';width:14px;height:0"></i>pinned p99</span>' : ''}`
      : '';
    if (!has) return;
    const series = [
      { key: 'p50', color: COLORS.faint, width: 1.5 },
      { key: 'p95', color: COLORS.teal, width: 1.75 },
      { key: 'p99', color: COLORS.violetLight, width: 2 },
    ];
    for (const { key, color, width } of series) {
      el('path', { d: linePath(samples, xFor, (p) => yFor(p[key] ?? 0)), fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke' }, latency.svg);
    }
    if (pinned && pinned.length) {
      el('path', { d: linePath(pinned, xFor, (p) => yFor(p.p99 ?? 0)), fill: 'none', stroke: COLORS.violetLight, 'stroke-width': 1.5, 'stroke-dasharray': '5 4', opacity: 0.75, 'vector-effect': 'non-scaling-stroke' }, latency.svg);
    }
    if (hoverIdx >= 0) {
      const p = samples[hoverIdx];
      drawHoverGuide(latency.svg, xFor(p), yFor, ceil);
      drawDot(latency.svg, xFor(p), yFor(p.p50 ?? 0), COLORS.faint);
      drawDot(latency.svg, xFor(p), yFor(p.p95 ?? 0), COLORS.teal);
      drawDot(latency.svg, xFor(p), yFor(p.p99 ?? 0), COLORS.violetLight);
    }
  }

  // ---- THROUGHPUT ----
  function renderThroughput() {
    const s = current();
    const maxObs = Math.max(1, ...samples.map((p) => Math.max(p.offered ?? 0, p.goodput ?? 0)), ...(pinned || []).map((p) => p.goodput ?? 0));
    const ceil = sticky(axes.throughput, maxObs, s ? s.t : Date.now());
    const xFor = xForFactory();
    const yFor = drawFrame(throughput.svg, ceil, xFor);
    const has = samples.length > 0;
    throughput.empty.style.display = has ? 'none' : 'flex';
    throughput.big.textContent = s ? fmt(s.goodput) : 'n/a';
    throughput.unit.textContent = 'succeeded /s';
    throughput.big.style.color = COLORS.text;
    const lost = s ? (s.lost ?? 0) : 0;
    throughput.legend.innerHTML = has
      ? `<span><i style="background:${COLORS.dim}"></i>offered ${fmtRate(s.offered)}</span>
         <span><i style="background:${COLORS.teal}"></i>succeeded ${fmtRate(s.goodput)}</span>
         <span class="${lost > 0.5 ? 'lf-lost' : ''}"><i style="background:${COLORS.danger}"></i>lost ${fmtRate(lost)}</span>
         ${pinned ? '<span class="lf-pinned-tag">pinned goodput</span>' : ''}`
      : '';
    if (!has) return;
    // lost band: area between offered and succeeded
    const band = samples.map((p) => ({ t: p.t, top: p.offered ?? 0, bot: p.goodput ?? 0 }));
    if (band.some((p) => p.top > p.bot)) {
      const d = band.map((p, i) => `${i === 0 ? 'M' : 'L'}${xFor(p).toFixed(1)},${yFor(p.top).toFixed(1)}`).join(' ')
        + band.slice().reverse().map((p) => `L${xFor(p).toFixed(1)},${yFor(p.bot).toFixed(1)}`).join(' ') + ' Z';
      el('path', { d, fill: COLORS.danger, opacity: 0.18 }, throughput.svg);
    }
    el('path', { d: linePath(samples, xFor, (p) => yFor(p.offered ?? 0)), fill: 'none', stroke: COLORS.dim, 'stroke-width': 1.5, 'stroke-dasharray': '4 3', 'vector-effect': 'non-scaling-stroke' }, throughput.svg);
    el('path', { d: linePath(samples, xFor, (p) => yFor(p.goodput ?? 0)), fill: 'none', stroke: COLORS.teal, 'stroke-width': 2, 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke' }, throughput.svg);
    if (pinned && pinned.length) {
      el('path', { d: linePath(pinned, xFor, (p) => yFor(p.goodput ?? 0)), fill: 'none', stroke: COLORS.teal, 'stroke-width': 1.5, 'stroke-dasharray': '5 4', opacity: 0.75, 'vector-effect': 'non-scaling-stroke' }, throughput.svg);
    }
    if (hoverIdx >= 0) {
      const p = samples[hoverIdx];
      drawHoverGuide(throughput.svg, xFor(p), yFor, ceil);
      drawDot(throughput.svg, xFor(p), yFor(p.offered ?? 0), COLORS.dim);
      drawDot(throughput.svg, xFor(p), yFor(p.goodput ?? 0), COLORS.teal);
    }
  }

  // ---- FAILURES (stacked area) ----
  function renderFailures() {
    const s = current();
    const reasons = [...new Set(samples.flatMap((p) => Object.keys(p.failures || {})))].sort(
      (a, b) => (REASON_ORDER.indexOf(a) === -1 ? 99 : REASON_ORDER.indexOf(a)) - (REASON_ORDER.indexOf(b) === -1 ? 99 : REASON_ORDER.indexOf(b)));
    const totals = samples.map((p) => reasons.reduce((a, r) => a + (p.failures?.[r] ?? 0), 0));
    const maxObs = Math.max(1, ...totals);
    const ceil = sticky(axes.failures, maxObs, s ? s.t : Date.now());
    const xFor = xForFactory();
    const yFor = drawFrame(failures.svg, ceil, xFor);
    const has = samples.length > 0;
    failures.empty.style.display = has ? 'none' : 'flex';
    const total = s ? totals[samples.indexOf(s)] ?? reasons.reduce((a, r) => a + (s.failures?.[r] ?? 0), 0) : 0;
    failures.big.textContent = s ? fmt(total) : 'n/a';
    failures.unit.textContent = 'lost /s';
    failures.big.style.color = total > 0.5 ? COLORS.danger : COLORS.text;
    failures.legend.innerHTML = has
      ? (total > 0
          ? reasons.filter((r) => (s.failures?.[r] ?? 0) > 0).map((r) =>
              `<span><i style="background:${REASON_COLORS[r] || COLORS.dim}"></i>${esc(r)} ${fmtRate(s.failures[r])}</span>`).join('')
          : '<span class="lf-ok-note">Recovered. Nothing is failing now.</span>')
      : '';
    if (!has) return;
    // stacked areas, bottom-up
    let base = samples.map(() => 0);
    for (const r of reasons) {
      const top = samples.map((p, i) => base[i] + (p.failures?.[r] ?? 0));
      const d = top.map((v, i) => `${i === 0 ? 'M' : 'L'}${xFor(samples[i]).toFixed(1)},${yFor(v).toFixed(1)}`).join(' ')
        + base.slice().reverse().map((v, j) => `L${xFor(samples[samples.length - 1 - j]).toFixed(1)},${yFor(v).toFixed(1)}`).join(' ') + ' Z';
      el('path', { d, fill: REASON_COLORS[r] || COLORS.dim, opacity: 0.75 }, failures.svg);
      base = top;
    }
    if (hoverIdx >= 0) drawHoverGuide(failures.svg, xFor(samples[hoverIdx]), yFor, ceil);
  }

  // ---- REQUEST TRACE ----
  function renderTrace() {
    const s = samples[samples.length - 1];
    const trace = normalizeTrace(s?.trace);
    tracePanel.svg.style.display = 'none';
    tracePanel.empty.style.display = 'none';
    // Reuse the panel body as an HTML bar list (clear previous).
    let list = tracePanel.root.querySelector('.lf-trace-list');
    if (!list) {
      list = document.createElement('div');
      list.className = 'lf-trace-list';
      tracePanel.root.querySelector('.lf-chart-body').appendChild(list);
    }
    if (!trace) {
      tracePanel.big.textContent = 'n/a';
      tracePanel.unit.textContent = 'total ms';
      tracePanel.legend.innerHTML = '<span class="lf-ok-note">No request sampled yet.</span>';
      list.innerHTML = '<div class="lf-trace-empty">Waiting for traffic — a sampled request will appear here, split into waiting and working time per hop.</div>';
      return;
    }
    const waiting = trace.hops.reduce((a, h) => a + h.waiting, 0);
    const working = trace.hops.reduce((a, h) => a + h.working, 0);
    tracePanel.big.textContent = fmt(trace.totalMs);
    tracePanel.unit.textContent = 'total ms';
    tracePanel.legend.innerHTML =
      `<span><i style="background:${COLORS.faint}"></i>waiting ${fmtMs(waiting)}</span>
       <span><i style="background:linear-gradient(90deg, ${COLORS.teal}, ${COLORS.violet})"></i>working ${fmtMs(working)}</span>
       <span>${working >= waiting ? 'Almost all of this was real work.' : 'Most of this was queueing.'}</span>`;
    const maxHop = Math.max(1, ...trace.hops.map((h) => h.waiting + h.working));
    list.innerHTML = trace.hops.map((h) => {
      const wPct = (h.waiting / maxHop) * 100;
      const kPct = (h.working / maxHop) * 100;
      return `<div class="lf-trace-row">
        <span class="lf-trace-label">${esc(h.label)}</span>
        <span class="lf-trace-bar"><span class="lf-trace-wait" style="width:${wPct.toFixed(1)}%"></span><span class="lf-trace-work" style="width:${kPct.toFixed(1)}%"></span></span>
        <span class="lf-trace-val">${fmtMs(h.waiting + h.working)}</span>
      </div>`;
    }).join('');
  }

  function renderAll() {
    renderLatency(); renderThroughput(); renderFailures(); renderTrace();
  }

  // ---- hover: nearest sample, tooltip + legend follow ----
  function bindHover(panel) {
    const svg = panel.svg;
    svg.style.pointerEvents = 'auto';
    svg.addEventListener('mousemove', (e) => {
      if (!samples.length) return;
      const rect = svg.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * CHART_W;
      const frac = Math.min(1, Math.max(0, (px - PAD.l) / (CHART_W - PAD.l - PAD.r)));
      hoverIdx = Math.min(samples.length - 1, Math.round(frac * (samples.length - 1)));
      const p = samples[hoverIdx];
      renderAll();
      const tip = panel.tip;
      tip.hidden = false;
      tip.textContent = `p99 ${fmtMs(p.p99)} · goodput ${fmtRate(p.goodput)} · lost ${fmtRate(p.lost)}`;
      tip.style.left = `${Math.min(78, Math.max(2, frac * 100))}%`;
    });
    svg.addEventListener('mouseleave', () => { hoverIdx = -1; panel.tip.hidden = true; renderAll(); });
    // Keyboard: focus the svg and use arrow keys to step through samples.
    svg.setAttribute('tabindex', '0');
    svg.addEventListener('keydown', (e) => {
      if (!samples.length) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        hoverIdx = hoverIdx < 0 ? samples.length - 1 : Math.min(samples.length - 1, Math.max(0, hoverIdx + (e.key === 'ArrowRight' ? 1 : -1)));
        svg.setAttribute('aria-label', `Sample ${hoverIdx + 1} of ${samples.length}: p99 ${fmtMs(samples[hoverIdx].p99)}, goodput ${fmtRate(samples[hoverIdx].goodput)}`);
        renderAll();
      }
    });
  }
  panels.forEach(bindHover);

  // ---- public API ----
  function pushSample(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return;
    const t = Number(snapshot.now ?? snapshot.t ?? Date.now());
    const failures = { ...(snapshot.failuresByReason || snapshot.failures || {}) };
    for (const k of Object.keys(failures)) failures[k] = Number(failures[k]) || 0;
    samples.push({
      t,
      offered: Number(snapshot.offered) || 0,
      goodput: Number(snapshot.goodput) || 0,
      lost: Number(snapshot.lost) || 0,
      p50: Number(snapshot.p50) || 0,
      p95: Number(snapshot.p95) || 0,
      p99: Number(snapshot.p99) || 0,
      failures,
      trace: snapshot.trace ?? snapshot.sampleTrace ?? null,
    });
    while (samples.length > MAX_POINTS) samples.shift();
    while (samples.length && samples[0].t < t - WINDOW_MS) samples.shift();
    renderAll();
  }

  function pinRun() {
    pinned = samples.map((s) => ({ ...s, failures: { ...s.failures } }));
    renderAll();
    return pinned.length;
  }
  function unpin() { pinned = null; renderAll(); }

  renderAll(); // empty state on first paint
  return { pushSample, pinRun, unpin };
}
