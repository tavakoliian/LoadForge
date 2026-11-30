import { NODE_DEFS } from './nodes.js';

const VERSION = 1;
export const MAX_SNAPSHOT_BYTES = 256 * 1024;

export function isShareId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{22}$/.test(id);
}

export function snapshotDesign(design) {
  return {
    version: VERSION,
    nodes: design.nodes.map((node) => {
      if (!node.extra || !Object.hasOwn(node.extra, 'failingOverUntil')) return node;
      // The engine can set this marker while running a scheduled fault.
      const { failingOverUntil, ...extra } = node.extra;
      return { ...node, extra };
    }),
    edges: design.edges ?? [],
    seed: design.seed ?? 1,
    faults: design.faults ?? [],
    notes: design.notes ?? [],
  };
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = (value) => typeof value === 'string' && value.length > 0;
const optionalNumbers = (obj, fields) => fields.every((key) => obj[key] == null || Number.isFinite(obj[key]));
const nodeNumbers = ['instances', 'capacity', 'serviceMs', 'serviceCv', 'queueLimit', 'rps', 'timeoutMs', 'retries', 'hitRate', 'errorRate'];
const edgeNumbers = ['weight', 'latencyMs', 'lossRate', 'duplicateRate'];
const faultNumbers = ['atMs', 'factor', 'rate', 'downMs', 'pauseMs', 'stallMs'];

export function isDesignSnapshot(design) {
  if (!isRecord(design) || design.version !== VERSION || !Number.isSafeInteger(design.seed) ||
      !Array.isArray(design.nodes) || !Array.isArray(design.edges) ||
      !Array.isArray(design.faults) || (!Array.isArray(design.notes) && typeof design.notes !== 'string')) return false;

  const nodeIds = new Set();
  for (const node of design.nodes) {
    if (!isRecord(node) || !isId(node.id) || nodeIds.has(node.id) ||
        typeof node.kind !== 'string' || !Object.hasOwn(NODE_DEFS, node.kind) ||
        (node.label != null && typeof node.label !== 'string') ||
        !Number.isFinite(node.x) || !Number.isFinite(node.y) ||
        (node.extra != null && !isRecord(node.extra)) || !optionalNumbers(node, nodeNumbers)) return false;
    nodeIds.add(node.id);
  }

  const edgeIds = new Set();
  for (const edge of design.edges) {
    if (!isRecord(edge) || !isId(edge.id) || edgeIds.has(edge.id) ||
        !nodeIds.has(edge.from) || !nodeIds.has(edge.to) || !optionalNumbers(edge, edgeNumbers) ||
        (edge.cut != null && typeof edge.cut !== 'boolean') ||
        (edge.cutAnswers != null && typeof edge.cutAnswers !== 'boolean')) return false;
    edgeIds.add(edge.id);
  }

  return design.faults.every((fault) => isRecord(fault) && isId(fault.type) && isId(fault.nodeId) &&
    optionalNumbers(fault, faultNumbers) &&
    (fault.edgeIds == null || (Array.isArray(fault.edgeIds) && fault.edgeIds.every(isId))));
}
