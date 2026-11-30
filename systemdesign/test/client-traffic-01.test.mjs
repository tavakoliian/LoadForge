import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Engine } from '../src/engine.js';
import { advance, connection, nextRequest } from '../test-support/engine.mjs';

function client(id, config = {}) {
  return { id, kind: 'client', rps: 120, ...config };
}

function service(id, config = {}) {
  return { id, kind: 'service', serviceMs: 0, serviceCv: 0, ...config };
}

function edge(id, from, to, weight) {
  return weight === undefined ? { id, from, to } : { id, from, to, weight };
}

function simulate(nodes, edges, faults = [], seed = 1) {
  return new Engine({ nodes, edges, faults, seed });
}

function rate(snapshot, id) {
  return connection(snapshot, id)?.rate;
}

function firstHops(engine, count) {
  return Array.from({ length: count }, () => nextRequest(engine, 'totalCompleted').trace.hops[0].nodeId);
}

test('one Available Connection carries the entire Client Offered Load', () => {
  const engine = simulate(
    [client('client'), service('api')],
    [edge('to-missing', 'client', 'missing', 3), edge('to-api', 'client', 'api')],
  );

  const snapshot = advance(engine, 1500);

  assert.ok(snapshot.offered > 0);
  assert.equal(rate(snapshot, 'to-api'), snapshot.offered);
  assert.equal(rate(snapshot, 'to-missing'), 0);
});

test('an immediate failure and its retry contribute to the same Connection RPS', () => {
  const engine = simulate(
    [client('client', { rps: 2, retries: 1 }), service('api')],
    [edge('to-api-a', 'client', 'api'), edge('to-api-b', 'client', 'api')],
    [{ type: 'crash', nodeId: 'api' }],
    2,
  );

  const firstSend = nextRequest(engine, 'totalOffered');
  const used = firstSend.edges.find((connection) => connection.rate === 1);
  assert.ok(used);
  const other = firstSend.edges.find((connection) => connection.id !== used.id);
  assert.equal(other.rate, 0);
  assert.equal(firstSend.totalFailed, 0);

  const retried = advance(engine, 40);

  assert.equal(retried.totalOffered, 1);
  assert.equal(retried.failuresByReason.crashed, 1);
  assert.equal(rate(retried, used.id), 2);
  assert.equal(rate(retried, other.id), 0);
});

test('two Connections with default Connection Weights alternate at low Offered Load', () => {
  const engine = simulate(
    [client('client', { rps: 2 }), service('a'), service('b')],
    [edge('to-a', 'client', 'a'), edge('to-b', 'client', 'b')],
  );

  const hops = firstHops(engine, 4);

  assert.notEqual(hops[0], hops[1]);
  assert.deepEqual(hops.slice(2), hops.slice(0, 2));
});

test('complete rotations honor relative Connection Weights, including decimals', () => {
  for (const [weight, rotationSize] of [[3, 4], [1.5, 5]]) {
    const engine = simulate(
      [client('client', { rps: 2 }), service('a'), service('b')],
      [edge('to-a', 'client', 'a', weight), edge('to-b', 'client', 'b', 1)],
    );

    for (let rotation = 0; rotation < 3; rotation++) {
      const hops = firstHops(engine, rotationSize);
      assert.equal(hops.filter((id) => id === 'a').length, 3, `${weight}:1, rotation ${rotation + 1}`);
    }
  }
});

test('a partition leaves recent Connection RPS intact while new sends use Available Connections', () => {
  const engine = simulate(
    [client('client'), service('a'), service('b'), service('c')],
    [edge('to-a', 'client', 'a', 3), edge('to-b', 'client', 'b'), edge('to-c', 'client', 'c')],
  );
  const beforeCut = advance(engine, 1000);
  assert.ok(rate(beforeCut, 'to-a') > 0);

  engine.addFault({ type: 'partition', nodeId: 'client', edgeIds: ['to-a'] });
  engine.advance(0);
  const justCut = engine.snapshot();
  assert.equal(connection(justCut, 'to-a').cut, true);
  assert.equal(rate(justCut, 'to-a'), rate(beforeCut, 'to-a'));

  const afterCut = advance(engine, 1001);
  assert.ok(afterCut.offered > 0);
  assert.equal(rate(afterCut, 'to-a'), 0);
  assert.equal(rate(afterCut, 'to-b') + rate(afterCut, 'to-c'), afterCut.offered);
  assert.ok(Math.abs(rate(afterCut, 'to-b') - rate(afterCut, 'to-c')) <= 1);
});

test('Clients have independent Traffic Splits, with invalid or omitted Connection Weights treated equally', () => {
  const engine = simulate(
    [client('left', { rps: 2 }), client('right', { rps: 2 }),
      ...['a1', 'a2', 'b1', 'b2', 'b3', 'b4'].map((id) => service(id))],
    [edge('left-1', 'left', 'a1'), edge('left-2', 'left', 'a2'),
      edge('right-1', 'right', 'b1'), edge('right-2', 'right', 'b2', -2),
      edge('right-3', 'right', 'b3', Infinity), edge('right-4', 'right', 'b4', '9')],
  );

  const hops = firstHops(engine, 24);
  for (const [prefix, rotationSize] of [['a', 2], ['b', 4]]) {
    const destinations = hops.filter((id) => id.startsWith(prefix));
    assert.ok(destinations.length >= 2 * rotationSize);
    assert.equal(new Set(destinations.slice(0, rotationSize)).size, rotationSize);
    assert.deepEqual(destinations.slice(rotationSize), destinations.slice(0, -rotationSize));
  }
});

test('raising Offered Load increases total sends without changing the Traffic Split', () => {
  const engine = simulate(
    [client('client'), service('a'), service('b')],
    [edge('to-a', 'client', 'a', 3), edge('to-b', 'client', 'b')],
  );

  const before = advance(engine, 1500);
  engine.setLoad(2);
  const after = advance(engine, 2000);

  assert.ok(after.offered > before.offered);
  for (const snapshot of [before, after]) {
    const heavy = rate(snapshot, 'to-a');
    assert.equal(heavy + rate(snapshot, 'to-b'), snapshot.offered);
    assert.ok(Math.abs(heavy - 0.75 * snapshot.offered) <= 1);
  }
});

test('an Available Connection to a crashed destination still carries its share of attempts', () => {
  const engine = simulate(
    [client('client'), service('a'), service('b')],
    [edge('to-a', 'client', 'a'), edge('to-b', 'client', 'b')],
    [{ type: 'crash', nodeId: 'b' }],
  );

  const snapshot = advance(engine, 1000);
  const crashed = connection(snapshot, 'to-b');

  assert.equal(crashed.cut, false);
  assert.ok(crashed.rate > 0);
  assert.ok(Math.abs(crashed.rate - rate(snapshot, 'to-a')) <= 1);
  assert.equal(snapshot.failuresByReason.crashed, crashed.rate);
});

test('an overloaded destination keeps its share of the Traffic Split while shedding requests', () => {
  const engine = simulate(
    [client('client'), service('a', { capacity: 1, queueLimit: 0, serviceMs: 1000 }), service('b')],
    [edge('to-a', 'client', 'a', 3), edge('to-b', 'client', 'b')],
  );

  const snapshot = advance(engine, 1000);
  const overloaded = connection(snapshot, 'to-a');

  assert.equal(overloaded.cut, false);
  assert.ok(Math.abs(overloaded.rate - 0.75 * snapshot.offered) <= 1);
  assert.ok(snapshot.failuresByReason.shed > 0);
  assert.equal(snapshot.failuresByReason.shed, snapshot.nodes.find((node) => node.id === 'a').failed);
});

test('downstream Services use Fan-out and Load Balancers route to a single destination', () => {
  const engine = simulate(
    [client('client', { rps: 2 }), service('service'), service('lb', { kind: 'lb' }),
      ...['fan-a', 'fan-b', 'lb-a', 'lb-b'].map((id) => service(id))],
    [edge('to-service', 'client', 'service'), edge('to-lb', 'client', 'lb'),
      edge('service-a', 'service', 'fan-a'), edge('service-b', 'service', 'fan-b'),
      edge('lb-a', 'lb', 'lb-a'), edge('lb-b', 'lb', 'lb-b')],
  );

  nextRequest(engine, 'totalCompleted');
  const snapshot = nextRequest(engine, 'totalCompleted');
  const completed = Object.fromEntries(snapshot.nodes.map((n) => [n.id, n.completed]));

  assert.equal(completed['fan-a'], 1);
  assert.equal(completed['fan-b'], 1);
  assert.equal(completed['lb-a'] + completed['lb-b'], 1);
  assert.deepEqual(snapshot.edges.map((e) => e.id).sort(), ['to-lb', 'to-service']);
});

test('reset clears Connection RPS and restarts the Client rotation', () => {
  const engine = simulate(
    [client('client', { rps: 2 }), service('a'), service('b')],
    [edge('to-a', 'client', 'a'), edge('to-b', 'client', 'b')],
  );
  const initialRotation = firstHops(engine, 3);
  assert.ok(engine.snapshot().edges.some((e) => e.rate > 0));

  engine.reset();

  assert.deepEqual(engine.snapshot().edges.map((e) => e.rate), [0, 0]);
  assert.deepEqual(firstHops(engine, 3), initialRotation);
});
