import assert from 'node:assert/strict';
import test from 'node:test';
import { Engine, MAX_LIVE_REQUESTS } from './engine.js';
import { advance, connection } from '../test-support/engine.mjs';

function assertIsolatedClient(engine) {
  let previousOffered = 0;
  for (let step = 0; step < 2; step++) {
    engine.advance(100);
    const snapshot = engine.snapshot();
    assert.ok(snapshot.totalOffered > previousOffered);
    assert.equal(snapshot.failuresByReason['no-route'], snapshot.totalOffered);
    assert.equal(snapshot.totalFailed, snapshot.totalOffered);
    assert.equal(snapshot.lostRate, snapshot.offered);
    assert.equal(snapshot.goodput, 0);
    assert.equal(snapshot.liveRequests, 0);
    previousOffered = snapshot.totalOffered;
  }
}

test('a Client with no Connections records every offered request as a No-route Failure', () => {
  const engine = new Engine({
    seed: 42,
    nodes: [{ id: 'client', kind: 'client', rps: 120 }],
    edges: [],
  });

  assertIsolatedClient(engine);
});

test('a Client whose Connections all have missing destinations reports No-route Failures', () => {
  const engine = new Engine({
    seed: 42,
    nodes: [{ id: 'client', kind: 'client', rps: 120 }],
    edges: [
      { id: 'a', from: 'client', to: 'missing-a' },
      { id: 'b', from: 'client', to: 'missing-b' },
    ],
  });

  assertIsolatedClient(engine);
});

test('a partition that leaves no Available Connections causes No-route Failures', () => {
  const engine = new Engine({
    seed: 42,
    nodes: [
      { id: 'client', kind: 'client', rps: 120 },
      { id: 'service-a', kind: 'service' },
      { id: 'service-b', kind: 'service' },
    ],
    edges: [
      { id: 'a', from: 'client', to: 'service-a' },
      { id: 'b', from: 'client', to: 'service-b' },
    ],
  });
  engine.addFault({ type: 'partition', nodeId: 'client' });

  assertIsolatedClient(engine);
});

test('a Client with no Available Connection records No-route Failures even at admission capacity', () => {
  const edge = { id: 'to-service', from: 'client', to: 'service' };
  const engine = new Engine({
    seed: 1,
    nodes: [
      { id: 'client', kind: 'client', rps: 100_000, timeoutMs: 0 },
      { id: 'service', kind: 'service', capacity: MAX_LIVE_REQUESTS, serviceMs: 10_000, serviceCv: 0 },
    ],
    edges: [edge],
  });
  const full = advance(engine, 2500);
  assert.equal(full.liveRequests, MAX_LIVE_REQUESTS);
  assert.ok(full.failuresByReason.shed > 0);

  edge.cut = true;
  const isolated = advance(engine, 1100);
  const arrivals = isolated.totalOffered - full.totalOffered;
  assert.ok(arrivals > 0);
  assert.equal(isolated.failuresByReason['no-route'], arrivals);
  assert.equal(isolated.failuresByReason.shed, full.failuresByReason.shed);
  assert.equal(isolated.liveRequests, MAX_LIVE_REQUESTS);
  assert.equal(isolated.goodput, 0);
  assert.equal(connection(isolated, edge.id).rate, 0);
});
