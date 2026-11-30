import assert from 'node:assert/strict';

export function advance(engine, ms) {
  while (ms > 0) {
    const step = Math.min(ms, 100);
    engine.advance(step);
    ms -= step;
  }
  return engine.snapshot();
}

export function connection(snapshot, id) {
  return snapshot.edges.find((edge) => edge.id === id);
}

export function nextRequest(engine, metric) {
  const previous = engine.snapshot()[metric];
  for (let i = 0; i < 10000; i++) {
    const snapshot = advance(engine, 1);
    if (snapshot[metric] === previous) continue;
    assert.equal(snapshot[metric], previous + 1);
    return snapshot;
  }
  assert.fail(`${metric} did not increase in ten simulated seconds`);
}
