// LoadForge — Simulation Engine (Agent 1)
// Pure discrete-event simulator. No React, no DOM, no I/O, no external deps.
// Deterministic: same seed + same design => same run.

const MAX_LIVE_REQUESTS = 200000;
const MAX_HOPS = 32;
const MAX_EVENTS_PER_ADVANCE = 60000;
const MAX_DELTA_MS = 100;
const LATENCY_RING = 4096;
const LATENCY_WINDOW_MS = 5000;
const RATE_WINDOW_MS = 1000;

// ---------------------------------------------------------------- PRNG
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class RNG {
  constructor(seed) { this.next = mulberry32(seed >>> 0 || 1); }
  uniform() { return this.next(); }
  exponential(meanMs) {
    const u = Math.max(1e-9, 1 - this.uniform());
    return -Math.log(u) * meanMs;
  }
  // Gamma via Marsaglia-Tsang. mean + cv. cv=0 => deterministic.
  gamma(mean, cv) {
    if (!mean || mean <= 0) return 0;
    if (!cv || cv <= 0) return mean;
    const shape = 1 / (cv * cv);
    const scale = mean / shape;
    return gammaSample(this, shape) * scale;
  }
}

function gammaSample(rng, shape) {
  if (shape < 1) {
    // Boost: Gamma(shape) = Gamma(shape+1) * U^(1/shape)
    const g = gammaSample(rng, shape + 1);
    return g * Math.pow(rng.uniform(), 1 / shape);
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x, v;
    do {
      x = gauss(rng);
      v = 1 + c * x;
    } while (v <= 0);
    v = v * v * v;
    const u = rng.uniform();
    if (u < 1 - 0.0331 * (x * x) * (x * x)) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}
function gauss(rng) {
  let u = 0, v = 0;
  while (u === 0) u = rng.uniform();
  while (v === 0) v = rng.uniform();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// ---------------------------------------------------------------- Min-heap
class MinHeap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(ev) {
    const a = this.a;
    a.push(ev);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (cmp(a[p], a[i]) <= 0) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.a;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1;
        let m = i;
        if (l < a.length && cmp(a[l], a[m]) < 0) m = l;
        if (r < a.length && cmp(a[r], a[m]) < 0) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
  peek() { return this.a[0]; }
}
function cmp(x, y) {
  if (x.time !== y.time) return x.time - y.time;
  return x.seq - y.seq;
}

// ---------------------------------------------------------------- Helpers
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
export function isValidConnectionWeight(weight) { return Number.isFinite(weight) && weight > 0; }
export function effectiveConnectionWeight(edge) { return isValidConnectionWeight(edge.weight) ? edge.weight : 1; }
function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}
function defaultNodeCfg(kind) {
  // UI defaults from CONTRACT (live-observed). Engine-side fallbacks.
  const base = {
    instances: 1, capacity: 8, serviceMs: 25, serviceCv: 0.6,
    queueLimit: 64, rps: 50, timeoutMs: 0, retries: 0,
    hitRate: 0.8, errorRate: 0, extra: {},
  };
  switch (kind) {
    case 'client': return { ...base, capacity: 1, serviceMs: 0, serviceCv: 0, queueLimit: 0, timeoutMs: 2000 };
    case 'lb': return { ...base, capacity: 256, serviceMs: 0.5, serviceCv: 0.2, queueLimit: 1024 };
    case 'service': return { ...base, capacity: 64, serviceMs: 25, serviceCv: 0.6, queueLimit: 64 };
    case 'cache': return { ...base, capacity: 32, serviceMs: 3, serviceCv: 0.4, queueLimit: 256, hitRate: 0.8 };
    case 'db': return { ...base, capacity: 6, serviceMs: 30, serviceCv: 0.6, queueLimit: 64 };
    case 'queue': return { ...base, capacity: 1, serviceMs: 1, serviceCv: 0.2, queueLimit: 5000 };
    case 'retryqueue': return { ...base, capacity: 1, serviceMs: 1, serviceCv: 0.2, queueLimit: 5000 };
    case 'worker': return { ...base, capacity: 4, serviceMs: 25, serviceCv: 0.6, queueLimit: 0 };
    case 'transcoder': return { ...base, capacity: 4, serviceMs: 25, serviceCv: 0.6, queueLimit: 0 };
    case 'replica': return { ...base, capacity: 4, serviceMs: 20, serviceCv: 0.6, queueLimit: 64 };
    case 'shard': return { ...base, capacity: 4, serviceMs: 25, serviceCv: 0.6, queueLimit: 32 };
    case 'ratelimiter': return { ...base, capacity: 256, serviceMs: 0.5, serviceCv: 0.2, queueLimit: 1024, extra: { rateLimitRps: 100, burst: 100 } };
    case 'breaker': return { ...base, capacity: 256, serviceMs: 0.5, serviceCv: 0.2, queueLimit: 1024, extra: { errorThreshold: 0.5, windowMs: 5000, openMs: 3000, halfOpenProbes: 3 } };
    case 'lambda': return { ...base, capacity: 8, serviceMs: 25, serviceCv: 0.6, queueLimit: 64, extra: { coldStartMs: 350, keepWarmMs: 10000, maxConcurrency: 100 } };
    case 'websocket': return { ...base, capacity: 64, serviceMs: 5, serviceCv: 0.4, queueLimit: 64, extra: { connectionMs: 30000 } };
    case 'autoscaler': return { ...base, capacity: 1, serviceMs: 0, serviceCv: 0, queueLimit: 0, extra: { targetUtil: 0.7, minCapacity: 1, maxCapacity: 12, cooldownMs: 3000, scaleStepPct: 0.5, warmupMs: 4000 } };
    case 'bulkhead': return { ...base, capacity: 32, serviceMs: 1, serviceCv: 0.2, queueLimit: 64, extra: { bulkheadMax: 32 } };
    case 'writebehind': return { ...base, capacity: 32, serviceMs: 1, serviceCv: 0.4, queueLimit: 256, extra: { flushDelayMs: 200 } };
    case 'cdn': return { ...base, capacity: 32, serviceMs: 3, serviceCv: 0.4, queueLimit: 256, hitRate: 0.9 };
    default: return base;
  }
}

function nodeCfg(designNode) {
  const d = defaultNodeCfg(designNode.kind);
  const n = designNode;
  return {
    instances: n.instances ?? d.instances,
    capacity: n.capacity ?? d.capacity,
    serviceMs: n.serviceMs ?? d.serviceMs,
    serviceCv: n.serviceCv ?? d.serviceCv,
    queueLimit: n.queueLimit ?? d.queueLimit,
    rps: n.rps ?? d.rps,
    timeoutMs: n.timeoutMs ?? d.timeoutMs,
    retries: n.retries ?? d.retries,
    hitRate: n.hitRate ?? d.hitRate,
    errorRate: n.errorRate ?? d.errorRate,
    extra: { ...d.extra, ...(n.extra || {}) },
  };
}

// ---------------------------------------------------------------- Engine
export class Engine {
  constructor(design, seed = 1) {
    this.design = design || { version: 1, nodes: [], edges: [], seed: 1, faults: [] };
    this.seed = (design && design.seed != null ? design.seed : seed) >>> 0 || 1;
    this.loadMultiplier = 1;
    this.speed = 1;
    this._seq = 0;
    this._reqId = 0;
    this._buildRuntime();
    this.reset();
  }

  // ---- runtime structures (rebuilt when design changes) ----
  _buildRuntime() {
    const d = this.design;
    this.nodes = new Map(); // id -> runtime node
    for (const n of d.nodes || []) {
      const cfg = nodeCfg(n);
      this.nodes.set(n.id, {
        def: n, cfg,
        busy: 0, queue: [], // waiting frames
        instancesCurrent: cfg.instances,
        // breaker
        breakerState: 'closed', breakerOpenedAt: 0, breakerProbes: 0,
        breakerWindow: [], // {t, ok}
        breakerTrips: 0,
        // rate limiter
        tokens: (cfg.extra.rateLimitRps ?? 100),
        lastRefill: 0,
        // faults
        crashed: false, crashUntil: 0, slowFactor: 1, glitchRate: 0,
        stallUntil: 0, pauseUntil: 0, crashedInstances: 0,
        // lambda
        lastUsed: -Infinity,
        // autoscaler
        lastScaleAt: -Infinity, pendingScaleAt: 0, pendingScaleTo: 0,
        // stats
        completed: 0, failed: 0, latSamples: [],
        lockWaitMs: 0,
      });
    }
    this.outEdges = new Map(); // nodeId -> [edge]
    for (const edge of d.edges || []) this._indexEdge(edge);
    this.clients = (d.nodes || []).filter((n) => n.kind === 'client').map((n) => n.id);
  }

  reset() {
    this.now = 0;
    this.rng = new RNG(this.seed);
    this.heap = new MinHeap();
    this._seq = 0;
    this._reqId = 0;
    this.live = new Map(); // reqId -> req
    this.latRing = []; // {t, ms}
    this.offeredEvents = []; // timestamps
    this.clientSendEvents = new Map(); // edgeId -> send timestamps
    this.clientRotations = new Map(); // clientId -> routing progress
    this.goodputEvents = [];
    this.failedEvents = [];
    this.failuresByReason = {};
    this.totalOffered = 0; this.totalCompleted = 0; this.totalFailed = 0; this.totalLost = 0;
    this.lastTrace = null;
    this.faultSchedule = [...(this.design.faults || [])];
    // reset per-node runtime
    for (const rt of this.nodes.values()) {
      rt.busy = 0; rt.queue = [];
      rt.instancesCurrent = rt.cfg.instances;
      rt.breakerState = 'closed'; rt.breakerOpenedAt = 0; rt.breakerProbes = 0;
      rt.breakerWindow = []; rt.breakerTrips = 0;
      rt.tokens = (rt.cfg.extra.rateLimitRps ?? 100); rt.lastRefill = 0;
      rt.crashed = false; rt.crashUntil = 0; rt.slowFactor = 1; rt.glitchRate = 0;
      rt.stallUntil = 0; rt.pauseUntil = 0; rt.crashedInstances = 0;
      rt.lastUsed = -Infinity;
      rt.lastScaleAt = -Infinity; rt.pendingScaleAt = 0; rt.pendingScaleTo = 0;
      rt.completed = 0; rt.failed = 0; rt.latSamples = [];
    }
    this.partitionedSources = new Set(); // owners blocking all their outgoing connections
    this.partitionOwnersByEdge = new Map(); // explicitly targeted connection id -> Set of owners
    // schedule faults
    for (const f of this.faultSchedule) {
      this._schedule({ time: Math.max(0, f.atMs ?? 0), kind: 'fault', fault: f });
    }
    // schedule first arrival per client + first tick
    for (const cid of this.clients) this._scheduleNextArrival(cid, 0);
    this._schedule({ time: 100, kind: 'tick' });
  }

  setLoad(multiplier) { this.loadMultiplier = multiplier > 0 ? multiplier : 1; }
  setSpeed(s) { this.speed = s; }

  updateNode(id, patch) {
    const rt = this.nodes.get(id);
    if (!rt) return;
    Object.assign(rt.def, patch);
    // re-derive cfg (hot-swap, no reset)
    const cfg = nodeCfg(rt.def);
    // keep runtime-only fields (busy, breaker, tokens) — only replace config
    rt.cfg = cfg;
    if (patch.instances != null) rt.instancesCurrent = cfg.instances;
  }

  _indexEdge(edge) {
    if (!this.outEdges.has(edge.from)) this.outEdges.set(edge.from, []);
    this.outEdges.get(edge.from).push(edge);
  }

  addEdge(edge) {
    (this.design.edges ||= []).push(edge);
    this._indexEdge(edge);
  }

  removeEdge(id) {
    const edges = this.design.edges || [];
    const index = edges.findIndex((e) => e.id === id);
    if (index < 0) return;
    const [edge] = edges.splice(index, 1);
    this.outEdges.set(edge.from, (this.outEdges.get(edge.from) || []).filter((e) => e.id !== id));
    this.clientSendEvents.delete(id);
  }

  // ---- faults ----
  addFault(fault) {
    // fault: {type, nodeId, atMs, factor?, rate?, downMs?, pauseMs?, edgeIds?}
    const f = { ...(fault || {}), atMs: fault && fault.atMs != null ? fault.atMs : this.now };
    this.faultSchedule.push(f);
    this._schedule({ time: Math.max(this.now, f.atMs), kind: 'fault', fault: f });
  }
  clearFault(nodeId) {
    this.partitionedSources.delete(nodeId);
    for (const [id, owners] of this.partitionOwnersByEdge) {
      owners.delete(nodeId);
      if (!owners.size) this.partitionOwnersByEdge.delete(id);
    }
    const rt = this.nodes.get(nodeId);
    if (!rt) return;
    rt.crashed = false; rt.crashUntil = 0; rt.slowFactor = 1; rt.glitchRate = 0;
    rt.stallUntil = 0; rt.pauseUntil = 0; rt.crashedInstances = 0;
  }

  // ---- scheduling ----
  _schedule(ev) {
    ev.seq = this._seq++;
    this.heap.push(ev);
  }
  _effectiveRps(clientId) {
    const rt = this.nodes.get(clientId);
    if (!rt) return 0;
    const base = rt.cfg.rps * this.loadMultiplier;
    const pattern = rt.def.extra?.trafficPattern || rt.def.trafficShape || 'steady';
    const periodS = rt.def.extra?.trafficPeriodS ?? rt.def.extra?.cycleLength ?? 60;
    const periodMs = Math.max(1000, periodS * 1000);
    const t = this.now % periodMs;
    const frac = t / periodMs;
    switch (pattern) {
      case 'ramp': return base * Math.min(1, frac + 0.001);
      case 'spike': return frac < 0.9 ? base * 0.1 : base * 4;
      case 'diurnal': return base * (1.125 + 0.875 * Math.cos((frac * 2 * Math.PI) - Math.PI));
      case 'bursty': return base; // clumping handled at generation (geometric clumps)
      case 'herd': return base; // herd handled at period boundary
      default: return base; // steady
    }
  }
  _scheduleNextArrival(clientId, fromTime) {
    const rt = this.nodes.get(clientId);
    if (!rt) return;
    const pattern = rt.def.extra?.trafficPattern || rt.def.trafficShape || 'steady';
    const rps = this._effectiveRps(clientId);
    if (rps <= 0) return;
    let delay = this.rng.exponential(1000 / rps);
    if (pattern === 'bursty') {
      // geometric clump: sometimes several arrivals at once
      const burstSize = rt.def.extra?.burstSize ?? rt.def.extra?.averageClump ?? 10;
      if (this.rng.uniform() < 0.3) {
        const n = 1 + Math.floor(this.rng.exponential(burstSize));
        for (let i = 0; i < Math.min(n, 20); i++) {
          this._schedule({ time: fromTime + i * 0.5, kind: 'arrival', clientId, burst: true });
        }
        this._schedule({ time: fromTime + delay * burstSize, kind: 'arrival', clientId });
        return;
      }
    }
    if (pattern === 'herd') {
      const periodMs = Math.max(1000, (rt.def.extra?.trafficPeriodS ?? 60) * 1000);
      const herdSize = rt.def.extra?.herdSize ?? rt.def.extra?.callersInHerd ?? 500;
      const spread = rt.def.extra?.herdSpreadMs ?? rt.def.extra?.herdSpread ?? 0;
      // next herd at period boundary
      const nextBoundary = (Math.floor(fromTime / periodMs) + 1) * periodMs;
      for (let i = 0; i < Math.min(herdSize, 5000); i++) {
        const jitter = spread ? this.rng.uniform() * spread : 0;
        this._schedule({ time: nextBoundary + jitter, kind: 'arrival', clientId, herd: true });
      }
    }
    this._schedule({ time: fromTime + delay, kind: 'arrival', clientId });
  }

  // ---- main loop ----
  advance(dtMs) {
    const dt = Math.min(dtMs, MAX_DELTA_MS);
    const end = this.now + dt;
    let processed = 0;
    while (this.heap.size && processed < MAX_EVENTS_PER_ADVANCE) {
      const ev = this.heap.peek();
      if (ev.time > end) break;
      this.heap.pop();
      this.now = ev.time;
      this._handle(ev);
      processed++;
    }
    this.now = end;
    // run ticks for autoscaler etc. (bounded, at advance boundary)
    this._runTicks(dt);
  }

  _handle(ev) {
    switch (ev.kind) {
      case 'arrival': this._onArrival(ev.clientId); break;
      case 'finish': this._onFinish(ev.frame); break;
      case 'timeout': this._onTimeout(ev.frame); break;
      case 'retry': this._onRetry(ev.frame); break;
      case 'fault': this._applyFault(ev.fault); break;
      case 'unfault': this._clearFaultTimed(ev); break;
      case 'tick': this._onTick(); break;
      case 'drain': this._onDrain(ev.nodeId); break;
      case 'flush': this._onFlush(ev); break;
      default: break;
    }
  }

  _onTick() {
    // autoscaler + lambda warmup bookkeeping, every 100ms sim time
    this._schedule({ time: this.now + 100, kind: 'tick' });
    for (const [id, rt] of this.nodes) {
      if (rt.def.kind !== 'autoscaler') continue;
      const targets = (this.outEdges.get(id) || []).map((e) => e.to);
      for (const tid of targets) {
        const trt = this.nodes.get(tid);
        if (!trt) continue;
        const cap = Math.max(1, trt.instancesCurrent * trt.cfg.capacity);
        const util = cap ? (trt.busy + trt.queue.length) / cap : 0;
        const ex = rt.cfg.extra;
        const targetUtil = ex.targetUtil ?? 0.7;
        const minC = ex.minCapacity ?? 1, maxC = ex.maxCapacity ?? 12;
        const cooldown = ex.cooldownMs ?? 3000;
        if (util > targetUtil && trt.instancesCurrent < maxC && this.now - rt.lastScaleAt >= cooldown) {
          if (!rt.pendingScaleAt) {
            const step = Math.max(1, Math.round(trt.instancesCurrent * (ex.scaleStepPct ?? 0.5)));
            rt.pendingScaleTo = Math.min(maxC, trt.instancesCurrent + step);
            rt.pendingScaleAt = this.now + (ex.warmupMs ?? 4000);
          }
        } else if (util < targetUtil * 0.5 && trt.instancesCurrent > minC) {
          trt.instancesCurrent = Math.max(minC, trt.instancesCurrent - 1);
          rt.lastScaleAt = this.now;
        }
        if (rt.pendingScaleAt && this.now >= rt.pendingScaleAt) {
          trt.instancesCurrent = rt.pendingScaleTo;
          rt.lastScaleAt = this.now;
          rt.pendingScaleAt = 0;
        }
      }
    }
  }

  _runTicks() { /* ticks are event-driven; kept for API symmetry */ }

  // ---- arrivals / requests ----
  _onArrival(clientId) {
    const rt = this.nodes.get(clientId);
    if (!rt) return;
    // schedule next (unless this was a burst/herd extra — those still chain)
    this._scheduleNextArrival(clientId, this.now);
    this.totalOffered++; this.offeredEvents.push(this.now);
    const edges = this._availableOutgoingConnections(clientId);
    // An isolated Client needs no slot. Only advance its rotation on dispatch.
    if (edges.length && this.live.size >= MAX_LIVE_REQUESTS) {
      this._recordFailure('shed');
      this.totalFailed++; this.failedEvents.push(this.now); this.totalLost++;
      return;
    }
    const key = this._pickKey(rt);
    const req = {
      id: ++this._reqId, clientId, key,
      start: this.now, hops: [], done: false, failedReason: null,
      depth: 0, trace: [],
    };
    const next = this._pickClientEdge(clientId, edges);
    if (!next) { this._failRequest(req, 'no-route', null); return; }
    this.live.set(req.id, req);
    this._callDownstream(req, next, null);
  }

  _pickKey(clientRt) {
    const skew = clientRt.def.extra?.keySkew ?? clientRt.def.extra?.keySpreadSkew ?? 0;
    if (!skew || skew <= 0) return Math.floor(this.rng.uniform() * 64);
    // Zipf-ish over 64 keys: hotter keys more likely
    const r = this.rng.uniform();
    const idx = Math.floor(64 * Math.pow(r, 1 + skew * 2));
    return clamp(idx, 0, 63);
  }

  _isEdgeCut(edge) {
    return this.partitionedSources.has(edge.from) || this.partitionOwnersByEdge.has(edge.id) ||
      (edge.cut === true && this.nodes.get(edge.from)?.def.kind === 'client');
  }

  _availableOutgoingConnections(fromId) {
    const fromClient = this.nodes.get(fromId)?.def.kind === 'client';
    return (this.outEdges.get(fromId) || []).filter((edge) =>
      !this._isEdgeCut(edge) && (!fromClient || this.nodes.has(edge.to)));
  }

  _routeNext(fromNode, req, edges) {
    if (fromNode.kind === 'client') return this._pickClientEdge(fromNode.id, edges);
    if (edges.length === 1) return edges[0];
    if (fromNode.kind === 'shard') return edges[req.key % edges.length];
    return this._pickLeastLoadedOrWeighted(edges);
  }

  _pickClientEdge(clientId, edges) {
    if (edges.length < 2) {
      this.clientRotations.delete(clientId);
      return edges[0] ?? null;
    }
    let rotation = this.clientRotations.get(clientId);
    if (!rotation || rotation.entries.length !== edges.length || edges.some((edge, i) => {
      const entry = rotation.entries[i];
      return entry.id !== edge.id || entry.weight !== effectiveConnectionWeight(edge);
    })) {
      const entries = edges.map((edge) => ({ id: edge.id, weight: effectiveConnectionWeight(edge), credit: 0 }));
      // Scale by the largest weight so the total cannot overflow.
      const maxWeight = entries.reduce((max, entry) => Math.max(max, entry.weight), 0);
      const totalWeight = entries.reduce((sum, entry) => sum + entry.weight / maxWeight, 0);
      rotation = { entries, maxWeight, totalWeight };
      this.clientRotations.set(clientId, rotation);
    }
    // Smooth weighted round robin: accumulate credit and charge the winner.
    const { entries, maxWeight, totalWeight } = rotation;
    let best = 0;
    for (let i = 0; i < entries.length; i++) {
      entries[i].credit += entries[i].weight / maxWeight;
      if (entries[i].credit > entries[best].credit) best = i;
    }
    entries[best].credit -= totalWeight;
    return edges[best];
  }

  _pickLeastLoadedOrWeighted(edges) {
    const weights = edges.map((e) => e.weight ?? 1);
    const allEqual = weights.every((w) => w === weights[0]);
    if (!allEqual) {
      const total = weights.reduce((a, b) => a + b, 0);
      let r = this.rng.uniform() * total;
      for (let i = 0; i < edges.length; i++) {
        r -= weights[i];
        if (r <= 0) return edges[i];
      }
      return edges[edges.length - 1];
    }
    // least-loaded: min (queued+busy)/capacity
    let best = edges[0], bestScore = Infinity;
    for (const e of edges) {
      const rt = this.nodes.get(e.to);
      if (!rt) continue;
      const cap = Math.max(1, rt.instancesCurrent * rt.cfg.capacity);
      const score = (rt.busy + rt.queue.length) / cap;
      if (score < bestScore) { bestScore = score; best = e; }
    }
    return best;
  }

  // ---- downstream call (holds caller slot while waiting) ----
  _callDownstream(req, connection, parentFrame) {
    if (req.done) return;
    if (req.depth >= MAX_HOPS) { this._failRequest(req, 'depth', parentFrame); return; }
    const frame = {
      req, connection, parentFrame,
      fromClient: this.nodes.get(connection.from)?.def.kind === 'client',
      attempt: 0, startTime: this.now, serviceStart: 0,
      waitingMs: 0, workingMs: 0, timedOut: false, orphaned: false,
      childrenPending: 0, childrenDone: 0, childFailed: null,
    };
    req.depth++;
    this._sendFrame(frame);
  }

  _sendFrame(frame) {
    const id = frame.connection.id;
    if (frame.fromClient && id != null) {
      let sends = this.clientSendEvents.get(id);
      if (!sends) {
        sends = [];
        this.clientSendEvents.set(id, sends);
      }
      sends.push(this.now);
    }
    this._enterNode(frame);
  }

  _enterNode(frame) {
    const nodeId = frame.connection.to;
    const rt = this.nodes.get(nodeId);
    if (!rt) { this._finishFrame(frame, true, null); return; }
    const kind = rt.def.kind;

    // faults: crashed / paused / stall
    if (rt.crashed || this.now < rt.crashUntil) {
      this._failFrame(frame, 'crashed'); return;
    }
    if (this.now < rt.pauseUntil || this.now < rt.stallUntil) {
      // wait in queue until pause ends (caller timeout still ticks)
      rt.queue.push(frame);
      frame.waitingMs = 0;
      this._schedule({ time: Math.max(rt.pauseUntil, rt.stallUntil), kind: 'drain', nodeId });
      this._armTimeout(frame);
      return;
    }
    // circuit breaker (only on breaker nodes, and as a gate in front of downstream)
    if (kind === 'breaker') {
      const st = this._breakerCheck(rt);
      if (st === 'open') { this._failFrame(frame, 'rejected'); return; }
    }
    // rate limiter
    if (kind === 'ratelimiter') {
      this._refillTokens(rt);
      if (rt.tokens < 1) { this._failFrame(frame, 'throttled'); return; }
      rt.tokens -= 1;
    }
    // bulkhead: fail fast if downstream pool full
    if (kind === 'bulkhead') {
      const max = rt.cfg.extra.bulkheadMax ?? 32;
      if (rt.busy >= max) { this._failFrame(frame, 'rejected'); return; }
    }
    // cache / CDN hit: serve locally, do not go downstream
    if ((kind === 'cache' || kind === 'cdn') && this.rng.uniform() < rt.cfg.hitRate) {
      this._startService(frame, true);
      return;
    }
    // queue: ack immediately, buffer, drain later
    if (kind === 'queue' || kind === 'retryqueue') {
      rt.queue.push({ ...frame, queuedAt: this.now, isQueuedMsg: true });
      // caller completes this hop instantly
      frame.workingMs = rt.cfg.serviceMs;
      this._finishFrame(frame, true, null);
      this._schedule({ time: this.now + Math.max(1, rt.cfg.serviceMs), kind: 'drain', nodeId });
      return;
    }
    // region failover
    if (kind === 'region' && rt.def.extra?.failingOverUntil && this.now < rt.def.extra.failingOverUntil) {
      this._failFrame(frame, 'region-down'); return;
    }
    // capacity / queue
    const effCap = Math.max(0, (rt.instancesCurrent - rt.crashedInstances) * rt.cfg.capacity);
    if (rt.busy < effCap) {
      this._startService(frame, false);
    } else if (rt.queue.length < rt.cfg.queueLimit) {
      frame.queuedAt = this.now;
      rt.queue.push(frame);
      this._armTimeout(frame);
    } else {
      this._failFrame(frame, 'shed');
    }
  }

  _callerOf(frame) {
    const callerId = frame.connection.from;
    return callerId ? this.nodes.get(callerId) : null;
  }

  _armTimeout(frame) {
    // Timeout belongs to the caller: use caller node's timeoutMs.
    const callerRt = this._callerOf(frame);
    const timeoutMs = callerRt ? callerRt.cfg.timeoutMs : 0;
    if (timeoutMs && timeoutMs > 0 && !frame.timeoutArmed) {
      frame.timeoutArmed = true;
      frame.timeoutAt = this.now + timeoutMs;
      this._schedule({ time: frame.timeoutAt, kind: 'timeout', frame });
    }
  }

  _startService(frame, isCacheHit) {
    const rt = this.nodes.get(frame.connection.to);
    rt.busy++;
    frame.serviceStart = this.now;
    frame.waitingMs = frame.queuedAt != null ? this.now - frame.queuedAt : 0;
    let svc = this.rng.gamma(rt.cfg.serviceMs, rt.cfg.serviceCv);
    if (rt.slowFactor && rt.slowFactor !== 1) svc *= rt.slowFactor;
    // lambda cold start
    if (rt.def.kind === 'lambda') {
      const keepWarm = rt.cfg.extra.keepWarmMs ?? 10000;
      if (this.now - rt.lastUsed > keepWarm) svc += rt.cfg.extra.coldStartMs ?? 350;
      rt.lastUsed = this.now;
    }
    // db write lock wait (approx)
    if (rt.def.kind === 'db') {
      const lock = this.rng.gamma(2.5, 0.5);
      frame.lockWaitMs = lock;
      svc += 0; // lock wait reported separately, not added to service
    }
    frame.isCacheHit = isCacheHit;
    frame.workingMs = svc;
    // random + glitch errors are decided at finish time (so they consume capacity)
    this._schedule({ time: this.now + Math.max(0.1, svc), kind: 'finish', frame });
    this._armTimeout(frame);
  }

  _onFinish(frame) {
    if (frame.done) return;
    const nodeId = frame.connection.to;
    const rt = this.nodes.get(nodeId);
    if (!rt) { this._finishFrame(frame, true, null); return; }
    // error draw at completion (consumes capacity, as in the original)
    const errRate = (rt.cfg.errorRate || 0) + (rt.glitchRate || 0);
    if (errRate > 0 && this.rng.uniform() < errRate) {
      this._recordBreakerOutcome(rt, false);
      this._failFrame(frame, 'error');
      return;
    }
    this._recordBreakerOutcome(rt, true);
    // write-behind: ack now, flush downstream later
    if (rt.def.kind === 'writebehind') {
      this._schedule({ time: this.now + (rt.cfg.extra.flushDelayMs ?? 200), kind: 'flush', frame, nodeId });
      this._finishFrame(frame, true, null);
      return;
    }
    // proceed downstream (slot held while waiting)
    const edges = this._availableOutgoingConnections(nodeId);
    if (!edges.length || frame.isCacheHit) {
      this._finishFrame(frame, true, null);
      return;
    }
    const kind = rt.def.kind;
    if (['service', 'worker', 'transcoder', 'pubsub'].includes(kind) && edges.length > 1) {
      // fan-out: call all downstream in parallel, wait for all
      frame.childrenPending = edges.length;
      frame.childrenDone = 0;
      frame.childFailed = null;
      for (const edge of edges) {
        this._callDownstream(frame.req, edge, frame);
      }
      // timeout already armed on this frame via _armTimeout in _startService
      return;
    }
    const next = this._routeNext(rt.def, frame.req, edges);
    if (!next) { this._finishFrame(frame, true, null); return; }
    this._callDownstream(frame.req, next, frame);
  }

  _onDrain(nodeId) {
    const rt = this.nodes.get(nodeId);
    if (!rt) return;
    // queued messages (queue nodes): forward to downstream worker
    const queuedMsgs = rt.queue.filter((f) => f.isQueuedMsg);
    if (queuedMsgs.length) {
      const edges = this._availableOutgoingConnections(nodeId);
      if (edges.length) {
        const msg = queuedMsgs.shift();
        rt.queue = rt.queue.filter((f) => f !== msg);
        const edge = edges.length === 1 ? edges[0] : this._pickLeastLoadedOrWeighted(edges);
        // deliver as a new internal frame (not a new request)
        this._callDownstream(msg.req, edge, msg.parentFrame || null);
        if (rt.queue.some((f) => f.isQueuedMsg)) {
          this._schedule({ time: this.now + 1, kind: 'drain', nodeId });
        }
      }
      return;
    }
    // normal waiting frames: start as many as capacity allows
    const effCap = Math.max(0, (rt.instancesCurrent - rt.crashedInstances) * rt.cfg.capacity);
    while (rt.queue.length && rt.busy < effCap && this.now >= (rt.pauseUntil || 0) && this.now >= (rt.stallUntil || 0)) {
      const frame = rt.queue.shift();
      if (frame.done || frame.timedOut) continue;
      if (rt.crashed || this.now < rt.crashUntil) { this._failFrame(frame, 'crashed'); continue; }
      this._startService(frame, false);
    }
  }

  _onFlush(ev) {
    // write-behind flush: downstream work that can be lost on crash
    const rt = this.nodes.get(ev.nodeId);
    if (rt && (rt.crashed || this.now < rt.crashUntil)) {
      this._recordFailure('lost-write');
      return;
    }
    const edges = this._availableOutgoingConnections(ev.nodeId);
    if (edges.length) this._callDownstream(ev.frame.req, edges[0], null);
  }

  _onTimeout(frame) {
    if (frame.done || frame.timedOut) return;
    // Only fire if the downstream call is still outstanding.
    if (frame.childDone) return;
    frame.timedOut = true;
    // Downstream keeps working as an orphan (retry storm): mark child frames orphaned.
    // The parent retries or fails; the child work already scheduled still runs.
    const callerRt = this._callerOf(frame);
    const retries = callerRt ? callerRt.cfg.retries : 0;
    if (frame.attempt < retries) {
      const delay = 25 * Math.pow(2, frame.attempt) * (0.5 + this.rng.uniform());
      const retryFrame = {
        ...frame, attempt: frame.attempt + 1, timedOut: false, done: false,
        timeoutArmed: false, childDone: false, queuedAt: null,
      };
      // release the timed-out frame's slot? No — caller holds its slot during
      // backoff (spec). The frame itself stays busy until retry resolves.
      // We re-enter the same node as a fresh attempt.
      this._schedule({ time: this.now + delay, kind: 'retry', frame: retryFrame });
      // keep original frame marked so its eventual child completion is ignored
      frame.orphaned = true;
    } else {
      this._failFrame(frame, 'timeout');
    }
  }

  _onRetry(frame) {
    if (frame.req.done) return;
    const edge = frame.connection;
    if (frame.fromClient && edge.id != null) {
      const exists = this.outEdges.get(edge.from)?.includes(edge) && this.nodes.has(edge.to);
      const reason = !exists ? 'no-route' : this._isEdgeCut(edge) ? 'partitioned' : null;
      if (reason) {
        this._failFrame(frame, reason, { sent: false });
        return;
      }
    }
    frame.timedOut = false;
    this._sendFrame(frame);
  }

  _failFrame(frame, reason, { sent = true } = {}) {
    if (frame.done) return;
    // Do not retry depth / no-route
    const callerRt = this._callerOf(frame);
    const retries = callerRt ? callerRt.cfg.retries : 0;
    if (reason !== 'depth' && reason !== 'no-route' && frame.attempt < retries && !frame.timedOut) {
      const delay = 25 * Math.pow(2, frame.attempt) * (0.5 + this.rng.uniform());
      const retryFrame = { ...frame, attempt: frame.attempt + 1, done: false, timeoutArmed: false, childDone: false, queuedAt: null };
      frame.done = true; // original attempt is over; retry is a new attempt
      if (sent) this._releaseSlot(frame);
      this._schedule({ time: this.now + delay, kind: 'retry', frame: retryFrame });
      return;
    }
    frame.done = true;
    frame.failedReason = reason;
    // A blocked retry uses the same budget without entering the destination.
    if (sent) {
      this._releaseSlot(frame);
      const rt = this.nodes.get(frame.connection.to);
      if (rt) { rt.failed++; this._recordBreakerOutcome(rt, false); }
    }
    this._propagateFrameFailure(frame, reason);
  }

  _propagateFrameFailure(frame, reason) {
    // propagate failure to parent (unless orphaned / timed-out parent already moved on)
    if (frame.parentFrame && !frame.parentFrame.done && !frame.parentFrame.orphaned) {
      this._childFailed(frame.parentFrame, reason);
    } else if (!frame.parentFrame) {
      // top-level call from a client: request fails
      this._failRequest(frame.req, reason, frame);
    }
  }

  _childFailed(parentFrame, reason) {
    if (parentFrame.childrenPending > 0) {
      parentFrame.childrenDone++;
      if (!parentFrame.childFailed) parentFrame.childFailed = reason;
      if (parentFrame.childrenDone >= parentFrame.childrenPending) {
        this._failFrame(parentFrame, parentFrame.childFailed || reason);
      }
      return;
    }
    this._failFrame(parentFrame, reason);
  }

  _finishFrame(frame, ok, _unused) {
    if (frame.done) return;
    frame.done = true;
    frame.childDone = true;
    const nodeId = frame.connection.to;
    const rt = this.nodes.get(nodeId);
    if (rt) {
      rt.completed++;
      this._releaseSlot(frame);
      // record per-node latency
      const lat = (frame.waitingMs || 0) + (frame.workingMs || 0);
      rt.latSamples.push({ t: this.now, ms: lat });
      if (rt.latSamples.length > 512) rt.latSamples.splice(0, rt.latSamples.length - 512);
    } else {
      this._releaseSlot(frame);
    }
    // trace hop
    frame.req.trace.push({
      nodeId,
      waitingMs: frame.waitingMs || 0,
      workingMs: frame.workingMs || 0,
      lockWaitMs: frame.lockWaitMs || 0,
    });
    if (frame.parentFrame && !frame.parentFrame.done && !frame.parentFrame.orphaned) {
      const p = frame.parentFrame;
      if (p.childrenPending > 0) {
        p.childrenDone++;
        if (p.childrenDone >= p.childrenPending) {
          if (p.childFailed) this._failFrame(p, p.childFailed);
          else this._finishFrame(p, true, null);
        }
      } else {
        this._finishFrame(p, true, null);
      }
    } else if (!frame.parentFrame) {
      this._completeRequest(frame.req, true);
    }
    // else: orphaned child — parent already timed out / moved on; nothing to do.
  }

  _releaseSlot(frame) {
    const nodeId = frame.connection.to;
    const rt = this.nodes.get(nodeId);
    if (!rt) return;
    if (rt.busy > 0) rt.busy--;
    // start next waiting frame
    this._schedule({ time: this.now, kind: 'drain', nodeId });
  }

  _failRequest(req, reason, _frame) {
    if (req.done) return;
    req.done = true; req.failedReason = reason;
    this.live.delete(req.id);
    this.totalFailed++; this.failedEvents.push(this.now);
    this._recordFailure(reason);
    // depth failures are not "lost" traffic in the same sense; count them as failed
  }

  _completeRequest(req, ok) {
    if (req.done) return;
    req.done = true;
    this.live.delete(req.id);
    const lat = this.now - req.start;
    this.totalCompleted++; this.goodputEvents.push(this.now);
    this.latRing.push({ t: this.now, ms: lat });
    if (this.latRing.length > LATENCY_RING) this.latRing.splice(0, this.latRing.length - LATENCY_RING);
    this.lastTrace = {
      totalMs: lat,
      hops: req.trace.map((h) => ({ ...h })),
      waitingMs: req.trace.reduce((a, h) => a + (h.waitingMs || 0), 0),
      workingMs: req.trace.reduce((a, h) => a + (h.workingMs || 0), 0),
    };
  }

  _recordFailure(reason) {
    this.failuresByReason[reason] = (this.failuresByReason[reason] || 0) + 1;
    if (reason === 'shed' || reason === 'timeout' || reason === 'error') this.totalLost++;
  }

  // ---- circuit breaker ----
  _breakerCheck(rt) {
    const ex = rt.cfg.extra;
    const now = this.now;
    if (rt.breakerState === 'open') {
      if (now - rt.breakerOpenedAt >= (ex.openMs ?? 3000)) {
        rt.breakerState = 'half-open'; rt.breakerProbes = 0;
      } else return 'open';
    }
    if (rt.breakerState === 'half-open') {
      if (rt.breakerProbes >= (ex.halfOpenProbes ?? 3)) {
        rt.breakerState = 'closed'; rt.breakerWindow = [];
      }
    }
    return rt.breakerState;
  }
  _recordBreakerOutcome(rt, ok) {
    if (rt.def.kind !== 'breaker') return;
    const ex = rt.cfg.extra;
    const windowMs = ex.windowMs ?? 5000;
    rt.breakerWindow.push({ t: this.now, ok });
    rt.breakerWindow = rt.breakerWindow.filter((w) => this.now - w.t <= windowMs);
    if (rt.breakerState === 'half-open') {
      if (ok) {
        rt.breakerProbes++;
        if (rt.breakerProbes >= (ex.halfOpenProbes ?? 3)) {
          rt.breakerState = 'closed'; rt.breakerWindow = [];
        }
      } else {
        rt.breakerState = 'open'; rt.breakerOpenedAt = this.now; rt.breakerTrips++;
      }
      return;
    }
    if (rt.breakerState === 'closed' && rt.breakerWindow.length >= 5) {
      const fails = rt.breakerWindow.filter((w) => !w.ok).length;
      if (fails / rt.breakerWindow.length >= (ex.errorThreshold ?? 0.5)) {
        rt.breakerState = 'open'; rt.breakerOpenedAt = this.now; rt.breakerTrips++;
      }
    }
  }

  _refillTokens(rt) {
    const rate = rt.cfg.extra.rateLimitRps ?? 100;
    const burst = rt.cfg.extra.burst ?? rate;
    const elapsed = Math.max(0, this.now - rt.lastRefill);
    rt.tokens = Math.min(burst, rt.tokens + (elapsed / 1000) * rate);
    rt.lastRefill = this.now;
  }

  // ---- faults ----
  _applyFault(f) {
    if (!f) return;
    const rt = f.nodeId ? this.nodes.get(f.nodeId) : null;
    const type = f.type;
    if (type === 'partition') {
      if (f.edgeIds?.length) {
        for (const id of f.edgeIds) {
          if (!this.partitionOwnersByEdge.has(id)) this.partitionOwnersByEdge.set(id, new Set());
          this.partitionOwnersByEdge.get(id).add(f.nodeId);
        }
      } else {
        this.partitionedSources.add(f.nodeId);
      }
      return;
    }
    if (!rt) return;
    switch (type) {
      case 'crash':
        rt.crashed = true;
        // in-flight work fails immediately
        for (const frame of [...rt.queue]) { rt.queue = rt.queue.filter((x) => x !== frame); this._failFrame(frame, 'crashed'); }
        break;
      case 'crash-instance':
        rt.crashedInstances = Math.min(rt.instancesCurrent - 1, (rt.crashedInstances || 0) + 1);
        if (rt.instancesCurrent - rt.crashedInstances <= 0) rt.crashed = true;
        break;
      case 'restart': {
        const downMs = f.downMs ?? 2000;
        rt.crashed = true; rt.crashUntil = this.now + downMs;
        for (const frame of [...rt.queue]) { rt.queue = rt.queue.filter((x) => x !== frame); this._failFrame(frame, 'crashed'); }
        this._schedule({ time: this.now + downMs, kind: 'unfault', nodeId: f.nodeId, clear: ['crashed'] });
        break;
      }
      case 'slow': rt.slowFactor = f.factor ?? 5; break;
      case 'stall':
      case 'pause': {
        const ms = f.pauseMs ?? f.stallMs ?? 2000;
        rt.pauseUntil = this.now + ms; rt.stallUntil = this.now + ms;
        break;
      }
      case 'glitch': rt.glitchRate = f.rate ?? 0.5; break;
      case 'region-down':
        if (rt.def.kind === 'region') rt.def.extra.failingOverUntil = this.now + (f.downMs ?? 5000);
        break;
      default: break;
    }
  }
  _clearFaultTimed(ev) {
    const rt = this.nodes.get(ev.nodeId);
    if (!rt) return;
    for (const key of ev.clear || []) {
      if (key === 'crashed') { rt.crashed = false; rt.crashUntil = 0; }
    }
  }

  // ---- snapshot ----
  snapshot() {
    const now = this.now;
    const prune = (arr) => {
      let expired = 0;
      while (expired < arr.length && now - arr[expired] > RATE_WINDOW_MS) expired++;
      if (expired) arr.splice(0, expired);
      return arr.length;
    };
    const offered = prune(this.offeredEvents);
    const goodput = prune(this.goodputEvents);
    const failed = prune(this.failedEvents);
    const edges = this.clients.flatMap((id) => (this.outEdges.get(id) || []).map((e) => {
      const sends = this.clientSendEvents.get(e.id);
      return { id: e.id, from: e.from, to: e.to, rate: sends ? prune(sends) : 0, cut: this._isEdgeCut(e) };
    }));
    const recentLat = this.latRing.filter((s) => now - s.t <= LATENCY_WINDOW_MS).map((s) => s.ms).sort((a, b) => a - b);
    const p50 = percentile(recentLat, 50), p95 = percentile(recentLat, 95), p99 = percentile(recentLat, 99);
    const nodes = [];
    for (const [id, rt] of this.nodes) {
      const cap = Math.max(1, (rt.instancesCurrent - rt.crashedInstances) * rt.cfg.capacity);
      const busyPct = rt.cfg.capacity === 0 ? 0 : clamp((rt.busy / cap) * 100, 0, 100);
      const samples = rt.latSamples.filter((s) => now - s.t <= LATENCY_WINDOW_MS).map((s) => s.ms).sort((a, b) => a - b);
      let state = 'ok';
      if (rt.crashed || now < rt.crashUntil) state = 'down';
      else if (rt.breakerState === 'open') state = 'breaker-open';
      else if (busyPct >= 95) state = 'saturated';
      else if (busyPct >= 70) state = 'warn';
      nodes.push({
        id, kind: rt.def.kind, label: rt.def.label,
        busyPct: Math.round(busyPct * 10) / 10,
        p50: percentile(samples, 50), p95: percentile(samples, 95), p99: percentile(samples, 99),
        waiting: rt.queue.filter((f) => !f.isQueuedMsg).length,
        queueDepth: rt.queue.length,
        state,
        breakerState: rt.breakerState, breakerTrips: rt.breakerTrips,
        instances: rt.instancesCurrent,
        tokens: rt.def.kind === 'ratelimiter' ? Math.floor(rt.tokens) : undefined,
        completed: rt.completed, failed: rt.failed,
      });
    }
    const total = Math.max(1, offered + goodput + failed);
    return {
      now,
      offered, goodput,
      lost: this.failuresByReason.shed || 0,
      lostRate: failed,
      failingPct: offered ? Math.round((failed / Math.max(1, offered)) * 1000) / 10 : 0,
      p50: Math.round(p50 * 10) / 10, p95: Math.round(p95 * 10) / 10, p99: Math.round(p99 * 10) / 10,
      totalOffered: this.totalOffered, totalCompleted: this.totalCompleted, totalFailed: this.totalFailed,
      failuresByReason: { ...this.failuresByReason },
      nodes, edges,
      trace: this.lastTrace,
      liveRequests: this.live.size,
    };
  }
}

export { MAX_LIVE_REQUESTS, MAX_HOPS };
export default Engine;
