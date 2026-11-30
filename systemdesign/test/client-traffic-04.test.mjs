import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Engine } from '../src/engine.js';
import { browserCheck, launchSimulator, rateLabel, rates, simulationTime } from '../test-support/browser.mjs';
import { advance, connection, nextRequest } from '../test-support/engine.mjs';

function setup({ client = {}, firstService = {}, faults = [], seed = 1 } = {}) {
  const a = { id: 'to-a', from: 'client', to: 'a', weight: 3 };
  const b = { id: 'to-b', from: 'client', to: 'b' };
  const engine = new Engine({
    seed,
    nodes: [
      { id: 'client', kind: 'client', rps: 120, ...client },
      { id: 'a', kind: 'service', serviceMs: 0, serviceCv: 0, ...firstService },
      { id: 'b', kind: 'service', serviceMs: 0, serviceCv: 0 },
    ],
    edges: [a, b],
    faults,
  });
  return { engine, a, b };
}

function nextArrival(engine) {
  return nextRequest(engine, 'totalOffered');
}

test('a Cut Connection retains recent Connection RPS and Restore resumes the Traffic Split', () => {
  const { engine, a, b } = setup();
  const before = advance(engine, 600);
  const first = connection(before, a.id);
  assert.ok(first.rate > connection(before, b.id).rate);

  a.cut = true;
  const justCut = engine.snapshot();
  assert.equal(justCut.now, before.now);
  assert.deepEqual(connection(justCut, a.id), { ...first, cut: true });

  const early = advance(engine, 300);
  assert.ok(early.totalOffered > before.totalOffered);
  assert.equal(connection(early, a.id).rate, first.rate);
  assert.equal(connection(early, b.id).rate - connection(before, b.id).rate,
    early.totalOffered - before.totalOffered);

  const onlyB = advance(engine, 701);
  assert.equal(connection(onlyB, a.id).rate, 0);
  assert.ok(onlyB.offered > 0);
  assert.equal(connection(onlyB, b.id).rate, onlyB.offered);

  a.cut = false;
  const justRestored = engine.snapshot();
  assert.equal(justRestored.now, onlyB.now);
  assert.equal(connection(justRestored, a.id).cut, false);
  assert.deepEqual(connection(justRestored, b.id), connection(onlyB, b.id));

  const restored = advance(engine, 1001);
  const heavy = connection(restored, a.id).rate;
  const light = connection(restored, b.id).rate;
  assert.ok(heavy > 0 && light > 0);
  assert.equal(heavy + light, restored.offered);
  assert.ok(Math.abs(heavy - restored.offered * 0.75) <= 1);
});

test('a retry cannot cross its Cut Connection or switch to another Available Connection', () => {
  const { engine, a, b } = setup({
    client: { rps: 2, retries: 1 },
    faults: [{ type: 'crash', nodeId: 'a' }],
    seed: 2,
  });
  const sent = nextArrival(engine);
  assert.equal(connection(sent, a.id).rate, 1);
  assert.equal(sent.liveRequests, 1);

  a.cut = true;
  engine.clearFault('a'); // The destination recovered before the retry.
  const blocked = advance(engine, 40);

  assert.equal(blocked.totalOffered, sent.totalOffered);
  assert.equal(connection(blocked, a.id).rate, 1);
  assert.equal(connection(blocked, b.id).rate, 0);
  assert.equal(blocked.failuresByReason.partitioned, 1);
  assert.equal(blocked.liveRequests, 0);
});

test('restoring a Cut Connection lets an outstanding request use its remaining retry', () => {
  const { engine, a, b } = setup({
    client: { rps: 2, retries: 2 },
    faults: [{ type: 'crash', nodeId: 'a' }],
    seed: 2,
  });
  const sent = nextArrival(engine);
  assert.equal(connection(sent, a.id).rate, 1);

  a.cut = true;
  engine.clearFault('a');
  const blocked = advance(engine, 40);
  assert.equal(blocked.totalOffered, 1);
  assert.equal(connection(blocked, a.id).rate, 1);
  assert.equal(connection(blocked, b.id).rate, 0);
  assert.equal(blocked.totalFailed, 0);
  assert.equal(blocked.liveRequests, 1);

  a.cut = false;
  const recovered = advance(engine, 90);
  assert.equal(recovered.totalOffered, 1);
  assert.equal(recovered.totalCompleted, 1);
  assert.equal(recovered.totalFailed, 0);
  assert.equal(connection(recovered, a.id).rate, 2);
  assert.equal(connection(recovered, b.id).rate, 0);
});

test('deleting a Client Connection causes a No-route Failure for its pending retry', () => {
  const { engine, a, b } = setup({
    client: { rps: 2, retries: 1 },
    faults: [{ type: 'crash', nodeId: 'a' }],
    seed: 2,
  });
  const sent = nextArrival(engine);
  assert.equal(connection(sent, a.id).rate, 1);
  assert.equal(sent.liveRequests, 1);

  engine.removeEdge(a.id);
  const blocked = advance(engine, 40);

  assert.equal(blocked.totalOffered, sent.totalOffered);
  assert.equal(connection(blocked, a.id), undefined);
  assert.equal(connection(blocked, b.id).rate, 0);
  assert.equal(blocked.failuresByReason['no-route'], 1);
  assert.equal(blocked.liveRequests, 0);

  const next = nextArrival(engine);
  assert.equal(connection(next, b.id).rate, 1);
});

test('a manual cut and a partition can each keep a Connection cut independently', () => {
  const { engine, a, b } = setup();
  const before = advance(engine, 600);
  engine.addFault({ type: 'partition', nodeId: 'client', edgeIds: [a.id] });
  engine.advance(0);
  assert.deepEqual(connection(engine.snapshot(), a.id), { ...connection(before, a.id), cut: true });

  a.cut = true;
  a.cut = false;
  assert.equal(connection(engine.snapshot(), a.id).cut, true);
  const partitioned = advance(engine, 1001);
  assert.equal(connection(partitioned, a.id).rate, 0);
  assert.ok(partitioned.offered > 0);
  assert.equal(connection(partitioned, b.id).rate, partitioned.offered);

  a.cut = true;
  engine.clearFault('client');
  assert.equal(connection(engine.snapshot(), a.id).cut, true);
  a.cut = false;
  assert.equal(connection(engine.snapshot(), a.id).cut, false);
});

test('clearing a fault leaves a Cut Connection blocked by any other partition owner', () => {
  const { engine, a, b } = setup();
  engine.addFault({ type: 'partition', nodeId: 'client', edgeIds: [a.id] });
  engine.addFault({ type: 'partition', nodeId: b.to, edgeIds: [a.id] });
  engine.addFault({ type: 'crash', nodeId: a.to });
  engine.advance(0);
  assert.equal(engine.snapshot().nodes.find((node) => node.id === a.to).state, 'down');

  engine.clearFault(a.to);
  const recovered = advance(engine, 1000);
  assert.equal(recovered.nodes.find((node) => node.id === a.to).state, 'ok');
  assert.equal(connection(recovered, a.id).cut, true);
  assert.equal(connection(recovered, a.id).rate, 0);
  assert.ok(connection(recovered, b.id).rate > 0);

  engine.clearFault('client');
  assert.equal(connection(engine.snapshot(), a.id).cut, true);
  engine.clearFault(b.to);
  assert.equal(connection(engine.snapshot(), a.id).cut, false);
});

test('requests already sent can still complete on a Cut Connection', () => {
  const { engine, a, b } = setup({ client: { rps: 2 }, firstService: { serviceMs: 35 }, seed: 2 });
  const sent = nextArrival(engine);
  assert.equal(connection(sent, a.id).rate, 1);
  assert.equal(sent.liveRequests, 1);

  a.cut = true;
  const completed = advance(engine, 40);

  assert.equal(completed.totalOffered, sent.totalOffered);
  assert.equal(completed.totalCompleted, 1);
  assert.equal(completed.trace.hops[0].nodeId, a.to);
  assert.equal(connection(completed, a.id).rate, 1);
  assert.equal(connection(completed, b.id).rate, 0);
});

test('with no Available Connections each new arrival is a No-route Failure', () => {
  const { engine, a, b } = setup();
  const before = advance(engine, 600);
  assert.ok(before.goodput > 0);

  a.cut = true;
  b.cut = true;
  const isolated = advance(engine, 1001);

  assert.ok(isolated.offered > 0);
  assert.equal(isolated.failuresByReason['no-route'], isolated.totalOffered - before.totalOffered);
  assert.equal(isolated.lostRate, isolated.offered);
  assert.equal(isolated.goodput, 0);
  assert.ok(isolated.edges.every((edge) => edge.cut && edge.rate === 0));
});

const browserDesign = {
  seed: 1,
  nodes: [
    { id: 'client', kind: 'client', label: 'Client', x: 60, y: 200, rps: 120 },
    { id: 'a', kind: 'service', label: 'East API', x: 500, y: 200, serviceMs: 0 },
    { id: 'b', kind: 'service', label: 'West API', x: 500, y: 380, serviceMs: 0 },
  ],
  edges: [
    { id: 'to-a', from: 'client', to: 'a', weight: 3 },
    { id: 'to-b', from: 'client', to: 'b' },
  ],
};

async function inspectBrowserClient(page) {
  await page.getByRole('button', { name: /Inspect$/ }).click();
  await page.getByRole('button', { name: 'Fit diagram', exact: true }).click();
  await page.getByRole('region', { name: 'Canvas' }).getByText('Client', { exact: true }).first().click();
  return page.getByRole('complementary', { name: 'Inspector' });
}

test('a partition and its Fix update the Cut Connection without waiting for another tick', browserCheck, async (t) => {
  const { openDesign } = await launchSimulator(t);
  const page = await openDesign({
    ...browserDesign,
    faults: [{ type: 'partition', atMs: 1250, nodeId: 'client', edgeIds: ['to-a'] }],
  });
  await page.clock.runFor(1230);
  assert.match(await rateLabel(page, 'to-a'), /^[1-9]\d* RPS$/);

  await page.clock.runFor(50);
  await page.getByRole('button', { name: 'Pause simulation' }).click();
  const paused = await rateLabel(page, 'to-a');
  assert.match(paused, /^Cut · [1-9]\d* RPS$/);
  await page.clock.runFor(300);
  assert.equal(await rateLabel(page, 'to-a'), paused);

  const inspector = await inspectBrowserClient(page);
  // Applying a fault enables Fix, which clears all of this Client's active faults.
  await inspector.getByRole('button', { name: 'Apply fault', exact: true }).click();
  await inspector.getByRole('button', { name: 'Fix', exact: true }).click();
  assert.equal(await rateLabel(page, 'to-a'), paused.replace('Cut · ', ''));
});

test('Undo and Redo of Connection Weight and Cut preserve simulated time and Connection RPS', browserCheck, async (t) => {
  const { openDesign } = await launchSimulator(t);
  const page = await openDesign(browserDesign);
  const inspector = await inspectBrowserClient(page);
  const weight = inspector.getByRole('spinbutton', { name: 'Weight to East API' });
  const row = inspector.locator('.conn-row').first();
  const play = page.getByRole('button', { name: 'Play simulation' });
  await page.clock.runFor(2350);
  await page.getByRole('button', { name: 'Step one tick', exact: true }).click();

  const time = await simulationTime(page);
  const beforeA = await rateLabel(page, 'to-a');
  const beforeB = await rateLabel(page, 'to-b');
  assert.equal(Math.floor(time / 1000), 2);
  assert.match(beforeA, /^[1-9]\d* RPS$/);
  assert.match(beforeB, /^[1-9]\d* RPS$/);

  await weight.fill('1');
  await weight.press('Tab');
  await row.getByRole('button', { name: 'Cut', exact: true }).click();

  const undo = page.locator('#btnUndo');
  const redo = page.locator('#btnRedo');
  for (const [action, expectedWeight, cut] of [
    [undo, '1', false], [undo, '3', false], [redo, '1', false], [redo, '1', true], [undo, '1', false],
  ]) {
    await action.click();
    assert.equal(await weight.inputValue(), expectedWeight);
    assert.equal(await rateLabel(page, 'to-a'), cut ? `Cut · ${beforeA}` : beforeA);
    assert.equal(await rateLabel(page, 'to-b'), beforeB);
    assert.equal(await simulationTime(page), time);
  }

  await play.click();
  await page.clock.runFor(1150);
  const [east, west] = await rates(page, 'to-a', 'to-b');
  assert.ok(east > 0 && west > 0 && Math.abs(east - west) <= 1, 'the replayed Connection Weight drives new sends');
  assert.equal(Math.floor(await simulationTime(page) / 1000), 3);
});

test('the Client row cuts and restores a Connection on the canvas during the same run', browserCheck, async (t) => {
  const { openDesign } = await launchSimulator(t);
  const page = await openDesign(browserDesign, {
    // Keep the otherwise stochastic rendering of dots deterministic.
    initScript: () => { Math.random = () => 0; },
  });

  await page.getByRole('button', { name: /Inspect$/ }).click();
  await page.getByRole('button', { name: 'Fit diagram', exact: true }).click();
  const clientName = page.locator('#canvasContainer').getByText('Client', { exact: true }).first();
  const { x, y, width, height } = await clientName.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 2 + 8, y + height / 2);
  await page.mouse.up();

  const row = page.getByRole('complementary', { name: 'Inspector' }).locator('.conn-row').first();
  const connectionA = page.locator('[data-edge="to-a"]');
  const rateA = connectionA.locator('.lf-edge-rate');
  const rateB = page.locator('[data-edge="to-b"] .lf-edge-rate');
  // Sample the horizontal Connection's middle, away from the other Connection.
  const segment = await connectionA.locator('.lf-edge').evaluate((path) => {
    const length = path.getTotalLength();
    const { x: left, y } = path.getPointAtLength(length / 4);
    return { left, right: path.getPointAtLength(length * 3 / 4).x, y };
  });
  const dots = page.locator('.lf-dots circle');
  const dotsOnA = () => dots.evaluateAll((circles, { left, right, y }) => circles.filter((dot) => {
    const x = dot.cx.baseVal.value;
    return x > left && x < right && Math.abs(dot.cy.baseVal.value - y) < 0.01;
  }).length, segment);

  await page.clock.runFor(2350);
  const beforeA = await rateA.textContent();
  const beforeB = await rateB.textContent();
  const beforeTime = await simulationTime(page);
  assert.match(beforeA, /^[1-9]\d* RPS$/);
  assert.match(beforeB, /^[1-9]\d* RPS$/);
  assert.equal(Math.floor(beforeTime / 1000), 2);
  assert.ok(await dotsOnA() > 0);

  await row.getByRole('button', { name: 'Cut', exact: true }).click();
  assert.match(await rateA.textContent(), /^Cut · [1-9]\d* RPS$/);
  assert.equal(await simulationTime(page), beforeTime);

  await page.clock.runFor(1150);
  assert.equal(await rateA.textContent(), 'Cut · 0 RPS');
  const reallocated = await rateB.textContent();
  assert.ok(Number.parseInt(reallocated, 10) > 2 * Number.parseInt(beforeB, 10));
  assert.equal(await dotsOnA(), 0);
  assert.ok(await dots.count() > 0);

  await row.getByRole('button', { name: 'Restore', exact: true }).click();
  assert.equal(await rateA.textContent(), '0 RPS');
  assert.match(await rateB.textContent(), /^[1-9]\d* RPS$/);
  await page.clock.runFor(1150);
  const restoredA = Number.parseInt(await rateA.textContent(), 10);
  const restoredB = Number.parseInt(await rateB.textContent(), 10);
  assert.ok(restoredA > 0 && restoredB > 0);
  assert.ok(Math.abs(restoredA - 0.75 * (restoredA + restoredB)) <= 1);
  assert.ok(await dotsOnA() > 0);
  assert.equal(Math.floor(await simulationTime(page) / 1000), 4);
});
