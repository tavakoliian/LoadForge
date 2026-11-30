// LoadForge — Canvas (Agent 2)
// Hand-rolled SVG topology canvas. No dependencies, no build step.
// Brand: dark elegant (#0A0F1E), teal -> violet accent. 
//
// Usage:
//   import { createCanvas } from './canvas.js';
//   const canvas = createCanvas(container, {
//     onSelect(id), onMove(id, x, y), onConnect(fromId, toId),
//     onDelete(id), onRename(id, label), onDuplicate(id), onZoomChange(percent),
//   });
//   canvas.render(design);        // design: {version, nodes:[], edges:[], seed}
//   canvas.updateLive(snapshot);  // snapshot: {now, offered, goodput, lost, failingPct,
//                                 //   p50, p95, p99, nodes:[{id,busyPct,p99,waiting,...}],
//                                 //   edges:[{id,from,to,rate,cut,failingPct?}]}
// Node size: 208 x 100 (world units). Positions are design x/y (top-left).

const SVG_NS = 'http://www.w3.org/2000/svg';

// Group colours — LoadForge palette (distinct from the original site).
export const GROUP_COLORS = {
  Traffic: '#8B5CF6',
  Compute: '#2DD4BF',
  Data: '#60A5FA',
  Stores: '#FBBF24',
  Messaging: '#F472B6',
  Control: '#FB923C',
  Annotate: '#94A3B8',
};

const KIND_GROUP = {
  client: 'Traffic', lb: 'Traffic', cdn: 'Traffic', edgecompute: 'Traffic',
  service: 'Compute', worker: 'Compute', queue: 'Compute', retryqueue: 'Compute', transcoder: 'Compute',
  db: 'Data', cache: 'Data', writebehind: 'Data', replica: 'Data', shard: 'Data',
  objectstore: 'Stores', searchindex: 'Stores', timeseriesdb: 'Stores', graphdb: 'Stores',
  vectordb: 'Stores', coldstorage: 'Stores',
  streambroker: 'Messaging', pubsub: 'Messaging', websocket: 'Messaging', lambda: 'Messaging', cron: 'Messaging',
  ratelimiter: 'Control', loadshedder: 'Control', breaker: 'Control', bulkhead: 'Control',
  autoscaler: 'Control', region: 'Control', apigateway: 'Control', sidecar: 'Control',
};

const KIND_LABEL = {
  client: 'Client', lb: 'Load Balancer', cdn: 'CDN', edgecompute: 'Edge Compute',
  service: 'Service', worker: 'Worker', queue: 'Queue', retryqueue: 'Retry Queue', transcoder: 'Transcoder',
  db: 'Database', cache: 'Cache', writebehind: 'Write-behind Cache', replica: 'Read Replicas', shard: 'Sharded Store',
  objectstore: 'Object Storage', searchindex: 'Search Index', timeseriesdb: 'Time-series DB',
  graphdb: 'Graph DB', vectordb: 'Vector DB', coldstorage: 'Cold Storage',
  streambroker: 'Stream Broker', pubsub: 'Pub/Sub Topic', websocket: 'WebSocket Gateway',
  lambda: 'Serverless Function', cron: 'Scheduled Job',
  ratelimiter: 'Rate Limiter', loadshedder: 'Load Shedder', breaker: 'Circuit Breaker',
  bulkhead: 'Bulkhead', autoscaler: 'Autoscaler', region: 'Region',
  apigateway: 'API Gateway', sidecar: 'Sidecar Proxy',
};

// Short badge initials per kind (drawn, not emoji).
const KIND_BADGE = {
  client: 'CL', lb: 'LB', cdn: 'CD', edgecompute: 'EC', service: 'SV', worker: 'WK',
  queue: 'QU', retryqueue: 'RQ', transcoder: 'TC', db: 'DB', cache: 'CA',
  writebehind: 'WB', replica: 'RR', shard: 'SH', objectstore: 'OB', searchindex: 'SI',
  timeseriesdb: 'TS', graphdb: 'GR', vectordb: 'VC', coldstorage: 'CS',
  streambroker: 'SB', pubsub: 'PS', websocket: 'WS', lambda: 'λ', cron: 'CR',
  ratelimiter: 'RL', loadshedder: 'LS', breaker: 'CB', bulkhead: 'BH',
  autoscaler: 'AS', region: 'RG', apigateway: 'GW', sidecar: 'SC',
};

// Dot colours by request outcome.
export const DOT_COLORS = {
  ok: '#5EEAD4',        // got through — bright teal so flow is visible
  failed: '#FB7185',    // failed
  retry: '#FBBF24',     // tried again — drawn as a ring
  lost: '#60A5FA',      // lost on the wire
  refused: '#A78BFA',   // turned away at the door
  pending: '#64748B',   // no answer yet (smaller)
};

const NODE_W = 208;
const NODE_H = 100;
export const MIN_ZOOM_PERCENT = 20;
export const MAX_ZOOM_PERCENT = 300;

function el(tag, attrs = {}, parent) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    n.setAttribute(k, String(v));
  }
  if (parent) parent.appendChild(n);
  return n;
}

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function groupOf(kind) { return KIND_GROUP[kind] || 'Compute'; }
function groupColor(kind) { return GROUP_COLORS[groupOf(kind)]; }
function labelOf(node) { return node.label || KIND_LABEL[node.kind] || node.kind; }

function edgePathD(from, to) {
  const x1 = from.x + NODE_W, y1 = from.y + NODE_H / 2;
  const x2 = to.x, y2 = to.y + NODE_H / 2;
  const dx = Math.max(40, Math.abs(x2 - x1) / 2);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

function pickOutcome(failingPct = 0) {
  const r = Math.random();
  const f = Math.min(0.45, (failingPct || 0) / 100);
  if (r < f * 0.55) return 'failed';
  if (r < f * 0.75) return 'retry';
  if (r < f * 0.9) return 'refused';
  if (r < f) return 'lost';
  if (r > 0.985) return 'pending';
  if (r > 0.96) return 'retry';
  return 'ok';
}

export function createCanvas(container, callbacks = {}) {
  const cb = {
    onSelect: callbacks.onSelect || (() => {}),
    onMove: callbacks.onMove || (() => {}),
    onConnect: callbacks.onConnect || (() => {}),
    onDelete: callbacks.onDelete || (() => {}),
    onDeleteEdge: callbacks.onDeleteEdge || (() => {}),
    onRename: callbacks.onRename || (() => {}),
    onDuplicate: callbacks.onDuplicate || (() => {}),
    onZoomChange: callbacks.onZoomChange || (() => {}),
  };

  container.classList.add('lf-canvas-host');
  container.innerHTML = '';

  // ---- DOM shell -------------------------------------------------------
  const wrap = document.createElement('div');
  wrap.className = 'lf-canvas-wrap';
  container.appendChild(wrap);

  const svg = el('svg', { class: 'lf-canvas-svg', width: '100%', height: '100%' });
  wrap.appendChild(svg);

  const defs = el('defs', {}, svg);
  const filter = el('filter', { id: 'lf-node-shadow', x: '-20%', y: '-20%', width: '140%', height: '140%' }, defs);
  el('feDropShadow', { dx: 0, dy: 6, stdDeviation: 10, 'flood-color': '#000000', 'flood-opacity': 0.45 }, filter);
  const gridPattern = el('pattern', { id: 'lf-grid', width: 28, height: 28, patternUnits: 'userSpaceOnUse' }, defs);
  el('circle', { cx: 1.5, cy: 1.5, r: 1.5, fill: '#1E293B' }, gridPattern);

  // World: grid rect + edges + temp edge + marquee + nodes, all under one viewport <g>.
  const viewport = el('g', { class: 'lf-viewport' }, svg);
  el('rect', { x: -5000, y: -5000, width: 10000, height: 10000, fill: 'url(#lf-grid)' }, viewport);
  const edgeLayer = el('g', { class: 'lf-edges' }, viewport);
  const tempEdge = el('path', { class: 'lf-edge-temp', fill: 'none', stroke: '#2DD4BF', 'stroke-width': 2, 'stroke-dasharray': '6 5', visibility: 'hidden' }, viewport);
  const dotLayer = el('g', { class: 'lf-dots', 'pointer-events': 'none' }, viewport);
  const nodeLayer = el('g', { class: 'lf-nodes' }, viewport);
  const marqueeRect = el('rect', { class: 'lf-marquee', fill: 'rgba(45,212,191,0.12)', stroke: '#2DD4BF', 'stroke-width': 1, 'stroke-dasharray': '4 3', visibility: 'hidden' }, viewport);

  // ---- Overlay controls -------------------------------------------------
  const keyBtn = document.createElement('button');
  keyBtn.type = 'button';
  keyBtn.className = 'lf-key-btn';
  keyBtn.textContent = 'Key';
  keyBtn.title = 'Legend — what the moving dots mean';
  wrap.appendChild(keyBtn);

  const legend = document.createElement('div');
  legend.className = 'lf-legend';
  legend.hidden = true;
  legend.innerHTML = `
    <div class="lf-legend-title">What the dots mean</div>
    <div class="lf-legend-row"><span class="lf-dot" style="background:${DOT_COLORS.ok}"></span>Got through</div>
    <div class="lf-legend-row"><span class="lf-dot" style="background:${DOT_COLORS.failed}"></span>Failed</div>
    <div class="lf-legend-row"><span class="lf-dot lf-dot-ring" style="border-color:${DOT_COLORS.retry}"></span>Tried again</div>
    <div class="lf-legend-row"><span class="lf-dot" style="background:${DOT_COLORS.lost}"></span>Lost on the wire</div>
    <div class="lf-legend-row"><span class="lf-dot" style="background:${DOT_COLORS.refused}"></span>Turned away at the door</div>
    <div class="lf-legend-row"><span class="lf-dot lf-dot-small" style="background:${DOT_COLORS.pending}"></span>No answer yet</div>
    <div class="lf-legend-note">Busier connections carry more dots. Zoom in for the exact rate.</div>`;
  wrap.appendChild(legend);
  keyBtn.addEventListener('click', (e) => { e.stopPropagation(); legend.hidden = !legend.hidden; });

  // Inline rename input (HTML overlay, positioned over the node label).
  const renameInput = document.createElement('input');
  renameInput.className = 'lf-rename-input';
  renameInput.hidden = true;
  wrap.appendChild(renameInput);

  // ---- State ------------------------------------------------------------
  let design = { version: 1, nodes: [], edges: [], seed: 1 };
  let didAutoCenter = false;
  let view = { x: 40, y: 40, k: 1 };
  let lastZoomPercent;
  let selection = new Set();
  let liveById = new Map();       // nodeId -> snapshot node
  let edgeLiveById = new Map();   // edgeId -> snapshot edge
  let sparkHistory = new Map();   // nodeId -> [busyPct...] (max 32)
  let dots = [];                  // {edgeId, t, outcome, speed}
  let edgePaths = new Map();      // edgeId -> {pathEl, len, isClient, ...}
  let nodeEls = new Map();        // nodeId -> {g, liveEls:{...}}
  let rafId = 0;
  let lastFrame = 0;
  let destroyed = false;

  // Drag / connect / marquee state
  let drag = null;      // {mode:'node'|'pan'|'marquee'|'connect', ...}
  let altCopyDone = false;
  let connectTargetId = null; // node currently highlighted as a drop target

  function setConnectTarget(id) {
    if (connectTargetId === id) return;
    if (connectTargetId) nodeEls.get(connectTargetId)?.g?.classList.remove('lf-connect-target');
    connectTargetId = id;
    if (id) nodeEls.get(id)?.g?.classList.add('lf-connect-target');
  }

  // ---- View helpers ------------------------------------------------------
  function applyView() {
    viewport.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);
    const percent = Math.round(view.k * 100);
    if (percent !== lastZoomPercent) {
      lastZoomPercent = percent;
      cb.onZoomChange(percent);
    }
  }

  function screenToWorld(clientX, clientY) {
    const r = svg.getBoundingClientRect();
    return { x: (clientX - r.left - view.x) / view.k, y: (clientY - r.top - view.y) / view.k };
  }

  function worldToScreen(wx, wy) {
    return { x: wx * view.k + view.x, y: wy * view.k + view.y };
  }

  function zoomAt(px, py, scale) {
    const k2 = Math.min(MAX_ZOOM_PERCENT / 100, Math.max(MIN_ZOOM_PERCENT / 100, scale));
    if (k2 === view.k) return;
    view.x = px - ((px - view.x) / view.k) * k2;
    view.y = py - ((py - view.y) / view.k) * k2;
    view.k = k2;
    applyView();
  }

  function setZoom(percent) {
    const { width, height } = svg.getBoundingClientRect();
    zoomAt(width / 2, height / 2, percent / 100);
  }

  function centerDiagram({ fitToScreen = false } = {}) {
    const nodes = design.nodes || [];
    if (!nodes.length) { view = { x: 40, y: 40, k: 1 }; applyView(); return; }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + NODE_W); maxY = Math.max(maxY, n.y + NODE_H);
    }
    const { width, height } = svg.getBoundingClientRect();
    const diagramWidth = maxX - minX;
    const diagramHeight = maxY - minY;
    if (fitToScreen) {
      const pad = 60;
      const fitScale = Math.min((width - pad * 2) / Math.max(1, diagramWidth), (height - pad * 2) / Math.max(1, diagramHeight));
      view.k = Math.min(1.6, Math.max(MIN_ZOOM_PERCENT / 100, fitScale));
    }
    view.x = (width - diagramWidth * view.k) / 2 - minX * view.k;
    view.y = (height - diagramHeight * view.k) / 2 - minY * view.k;
    applyView();
  }

  function fit() { centerDiagram({ fitToScreen: true }); }

  function setSelection(ids, { notify = true } = {}) {
    selection = new Set(ids);
    for (const [id, parts] of nodeEls) {
      parts.g.classList.toggle('lf-selected', selection.has(id));
    }
    if (notify && selection.size === 1) cb.onSelect([...selection][0]);
    else if (notify && selection.size === 0) cb.onSelect(null);
  }

  // ---- Rendering ---------------------------------------------------------
  function connectedIds() {
    const s = new Set();
    for (const e of design.edges || []) { s.add(e.from); s.add(e.to); }
    return s;
  }

  function nodeById(id) { return (design.nodes || []).find((n) => n.id === id); }

  function sparkPath(values, w, h) {
    if (!values || values.length < 2) return '';
    const max = Math.max(10, ...values);
    const step = w / Math.max(1, values.length - 1);
    return values.map((v, i) => `${i === 0 ? 'M' : 'L'} ${(i * step).toFixed(1)} ${(h - (v / max) * h).toFixed(1)}`).join(' ');
  }

  function renderNode(n) {
    const color = groupColor(n.kind);
    const live = liveById.get(n.id);
    const g = el('g', { class: 'lf-node', transform: `translate(${n.x} ${n.y})`, 'data-id': n.id });
    if (selection.has(n.id)) g.classList.add('lf-selected');

    const isConnected = connectedIds().has(n.id);
    const busy = live?.busyPct ?? 0;
    const danger = busy >= 95 || (live?.failingPct ?? 0) >= 50;

    el('rect', {
      class: 'lf-node-card', x: 0, y: 0, width: NODE_W, height: NODE_H, rx: 16,
      fill: '#151F36', stroke: danger ? '#FB7185' : color, 'stroke-width': danger ? 2 : 1.5,
      filter: 'url(#lf-node-shadow)',
    }, g);

    // Top accent strip.
    el('rect', { x: 0, y: 0, width: NODE_W, height: 4, rx: 2, fill: color, opacity: 0.9 }, g);

    // Icon badge.
    el('rect', { x: 12, y: 14, width: 30, height: 30, rx: 9, fill: color, opacity: 0.22, stroke: color, 'stroke-width': 1 }, g);
    const badge = el('text', { x: 27, y: 34, 'text-anchor': 'middle', class: 'lf-node-badge', fill: color }, g);
    badge.textContent = KIND_BADGE[n.kind] || '··';

    // Name (truncated by SVG textLength handling in CSS via title).
    const name = el('text', { x: 50, y: 26, class: 'lf-node-name', fill: '#E6EAF2' }, g);
    name.textContent = labelOf(n).length > 22 ? labelOf(n).slice(0, 21) + '…' : labelOf(n);
    const kindText = el('text', { x: 50, y: 40, class: 'lf-node-kind', fill: '#93A0B8' }, g);
    kindText.textContent = KIND_LABEL[n.kind] || n.kind;

    // Fresh-node red dot until connected.
    if (!isConnected) {
      el('circle', { class: 'lf-fresh-dot', cx: NODE_W - 12, cy: 12, r: 5, fill: '#FB7185', stroke: '#0A0F1E', 'stroke-width': 2 }, g);
    }

    // Sparkline (busy history).
    const hist = sparkHistory.get(n.id) || [];
    const spark = el('path', { class: 'lf-spark', d: sparkPath(hist, NODE_W - 24, 18), fill: 'none', stroke: color, 'stroke-width': 1.5, opacity: 0.85, transform: `translate(12 48)` }, g);

    // Three live lines.
    const line1 = el('text', { x: 12, y: 82, class: 'lf-node-live', fill: '#E6EAF2' }, g);
    const line2 = el('text', { x: 12, y: 95, class: 'lf-node-live lf-node-live-dim', fill: '#93A0B8' }, g);
    // Utilisation bar under the card.
    el('rect', { x: 12, y: NODE_H - 2, width: NODE_W - 24, height: 3, rx: 1.5, fill: '#232F4D' }, g);
    const utilBar = el('rect', {
      x: 12, y: NODE_H - 2, width: Math.max(0, (NODE_W - 24) * Math.min(1, busy / 100)), height: 3, rx: 1.5,
      fill: busy >= 95 ? '#FB7185' : busy >= 70 ? '#FBBF24' : '#34D399',
    }, g);

    // Output port (right edge) — drag from here to connect. The visible dot
    // is small, so a larger invisible halo around it is the real grab target:
    // at fit zoom the dot alone would be only a few screen pixels wide.
    el('circle', {
      class: 'lf-port-hit', cx: NODE_W, cy: NODE_H / 2, r: 20,
      fill: 'transparent', 'data-port': n.id,
    }, g);
    const port = el('circle', {
      class: 'lf-port', cx: NODE_W, cy: NODE_H / 2, r: 8,
      fill: '#0A0F1E', stroke: color, 'stroke-width': 2.5, 'data-port': n.id,
    }, g);

    const parts = { g, spark, line1, line2, utilBar, port };
    nodeEls.set(n.id, parts);
    nodeLayer.appendChild(g);
    refreshNodeLive(n.id);
    return parts;
  }

  function refreshNodeLive(id) {
    const parts = nodeEls.get(id);
    const n = nodeById(id);
    if (!parts || !n) return;
    const live = liveById.get(id);
    const hist = sparkHistory.get(id) || [];
    parts.spark.setAttribute('d', sparkPath(hist, NODE_W - 24, 18));
    const busy = live?.busyPct ?? 0;
    const p99 = live?.p99 ?? 0;
    const waiting = live?.waiting ?? 0;
    if (n.kind === 'client') {
      const sent = live?.sent ?? live?.rate ?? 0;
      const failing = live?.failingPct ?? 0;
      parts.line1.textContent = `${fmtNum(sent)}/s sent  ·  ${fmtNum(p99)}ms p99`;
      parts.line2.textContent = `${fmtNum(failing)}% failing  ·  ${fmtNum(waiting)} waiting`;
    } else if (n.kind === 'cache' || n.kind === 'cdn') {
      const hit = live?.hitRate ?? n.hitRate ?? 0;
      parts.line1.textContent = `${fmtNum(hit)}% hit  ·  ${fmtNum(p99)}ms p99`;
      parts.line2.textContent = `${fmtNum(busy)}% busy  ·  ${fmtNum(waiting)} waiting`;
    } else if (n.kind === 'breaker') {
      parts.line1.textContent = `${live?.breakerState || 'closed'} circuit  ·  ${live?.trips ?? 0} trips`;
      parts.line2.textContent = `${fmtNum(live?.depFailPct ?? 0)}% dep fails  ·  ${fmtNum(p99)}ms p99`;
    } else if (n.kind === 'ratelimiter') {
      parts.line1.textContent = `${fmtNum(live?.refused ?? 0)}/s refused  ·  ${fmtNum(live?.admitted ?? 0)}/s admitted`;
      parts.line2.textContent = `${fmtNum(live?.tokens ?? 0)} tokens  ·  ${fmtNum(p99)}ms p99`;
    } else if (n.kind === 'queue' || n.kind === 'retryqueue') {
      const depth = live?.queueDepth ?? waiting;
      parts.line1.textContent = `${fmtNum((depth / Math.max(1, n.queueLimit || 5000)) * 100)}% full  ·  ${fmtNum(depth)} waiting`;
      parts.line2.textContent = `${fmtNum(busy)}% busy  ·  ${fmtNum(p99)}ms p99`;
    } else if (n.kind === 'autoscaler') {
      parts.line1.textContent = `${fmtNum(busy)}% watching  ·  ${live?.instances ?? n.instances ?? 1}/${n.instances ?? 1} running`;
      parts.line2.textContent = `${live?.scaling || 'steady'}  ·  ${fmtNum(p99)}ms p99`;
    } else {
      parts.line1.textContent = `${fmtNum(busy)}% busy  ·  ${fmtNum(p99)}ms p99`;
      parts.line2.textContent = `${fmtNum(waiting)} waiting  ·  ${fmtNum(live?.queueDepth ?? 0)} queued`;
    }
    parts.utilBar.setAttribute('width', String(Math.max(0, (NODE_W - 24) * Math.min(1, busy / 100))));
    parts.utilBar.setAttribute('fill', busy >= 95 ? '#FB7185' : busy >= 70 ? '#FBBF24' : '#34D399');
  }

  function fmtNum(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return '0';
    if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    if (Math.abs(n - Math.round(n)) < 0.01) return String(Math.round(n));
    return n.toFixed(1);
  }

  function renderEdges() {
    edgeLayer.innerHTML = '';
    dotLayer.innerHTML = '';
    edgePaths.clear();
    for (const e of design.edges || []) {
      const from = nodeById(e.from);
      const to = nodeById(e.to);
      if (!from || !to) continue;
      const d = edgePathD(from, to);
      // One group per edge: visible path + fat invisible hit path (a 2.5px
      // line is almost impossible to hover precisely) + rate label + the
      // red delete button that appears on hover.
      const grp = el('g', { class: 'lf-edge-group', 'data-edge': e.id }, edgeLayer);
      const path = el('path', { class: 'lf-edge', d, fill: 'none', stroke: '#7C8DB0', 'stroke-width': 2.5 }, grp);
      const len = path.getTotalLength();
      const mid = path.getPointAtLength(len / 2);
      const label = el('g', { class: 'lf-edge-label', transform: `translate(${mid.x} ${mid.y - 10})` }, grp);
      const text = el('text', { 'text-anchor': 'middle', class: 'lf-edge-rate', fill: '#93A0B8' }, label);
      const hitPath = el('path', {
        class: 'lf-edge-hit', d, fill: 'none', stroke: '#FFFFFF', 'stroke-opacity': 0,
        'stroke-width': 16, 'pointer-events': 'stroke', 'data-edge-hit': e.id,
      }, grp);
      const delBtn = el('g', {
        class: 'lf-edge-delete', transform: `translate(${mid.x} ${mid.y})`,
        visibility: 'hidden', 'data-edge-del': e.id,
      }, grp);
      el('circle', { r: 12, fill: '#DC2626', stroke: '#FFFFFF', 'stroke-width': 1.5 }, delBtn);
      const x = el('text', { 'text-anchor': 'middle', y: 5, class: 'lf-edge-del-x', fill: '#FFFFFF' }, delBtn);
      x.textContent = '×';
      // Keep handles so updateLive can refresh the label without a full render.
      const parts = { pathEl: path, hitPath, len, fromClient: from.kind === 'client', labelText: text, delBtn };
      edgePaths.set(e.id, parts);
      refreshEdgeLive(e.id, parts);
    }
    // Prune dots for removed edges.
    dots = dots.filter((dot) => edgePaths.has(dot.edgeId));
  }

  // Show the red × on the hovered edge only; hide it everywhere else.
  function showEdgeDelete(edgeId) {
    for (const p of edgePaths.values()) {
      if (p.delBtn) p.delBtn.setAttribute('visibility', p === edgePaths.get(edgeId) ? 'visible' : 'hidden');
    }
  }
  function hideEdgeDeletes() { showEdgeDelete(null); }

  function render(nextDesign) {
    if (nextDesign) design = nextDesign;
    nodeLayer.innerHTML = '';
    nodeEls.clear();
    renderEdges();
    for (const n of design.nodes || []) renderNode(n);
    applyView();
    if (!didAutoCenter && (design.nodes || []).length) {
      didAutoCenter = true;
      requestAnimationFrame(() => centerDiagram());
    }
  }

  // ---- Live updates ------------------------------------------------------
  function refreshEdgeLive(id, parts) {
    const live = edgeLiveById.get(id);
    const cut = parts.fromClient && live?.cut;
    const failing = live?.failingPct ?? 0;
    if (parts.fromClient) {
      parts.labelText.textContent = `${cut ? 'Cut · ' : ''}${live?.rate ?? 0} RPS`;
      parts.labelText.setAttribute('fill', cut ? '#FB7185' : '#93A0B8');
      parts.pathEl.setAttribute('stroke-dasharray', cut ? '6 5' : 'none');
    } else {
      parts.labelText.textContent = live?.rate != null ? `${fmtNum(live.rate)}/s` : '';
    }
    parts.pathEl.setAttribute('stroke', cut || failing >= 50 ? '#FB7185' : failing >= 10 ? '#FBBF24' : '#7C8DB0');
  }

  function updateConnectionCuts(edges) {
    for (const edge of edges) {
      if (edge.cut === (edgeLiveById.get(edge.id)?.cut ?? false)) continue;
      edgeLiveById.set(edge.id, edge);
      const parts = edgePaths.get(edge.id);
      if (parts) refreshEdgeLive(edge.id, parts);
    }
  }

  function updateLive(snapshot) {
    if (!snapshot) return;
    const nodes = snapshot.nodes || [];
    for (const sn of nodes) {
      liveById.set(sn.id, sn);
      const hist = sparkHistory.get(sn.id) || [];
      hist.push(sn.busyPct ?? 0);
      if (hist.length > 32) hist.shift();
      sparkHistory.set(sn.id, hist);
      refreshNodeLive(sn.id);
    }
    edgeLiveById = new Map((snapshot.edges || []).map((se) => [se.id, se]));
    for (const [id, parts] of edgePaths) refreshEdgeLive(id, parts);
  }

  // ---- Animation loop (moving dots) --------------------------------------
  function animates(id, parts) {
    return !parts.fromClient || edgeLiveById.get(id)?.rate > 0;
  }

  function frame(ts) {
    if (destroyed) return;
    rafId = requestAnimationFrame(frame);
    const dt = Math.min(100, ts - (lastFrame || ts));
    lastFrame = ts;
    // Spawn dots from measured Client flow or the downstream animation.
    for (const [id, p] of edgePaths) {
      if (!animates(id, p)) continue;
      const live = edgeLiveById.get(id);
      const rate = live?.rate ?? 0;
      const spawnPerSec = Math.min(10, Math.max(1, rate / 12));
      if (Math.random() < (spawnPerSec * dt) / 1000) {
        dots.push({ edgeId: id, t: 0, outcome: pickOutcome(live?.failingPct ?? 0), speed: 0.6 + Math.random() * 0.4 });
      }
    }
    if (dots.length > 220) dots.splice(0, dots.length - 220);
    // Advance + redraw dots.
    dotLayer.innerHTML = '';
    dots = dots.filter((dot) => {
      dot.t += (dot.speed * dt) / 1000;
      if (dot.t >= 1) return false;
      const p = edgePaths.get(dot.edgeId);
      if (!p || !animates(dot.edgeId, p)) return false;
      const pt = p.pathEl.getPointAtLength(dot.t * p.len);
      const color = DOT_COLORS[dot.outcome] || DOT_COLORS.ok;
      if (dot.outcome === 'retry') {
        el('circle', { cx: pt.x, cy: pt.y, r: 6.5, fill: 'none', stroke: color, 'stroke-width': 2 }, dotLayer);
        el('circle', { cx: pt.x, cy: pt.y, r: 3, fill: color }, dotLayer);
      } else {
        el('circle', { cx: pt.x, cy: pt.y, r: dot.outcome === 'pending' ? 2.5 : 4, fill: color }, dotLayer);
      }
      return true;
    });
  }

  // ---- Pointer interaction ------------------------------------------------
  function nodeAtPoint(clientX, clientY) {
    // Hit-test in WORLD coordinates (the viewport <g> carries the pan/zoom
    // transform, so the raw SVG CTM must NOT be used here — it ignores that
    // transform and the drop target was missed whenever the view was zoomed
    // or panned, i.e. almost always).
    const loc = screenToWorld(clientX, clientY);
    const nodes = [...(design.nodes || [])].reverse();
    for (const n of nodes) {
      if (loc.x >= n.x && loc.x <= n.x + NODE_W && loc.y >= n.y && loc.y <= n.y + NODE_H) return n;
    }
    return null;
  }

  function onPointerDown(e) {
    if (e.target === renameInput) return;
    // Clicking the red × on an edge deletes that edge — never start a pan.
    if (e.target.closest && e.target.closest('.lf-edge-delete')) return;
    legend.hidden = true;
    hideEdgeDeletes();
    const world = screenToWorld(e.clientX, e.clientY);

    // Output port? Start a connection drag.
    const portEl = e.target.closest ? e.target.closest('[data-port]') : null;
    if (portEl) {
      const fromId = portEl.getAttribute('data-port');
      const fromNode = nodeById(fromId);
      drag = { mode: 'connect', fromId, startWorld: world };
      // Draw the temp line immediately from the port to the cursor, so the
      // user sees the connection being drawn from the very first pixel.
      if (fromNode) {
        const x1 = fromNode.x + NODE_W, y1 = fromNode.y + NODE_H / 2;
        tempEdge.setAttribute('d', `M ${x1} ${y1} L ${world.x} ${world.y}`);
      }
      tempEdge.setAttribute('visibility', 'visible');
      svg.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }

    const nodeEl = e.target.closest ? e.target.closest('.lf-node') : null;
    if (nodeEl) {
      const id = nodeEl.getAttribute('data-id');
      const node = nodeById(id);
      if (!node) return;
      if (e.shiftKey) {
        const next = new Set(selection);
        if (next.has(id)) next.delete(id); else next.add(id);
        setSelection([...next]);
      } else if (!selection.has(id)) {
        setSelection([id]);
      }
      drag = {
        mode: 'node', id, startWorld: world,
        orig: { x: node.x, y: node.y },
        moved: false, alt: e.altKey,
      };
      altCopyDone = false;
      svg.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }

    // Background: Shift+drag = marquee, otherwise pan.
    if (e.shiftKey) {
      drag = { mode: 'marquee', startWorld: world, curWorld: world };
      marqueeRect.setAttribute('visibility', 'visible');
    } else {
      drag = { mode: 'pan', startClient: { x: e.clientX, y: e.clientY }, startView: { ...view } };
    }
    svg.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e) {
    if (!drag) return;
    const world = screenToWorld(e.clientX, e.clientY);

    if (drag.mode === 'node') {
      const dx = world.x - drag.startWorld.x;
      const dy = world.y - drag.startWorld.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
      if (!drag.moved) return;
      // Alt+Drag: duplicate once, then drag the copy.
      if (drag.alt && !altCopyDone) {
        altCopyDone = true;
        const newId = cb.onDuplicate(drag.id);
        if (typeof newId === 'string' && nodeById(newId)) {
          drag.id = newId;
          drag.orig = { x: nodeById(newId).x, y: nodeById(newId).y };
          setSelection([newId], { notify: false });
        }
      }
      const ids = selection.has(drag.id) && selection.size > 1 ? [...selection] : [drag.id];
      for (const id of ids) {
        const n = nodeById(id);
        if (!n) continue;
        const base = id === drag.id ? drag.orig : { x: n.x, y: n.y };
        // For multi-select, move each node by the same delta from its drag-start pos.
        if (!drag.startPos) drag.startPos = new Map(ids.map((i) => [i, { x: nodeById(i).x, y: nodeById(i).y }]));
        const start = drag.startPos.get(id) || base;
        n.x = Math.round(start.x + dx);
        n.y = Math.round(start.y + dy);
        const parts = nodeEls.get(id);
        if (parts) parts.g.setAttribute('transform', `translate(${n.x} ${n.y})`);
      }
      renderEdges();
      return;
    }

    if (drag.mode === 'pan') {
      view.x = drag.startView.x + (e.clientX - drag.startClient.x);
      view.y = drag.startView.y + (e.clientY - drag.startClient.y);
      applyView();
      return;
    }

    if (drag.mode === 'marquee') {
      drag.curWorld = world;
      const x = Math.min(drag.startWorld.x, world.x);
      const y = Math.min(drag.startWorld.y, world.y);
      marqueeRect.setAttribute('x', x);
      marqueeRect.setAttribute('y', y);
      marqueeRect.setAttribute('width', Math.abs(world.x - drag.startWorld.x));
      marqueeRect.setAttribute('height', Math.abs(world.y - drag.startWorld.y));
      return;
    }

    if (drag.mode === 'connect') {
      const from = nodeById(drag.fromId);
      if (!from) return;
      const x1 = from.x + NODE_W, y1 = from.y + NODE_H / 2;
      // Snap to the hovered node (and highlight it) so the user can see
      // exactly which component the connection will land on.
      const target = nodeAtPoint(e.clientX, e.clientY);
      const snap = target && target.id !== drag.fromId ? target : null;
      setConnectTarget(snap ? snap.id : null);
      const ex = snap ? snap.x : world.x;
      const ey = snap ? snap.y + NODE_H / 2 : world.y;
      const dx = Math.max(40, Math.abs(ex - x1) / 2);
      tempEdge.setAttribute('d', `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${ex - dx} ${ey}, ${ex} ${ey}`);
    }
  }

  function onPointerUp(e) {
    if (!drag) return;
    const d = drag;
    drag = null;
    tempEdge.setAttribute('visibility', 'hidden');
    marqueeRect.setAttribute('visibility', 'hidden');
    setConnectTarget(null);

    if (d.mode === 'node') {
      if (d.moved) {
        const ids = selection.has(d.id) && selection.size > 1 ? [...selection] : [d.id];
        for (const id of ids) {
          const n = nodeById(id);
          if (n) cb.onMove(id, n.x, n.y);
        }
        renderEdges();
      }
      return;
    }
    if (d.mode === 'marquee') {
      const world = screenToWorld(e.clientX, e.clientY);
      const x1 = Math.min(d.startWorld.x, world.x), x2 = Math.max(d.startWorld.x, world.x);
      const y1 = Math.min(d.startWorld.y, world.y), y2 = Math.max(d.startWorld.y, world.y);
      const hit = (design.nodes || []).filter((n) =>
        n.x + NODE_W >= x1 && n.x <= x2 && n.y + NODE_H >= y1 && n.y <= y2).map((n) => n.id);
      setSelection(hit);
      return;
    }
    if (d.mode === 'connect') {
      const target = nodeAtPoint(e.clientX, e.clientY);
      if (target && target.id !== d.fromId) {
        const exists = (design.edges || []).some((ed) => ed.from === d.fromId && ed.to === target.id);
        if (!exists) cb.onConnect(d.fromId, target.id);
      }
    }

    // Only a click that started on the background can clear selection.
    if (d.mode === 'pan' && Math.hypot(e.clientX - d.startClient.x, e.clientY - d.startClient.y) < 4) {
      setSelection([]);
    }
  }

  svg.addEventListener('pointerdown', onPointerDown);
  svg.addEventListener('pointermove', onPointerMove);
  svg.addEventListener('pointerup', onPointerUp);
  svg.addEventListener('pointercancel', () => { drag = null; setConnectTarget(null); tempEdge.setAttribute('visibility', 'hidden'); marqueeRect.setAttribute('visibility', 'hidden'); });

  // Hovering a connection shows its red × (delete) button directly beneath the
  // pointer, so it is easy to click. Hit-testing uses the edge geometry (not DOM
  // hover) because the button sits under the cursor and would otherwise count as
  // "hovering" the edge itself and never disappear.
  const hoverPoint = svg.createSVGPoint();
  svg.addEventListener('pointermove', (e) => {
    if (drag) { hideEdgeDeletes(); return; }
    const w = screenToWorld(e.clientX, e.clientY);
    hoverPoint.x = w.x; hoverPoint.y = w.y;
    let edgeId = null;
    for (const [id, p] of edgePaths) {
      const hp = p.hitPath;
      if (hp && typeof hp.isPointInStroke === 'function' && hp.isPointInStroke(hoverPoint)) { edgeId = id; break; }
    }
    showEdgeDelete(edgeId);
    if (edgeId) {
      const p = edgePaths.get(edgeId);
      if (p && p.delBtn) p.delBtn.setAttribute('transform', `translate(${w.x} ${w.y})`);
    }
  });
  svg.addEventListener('pointerleave', () => hideEdgeDeletes());
  svg.addEventListener('click', (e) => {
    const del = e.target.closest ? e.target.closest('[data-edge-del]') : null;
    if (!del) return;
    const edgeId = del.getAttribute('data-edge-del');
    hideEdgeDeletes();
    cb.onDeleteEdge(edgeId);
  });

  // Double-click: rename (inline input over the node label).
  svg.addEventListener('dblclick', (e) => {
    const nodeEl = e.target.closest ? e.target.closest('.lf-node') : null;
    if (!nodeEl) return;
    const id = nodeEl.getAttribute('data-id');
    const node = nodeById(id);
    if (!node) return;
    const sp = worldToScreen(node.x + 50, node.y + 8);
    renameInput.hidden = false;
    renameInput.value = labelOf(node);
    renameInput.style.left = `${sp.x}px`;
    renameInput.style.top = `${sp.y}px`;
    renameInput.style.width = `${Math.max(120, (NODE_W - 60) * view.k)}px`;
    renameInput.focus();
    renameInput.select();
    const commit = (save) => {
      renameInput.hidden = true;
      if (save) {
        const v = renameInput.value.trim();
        if (v && v !== labelOf(node)) cb.onRename(id, v);
      }
      renameInput.removeEventListener('blur', onBlur);
    };
    const onBlur = () => commit(true);
    renameInput.addEventListener('blur', onBlur);
    renameInput.onkeydown = (ke) => {
      if (ke.key === 'Enter') commit(true);
      if (ke.key === 'Escape') commit(false);
      ke.stopPropagation();
    };
  });

  // Wheel: scroll = pan, Ctrl+scroll = zoom.
  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const { left, top } = svg.getBoundingClientRect();
      zoomAt(e.clientX - left, e.clientY - top, view.k * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
    } else {
      view.x -= e.deltaX;
      view.y -= e.deltaY;
      applyView();
    }
  }, { passive: false });

  // Keyboard: Delete + Shift+1 (Fit). Ignore while typing in an input.
  function onKeyDown(e) {
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || e.target?.isContentEditable) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && selection.size) {
      e.preventDefault();
      for (const id of [...selection]) cb.onDelete(id);
      setSelection([]);
    } else if (e.shiftKey && (e.key === '!' || e.key === '1')) {
      e.preventDefault();
      fit();
    }
  }
  document.addEventListener('keydown', onKeyDown);

  applyView();
  rafId = requestAnimationFrame(frame);

  return {
    render,
    updateLive,
    updateConnectionCuts,
    fit,
    setZoom,
    getView: () => ({ ...view }),
    setView: (v) => { view = { ...view, ...v }; applyView(); },
    getSelection: () => [...selection],
    select: (ids, options) => setSelection(Array.isArray(ids) ? ids : [ids], options),
    getDesign: () => design,
    destroy: () => {
      destroyed = true;
      cancelAnimationFrame(rafId);
      document.removeEventListener('keydown', onKeyDown);
    },
  };
}

export { NODE_W, NODE_H };
export default createCanvas;
