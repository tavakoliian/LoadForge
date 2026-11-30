
export const NODE_GROUPS = [
  { id: 'traffic',   label: 'Traffic',            color: '#8B5CF6', text: '#C4B5FD' },
  { id: 'compute',   label: 'Compute',            color: '#2DD4BF', text: '#5EEAD4' },
  { id: 'data',      label: 'Data',               color: '#3B82F6', text: '#93C5FD' },
  { id: 'stores',    label: 'Specialised Stores', color: '#F59E0B', text: '#FCD34D' },
  { id: 'messaging', label: 'Messaging',          color: '#EC4899', text: '#F9A8D4' },
  { id: 'control',   label: 'Control',            color: '#F97316', text: '#FDBA74' },
];

export const GROUP_COLOR = Object.fromEntries(NODE_GROUPS.map(g => [g.id, g.color]));

// icon: short inline SVG path (24x24, stroke) drawn by canvas.js / palette.
// glyph: fallback letter shown inside the node chip.
const I = (path, glyph) => ({ path, glyph });

export const NODE_DEFS = {
  client: {
    kind: 'client', label: 'Client', group: 'traffic',
    icon: I('M12 3a4 4 0 0 1 4 4v1h1a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h1V7a4 4 0 0 1 4-4z M9 21h6', 'C'),
    blurb: 'Sends requests into the system. The traffic source — without one, nothing flows.',
    defaults: { instances: 1, capacity: 1, serviceMs: 0, serviceCv: 0, queueLimit: 0, rps: 50, timeoutMs: 2000, retries: 0, errorRate: 0,
      extra: { trafficPattern: 'steady', periodS: 60, burstiness: 0.6, jitter: 0.3, readShare: 0.8, keySpread: 'even', burstSize: 10, herdSize: 500, herdSpreadMs: 0, keySkew: 0 } },
    fields: ['rps', 'trafficPattern', 'periodS', 'burstiness', 'jitter', 'readShare', 'keySpread', 'timeoutMs', 'retries'],
    liveLines: ['sent', 'p99', 'failing'],
  },
  lb: {
    kind: 'lb', label: 'Load Balancer', group: 'traffic',
    icon: I('M4 7h16 M4 12h16 M4 17h16 M7 4v6 M14 9v6 M9 14v6', 'LB'),
    blurb: 'Spreads requests across healthy instances. Weighted-random, or least-loaded when weights tie.',
    defaults: { instances: 1, capacity: 256, serviceMs: 0.5, serviceCv: 0.2, queueLimit: 1024, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'queueLimit', 'errorRate', 'timeoutMs'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  cdn: {
    kind: 'cdn', label: 'CDN', group: 'traffic',
    icon: I('M12 3l9 5-9 5-9-5 9-5z M3 13l9 5 9-5', 'CDN'),
    blurb: 'Serves content close to the user, so most traffic never reaches your origin.',
    defaults: { instances: 1, capacity: 32, serviceMs: 3, serviceCv: 0.4, queueLimit: 256, timeoutMs: 0, retries: 0, errorRate: 0, hitRate: 90, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'queueLimit', 'hitRate', 'errorRate'],
    liveLines: ['hit', 'p99', 'served'],
  },
  edgecompute: {
    kind: 'edgecompute', label: 'Edge Compute', group: 'traffic',
    icon: I('M13 2L4 14h6l-1 8 9-12h-6l1-8z', 'E'),
    blurb: 'Runs code at the edge, close to the user, before traffic reaches your core.',
    defaults: { instances: 1, capacity: 16, serviceMs: 5, serviceCv: 0.5, queueLimit: 128, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  service: {
    kind: 'service', label: 'Service', group: 'compute',
    icon: I('M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7z M8 9h8 M8 13h5', 'S'),
    blurb: 'Your application logic. Holds a slot while it waits on anything downstream.',
    defaults: { instances: 1, capacity: 64, serviceMs: 25, serviceCv: 0.6, queueLimit: 64, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'errorRate', 'timeoutMs', 'retries'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  worker: {
    kind: 'worker', label: 'Worker', group: 'compute',
    icon: I('M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4L14 13l-3-3 3.7-3.7z', 'W'),
    blurb: 'Background work. Drains a queue — when it falls behind, the backlog grows.',
    defaults: { instances: 1, capacity: 4, serviceMs: 25, serviceCv: 0.6, queueLimit: 0, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'errorRate', 'timeoutMs', 'retries'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  transcoder: {
    kind: 'transcoder', label: 'Transcoder', group: 'compute',
    icon: I('M4 5h16 M4 12h10 M4 19h7 M17 14l3 3-3 3', 'T'),
    blurb: 'A worker that converts media. Slow, heavy jobs — a small pool fills fast.',
    defaults: { instances: 1, capacity: 2, serviceMs: 200, serviceCv: 0.5, queueLimit: 32, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  queue: {
    kind: 'queue', label: 'Queue', group: 'compute',
    icon: I('M4 6h16 M4 12h16 M4 18h16 M6 4v4 M12 10v4 M18 16v4', 'Q'),
    blurb: 'Holds messages until a worker picks them up. Entering the queue counts as success at once.',
    defaults: { instances: 1, capacity: 1, serviceMs: 1, serviceCv: 0.2, queueLimit: 5000, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['queueLimit', 'serviceMs', 'errorRate'],
    liveLines: ['full', 'rate', 'waiting'],
  },
  retryqueue: {
    kind: 'retryqueue', label: 'Retry Queue', group: 'compute',
    icon: I('M3 12a9 9 0 1 0 3-6.7 M3 4v5h5 M12 8v4l3 2', 'RQ'),
    blurb: 'Failed deliveries wait here to be tried again — instead of being lost.',
    defaults: { instances: 1, capacity: 1, serviceMs: 1, serviceCv: 0.2, queueLimit: 5000, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['queueLimit', 'serviceMs', 'errorRate'],
    liveLines: ['full', 'rate', 'waiting'],
  },
  db: {
    kind: 'db', label: 'Database', group: 'data',
    icon: I('M12 3c4.4 0 8 1.1 8 2.5S16.4 8 12 8 4 6.9 4 5.5 7.6 3 12 3z M4 5.5V18.5c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5V5.5 M4 12c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5', 'DB'),
    blurb: 'The source of truth. Writes pay an extra lock cost; slow here means slow everywhere.',
    defaults: { instances: 1, capacity: 6, serviceMs: 30, serviceCv: 0.6, queueLimit: 64, timeoutMs: 0, retries: 0, errorRate: 0,
      extra: { readFraction: 0.8, lockMs: 15, durability: 'before' } },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'errorRate', 'readFraction', 'lockMs', 'durability'],
    liveLines: ['busy', 'p99', 'lockWait'],
  },
  shard: {
    kind: 'shard', label: 'Sharded Store', group: 'data',
    icon: I('M12 3v18 M3 8l9-5 9 5-9 5-9-5z M3 16l9 5 9-5', 'SH'),
    blurb: 'Data split across shards by key. One hot key melts a single shard while the average looks fine.',
    defaults: { instances: 1, capacity: 4, serviceMs: 25, serviceCv: 0.6, queueLimit: 32, timeoutMs: 0, retries: 0, errorRate: 0,
      extra: { shardCount: 4, shardCapacity: 4, hotKeyFraction: 0 } },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'shardCount', 'hotKeyFraction', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  replica: {
    kind: 'replica', label: 'Read Replicas', group: 'data',
    icon: I('M8 8h12v12H8z M4 4h12v4 M4 4v12h4', 'R'),
    blurb: 'Copies that scale reads, not writes. A read can arrive before your own write is visible.',
    defaults: { instances: 1, capacity: 4, serviceMs: 20, serviceCv: 0.6, queueLimit: 64, timeoutMs: 0, retries: 0, errorRate: 0,
      extra: { replicaCount: 2, replicationLagMs: 50, readFraction: 0.8 } },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'replicaCount', 'replicationLagMs', 'readFraction', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  cache: {
    kind: 'cache', label: 'Cache', group: 'data',
    icon: I('M13 2L4 14h6l-1 8 9-12h-6l1-8z M12 3v18', 'C'),
    blurb: 'In-memory cache for hot reads. When the hit rate drops, the whole load falls on the database.',
    defaults: { instances: 1, capacity: 32, serviceMs: 3, serviceCv: 0.4, queueLimit: 256, timeoutMs: 0, retries: 0, errorRate: 0, hitRate: 80, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'hitRate', 'errorRate'],
    liveLines: ['hit', 'p99', 'served'],
  },
  writebehind: {
    kind: 'writebehind', label: 'Write-behind Cache', group: 'data',
    icon: I('M12 3v10 M12 13l-3-3 M12 13l3-3 M4 17h16 M4 21h16', 'WB'),
    blurb: 'Confirms in ~1ms, flushes to disk ~200ms later. Rows confirmed but not yet saved are lost on crash.',
    defaults: { instances: 1, capacity: 32, serviceMs: 1, serviceCv: 0.3, queueLimit: 256, timeoutMs: 0, retries: 0, errorRate: 0, hitRate: 80,
      extra: { flushDelayMs: 200 } },
    fields: ['instances', 'capacity', 'serviceMs', 'queueLimit', 'hitRate', 'flushDelayMs', 'errorRate'],
    liveLines: ['hit', 'p99', 'served'],
  },
  vectordb: {
    kind: 'vectordb', label: 'Vector DB', group: 'stores',
    icon: I('M6 3v18 M12 3v18 M18 3v18 M3 9h18 M3 15h18', 'V'),
    blurb: 'Similarity search over embeddings. Recall drops when the index falls behind.',
    defaults: { instances: 1, capacity: 8, serviceMs: 15, serviceCv: 0.5, queueLimit: 64, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  searchindex: {
    kind: 'searchindex', label: 'Search Index', group: 'stores',
    icon: I('M11 4a7 7 0 1 0 4.5 12.4L21 21l-1.4 1.4-5.5-5.5A7 7 0 0 0 11 4z M11 7a4 4 0 1 1 0 8 4 4 0 0 1 0-8z', 'S'),
    blurb: 'Search over your data. Under load the indexer lags, so fresh writes are not searchable yet.',
    defaults: { instances: 1, capacity: 8, serviceMs: 12, serviceCv: 0.5, queueLimit: 64, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  timeseriesdb: {
    kind: 'timeseriesdb', label: 'Time-series DB', group: 'stores',
    icon: I('M3 20h18 M5 16l4-6 4 3 5-8', 'TS'),
    blurb: 'Metrics and events over time. Writes are cheap; wide range queries are not.',
    defaults: { instances: 1, capacity: 8, serviceMs: 10, serviceCv: 0.5, queueLimit: 64, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  graphdb: {
    kind: 'graphdb', label: 'Graph DB', group: 'stores',
    icon: I('M6 6a2 2 0 1 0 0.1 0 M18 6a2 2 0 1 0 0.1 0 M12 18a2 2 0 1 0 0.1 0 M7.5 7.5l3 8.5 M16.5 7.5l-3 8.5 M8 6h8', 'G'),
    blurb: 'Relationships as first-class data. Deep traversals get expensive fast.',
    defaults: { instances: 1, capacity: 8, serviceMs: 18, serviceCv: 0.6, queueLimit: 64, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  objectstore: {
    kind: 'objectstore', label: 'Object Storage', group: 'stores',
    icon: I('M4 8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8z M4 10h16', 'O'),
    blurb: 'Durable blob storage. Cheap and huge — but every fetch still costs a round trip.',
    defaults: { instances: 1, capacity: 16, serviceMs: 20, serviceCv: 0.5, queueLimit: 128, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  coldstorage: {
    kind: 'coldstorage', label: 'Cold Storage', group: 'stores',
    icon: I('M12 3v10 M12 13l-3-3 M12 13l3-3 M5 21h14 M5 17h14', 'CS'),
    blurb: 'Archive storage. Very cheap to keep, slow to fetch — plan for the wait.',
    defaults: { instances: 1, capacity: 4, serviceMs: 200, serviceCv: 0.4, queueLimit: 32, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  streambroker: {
    kind: 'streambroker', label: 'Stream Broker', group: 'messaging',
    icon: I('M3 8h13a3 3 0 0 1 0 6H8a3 3 0 0 0 0 6h10 M3 8l3-3 M3 8l3 3', 'SB'),
    blurb: 'An ordered stream with several consumer groups. Slow consumers fall behind — that lag is real.',
    defaults: { instances: 1, capacity: 16, serviceMs: 2, serviceCv: 0.3, queueLimit: 1000, timeoutMs: 0, retries: 0, errorRate: 0,
      extra: { partitions: 3 } },
    fields: ['instances', 'capacity', 'serviceMs', 'queueLimit', 'partitions', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  pubsub: {
    kind: 'pubsub', label: 'Pub/Sub Topic', group: 'messaging',
    icon: I('M12 3a3 3 0 1 0 0.1 0 M5 21a3 3 0 1 0 0.1 0 M19 21a3 3 0 1 0 0.1 0 M12 6v6 M12 12l-5 6 M12 12l5 6', 'PS'),
    blurb: 'One event, many subscribers. A single publish fans out into many jobs.',
    defaults: { instances: 1, capacity: 16, serviceMs: 2, serviceCv: 0.3, queueLimit: 1000, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'queueLimit', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  websocket: {
    kind: 'websocket', label: 'WebSocket Gateway', group: 'messaging',
    icon: I('M2 12h4l3-7 4 14 3-7h6', 'WS'),
    blurb: 'Holds open connections. The limit is open connections, not requests per second.',
    defaults: { instances: 1, capacity: 32, serviceMs: 1, serviceCv: 0.3, queueLimit: 128, timeoutMs: 0, retries: 0, errorRate: 0,
      extra: { maxConnections: 1800, holdSeconds: 30 } },
    fields: ['instances', 'capacity', 'serviceMs', 'queueLimit', 'maxConnections', 'holdSeconds', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  lambda: {
    kind: 'lambda', label: 'Serverless Function', group: 'messaging',
    icon: I('M6 3l6 9-6 9 M14 3l6 9-6 9', 'λ'),
    blurb: 'Runs on demand. The first call after silence pays a cold start, then stays warm for a while.',
    defaults: { instances: 1, capacity: 4, serviceMs: 25, serviceCv: 0.6, queueLimit: 32, timeoutMs: 0, retries: 0, errorRate: 0,
      extra: { coldStartMs: 350, keepWarmMs: 10000, maxConcurrency: 100 } },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'coldStartMs', 'keepWarmMs', 'maxConcurrency', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  cron: {
    kind: 'cron', label: 'Scheduled Job', group: 'messaging',
    icon: I('M12 3a9 9 0 1 0 0.1 0 M12 7v5l3 2', '⏱'),
    blurb: 'Runs on a schedule. Every run is a burst — plan for the spike, not the average.',
    defaults: { instances: 1, capacity: 4, serviceMs: 25, serviceCv: 0.5, queueLimit: 64, timeoutMs: 0, retries: 0, errorRate: 0,
      extra: { periodS: 60 } },
    fields: ['instances', 'capacity', 'serviceMs', 'queueLimit', 'periodS', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  autoscaler: {
    kind: 'autoscaler', label: 'Autoscaler', group: 'control',
    icon: I('M3 17l5-6 4 3 6-8 M18 6h3v3', 'A'),
    blurb: 'Adds instances as demand rises. Requests fail in the gap while new servers boot.',
    defaults: { instances: 1, capacity: 1, serviceMs: 1, serviceCv: 0, queueLimit: 0, timeoutMs: 0, retries: 0, errorRate: 0,
      extra: { targetUtil: 0.7, minInstances: 1, maxInstances: 12, cooldownMs: 3000, scaleStepPct: 0.5, warmupMs: 4000 } },
    fields: ['targetUtil', 'minInstances', 'maxInstances', 'cooldownMs', 'scaleStepPct', 'warmupMs'],
    liveLines: ['watching', 'running', 'steady'],
  },
  loadshedder: {
    kind: 'loadshedder', label: 'Load Shedder', group: 'control',
    icon: I('M12 3v12 M12 15l-4-4 M12 15l4-4 M4 21h16', 'LS'),
    blurb: 'Drops low-priority traffic first, so the rest stays fast when the system is full.',
    defaults: { instances: 1, capacity: 32, serviceMs: 1, serviceCv: 0.2, queueLimit: 64, timeoutMs: 0, retries: 0, errorRate: 0,
      extra: { shedPriority: 'best-effort-first' } },
    fields: ['instances', 'capacity', 'serviceMs', 'queueLimit', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  ratelimiter: {
    kind: 'ratelimiter', label: 'Rate Limiter', group: 'control',
    icon: I('M12 3v9 M12 12l-4 8 M12 12l4 8 M5 21h14', 'RL'),
    blurb: 'Token bucket: serves a little less, but what it serves stays fast.',
    defaults: { instances: 1, capacity: 32, serviceMs: 1, serviceCv: 0.2, queueLimit: 128, timeoutMs: 0, retries: 0, errorRate: 0,
      extra: { rateLimitRps: 100, burst: 100 } },
    fields: ['rateLimitRps', 'burst', 'capacity', 'serviceMs', 'queueLimit'],
    liveLines: ['refused', 'admitted', 'tokens'],
  },
  breaker: {
    kind: 'breaker', label: 'Circuit Breaker', group: 'control',
    icon: I('M13 2L4 14h6l-1 8 9-12h-6l1-8z', 'CB'),
    blurb: 'Trips when a dependency fails, then recovers. In the open state it fails fast instead of waiting.',
    defaults: { instances: 1, capacity: 32, serviceMs: 1, serviceCv: 0.2, queueLimit: 128, timeoutMs: 0, retries: 0, errorRate: 0,
      extra: { errorThreshold: 0.5, windowMs: 5000, openMs: 3000, halfOpenProbes: 3 } },
    fields: ['errorThreshold', 'windowMs', 'openMs', 'halfOpenProbes', 'capacity', 'serviceMs', 'queueLimit'],
    liveLines: ['circuit', 'depFails', 'trips'],
  },
  bulkhead: {
    kind: 'bulkhead', label: 'Bulkhead', group: 'control',
    icon: I('M4 4h16v16H4z M4 12h16 M12 4v16', 'BH'),
    blurb: 'Isolates a slow dependency, so one bad call cannot fill the whole service.',
    defaults: { instances: 1, capacity: 16, serviceMs: 5, serviceCv: 0.4, queueLimit: 64, timeoutMs: 0, retries: 0, errorRate: 0,
      extra: { bulkheadMax: 8, bulkheadMode: 'isolated', acquireQueueMax: 16, acquireTimeoutMs: 100 } },
    fields: ['instances', 'capacity', 'serviceMs', 'queueLimit', 'bulkheadMax', 'acquireTimeoutMs', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  region: {
    kind: 'region', label: 'Region', group: 'control',
    icon: I('M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7l8-4z', 'RG'),
    blurb: 'A regional container for multi-region failover. When the active region dies, everything fails until failover.',
    defaults: { instances: 1, capacity: 32, serviceMs: 5, serviceCv: 0.4, queueLimit: 128, timeoutMs: 0, retries: 0, errorRate: 0,
      extra: { regions: 2, activeRegion: 0, failoverMs: 5000 } },
    fields: ['instances', 'capacity', 'serviceMs', 'queueLimit', 'regions', 'failoverMs', 'errorRate'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  apigateway: {
    kind: 'apigateway', label: 'API Gateway', group: 'control',
    icon: I('M4 7h16 M4 7l2-3h12l2 3 M6 7v10a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7 M10 11h4', 'GW'),
    blurb: 'The front door: auth, rate limits and routing before traffic reaches your services.',
    defaults: { instances: 1, capacity: 64, serviceMs: 5, serviceCv: 0.4, queueLimit: 256, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'errorRate', 'timeoutMs', 'retries'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
  sidecar: {
    kind: 'sidecar', label: 'Sidecar Proxy', group: 'control',
    icon: I('M8 7h8a4 4 0 0 1 4 4v6H4v-6a4 4 0 0 1 4-4z M12 7V3 M9 21h6', 'SC'),
    blurb: 'A proxy that rides along with a service — retries, metrics and routing, out of the app code.',
    defaults: { instances: 1, capacity: 32, serviceMs: 2, serviceCv: 0.3, queueLimit: 128, timeoutMs: 0, retries: 0, errorRate: 0, extra: {} },
    fields: ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'errorRate', 'timeoutMs', 'retries'],
    liveLines: ['busy', 'p99', 'waiting'],
  },
};

export const NODE_KINDS = Object.keys(NODE_DEFS);

export function groupOf(kind) {
  const d = NODE_DEFS[kind];
  return d ? d.group : 'compute';
}

export function groupColor(kind) {
  return GROUP_COLOR[groupOf(kind)] || '#2DD4BF';
}

let __uid = 0;
export function uid(prefix = 'n') {
  __uid += 1;
  return `${prefix}_${Date.now().toString(36)}_${__uid}_${Math.random().toString(36).slice(2, 7)}`;
}

/** Create a fresh node of `kind` at (x, y) with contract defaults. */
export function defaultNode(kind, x = 120, y = 120, label) {
  const def = NODE_DEFS[kind];
  if (!def) throw new Error(`Unknown node kind: ${kind}`);
  const d = def.defaults;
  const node = {
    id: uid('n'),
    kind,
    label: label || def.label,
    x, y,
    instances: d.instances,
    capacity: d.capacity,
    serviceMs: d.serviceMs,
    serviceCv: d.serviceCv,
    queueLimit: d.queueLimit,
    timeoutMs: d.timeoutMs ?? 0,
    retries: d.retries ?? 0,
    errorRate: d.errorRate ?? 0,
    extra: JSON.parse(JSON.stringify(d.extra || {})),
  };
  if (d.rps !== undefined) node.rps = d.rps;
  if (d.hitRate !== undefined) node.hitRate = d.hitRate;
  return node;
}

/** Clone a node (duplicate / copy-paste) with a fresh id. */
export function cloneNode(node, x, y) {
  const copy = JSON.parse(JSON.stringify(node));
  copy.id = uid('n');
  if (x !== undefined) copy.x = x;
  if (y !== undefined) copy.y = y;
  return copy;
}

/** Effective capacity: instances x slots. */
export function effectiveCapacity(node) {
  return (node.instances || 1) * (node.capacity || 0);
}

/** Max throughput (req/s) if downstream answered instantly. */
export function maxThroughput(node) {
  const ms = node.serviceMs || 0;
  if (ms <= 0) return Infinity;
  return effectiveCapacity(node) * (1000 / ms);
}

export function formatThroughput(v) {
  if (!isFinite(v)) return '—';
  if (v >= 1000) return `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k/s`;
  return `${Math.round(v)}/s`;
}
