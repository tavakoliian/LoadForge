// LoadForge — Inspector panel (Agent 3)
// renderInspector(container, node, engine, onChange)
// onChange(patch) — patch is {field: value} for top-level fields,
//   {extra: {key: value}} for kind-specific fields, or
//   {__action: 'duplicate'|'copy'|'delete'|'fault'|'clearFaults'|'cutEdge'|
//              'duplicateEdge'|'cutAnswers'|'packetLoss'|
//              'setConnectionWeight'|'setConnectionCut', ...} for actions.
// Returns { refresh(snapshot), destroy() } so app.js can update live
// numbers (RIGHT NOW / HOW BUSY IT IS) without rebuilding the inputs.
import { effectiveConnectionWeight } from './engine.js';
import { NODE_DEFS, effectiveCapacity, maxThroughput, formatThroughput } from './nodes.js';

const FAULTS = [
  { id: 'crash',   label: 'Crash',   desc: 'Stops it completely until you press Fix. Work it was holding is lost.' },
  { id: 'restart', label: 'Restart', desc: 'Stops, then comes back on its own. Work in flight is lost.', param: 'downMs', paramLabel: 'Down for', options: [1000, 2000, 5000, 10000], fmt: v => `${v / 1000}s` },
  { id: 'slow',    label: 'Slow',    desc: 'Every request takes that many times longer.', param: 'factor', paramLabel: 'Slower by', options: [2, 3, 5, 10, 20], fmt: v => `${v}×` },
  { id: 'stall',   label: 'Stall',   desc: 'Pauses for a while, then continues. Nothing is lost — but callers with a timeout will retry.', param: 'pauseMs', paramLabel: 'Pause for', options: [200, 500, 1000, 2000, 5000], fmt: v => `${v < 1000 ? v + 'ms' : (v / 1000) + 's'}` },
  { id: 'glitch',  label: 'Glitch',  desc: 'Stays up, but that share of answers is an error.', param: 'rate', paramLabel: 'Error share', options: [0.1, 0.25, 0.5, 0.75, 1], fmt: v => `${Math.round(v * 100)}%` },
];
// Stall is not offered on these kinds (per CONTRACT.md).
const NO_STALL = new Set(['queue', 'retryqueue', 'breaker', 'autoscaler', 'ratelimiter']);

const FIELD_SPECS = {
  rps:            { label: 'Offered load', type: 'slider', min: 1, max: 5000, step: 1, unit: 'req/s', hint: 'How many requests a second this client sends.' },
  trafficPattern: { label: 'Traffic shape', type: 'select', options: ['steady', 'ramp', 'spike', 'diurnal', 'bursty', 'herd'], labels: { steady: 'Steady', ramp: 'Slow ramp', spike: 'Spiky', diurnal: 'Daily wave', bursty: 'Bursty', herd: 'Thundering herd' }, hint: 'How the load changes over one cycle.' },
  periodS:        { label: 'Cycle length', type: 'number', min: 5, max: 3600, step: 5, unit: 's', hint: 'Length of one traffic cycle.' },
  burstiness:     { label: 'Burstiness', type: 'slider', min: 0, max: 1, step: 0.05, hint: '0 is steady, 1 is very uneven.' },
  jitter:         { label: 'Jitter', type: 'slider', min: 0, max: 1, step: 0.05, hint: 'Random wobble on each arrival.' },
  readShare:      { label: 'Read share', type: 'slider', min: 0, max: 100, step: 5, unit: '%', hint: 'Share of requests that are reads.' },
  keySpread:      { label: 'Key spread', type: 'select', options: ['even', 'few-hot', 'one-hot'], labels: { even: 'Even — all keys alike', 'few-hot': 'A few hot keys', 'one-hot': 'One hot key' }, hint: 'How unevenly keys are spread (64 keys, Zipf).' },
  burstSize:      { label: 'Average clump', type: 'number', min: 2, max: 50, step: 1, hint: 'Average burst size for bursty traffic.' },
  herdSize:       { label: 'Callers in the herd', type: 'number', min: 0, max: 5000, step: 50, hint: 'Callers arriving at once per cycle.' },
  herdSpreadMs:   { label: 'Spread the herd over', type: 'number', min: 0, max: 10000, step: 500, unit: 'ms', hint: '0 means all in the same millisecond.' },
  keySkew:        { label: 'Key skew', type: 'slider', min: 0, max: 2, step: 0.1, hint: '0 = even, higher = hotter keys.' },
  instances:      { label: 'Instances', type: 'stepper', min: 1, max: 512, step: 1, hint: 'How many copies are running.' },
  capacity:       { label: 'Slots per instance', type: 'stepper', min: 1, max: 4096, step: 1, hint: 'Requests one instance handles at once. Total slots = instances × this.' },
  serviceMs:      { label: 'Service time', type: 'slider', min: 0.1, max: 500, step: 0.5, unit: 'ms', hint: 'Average time to serve one request.' },
  serviceCv:      { label: 'How uneven the work is', type: 'slider', min: 0, max: 2, step: 0.05, hint: '0 = every request takes the same time.' },
  queueLimit:     { label: 'Most that can wait in line', type: 'stepper', min: 0, max: 20000, step: 1, hint: 'Queue limit. Beyond it, requests are turned away.' },
  hitRate:        { label: 'Hit rate', type: 'slider', min: 0, max: 100, step: 1, unit: '%', hint: 'Share of reads served from cache.' },
  errorRate:      { label: 'Random errors', type: 'slider', min: 0, max: 100, step: 1, unit: '%', hint: '% of requests that fail on their own.' },
  timeoutMs:      { label: 'Timeout', type: 'slider', min: 0, max: 10000, step: 100, unit: 'ms', hint: '0 = no timeout. Per attempt.' },
  retries:        { label: 'Retries', type: 'stepper', min: 0, max: 10, step: 1, hint: 'Extra tries after a failure.' },
  readFraction:   { label: 'Read share', type: 'slider', min: 0, max: 1, step: 0.05, hint: 'Share of traffic that is reads.' },
  lockMs:         { label: 'Lock contention', type: 'slider', min: 0, max: 100, step: 1, unit: 'ms', hint: 'Extra lock time writes pay.' },
  durability:     { label: 'Writes reach disk', type: 'select', options: ['before', '10ms', '100ms', '1s'], labels: { before: 'Before it answers', '10ms': 'Within 10ms', '100ms': 'Within 100ms', '1s': 'Within 1s' }, hint: 'Crash loses writes still waiting for disk.' },
  shardCount:     { label: 'Shards', type: 'stepper', min: 1, max: 64, step: 1, hint: 'Number of partitions.' },
  shardCapacity:  { label: 'Slots per shard', type: 'stepper', min: 1, max: 64, step: 1, hint: 'Capacity of one shard.' },
  hotKeyFraction: { label: 'Hot key share', type: 'slider', min: 0, max: 0.95, step: 0.05, hint: 'Share of traffic the hottest key takes.' },
  replicaCount:   { label: 'Replicas', type: 'stepper', min: 1, max: 16, step: 1, hint: 'Number of read replicas.' },
  replicationLagMs: { label: 'Replication lag', type: 'slider', min: 0, max: 5000, step: 50, unit: 'ms', hint: 'How far behind the copies are.' },
  flushDelayMs:   { label: 'Flush delay', type: 'slider', min: 0, max: 1000, step: 50, unit: 'ms', hint: 'Time before a confirmed write reaches disk.' },
  partitions:     { label: 'Partitions', type: 'stepper', min: 1, max: 64, step: 1, hint: 'Stream partitions.' },
  maxConnections: { label: 'Max connections', type: 'stepper', min: 1, max: 100000, step: 10, hint: 'Open connections held at once.' },
  holdSeconds:    { label: 'Connection held', type: 'slider', min: 1, max: 300, step: 5, unit: 's', hint: 'How long each connection stays open.' },
  coldStartMs:    { label: 'Cold start', type: 'slider', min: 0, max: 5000, step: 50, unit: 'ms', hint: 'Startup paid by the first call after silence.' },
  keepWarmMs:     { label: 'Stay warm for', type: 'slider', min: 0, max: 60000, step: 1000, unit: 'ms', hint: 'How long an instance stays warm.' },
  maxConcurrency: { label: 'Max concurrency', type: 'stepper', min: 1, max: 1000, step: 1, hint: 'Parallel executions allowed.' },
  targetUtil:     { label: 'Keep utilisation near', type: 'slider', min: 0.1, max: 0.95, step: 0.05, fmt: v => `${Math.round(v * 100)}%`, hint: 'Target utilisation for scaling.' },
  minInstances:   { label: 'Never scale below', type: 'stepper', min: 1, max: 512, step: 1, unit: 'instance(s)', hint: 'Minimum fleet size.' },
  maxInstances:   { label: 'Never scale above', type: 'stepper', min: 1, max: 512, step: 1, hint: 'Maximum fleet size.' },
  cooldownMs:     { label: 'Wait between changes', type: 'slider', min: 0, max: 60000, step: 500, unit: 'ms', hint: 'Cooldown between scaling actions.' },
  scaleStepPct:   { label: 'Change the fleet by', type: 'slider', min: 0, max: 1, step: 0.05, fmt: v => `${Math.round(v * 100)}%`, hint: 'How much the fleet grows or shrinks per step.' },
  warmupMs:       { label: 'New capacity takes', type: 'slider', min: 0, max: 30000, step: 500, unit: 'ms', hint: 'Time before new instances are ready.' },
  rateLimitRps:   { label: 'Rate limit', type: 'slider', min: 0, max: 10000, step: 10, unit: '/s', hint: '0 = unlimited. Token bucket.' },
  burst:          { label: 'Burst allowance', type: 'stepper', min: 0, max: 10000, step: 10, unit: 'requests', hint: 'Bucket size. Defaults to the rate.' },
  errorThreshold: { label: 'Trip when more than', type: 'slider', min: 0.05, max: 1, step: 0.05, fmt: v => `${Math.round(v * 100)}% of calls fail`, hint: 'Error ratio that trips the breaker.' },
  windowMs:       { label: 'Measured over', type: 'slider', min: 1000, max: 60000, step: 1000, unit: 'ms', hint: 'Sliding window for the error ratio.' },
  openMs:         { label: 'Stay open for', type: 'slider', min: 500, max: 30000, step: 500, unit: 'ms', hint: 'How long the circuit stays open.' },
  halfOpenProbes: { label: 'Test requests to check', type: 'stepper', min: 1, max: 10, step: 1, hint: 'Probes that must all succeed to close.' },
  bulkheadMax:    { label: 'Bulkhead size', type: 'stepper', min: 1, max: 512, step: 1, hint: 'Isolated slots for this dependency.' },
  acquireTimeoutMs: { label: 'Wait for a slot', type: 'slider', min: 0, max: 5000, step: 50, unit: 'ms', hint: 'How long a caller waits for a bulkhead slot.' },
  regions:        { label: 'Regions', type: 'stepper', min: 1, max: 8, step: 1, hint: 'Number of regions.' },
  failoverMs:     { label: 'Failover takes', type: 'slider', min: 0, max: 60000, step: 500, unit: 'ms', hint: 'Requests fail while failover runs.' },
};

function fmtVal(spec, v) {
  if (spec.fmt) return spec.fmt(v);
  if (spec.unit === '%') return `${v}%`;
  if (spec.unit) return `${v} ${spec.unit}`;
  return String(v);
}
function getField(node, key) {
  if (key in node) return node[key];
  return node.extra ? node.extra[key] : undefined;
}
function patchFor(node, key, value) {
  if (key in node) return { [key]: value };
  return { extra: { [key]: value } };
}
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}

export function renderInspector(container, node, engine, onChange) {
  const def = NODE_DEFS[node.kind] || NODE_DEFS.service;
  const emit = (patch) => { if (typeof onChange === 'function') onChange(patch); };
  container.innerHTML = '';
  container.classList.add('inspector');
  const live = {}; // refs updated by refresh()
  let destroyed = false;

  const frag = document.createDocumentFragment();

  // ---- header: editable name + kind blurb ----
  const head = el('div', 'insp-head');
  const nameInput = el('input', 'insp-name');
  nameInput.type = 'text'; nameInput.value = node.label || def.label;
  nameInput.setAttribute('aria-label', 'Node name');
  nameInput.addEventListener('change', () => emit({ label: nameInput.value.trim() || def.label }));
  head.appendChild(nameInput);
  const kindLine = el('div', 'insp-kind', `${def.label} · ${def.group}`);
  head.appendChild(kindLine);
  const blurb = el('p', 'insp-blurb', def.blurb);
  head.appendChild(blurb);
  frag.appendChild(head);

  // ---- HOW BUSY IT IS ----
  const busySec = section(frag, 'How busy it is');
  const busyBar = el('div', 'meter'); const busyFill = el('div', 'meter-fill'); busyBar.appendChild(busyFill);
  busySec.appendChild(busyBar);
  live.busyPct = el('div', 'insp-big', '—'); busySec.appendChild(live.busyPct);
  live.busyNote = el('div', 'insp-note', 'Waiting for traffic'); busySec.appendChild(live.busyNote);
  live.busyFill = busyFill;

  // ---- field sections ----
  const handleSec = section(frag, 'How much it can handle');
  const wrongSec = section(frag, 'When things go wrong');
  const seen = new Set();
  for (const key of def.fields || []) {
    if (seen.has(key)) continue; seen.add(key);
    const spec = FIELD_SPECS[key]; if (!spec) continue;
    const parent = (key === 'errorRate' || key === 'timeoutMs' || key === 'retries') ? wrongSec : handleSec;
    // client traffic fields go first in their own group
    parent.appendChild(fieldRow(node, key, spec, emit));
  }
  // Client-only extras that are not in def.fields ordering handled above; ensure rps etc. present.
  // Correctness checkboxes
  const corrSec = section(frag, 'Correctness');
  live.chargeBox = checkRow(corrSec, 'Each finished call charges money', !!(node.extra && node.extra.chargesMoney),
    v => emit({ extra: { chargesMoney: v } }), 'Only the correctness checks use this.');
  live.idemBox = checkRow(corrSec, 'Ignore repeats with an idempotency key', !!(node.extra && node.extra.idempotency),
    v => emit({ extra: { idempotency: v } }), 'Replays of the same request are answered once.');

  // ---- WHAT THAT WORKS OUT TO ----
  const outSec = section(frag, 'What that works out to');
  const outRows = {};
  for (const [k, label] of [['maxFinish', 'Most it can finish'], ['slotsHeld', 'Slots held'], ['keepUp', 'Can keep up with']]) {
    const row = el('div', 'insp-row'); row.appendChild(el('span', 'insp-k', label));
    const v = el('span', 'insp-v num'); row.appendChild(v); outSec.appendChild(row); outRows[k] = v;
  }
  live.outRows = outRows;
  const outHint = el('div', 'insp-note', 'If everything it calls answered instantly.');
  outSec.appendChild(outHint);

  // ---- BREAK IT ON PURPOSE ----
  const faultSec = section(frag, 'Break it on purpose');
  const faultStatus = el('div', 'insp-note', 'No fault on this component.');
  faultSec.appendChild(faultStatus); live.faultStatus = faultStatus;
  const faultList = FAULTS.filter(f => !(f.id === 'stall' && NO_STALL.has(node.kind)));
  let selectedFault = faultList[0] ? faultList[0].id : 'crash';
  const radioWrap = el('div', 'fault-radios');
  const paramWrap = el('div', 'fault-param');
  const faultDesc = el('div', 'insp-note');
  faultSec.appendChild(radioWrap); faultSec.appendChild(faultDesc); faultSec.appendChild(paramWrap);
  let paramValue = null;
  function renderFaultParam() {
    paramWrap.innerHTML = '';
    const f = faultList.find(x => x.id === selectedFault);
    faultDesc.textContent = f ? f.desc : '';
    if (!f || !f.param) { paramValue = null; return; }
    paramValue = f.options.includes(2000) ? 2000 : f.options[Math.floor(f.options.length / 2)];
    if (f.id === 'slow') paramValue = 5;
    if (f.id === 'glitch') paramValue = 0.5;
    const lab = el('label', 'insp-field-label', `${f.paramLabel}: `);
    const sel = document.createElement('select'); sel.className = 'insp-select';
    for (const o of f.options) { const op = document.createElement('option'); op.value = o; op.textContent = f.fmt(o); if (o === paramValue) op.selected = true; sel.appendChild(op); }
    sel.addEventListener('change', () => { paramValue = Number(sel.value); });
    lab.appendChild(sel); paramWrap.appendChild(lab);
  }
  faultList.forEach(f => {
    const lab = el('label', 'fault-radio');
    const inp = document.createElement('input'); inp.type = 'radio'; inp.name = `fault-${node.id}`; inp.value = f.id; inp.checked = f.id === selectedFault;
    inp.addEventListener('change', () => { selectedFault = f.id; renderFaultParam(); });
    lab.appendChild(inp); lab.appendChild(el('span', '', f.label)); radioWrap.appendChild(lab);
  });
  renderFaultParam();
  const faultBtns = el('div', 'insp-actions');
  const doFaultBtn = el('button', 'btn btn-danger', 'Apply fault');
  doFaultBtn.addEventListener('click', () => {
    const f = faultList.find(x => x.id === selectedFault) || faultList[0];
    const fault = { type: f.id, nodeId: node.id, atMs: 'now' };
    if (f.param) fault[f.param] = paramValue;
    if (engine && typeof engine.addFault === 'function') engine.addFault(fault);
    emit({ __action: 'fault', fault });
    faultStatus.textContent = `${f.label} applied. Press Fix to clear it.`;
    fixBtn.disabled = false;
  });
  const fixBtn = el('button', 'btn btn-ghost', 'Fix');
  fixBtn.disabled = true;
  fixBtn.addEventListener('click', () => {
    if (engine && typeof engine.clearFault === 'function') engine.clearFault(node.id);
    emit({ __action: 'clearFault', nodeId: node.id });
    faultStatus.textContent = 'No fault on this component.'; fixBtn.disabled = true;
  });
  faultBtns.appendChild(doFaultBtn); faultBtns.appendChild(fixBtn);
  faultSec.appendChild(faultBtns);
  const savedRow = el('div', 'insp-note', '');
  faultSec.appendChild(savedRow); live.savedRow = savedRow;
  const forgetBtn = el('button', 'btn btn-ghost btn-small', 'Forget saved faults');
  forgetBtn.addEventListener('click', () => emit({ __action: 'clearFaults' }));
  faultSec.appendChild(forgetBtn);

  // ---- CONNECTIONS ----
  const connSec = section(frag, 'Connections');
  live.connList = el('div', 'conn-list');
  connSec.appendChild(live.connList);
  refreshConnections();

  // ---- RIGHT NOW ----
  const nowSec = section(frag, 'Right now');
  const nowRows = {};
  for (const [k, label] of [['handling', 'Being handled now'], ['waitingCalls', 'Waiting on its calls'], ['waiting', 'Waiting in line'], ['finishing', 'Finishing'], ['arriving', 'Arriving'], ['p50', 'Typical request (p50)'], ['p95', 'Slower requests (p95)'], ['p99', 'Slowest requests (p99)'], ['failing', 'Failing'], ['completed', 'Completed'], ['failed', 'Failed']]) {
    const row = el('div', 'insp-row'); row.appendChild(el('span', 'insp-k', label));
    const v = el('span', 'insp-v num'); row.appendChild(v); nowSec.appendChild(row); nowRows[k] = v;
  }
  live.nowRows = nowRows;

  // ---- Duplicate / Copy / Delete ----
  const actions = el('div', 'insp-actions');
  const dupBtn = el('button', 'btn btn-ghost', 'Duplicate');
  dupBtn.addEventListener('click', () => emit({ __action: 'duplicate', nodeId: node.id }));
  const copyBtn = el('button', 'btn btn-ghost', 'Copy');
  copyBtn.addEventListener('click', () => emit({ __action: 'copy', nodeId: node.id }));
  const delBtn = el('button', 'btn btn-danger', 'Delete component');
  delBtn.addEventListener('click', () => emit({ __action: 'delete', nodeId: node.id }));
  actions.append(dupBtn, copyBtn, delBtn);
  frag.appendChild(actions);

  container.appendChild(frag);

  function refreshConnections() {
    live.connList.innerHTML = '';
    const design = (engine && (engine.design || (typeof engine.getDesign === 'function' && engine.getDesign()))) || null;
    const edges = design ? design.edges || [] : [];
    const mine = edges.filter(e => e.from === node.id || e.to === node.id);
    if (!mine.length) {
      live.connList.appendChild(el('div', 'insp-note', 'Not connected yet. Drag from its output port to another component.'));
      return;
    }
    for (const e of mine) {
      const other = e.from === node.id ? e.to : e.from;
      const outgoingClient = node.kind === 'client' && e.from === node.id;
      const target = outgoingClient ? design.nodes.find(n => n.id === other) : null;
      const name = target?.label || NODE_DEFS[target?.kind]?.label || other;
      const dir = e.from === node.id ? `To ${name}` : `From ${name}`;
      const row = el('div', 'conn-row');
      row.appendChild(el('span', 'insp-k', dir));
      if (outgoingClient) {
        const label = el('label', 'conn-weight', 'Weight');
        const input = el('input', 'insp-number num');
        input.type = 'number'; input.step = 'any'; input.inputMode = 'decimal';
        input.value = effectiveConnectionWeight(e);
        input.setAttribute('aria-label', `Weight to ${name}`);
        input.addEventListener('change', () => {
          emit({ __action: 'setConnectionWeight', edgeId: e.id, weight: input.valueAsNumber });
          input.value = effectiveConnectionWeight(e);
        });
        label.appendChild(input);
        row.appendChild(label);

        const cutLabel = () => e.cut === true ? 'Restore' : 'Cut';
        const cut = el('button', 'btn btn-ghost btn-small', cutLabel());
        cut.addEventListener('click', () => {
          emit({ __action: 'setConnectionCut', edgeId: e.id, cut: e.cut !== true });
          cut.textContent = cutLabel();
        });
        row.appendChild(cut);
      } else if (!design.nodes.some(n => n.id === e.from && n.kind === 'client')) {
        const cut = el('button', 'btn btn-ghost btn-small', 'Cut connection…');
        cut.addEventListener('click', () => emit({ __action: 'cutEdge', edgeId: e.id }));
        row.appendChild(cut);
      }
      const more = el('button', 'btn btn-ghost btn-small', 'More…');
      more.addEventListener('click', () => emit({ __action: 'edgeDetails', edgeId: e.id }));
      row.appendChild(more); live.connList.appendChild(row);
      // edge fault shortcuts
      const ef = el('div', 'conn-faults');
      const dup5 = el('button', 'btn btn-ghost btn-small', 'Duplicate 5%');
      dup5.addEventListener('click', () => emit({ __action: 'duplicateEdge', edgeId: e.id, rate: 0.05 }));
      const cutAns = el('button', 'btn btn-ghost btn-small', 'Cut answers');
      cutAns.addEventListener('click', () => emit({ __action: 'cutAnswers', edgeId: e.id }));
      const loss = el('label', 'insp-field-label', 'Packet loss ');
      const lossSel = document.createElement('select'); lossSel.className = 'insp-select';
      for (const p of [0, 0.01, 0.05, 0.1, 0.25, 0.5]) { const o = document.createElement('option'); o.value = p; o.textContent = `${Math.round(p * 100)}%`; if ((e.lossRate || 0) === p) o.selected = true; lossSel.appendChild(o); }
      lossSel.addEventListener('change', () => emit({ __action: 'packetLoss', edgeId: e.id, lossRate: Number(lossSel.value) }));
      loss.appendChild(lossSel); ef.append(dup5, cutAns, loss); live.connList.appendChild(ef);
    }
  }

  function refresh(snapshot) {
    if (destroyed) return;
    const snapNode = snapshot && snapshot.nodes ? snapshot.nodes.find(n => n.id === node.id) : null;
    const busy = snapNode ? (snapNode.busyPct ?? 0) : 0;
    live.busyPct.textContent = `${Math.round(busy)}% busy`;
    live.busyFill.style.width = `${Math.min(100, Math.max(0, busy))}%`;
    live.busyFill.style.background = busy > 95 ? 'var(--danger, #FB7185)' : busy > 70 ? 'var(--warn, #FBBF24)' : 'var(--ok, #34D399)';
    live.busyNote.textContent = snapNode ? `${snapNode.waiting || 0} waiting in line · p99 ${snapNode.p99 != null ? Math.round(snapNode.p99) + 'ms' : '—'}` : 'Waiting for traffic';
    // WHAT THAT WORKS OUT TO
    const maxT = maxThroughput(node);
    live.outRows.maxFinish.textContent = isFinite(maxT) ? `${formatThroughput(maxT)} — ${effectiveCapacity(node)} at once ÷ ${node.serviceMs}ms each` : '—';
    live.outRows.slotsHeld.textContent = snapNode && snapNode.slotsHeld != null ? `${snapNode.slotsHeld}/${effectiveCapacity(node)}` : `0/${effectiveCapacity(node)}`;
    const offered = snapshot ? (snapshot.offered || 0) : 0;
    live.outRows.keepUp.textContent = offered > 0 && isFinite(maxT) ? `${(maxT / offered).toFixed(1)}×` : '—';
    // RIGHT NOW
    const r = live.nowRows;
    const set = (k, v) => { if (r[k]) r[k].textContent = v; };
    if (snapNode) {
      set('handling', String(snapNode.busy ?? snapNode.handling ?? '—'));
      set('waitingCalls', String(snapNode.waitingCalls ?? '—'));
      set('waiting', String(snapNode.waiting ?? 0));
      set('finishing', snapNode.finishing != null ? `${snapNode.finishing}/s` : '—');
      set('arriving', snapNode.arriving != null ? `${snapNode.arriving}/s` : '—');
      set('p50', snapNode.p50 != null ? `${Math.round(snapNode.p50)}ms` : '—');
      set('p95', snapNode.p95 != null ? `${Math.round(snapNode.p95)}ms` : '—');
      set('p99', snapNode.p99 != null ? `${Math.round(snapNode.p99)}ms` : '—');
      set('failing', snapNode.failingPct != null ? `${snapNode.failingPct.toFixed(1)}%` : '—');
      set('completed', String(snapNode.completed ?? '—'));
      set('failed', String(snapNode.failed ?? '—'));
    } else {
      for (const k of Object.keys(r)) set(k, '—');
    }
    if (snapshot && snapshot.faultCount != null) {
      live.savedRow.textContent = snapshot.faultCount > 0 ? `${snapshot.faultCount} fault(s) saved with this run. Reset plays them again at the same moments.` : '';
    }
  }

  refresh(null);
  return {
    refresh,
    destroy() { destroyed = true; container.innerHTML = ''; },
  };
}

function section(frag, title) {
  const sec = el('section', 'insp-section');
  sec.appendChild(el('h3', 'insp-section-title', title.toUpperCase()));
  frag.appendChild(sec);
  return sec;
}

function checkRow(parent, label, checked, onToggle, hint) {
  const lab = el('label', 'insp-check');
  const inp = document.createElement('input'); inp.type = 'checkbox'; inp.checked = !!checked;
  inp.addEventListener('change', () => onToggle(inp.checked));
  lab.appendChild(inp); lab.appendChild(el('span', '', label));
  parent.appendChild(lab);
  if (hint) parent.appendChild(el('div', 'insp-note', hint));
  return inp;
}

function fieldRow(node, key, spec, emit) {
  const wrap = el('div', 'insp-field');
  const head = el('div', 'insp-field-head');
  head.appendChild(el('label', 'insp-field-label', spec.label));
  const val = el('span', 'insp-field-value num');
  head.appendChild(val);
  wrap.appendChild(head);
  const current = getField(node, key);
  const apply = (v) => { emit(patchFor(node, key, v)); val.textContent = fmtVal(spec, v); };

  if (spec.type === 'select') {
    const sel = document.createElement('select'); sel.className = 'insp-select';
    for (const o of spec.options) {
      const op = document.createElement('option'); op.value = o;
      op.textContent = (spec.labels && spec.labels[o]) || o;
      if (String(o) === String(current)) op.selected = true; sel.appendChild(op);
    }
    sel.addEventListener('change', () => {
      const v = spec.options.find(o => String(o) === sel.value);
      apply(v !== undefined ? v : sel.value);
    });
    val.textContent = (spec.labels && spec.labels[current]) || current;
    wrap.appendChild(sel);
  } else if (spec.type === 'slider') {
    const inp = document.createElement('input'); inp.type = 'range';
    inp.min = spec.min; inp.max = spec.max; inp.step = spec.step; inp.value = current ?? spec.min;
    inp.className = 'insp-slider';
    inp.addEventListener('input', () => { val.textContent = fmtVal(spec, Number(inp.value)); });
    inp.addEventListener('change', () => apply(Number(inp.value)));
    val.textContent = fmtVal(spec, current ?? spec.min);
    wrap.appendChild(inp);
  } else {
    // stepper / number with − / + buttons
    const row = el('div', 'insp-stepper');
    const minus = el('button', 'btn btn-ghost btn-small', '−');
    const inp = document.createElement('input'); inp.type = 'number';
    inp.min = spec.min; inp.max = spec.max; inp.step = spec.step; inp.value = current ?? spec.min;
    inp.className = 'insp-number'; inp.setAttribute('aria-label', spec.label);
    const plus = el('button', 'btn btn-ghost btn-small', '+');
    const commit = () => {
      let v = Number(inp.value);
      if (Number.isNaN(v)) v = spec.min;
      v = Math.min(spec.max, Math.max(spec.min, v));
      inp.value = v; apply(v);
    };
    minus.addEventListener('click', () => { inp.value = Number(inp.value) - spec.step; commit(); });
    plus.addEventListener('click', () => { inp.value = Number(inp.value) + spec.step; commit(); });
    inp.addEventListener('change', commit);
    val.textContent = fmtVal(spec, current ?? spec.min);
    row.append(minus, inp, plus); wrap.appendChild(row);
  }
  if (spec.hint) wrap.appendChild(el('div', 'insp-note', spec.hint));
  return wrap;
}
