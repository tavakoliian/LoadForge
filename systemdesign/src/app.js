// LoadForge — app.js
// هماهنگی، state، حلقهٔ اجرا، persistence و لینک.
// قرارداد: import موتور (engine.js)، نودها (nodes.js)، بوم (canvas.js)،
// اینسپکتور (inspector.js)، چارت‌ها (charts.js) و لینک (link.js).

import { Engine, isValidConnectionWeight } from './engine.js';
import { NODE_DEFS, NODE_GROUPS, defaultNode } from './nodes.js';
import { createCanvas, MIN_ZOOM_PERCENT, MAX_ZOOM_PERCENT } from './canvas.js';
import { renderInspector } from './inspector.js';
import { createCharts } from './charts.js';
import { SHARE_PARAM, copyText, createShareLink, editorUrl, isLegacyShareNavigation, loadShareLink } from './link.js';

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */
const $ = (sel) => document.querySelector(sel);
const LS_CURRENT = 'loadforge.current.v1';
const LS_BACKUP = 'loadforge.backup.v1';
const SPEEDS = [0.5, 1, 2, 4];
const MULTIPLIERS = [0.25, 0.5, 1, 2, 4, 10, 20, 50, 100];
const DEFAULT_CLIENT_RPS = NODE_DEFS.client.defaults.rps;

let uidCounter = 0;
function uid(prefix = 'n') {
  uidCounter += 1;
  return `${prefix}_${Date.now().toString(36)}${(uidCounter + Math.random() * 1e6).toString(36).slice(0, 4)}`;
}
function fmtNum(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  return `${Math.round(n)}`;
}
function fmtMs(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  return `${Math.round(n)}ms`;
}
function fmtSimTime(ms) {
  const s = Math.floor((ms || 0) / 1000);
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`;
}
/** گرد کردن خوانای RPS طبق قرارداد: زیر 20 یکی‌یکی، زیر 200 مضرب 5، زیر 1000 مضرب 10، بالاتر مضرب 50. */
function roundRps(v) {
  if (v < 20) return Math.max(1, Math.round(v));
  if (v < 200) return Math.max(1, Math.round(v / 5) * 5);
  if (v < 1000) return Math.max(1, Math.round(v / 10) * 10);
  return Math.max(1, Math.round(v / 50) * 50);
}
/** اسلایدر لگاریتمی 0..1000 ↔ RPS ‏1..5000 */
function sliderToRps(v) { return roundRps(Math.pow(10, (v / 1000) * Math.log10(5000))); }
function rpsToSlider(rps) { return Math.round((Math.log10(Math.max(1, rps)) / Math.log10(5000)) * 1000); }
function download(filename, content, mime = 'application/json') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ------------------------------------------------------------------ */
/* state                                                               */
/* ------------------------------------------------------------------ */
const state = {
  design: null,
  engine: null,
  canvasApi: null,
  chartsApi: null,
  running: true,
  speed: 1,
  speedIdx: 1,
  inspectorApi: null,
  baseRps: DEFAULT_CLIENT_RPS,
  multiplier: 1,
  selectedId: null,
  snap: true,
  pinned: null,
  clipboard: null,
  history: [],      // undo stack (design snapshots or inverse Client Connection edits)
  future: [],       // redo stack
  lastSnapshot: null,
  events: [],
  sharedCopy: false,
  saveTimer: null,
  lastUiUpdate: 0,
  lastChartPush: 0,
  lastInspectorRefresh: 0,
};

window.__loadforge = state;

/* ------------------------------------------------------------------ */
/* design                                                              */
/* ------------------------------------------------------------------ */
function makeNode(kind, x, y, label) {
  // defaultNode(kind, x, y, label) از nodes.js یک نود کامل با id و مقادیر پیش‌فرض می‌دهد.
  try {
    const node = defaultNode(kind, x, y, label);
    if (node && node.id) return node;
  } catch { /* fall through */ }
  return {
    id: uid('n'),
    kind,
    label: label || (NODE_DEFS[kind] && NODE_DEFS[kind].label) || kind,
    x, y,
    instances: 1, capacity: 8, serviceMs: 25, serviceCv: 0.6, queueLimit: 64,
  };
}

function defaultDesign() {
  const client = makeNode('client', 90, 210, 'Client');
  client.rps = DEFAULT_CLIENT_RPS; client.timeoutMs = 2000; client.retries = 0;
  const service = makeNode('service', 390, 210, 'API Server');
  const db = makeNode('db', 690, 210, 'Database');
  return {
    version: 1,
    nodes: [client, service, db],
    edges: [
      { id: uid('e'), from: client.id, to: service.id },
      { id: uid('e'), from: service.id, to: db.id },
    ],
    seed: 1,
    faults: [],
  };
}

function loadDesign(design, { logText = null } = {}) {
  // Normalize saved Client rates before the Engine schedules its first arrivals.
  let firstClientRps;
  for (const node of design.nodes) {
    if (node.kind !== 'client') continue;
    const rps = typeof node.rps === 'string' ? Number(node.rps) : node.rps;
    node.rps = Number.isFinite(rps) && rps > 0 ? rps : DEFAULT_CLIENT_RPS;
    firstClientRps ??= node.rps;
  }
  state.baseRps = firstClientRps ?? DEFAULT_CLIENT_RPS;
  state.design = design;
  state.selectedId = null;
  state.canvasApi?.select?.([], { notify: false });
  state.history = [];
  state.future = [];
  try { state.engine = new Engine(design, design.seed ?? 1); } catch (err) {
    console.error('Engine failed to start:', err);
    toast('Simulation engine failed to start.', { error: true });
  }
  state.running = true;
  updatePlayButton();
  refreshCanvas();
  renderInspectorSafe();
  updateLoadUI();
  scheduleSave();
  if (logText) logEvent(logText);
}

function pushHistory(entry = JSON.stringify(state.design)) {
  state.history.push(entry);
  if (state.history.length > 50) state.history.shift();
  state.future = [];
  updateUndoRedoButtons();
}
function undo() {
  replayHistory(state.history, state.future, 'Undid the last change.');
}
function redo() {
  replayHistory(state.future, state.history, 'Redid the change.');
}
function replayHistory(source, destination, message) {
  const entry = source.pop();
  if (!entry) return;
  if (typeof entry === 'string') {
    destination.push(JSON.stringify(state.design));
    state.design = JSON.parse(entry);
    rebuildEngine();
    refreshCanvas();
  } else {
    const { clientId, edgeId, field, value } = entry;
    const edge = findClientConnection(clientId, edgeId);
    if (edge) destination.push(applyConnectionValue(edge, field, value));
    refreshFromSnapshot({ immediate: true });
  }
  renderInspectorSafe();
  scheduleSave();
  updateUndoRedoButtons();
  logEvent(message);
}
function rebuildEngine() {
  try {
    state.engine = new Engine(state.design, state.design.seed ?? 1);
    state.engine.setLoad(state.multiplier);
  } catch (err) { console.error('Engine rebuild failed:', err); }
}
function updateUndoRedoButtons() {
  $('#btnUndo').disabled = state.history.length === 0;
  $('#btnRedo').disabled = state.future.length === 0;
}

function findClientConnection(clientId, edgeId) {
  return state.design.edges.find((edge) => edge.id === edgeId && edge.from === clientId);
}
function applyConnectionValue(edge, field, value) {
  const inverse = { clientId: edge.from, edgeId: edge.id, field, value: edge[field] };
  // The Engine uses this same Connection for new sends during the current run.
  if (value === undefined) delete edge[field];
  else edge[field] = value;
  return inverse;
}
function editClientConnection(clientId, edgeId, field, value) {
  const edge = findClientConnection(clientId, edgeId);
  if (!edge || (field === 'cut' ? (edge.cut === true) === value : edge.weight === value)) return null;
  pushHistory(applyConnectionValue(edge, field, value));
  scheduleSave();
  return edge;
}

/* ------------------------------------------------------------------ */
/* canvas / inspector / charts adapters                                */
/* ------------------------------------------------------------------ */
function refreshCanvas() {
  const api = state.canvasApi;
  if (!api) return;
  if (typeof api.render === 'function') {
    api.render(state.design);
    if (state.engine) api.updateLive?.(state.engine.snapshot());
    return;
  }
  createCanvasInstance(); // fallback: بازسازی بوم
}

function createCanvasInstance() {
  const container = $('#canvasContainer');
  container.innerHTML = '';
  try {
    state.canvasApi = createCanvas(container, {
      getDesign: () => state.design,
      onSelect: (id) => selectNode(id),
      onMove: (id, x, y) => {
        const node = state.design.nodes.find((n) => n.id === id);
        if (node) { node.x = x; node.y = y; }
        scheduleSave();
      },
      onConnect: (fromId, toId) => {
        const from = state.design.nodes.find((n) => n.id === fromId);
        const to = state.design.nodes.find((n) => n.id === toId);
        const edge = { id: uid('e'), from: fromId, to: toId };
        pushHistory();
        if (from?.kind === 'client' && state.engine) {
          state.engine.addEdge(edge);
        } else {
          state.design.edges.push(edge);
          rebuildEngineLight();
        }
        refreshCanvas();
        scheduleSave();
        if (from?.kind === 'client' && state.selectedId === from.id) renderInspectorSafe();
        if (from && to) logEvent(`Connected ${from.label} → ${to.label}.`);
      },
      onDelete: (id) => deleteNode(id),
      onDeleteEdge: (edgeId) => {
        const edge = state.design.edges.find((e) => e.id === edgeId);
        if (!edge) return;
        const from = state.design.nodes.find((n) => n.id === edge.from);
        const to = state.design.nodes.find((n) => n.id === edge.to);
        pushHistory();
        if (from?.kind === 'client' && state.engine) {
          state.engine.removeEdge(edgeId);
        } else {
          state.design.edges = state.design.edges.filter((e) => e.id !== edgeId);
          rebuildEngineLight();
        }
        refreshCanvas();
        if (from?.kind === 'client' && state.selectedId === from.id) renderInspectorSafe();
        scheduleSave();
        if (from && to) logEvent(`Removed connection ${from.label} → ${to.label}.`);
      },
      onRename: (id, label) => {
        const node = state.design.nodes.find((n) => n.id === id);
        if (node && label) { node.label = label; scheduleSave(); }
      },
      onDuplicate: (id) => duplicateNode(id),
      onNodeEvent: (text) => logEvent(text),
      onZoomChange: updateZoomControls,
    });
    if (state.canvasApi && typeof state.canvasApi.render === 'function') {
      refreshCanvas();
    }
    if (state.selectedId && typeof state.canvasApi.select === 'function') {
      state.canvasApi.select([state.selectedId], { notify: false });
    }
  } catch (err) {
    console.error('Canvas failed to start:', err);
    container.innerHTML = '<div class="insp-empty"><div class="big">⬢</div>Canvas failed to load. Please reload the page.</div>';
  }
}
/** بازسازی سبک موتور بعد از تغییر دیزاین، بدون از دست دادن زمان اجرا. */
function rebuildEngineLight() {
  if (!state.engine) { rebuildEngine(); return; }
  try {
    const now = state.engine.now || 0;
    const next = new Engine(state.design, state.design.seed ?? 1);
    next.setLoad(state.multiplier);
    state.engine = next;
    void now;
  } catch { rebuildEngine(); }
}

function renderInspectorSafe() {
  const container = $('#inspectorContainer');
  const empty = $('#inspectorEmpty');
  if (state.inspectorApi && typeof state.inspectorApi.destroy === 'function') {
    try { state.inspectorApi.destroy(); } catch { /* ignore */ }
    state.inspectorApi = null;
  }
  const node = state.design ? state.design.nodes.find((n) => n.id === state.selectedId) || null : null;
  empty.hidden = Boolean(node);
  if (!node) {
    $('#inspectorBody').scrollTop = 0;
    return;
  }
  // renderInspector(container, node, engine, onChange) — onChange یک تابع است:
  // patch فیلد ({field: value} یا {extra:{...}}) یا {__action:'...'}.
  // توجه: خود اینسپکتور خطا را مستقیم روی engine اعمال می‌کند (addFault/clearFault)،
  // پس اینجا فقط state.design و لاگ را به‌روز می‌کنیم تا دو بار اعمال نشود.
  try {
    state.inspectorApi = renderInspector(container, node, state.engine, (patch) => {
      if (!patch || typeof patch !== 'object') return;
      if (patch.__action) {
        const a = patch.__action;
        if (a === 'fault' && patch.fault) {
          if (!state.design.faults) state.design.faults = [];
          state.design.faults.push({ ...patch.fault, atMs: state.engine ? (state.engine.now || 0) : 0 });
          const n = state.design.nodes.find((x) => x.id === patch.fault.nodeId);
          logEvent(`${n ? n.label : 'Component'} — fault applied.`);
          scheduleSave();
        } else if (a === 'clearFault' && patch.nodeId) {
          if (state.design.faults) state.design.faults = state.design.faults.filter((f) => f.nodeId !== patch.nodeId);
          logEvent('The fault was cleared.');
          scheduleSave();
          refreshFromSnapshot(); // Fix can clear a partition while the run is paused.
          renderInspectorSafe();
        } else if (a === 'clearFaults') {
          state.design.faults = [];
          logEvent('Saved faults were forgotten.');
          scheduleSave();
          renderInspectorSafe();
        } else if (a === 'duplicate' && patch.nodeId) duplicateNode(patch.nodeId);
        else if (a === 'copy' && patch.nodeId) { copyNodes([patch.nodeId]); toast('Copied. Paste with Ctrl+V.'); }
        else if (a === 'delete' && patch.nodeId) deleteNode(patch.nodeId);
        else if (a === 'setConnectionWeight' && node.kind === 'client') {
          const { edgeId, weight } = patch;
          if (isValidConnectionWeight(weight)) editClientConnection(node.id, edgeId, 'weight', weight);
        } else if (a === 'setConnectionCut' && node.kind === 'client') {
          const { edgeId, cut } = patch;
          if (typeof cut !== 'boolean') return;
          const edge = editClientConnection(node.id, edgeId, 'cut', cut);
          if (!edge) return;
          const to = state.design.nodes.find((n) => n.id === edge.to);
          logEvent(`${node.label} → ${to?.label || edge.to} ${cut ? 'cut' : 'restored'}.`);
          refreshFromSnapshot({ immediate: true });
        } else if (a === 'cutEdge' && patch.edgeId) applyEdgeFault(patch.edgeId, { cut: true });
        else if (a === 'duplicateEdge' && patch.edgeId) applyEdgeFault(patch.edgeId, { duplicateRate: patch.rate ?? 0.05 });
        else if (a === 'cutAnswers' && patch.edgeId) applyEdgeFault(patch.edgeId, { cutAnswers: true });
        else if (a === 'packetLoss' && patch.edgeId) applyEdgeFault(patch.edgeId, { lossRate: patch.lossRate ?? 0 });
        else if (a === 'edgeDetails' && patch.edgeId) toast('Select the connection itself on the canvas for more options.');
        return;
      }
      // patch فیلد معمولی — extra را merge کن نه replace.
      const target = state.design.nodes.find((x) => x.id === node.id);
      if (!target) return;
      const merged = { ...patch };
      if (patch.extra && target.extra) merged.extra = { ...target.extra, ...patch.extra };
      patchNode(node.id, merged);
      if (patch.label !== undefined) refreshCanvas();
    });
    if (state.lastSnapshot) state.inspectorApi.refresh(state.lastSnapshot);
  } catch (err) {
    console.error('Inspector render failed:', err);
    container.replaceChildren();
    empty.hidden = false;
  }
}

function selectNode(id) {
  const changed = (id || null) !== state.selectedId;
  state.selectedId = id || null;
  if (state.canvasApi && typeof state.canvasApi.select === 'function') {
    state.canvasApi.select(id ? [id] : [], { notify: false });
  }
  renderInspectorSafe();
  if (changed) $('#inspectorBody').scrollTop = 0;
}

/* ------------------------------------------------------------------ */
/* node operations                                                     */
/* ------------------------------------------------------------------ */
function addNode(kind) {
  const def = NODE_DEFS[kind];
  if (!def) return;
  pushHistory();
  const n = state.design.nodes.length;
  const x = 120 + (n % 4) * 130;
  const y = 120 + Math.floor(n / 4) * 130;
  const node = makeNode(kind, x, y);
  state.design.nodes.push(node);
  rebuildEngineLight();
  refreshCanvas();
  selectNode(node.id);
  scheduleSave();
  logEvent(`You added ${node.label}.`);
  toast(`${node.label} added.`, {});
}

function patchNode(id, patch) {
  const node = state.design.nodes.find((n) => n.id === id);
  if (!node) return;
  Object.assign(node, patch);
  if (state.engine && typeof state.engine.updateNode === 'function') {
    try { state.engine.updateNode(id, patch); } catch { /* ignore */ }
  }
  if (patch.rps !== undefined && node.kind === 'client') state.baseRps = patch.rps;
  scheduleSave();
}

function deleteNode(id) {
  const node = state.design.nodes.find((n) => n.id === id);
  if (!node) return;
  pushHistory();
  state.design.nodes = state.design.nodes.filter((n) => n.id !== id);
  state.design.edges = state.design.edges.filter((e) => e.from !== id && e.to !== id);
  state.selectedId = null;
  rebuildEngineLight();
  refreshCanvas();
  renderInspectorSafe();
  scheduleSave();
  logEvent(`You removed ${node.label}.`);
  toast(`Deleted ${node.label}.`, { action: 'Undo', onAction: undo });
}

function duplicateNode(id) {
  const src = state.design.nodes.find((n) => n.id === id);
  if (!src) return null;
  pushHistory();
  const copy = { ...src, id: uid('n'), x: src.x + 40, y: src.y + 40, label: `${src.label} copy` };
  state.design.nodes.push(copy);
  rebuildEngineLight();
  refreshCanvas();
  selectNode(copy.id);
  scheduleSave();
  return copy.id;
}

function copyNodes(ids) {
  const nodes = state.design.nodes.filter((n) => ids.includes(n.id));
  if (!nodes.length) return;
  const edges = state.design.edges.filter((e) => ids.includes(e.from) && ids.includes(e.to));
  state.clipboard = JSON.parse(JSON.stringify({ nodes, edges }));
}
function pasteNodes() {
  if (!state.clipboard) return;
  pushHistory();
  const idMap = new Map();
  const nodes = state.clipboard.nodes.map((n) => {
    const id = uid('n');
    idMap.set(n.id, id);
    return { ...n, id, x: n.x + 40, y: n.y + 40 };
  });
  const edges = state.clipboard.edges.map((e) => ({
    ...e, id: uid('e'), from: idMap.get(e.from), to: idMap.get(e.to),
  }));
  state.design.nodes.push(...nodes);
  state.design.edges.push(...edges);
  rebuildEngineLight();
  refreshCanvas();
  scheduleSave();
  logEvent(`Pasted ${nodes.length} component${nodes.length > 1 ? 's' : ''}.`);
}

/* ------------------------------------------------------------------ */
/* faults                                                              */
/* ------------------------------------------------------------------ */
function applyFault(nodeId, fault) {
  const node = state.design.nodes.find((n) => n.id === nodeId);
  if (!node || !state.engine) return;
  const f = { ...fault, nodeId, atMs: state.engine.now || 0 };
  try { state.engine.addFault(f); } catch (err) { console.error(err); }
  if (!state.design.faults) state.design.faults = [];
  state.design.faults.push(f);
  scheduleSave();
  logEvent(`${node.label} ${fault.type === 'crash' ? 'crashed' : fault.type === 'slow' ? 'slowed down' : fault.type}.`);
  renderInspectorSafe();
}
function clearFault(nodeId) {
  if (state.engine && typeof state.engine.clearFault === 'function') {
    try { state.engine.clearFault(nodeId); } catch { /* ignore */ }
  }
  if (state.design.faults) state.design.faults = state.design.faults.filter((f) => f.nodeId !== nodeId);
  scheduleSave();
  logEvent('The fault was cleared.');
  renderInspectorSafe();
}
function applyEdgeFault(edgeId, fault) {
  const edge = state.design.edges.find((e) => e.id === edgeId);
  if (!edge) return;
  pushHistory();
  Object.assign(edge, fault);
  scheduleSave();
  logEvent(`Connection updated (${fault.type || 'fault'}).`);
}

/* ------------------------------------------------------------------ */
/* transport / load / speed                                            */
/* ------------------------------------------------------------------ */
function updatePlayButton() {
  const btn = $('#btnPlay');
  btn.textContent = state.running ? '⏸' : '▶';
  btn.title = state.running ? 'Pause (Space)' : 'Play (Space)';
  btn.setAttribute('aria-label', state.running ? 'Pause simulation' : 'Play simulation');
}
function togglePlay() {
  state.running = !state.running;
  updatePlayButton();
}
function stepOnce() {
  if (!state.engine) return;
  const wasRunning = state.running;
  state.running = false;
  updatePlayButton();
  try { state.engine.advance(1000 / 60); } catch { /* ignore */ }
  refreshFromSnapshot({ immediate: true });
  void wasRunning;
}
function resetSimulation() {
  if (!state.engine) return;
  try { state.engine.reset(); } catch { rebuildEngine(); }
  state.lastSnapshot = null;
  try { state.chartsApi?.reset?.(); } catch { /* ignore */ }
  logEvent('Simulation reset — saved faults will play again at the same moments.');
  refreshFromSnapshot({ immediate: true });
}
function cycleSpeed() {
  state.speedIdx = (state.speedIdx + 1) % SPEEDS.length;
  state.speed = SPEEDS[state.speedIdx];
  $('#btnSpeed').textContent = `${state.speed}×`;
  if (state.engine && typeof state.engine.setSpeed === 'function') {
    try { state.engine.setSpeed(state.speed); } catch { /* ignore */ }
  }
}
function setSpeedByIndex(idx) {
  state.speedIdx = ((idx % SPEEDS.length) + SPEEDS.length) % SPEEDS.length;
  state.speed = SPEEDS[state.speedIdx];
  $('#btnSpeed').textContent = `${state.speed}×`;
}
function updateLoadUI() {
  $('#loadValue').textContent = fmtNum(Math.round(state.baseRps * state.multiplier));
  $('#loadMultBtn').textContent = `${state.multiplier}×`;
  const slider = $('#loadSlider');
  if (document.activeElement !== slider) slider.value = rpsToSlider(state.baseRps);
}
function setBaseRps(rps) {
  state.baseRps = Math.max(1, Math.min(5000, roundRps(rps)));
  for (const node of state.design.nodes) {
    if (node.kind === 'client') {
      node.rps = state.baseRps;
      if (state.engine && typeof state.engine.updateNode === 'function') {
        try { state.engine.updateNode(node.id, { rps: state.baseRps }); } catch { /* ignore */ }
      }
    }
  }
  updateLoadUI();
  scheduleSave();
}
function setMultiplier(m) {
  state.multiplier = m;
  if (state.engine && typeof state.engine.setLoad === 'function') {
    try { state.engine.setLoad(m); } catch { /* ignore */ }
  }
  updateLoadUI();
}

/* ------------------------------------------------------------------ */
/* snapshot → UI                                                       */
/* ------------------------------------------------------------------ */
function refreshFromSnapshot({ immediate = false } = {}) {
  if (!state.engine) return;
  let snap = null;
  try { snap = state.engine.snapshot(); } catch { return; }
  state.lastSnapshot = snap;
  const now = performance.now();
  if (!immediate && now - state.lastUiUpdate < 100) {
    state.canvasApi?.updateConnectionCuts(snap.edges);
    return;
  }
  state.lastUiUpdate = now;

  const p99 = snap.p99 ?? null;
  const failing = snap.failingPct ?? 0;
  const setRo = (id, value, tone) => {
    const el = $(id);
    el.textContent = value;
    el.parentElement.classList.remove('ok', 'warn', 'danger');
    el.parentElement.classList.add(tone);
  };
  setRo('#statP99', p99 === null ? 'n/a' : fmtMs(p99), p99 === null ? 'ok' : p99 < 200 ? 'ok' : p99 < 500 ? 'warn' : 'danger');
  setRo('#statGoodput', `${fmtNum(snap.goodput ?? 0)}/s`, 'ok');
  setRo('#statFailing', `${(failing).toFixed(failing < 10 ? 1 : 0)}%`, failing < 1 ? 'ok' : failing < 5 ? 'warn' : 'danger');
  setRo('#statLost', `${fmtNum(snap.lost ?? 0)}/s`, (snap.lost ?? 0) > 0.5 ? 'danger' : 'ok');

  if (state.canvasApi && typeof state.canvasApi.updateLive === 'function') {
    try { state.canvasApi.updateLive(snap); } catch { /* ignore */ }
  }
  if (now - state.lastChartPush >= 250) {
    state.lastChartPush = now;
    if (state.chartsApi && typeof state.chartsApi.pushSample === 'function') {
      try { state.chartsApi.pushSample(snap); } catch { /* ignore */ }
    }
  }

  // مقادیر زندهٔ اینسپکتور را با refresh() همان نمونه به‌روز کن — بدون رندر دوباره، تا فوکوس ورودی‌ها از دست نرود.
  if ((immediate || now - state.lastInspectorRefresh >= 1000) && state.selectedId && state.inspectorApi) {
    state.lastInspectorRefresh = now;
    try { state.inspectorApi.refresh(snap); } catch { /* ignore */ }
  }
}

function loop(ts) {
  requestAnimationFrame(loop);
  if (!state.engine) return;
  if (!state.running) return;
  const last = loop._last || ts;
  loop._last = ts;
  let dt = Math.min(ts - last, 250) * state.speed;
  while (dt > 0) {
    const step = Math.min(dt, 100);
    try { state.engine.advance(step); } catch (err) { console.error(err); break; }
    dt -= step;
  }
  refreshFromSnapshot();
}

/* ------------------------------------------------------------------ */
/* palette                                                             */
/* ------------------------------------------------------------------ */
function renderPalette() {
  const container = $('#paletteGroups');
  container.innerHTML = '';
  const defs = NODE_DEFS || {};
  // NODE_GROUPS در nodes.js یک آرایه است: [{id, label, color, text}, ...]
  const groupList = Array.isArray(NODE_GROUPS) && NODE_GROUPS.length
    ? NODE_GROUPS
    : [...new Set(Object.values(defs).map((d) => d.group || 'other'))].map((g) => ({ id: g, label: g }));
  for (const group of groupList) {
    const groupKey = group.id || group;
    const kinds = (group.kinds || Object.keys(defs).filter((k) => (defs[k].group || 'other') === groupKey));
    if (!kinds.length) continue;
    const title = document.createElement('div');
    title.className = 'pal-group';
    title.textContent = group.label || groupKey;
    container.appendChild(title);
    for (const kind of kinds) {
      const def = defs[kind];
      if (!def) continue;
      // icon در nodes.js آبجکت {path, glyph} است — glyph را نشان بده.
      const glyph = (def.icon && typeof def.icon === 'object') ? (def.icon.glyph || '⬢') : (def.icon || '⬢');
      const sub = (def.short || def.blurb || '').slice(0, 52);
      const btn = document.createElement('button');
      btn.className = `pal-item grp-${(def.group || groupKey).toLowerCase().replace(/[^a-z]/g, '')}`;
      btn.dataset.kind = kind;
      btn.innerHTML = `<span class="pal-ico"></span><span></span>`;
      btn.querySelector('.pal-ico').textContent = glyph;
      const labelSpan = btn.querySelectorAll('span')[1];
      labelSpan.textContent = def.label;
      if (sub) {
        const small = document.createElement('small');
        small.textContent = sub;
        labelSpan.appendChild(small);
      }
      btn.addEventListener('click', () => addNode(kind));
      container.appendChild(btn);
    }
  }
  $('#paletteSearch').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    container.querySelectorAll('.pal-item').forEach((item) => {
      item.style.display = !q || item.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
    container.querySelectorAll('.pal-group').forEach((g) => {
      const next = g.nextElementSibling;
      g.style.display = next && next.style.display === 'none' ? 'none' : '';
    });
  });
}

/* ------------------------------------------------------------------ */
/* toasts / event log                                                  */
/* ------------------------------------------------------------------ */
function toast(msg, { action = null, onAction = null, error = false } = {}) {
  const box = $('#toasts');
  const t = document.createElement('div');
  t.className = `toast${error ? ' err' : ''}`;
  const span = document.createElement('span');
  span.textContent = msg;
  t.appendChild(span);
  if (action) {
    const b = document.createElement('button');
    b.textContent = action;
    b.addEventListener('click', () => { onAction && onAction(); t.remove(); });
    t.appendChild(b);
  }
  box.appendChild(t);
  setTimeout(() => t.remove(), 4500);
}

function logEvent(text) {
  const t = state.engine ? (state.engine.now || 0) : 0;
  state.events.push({ t, text });
  if (state.events.length > 40) state.events.shift();
  const list = $('#eventLogList');
  const li = document.createElement('li');
  li.innerHTML = `<span class="t">${fmtSimTime(t)}</span><span></span>`;
  li.lastElementChild.textContent = text;
  list.prepend(li);
  while (list.children.length > 40) list.lastChild.remove();
}

function setSavedSaving() {
  const ind = $('#savedIndicator');
  ind.classList.add('saving');
  $('#savedText').textContent = 'Saving…';
}
function setSavedDone() {
  const ind = $('#savedIndicator');
  ind.classList.remove('saving');
  $('#savedText').textContent = 'Saved';
}

/* ------------------------------------------------------------------ */
/* persistence / files / export                                        */
/* ------------------------------------------------------------------ */
function scheduleSave() {
  if (state.sharedCopy) return;
  setSavedSaving();
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => {
    try {
      const prev = localStorage.getItem(LS_CURRENT);
      if (prev) localStorage.setItem(LS_BACKUP, prev);
      localStorage.setItem(LS_CURRENT, JSON.stringify({ version: 1, design: state.design, savedAt: Date.now() }));
      setSavedDone();
    } catch { setSavedDone(); }
  }, 400);
}

function saveDesignFile() {
  const payload = { version: 1, app: 'LoadForge', design: state.design, meta: { savedAt: new Date().toISOString() } };
  download('loadforge-design', JSON.stringify(payload, null, 2));
  toast('Design saved to a file.');
}
function openDesignFile(restoreAll = false) {
  const input = $('#fileInput');
  input.onchange = async () => {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      // Download everything bundles the current design in a designs array.
      const design = restoreAll && Array.isArray(data?.designs) ? data.designs[0] : (data?.design || data);
      if (!design || !Array.isArray(design.nodes)) throw new Error('Not a valid design file.');
      if (restoreAll && !state.sharedCopy) {
        try { localStorage.setItem(LS_CURRENT, JSON.stringify({ version: 1, design, savedAt: Date.now() })); } catch { /* ignore */ }
      }
      loadDesign(design, { logText: 'Opened a design file.' });
      toast('Design opened.');
    } catch (err) {
      toast(err.message || 'That file could not be opened.', { error: true });
    }
  };
  input.click();
}
function canvasSVGString() {
  if (state.canvasApi && typeof state.canvasApi.exportSVG === 'function') {
    try { return state.canvasApi.exportSVG(); } catch { /* fall through */ }
  }
  const svg = document.querySelector('#canvasContainer svg');
  return svg ? new XMLSerializer().serializeToString(svg) : null;
}
function savePNG() {
  const svgStr = canvasSVGString();
  if (!svgStr) { toast('Nothing to export yet.', { error: true }); return; }
  const img = new Image();
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgStr)}`;
  img.onload = () => {
    const c = document.createElement('canvas');
    c.width = img.width * 2 || 1600; c.height = img.height * 2 || 1000;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#0a0f1e'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    c.toBlob((blob) => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'loadforge-diagram.png'; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    });
    toast('Diagram saved as a picture.');
  };
  img.onerror = () => toast('Could not render the picture.', { error: true });
  img.src = url;
}
function saveSVG() {
  const svgStr = canvasSVGString();
  if (!svgStr) { toast('Nothing to export yet.', { error: true }); return; }
  download('loadforge-diagram.svg', svgStr, 'image/svg+xml');
  toast('Diagram saved as an SVG.');
}

/* ------------------------------------------------------------------ */
/* link panel                                                          */
/* ------------------------------------------------------------------ */
async function showLinkPanel() {
  const panel = $('#linkPanel');
  const field = $('#linkField');
  const status = $('#linkStatus');
  const createButton = $('#btnCopyLink');
  const copyButton = $('#btnCopyLinkAgain');
  panel.hidden = false;
  if (createButton.disabled) return;

  createButton.disabled = true;
  copyButton.disabled = true;
  field.value = '';
  status.textContent = 'Saving design snapshot…';
  status.classList.remove('error');
  try {
    const link = createShareLink(state.design);
    const copying = copyText(link);
    const url = await link;
    field.value = url;
    status.textContent = 'Copying link…';
    updateLinkCopyStatus(url, await copying);
  } catch (err) {
    status.textContent = err.message || 'Could not save the shared design. Try again.';
    status.classList.add('error');
  } finally {
    createButton.disabled = false;
    copyButton.disabled = !field.value;
  }
}
function updateLinkCopyStatus(url, copied) {
  const field = $('#linkField');
  if (field.value !== url) return;
  $('#linkStatus').textContent = copied ? 'Link copied ✓' : 'Link ready. Copy it from the field or press Copy link.';
  if (!copied && !$('#linkPanel').hidden) field.select();
}
async function copyLinkToClipboard() {
  const url = $('#linkField').value;
  if (!url) return;
  $('#linkStatus').textContent = 'Copying link…';
  updateLinkCopyStatus(url, await copyText(url));
}

/* ------------------------------------------------------------------ */
/* command palette                                                     */
/* ------------------------------------------------------------------ */
const COMMANDS = [
  { label: 'Play / Pause simulation', hint: 'Space', run: togglePlay },
  { label: 'Step one tick', hint: 'S', run: stepOnce },
  { label: 'Reset simulation', hint: '', run: resetSimulation },
  { label: 'Copy link to this design', hint: '', run: showLinkPanel },
  { label: 'Save design to a file', hint: '', run: saveDesignFile },
  { label: 'Open a design file…', hint: '', run: () => openDesignFile(false) },
  { label: 'New blank design', hint: '', run: () => { pushHistory(); loadDesign({ version: 1, nodes: [], edges: [], seed: 1, faults: [] }, { logText: 'Started a blank design.' }); } },
  { label: 'Fit the diagram on screen', hint: 'Shift+1', run: () => state.canvasApi?.fit?.() },
  { label: 'Pin this run', hint: '', run: pinRun },
  { label: 'Hide / show components panel', hint: 'C', run: () => togglePanel('palette') },
  { label: 'Hide / show inspector', hint: 'I', run: () => togglePanel('inspector') },
  { label: 'Hide / show charts', hint: 'M', run: toggleCharts },
];
function commandList(query) {
  const q = (query || '').trim().toLowerCase();
  const nodeCmds = Object.keys(NODE_DEFS || {}).map((kind) => ({
    label: `Add ${(NODE_DEFS[kind] && NODE_DEFS[kind].label) || kind}`,
    hint: 'component',
    run: () => addNode(kind),
  }));
  return [...COMMANDS, ...nodeCmds].filter((c) => !q || c.label.toLowerCase().includes(q));
}
let cmdSel = 0;
function renderCmdList() {
  const q = $('#cmdInput').value;
  const list = commandList(q);
  const box = $('#cmdList');
  box.innerHTML = '';
  cmdSel = Math.min(cmdSel, Math.max(0, list.length - 1));
  list.forEach((cmd, i) => {
    const b = document.createElement('button');
    b.className = i === cmdSel ? 'sel' : '';
    b.innerHTML = `<span></span><span class="kbd">${cmd.hint || ''}</span>`;
    b.firstElementChild.textContent = cmd.label;
    b.addEventListener('click', () => { closeCmdPalette(); cmd.run(); });
    box.appendChild(b);
  });
  box._cmds = list;
}
function openCmdPalette() {
  $('#cmdPalette').hidden = false;
  $('#cmdInput').value = '';
  cmdSel = 0;
  renderCmdList();
  setTimeout(() => $('#cmdInput').focus(), 0);
}
function closeCmdPalette() { $('#cmdPalette').hidden = true; }

/* ------------------------------------------------------------------ */
/* panels / pin                                                        */
/* ------------------------------------------------------------------ */
function togglePanel(which) {
  if (which === 'palette') $('#palette').classList.toggle('hidden');
  if (which === 'inspector') setInspectorVisible($('#inspector').hidden);
}
function setActiveTab(tab) {
  document.querySelectorAll('#tabbar button').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tab));
}
function setInspectorVisible(shown) {
  const panel = $('#inspector');
  const btn = $('#btnInspect');
  const tab = $('#tabbar [data-tab="inspector"]');
  const restoreFocus = !shown && panel.contains(document.activeElement);
  panel.hidden = !shown;
  btn.classList.toggle('active', shown);
  btn.setAttribute('aria-pressed', String(shown));
  tab.setAttribute('aria-expanded', String(shown));
  if (shown) {
    $('#palette').classList.add('hidden-m');
    setActiveTab('inspector');
  } else if (tab.classList.contains('active')) {
    setActiveTab('canvas');
  }
  if (restoreFocus) btn.focus();
}
function setChartsVisible(shown) {
  const panel = $('#chartsWrap');
  const btn = $('#btnToggleCharts');
  const tab = $('#tabbar [data-tab="charts"]');
  const restoreFocus = !shown && panel.contains(document.activeElement);
  panel.hidden = !shown;
  btn.classList.toggle('active', shown);
  btn.setAttribute('aria-expanded', String(shown));
  tab.setAttribute('aria-expanded', String(shown));
  if (!shown && tab.classList.contains('active')) setActiveTab('canvas');
  if (restoreFocus) btn.focus();
}
function toggleCharts() {
  setChartsVisible($('#chartsWrap').hidden);
}
function pinRun() {
  state.pinned = state.lastSnapshot ? JSON.parse(JSON.stringify(state.lastSnapshot)) : null;
  try { state.chartsApi?.pinRun?.(); } catch { /* ignore */ }
  toast(state.pinned ? 'Run pinned — change something, then compare.' : 'Nothing to pin yet — start some traffic first.');
}

/* ------------------------------------------------------------------ */
/* wiring                                                              */
/* ------------------------------------------------------------------ */
function updateZoomControls(percent) {
  const value = `${percent}%`;
  const slider = $('#zoomSlider');
  $('#zoomLabel').textContent = value;
  $('#zoomValue').value = value;
  slider.value = percent;
  slider.setAttribute('aria-valuetext', value);
  const progress = (percent - MIN_ZOOM_PERCENT) / (MAX_ZOOM_PERCENT - MIN_ZOOM_PERCENT);
  slider.style.setProperty('--zoom-progress', `${progress * 100}%`);
}

function wireZoomControls() {
  const trigger = $('#zoomLabel');
  const popover = $('#zoomPopover');
  const slider = $('#zoomSlider');
  const ticks = $('#zoomTicks');
  slider.min = MIN_ZOOM_PERCENT;
  slider.max = MAX_ZOOM_PERCENT;
  for (let percent = MAX_ZOOM_PERCENT; percent >= MIN_ZOOM_PERCENT; percent -= 10) {
    const tick = document.createElement('span');
    if (percent === MAX_ZOOM_PERCENT || percent === MIN_ZOOM_PERCENT || percent % 50 === 0) {
      tick.className = 'major';
      const label = document.createElement('span');
      label.textContent = `${percent}%`;
      tick.appendChild(label);
    }
    ticks.appendChild(tick);
  }

  function positionPopover() {
    const { left, width, top } = trigger.getBoundingClientRect();
    popover.style.setProperty('--zoom-anchor-x', `${left + width / 2}px`);
    popover.style.setProperty('--zoom-anchor-y', `${top}px`);
  }

  // Position in viewport coordinates so the canvas cannot clip the dropup.
  popover.addEventListener('beforetoggle', (e) => {
    const open = e.newState === 'open';
    if (open) positionPopover();
    trigger.setAttribute('aria-expanded', String(open));
  });
  new ResizeObserver(() => {
    if (popover.matches(':popover-open')) positionPopover();
  }).observe($('#canvasWrap'));

  // Let Space activate the button before it reaches the simulation shortcut.
  trigger.addEventListener('keydown', (e) => { if (e.key === ' ') e.stopPropagation(); });
  slider.addEventListener('input', () => state.canvasApi?.setZoom(slider.valueAsNumber));
  $('#zoomFit').addEventListener('click', () => state.canvasApi?.fit());
}

function wireControls() {
  $('#btnPlay').addEventListener('click', togglePlay);
  $('#btnStep').addEventListener('click', stepOnce);
  $('#btnReset').addEventListener('click', resetSimulation);
  $('#btnSpeed').addEventListener('click', cycleSpeed);
  $('#btnUndo').addEventListener('click', undo);
  $('#btnRedo').addEventListener('click', redo);
  $('#btnPinRun').addEventListener('click', pinRun);
  $('#btnToggleCharts').addEventListener('click', toggleCharts);
  $('#btnHideCharts').addEventListener('click', () => setChartsVisible(false));

  $('#loadSlider').addEventListener('input', (e) => setBaseRps(sliderToRps(Number(e.target.value))));

  // multiplier menu
  const multMenu = $('#loadMultMenu');
  const multBox = $('#loadMultOptions');
  MULTIPLIERS.forEach((m) => {
    const b = document.createElement('button');
    b.className = 'menu-item';
    b.innerHTML = `<span></span><span class="kbd">${m === 1 ? 'default' : ''}</span>`;
    b.firstElementChild.textContent = `${m}×`;
    if (m === state.multiplier) b.classList.add('checked');
    b.addEventListener('click', () => {
      setMultiplier(m);
      multBox.querySelectorAll('.menu-item').forEach((x) => x.classList.remove('checked'));
      b.classList.add('checked');
      multMenu.hidden = true;
    });
    multBox.appendChild(b);
  });
  $('#loadMultBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    closeAllPopovers();
    multMenu.hidden = !multMenu.hidden;
  });
  $('#loadMultApply').addEventListener('click', () => {
    const v = parseFloat($('#loadMultCustom').value);
    if (Number.isFinite(v) && v > 0 && v <= 500) {
      setMultiplier(v);
      multMenu.hidden = true;
    } else {
      toast('Enter a multiplier between 0.1 and 500.', { error: true });
    }
  });

  // design menu
  const designMenu = $('#designMenu');
  const designTrigger = $('#btnDesignMenu');
  function positionDesignMenu() {
    const { left, bottom } = designTrigger.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    const gutter = 8;
    const top = bottom + 6;
    designMenu.style.top = `${top}px`;
    designMenu.style.maxHeight = `${Math.max(0, clientHeight - top - gutter)}px`;
    const maxLeft = clientWidth - designMenu.offsetWidth - gutter;
    designMenu.style.left = `${Math.max(gutter, Math.min(left, maxLeft))}px`;
  }
  designTrigger.addEventListener('click', (e) => {
    e.stopPropagation();
    const opening = designMenu.hidden;
    closeAllPopovers();
    if (!opening) return;
    designMenu.hidden = false;
    positionDesignMenu();
    designTrigger.setAttribute('aria-expanded', 'true');
  });
  window.addEventListener('resize', () => {
    if (!designMenu.hidden) positionDesignMenu();
  });
  designMenu.querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeAllPopovers();
      const act = btn.dataset.act;
      if (act === 'save-file') saveDesignFile();
      else if (act === 'open-file') openDesignFile(false);
      else if (act === 'save-png') savePNG();
      else if (act === 'save-svg') saveSVG();
      else if (act === 'download-all') {
        download('loadforge-everything.json', JSON.stringify({ version: 1, app: 'LoadForge', designs: [state.design], exportedAt: new Date().toISOString() }, null, 2));
        toast('Everything downloaded.');
      } else if (act === 'restore') openDesignFile(true);
      else if (act === 'new-design') {
        pushHistory();
        loadDesign({ version: 1, nodes: [], edges: [], seed: 1, faults: [] }, { logText: 'Started a blank design.' });
      }
    });
  });

  // inspect panel toggle
  $('#btnInspect').addEventListener('click', () => togglePanel('inspector'));
  $('#btnCloseInspector').addEventListener('click', () => setInspectorVisible(false));

  // link panel
  $('#btnCopyLink').addEventListener('click', (e) => { e.stopPropagation(); closeAllPopovers(); showLinkPanel(); });
  $('#btnCopyLinkAgain').addEventListener('click', () => copyLinkToClipboard());
  $('#btnCloseLink').addEventListener('click', () => { $('#linkPanel').hidden = true; });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.popover') && !e.target.closest('#btnCopyLink') && !e.target.closest('#btnDesignMenu') && !e.target.closest('#loadMultBtn')) {
      closeAllPopovers();
    }
  });

  wireZoomControls();

  // legend + event log
  $('#keyBtn').addEventListener('click', () => {
    const p = $('#legendPanel');
    p.hidden = !p.hidden;
    $('#keyBtn').setAttribute('aria-expanded', String(!p.hidden));
  });
  $('#eventLogToggle').addEventListener('click', () => { $('#eventLog').hidden = !$('#eventLog').hidden; });
  $('#eventLogClose').addEventListener('click', () => { $('#eventLog').hidden = true; });

  // command palette
  $('#cmdInput').addEventListener('input', () => { cmdSel = 0; renderCmdList(); });
  $('#cmdInput').addEventListener('keydown', (e) => {
    const list = $('#cmdList')._cmds || [];
    if (e.key === 'ArrowDown') { e.preventDefault(); cmdSel = Math.min(cmdSel + 1, list.length - 1); renderCmdList(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); cmdSel = Math.max(cmdSel - 1, 0); renderCmdList(); }
    else if (e.key === 'Enter') { e.preventDefault(); const cmd = list[cmdSel]; if (cmd) { closeCmdPalette(); cmd.run(); } }
    else if (e.key === 'Escape') closeCmdPalette();
  });
  $('#cmdPalette').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeCmdPalette(); });

  // mobile tab bar
  document.querySelectorAll('#tabbar button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      if (tab === 'inspector') {
        setInspectorVisible(true);
        return;
      }
      setActiveTab(tab);
      $('#palette').classList.toggle('hidden-m', tab !== 'palette');
      setInspectorVisible(false);
      if (tab === 'charts') setChartsVisible(true);
    });
  });

  // keyboard
  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || '';
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || (e.target && e.target.isContentEditable);
    const mod = e.ctrlKey || e.metaKey;

    if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); openCmdPalette(); return; }
    if (e.key === 'Escape') { closeCmdPalette(); closeAllPopovers(); return; }
    if (typing) return;

    if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
    if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
    if (mod && e.key.toLowerCase() === 'c') { if (state.selectedId) { e.preventDefault(); copyNodes([state.selectedId]); } return; }
    if (mod && e.key.toLowerCase() === 'x') { if (state.selectedId) { e.preventDefault(); copyNodes([state.selectedId]); deleteNode(state.selectedId); } return; }
    if (mod && e.key.toLowerCase() === 'v') { e.preventDefault(); pasteNodes(); return; }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); if (state.selectedId) duplicateNode(state.selectedId); return; }
    if (mod) return;

    if (e.key === ' ' && tag !== 'BUTTON' && tag !== 'SUMMARY') { e.preventDefault(); togglePlay(); }
    else if (e.key === 's' || e.key === 'S') stepOnce();
    else if (e.key === '[') setSpeedByIndex(state.speedIdx - 1);
    else if (e.key === ']') setSpeedByIndex(state.speedIdx + 1);
    else if (e.key === 'c' || e.key === 'C') togglePanel('palette');
    else if (e.key === 'i' || e.key === 'I') togglePanel('inspector');
    else if (e.key === 'm' || e.key === 'M') toggleCharts();
    else if (e.key === 'g' || e.key === 'G') {
      state.snap = !state.snap;
      if (state.canvasApi && typeof state.canvasApi.setSnap === 'function') state.canvasApi.setSnap(state.snap);
      toast(state.snap ? 'Snap to grid on.' : 'Snap to grid off.');
    }
    // توجه: Delete/Backspace و Shift+1 (Fit) را خود بوم (canvas.js) مدیریت می‌کند
    // و از طریق onDelete به app خبر می‌دهد — اینجا دوباره هندل نمی‌شوند تا دو بار حذف/فیت نشود.
  });
}

function closeAllPopovers() {
  document.querySelectorAll('.popover').forEach((p) => { p.hidden = true; });
  $('#btnDesignMenu').setAttribute('aria-expanded', 'false');
}

/* ------------------------------------------------------------------ */
/* init                                                                */
/* ------------------------------------------------------------------ */
function showShareNotice(message, href) {
  $('#shareNoticeText').textContent = message;
  $('#shareNoticeBack').href = href;
  $('#shareNotice').hidden = false;
  $('#app').hidden = true;
}

async function init() {
  const url = new URL(location.href);
  const editorHref = editorUrl(url).href;
  if (url.searchParams.has(SHARE_PARAM)) showShareNotice('Opening shared design…', editorHref);
  const link = await loadShareLink(url);
  if (link?.error) {
    showShareNotice(link.error, editorHref);
    return;
  }
  $('#shareNotice').hidden = true;
  $('#app').hidden = false;

  state.sharedCopy = Boolean(link?.design);
  if (state.sharedCopy) {
    const saved = $('#savedIndicator');
    saved.classList.add('shared-copy');
    saved.title = 'Edits stay in this tab. Copy Link saves a new snapshot.';
    $('#savedText').textContent = 'Shared copy';
    $('#backToDraft').href = editorHref;
    $('#backToDraft').hidden = false;
  }

  renderPalette();
  wireControls();
  updateUndoRedoButtons();

  // 1) لینک؟ 2) localStorage؟ 3) دیزاین پیش‌فرض
  if (state.sharedCopy) {
    loadDesign(link.design, { logText: 'Opened a shared design.' });
    toast('Opened a shared design.');
  } else {
    let restored = null;
    try {
      const raw = localStorage.getItem(LS_CURRENT);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.design && Array.isArray(parsed.design.nodes)) restored = parsed.design;
      }
    } catch { /* ignore */ }
    if (restored) {
      loadDesign(restored, { logText: 'Welcome back — your last design was restored.' });
    } else {
      loadDesign(defaultDesign(), { logText: 'Welcome to LoadForge — start with one service, or add components from the left.' });
    }
  }

  createCanvasInstance();
  try {
    state.chartsApi = createCharts($('#chartsContainer')) || null;
  } catch (err) {
    console.error('Charts failed to start:', err);
    $('#chartsContainer').innerHTML = '<div class="chart-card"><div class="chart-empty">Charts failed to load.</div></div>';
  }
  renderInspectorSafe();
  updateLoadUI();
  updatePlayButton();
  if (!state.sharedCopy) setSavedDone();

  requestAnimationFrame(loop);
}

window.addEventListener('hashchange', ({ oldURL, newURL }) => {
  if (isLegacyShareNavigation(oldURL, newURL)) location.reload();
});
init();
