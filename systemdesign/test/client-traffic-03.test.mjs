import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserCheck, launchSimulator, rates, simulationTime } from '../test-support/browser.mjs';
import { openShares } from '../test-support/shares.mjs';

const design = {
  seed: 1,
  nodes: [
    { id: 'client-a', kind: 'client', label: 'Client A', x: 60, y: 200, rps: 120 },
    { id: 'client-b', kind: 'client', label: 'Client B', x: 60, y: 540, rps: 120 },
    { id: 'east', kind: 'service', label: 'East API', x: 460, y: 120, serviceMs: 0 },
    { id: 'west', kind: 'service', label: 'West API', x: 460, y: 290, serviceMs: 0 },
    { id: 'north', kind: 'service', label: 'North API', x: 460, y: 460, serviceMs: 0 },
    { id: 'south', kind: 'service', label: 'South API', x: 460, y: 630, serviceMs: 0 },
  ],
  edges: [
    { id: 'a-east', from: 'client-a', to: 'east' },
    { id: 'a-west', from: 'client-a', to: 'west' },
    { id: 'b-north', from: 'client-b', to: 'north' },
    { id: 'b-south', from: 'client-b', to: 'south' },
  ],
};

async function inspectClientA(page) {
  await page.getByRole('button', { name: /Inspect$/ }).click();
  await page.getByRole('button', { name: 'Fit diagram', exact: true }).click();
  await page.locator('#canvasContainer').getByText('Client A', { exact: true }).click();
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  assert.equal(await inspector.getByRole('textbox', { name: 'Node name' }).inputValue(), 'Client A');
  return inspector;
}

function assertSplit([first, second], share) {
  const total = first + second;
  assert.ok(first > 0 && second > 0 && Math.abs(first - total * share) <= 1,
    `${first}/${second} RPS should show a ${share * 100}% Traffic Split`);
}

test('editing a Connection Weight changes the Traffic Split without restarting the run', browserCheck, async (t) => {
  const { openDesign } = await launchSimulator(t);
  const page = await openDesign(design);
  const inspector = await inspectClientA(page);
  assert.equal(await inspector.getByRole('spinbutton', { name: /^Weight to / }).count(), 2,
    'both outgoing Connections have a Weight control');
  const weight = inspector.getByRole('spinbutton', { name: 'Weight to East API' });
  assert.equal(await weight.inputValue(), '1');
  assert.equal(await inspector.getByRole('spinbutton', { name: 'Weight to West API' }).inputValue(), '1');

  await page.clock.runFor(2350);
  const before = await rates(page, 'a-east', 'a-west');
  assertSplit(before, 0.5);
  const time = await simulationTime(page);
  assert.equal(Math.floor(time / 1000), 2);
  const offered = await page.locator('#loadValue').textContent();

  await weight.fill('3');
  await weight.press('Tab');
  assert.equal(await simulationTime(page), time);
  await page.clock.runFor(240);
  const [earlyEast, earlyWest] = await rates(page, 'a-east', 'a-west');
  assert.ok(earlyEast > earlyWest + 5, 'new sends immediately favor the Connection with the higher Connection Weight');
  assert.ok(earlyWest > before[1] / 2, 'recent sends still contribute to Connection RPS');

  await page.clock.runFor(1150);
  const after = await rates(page, 'a-east', 'a-west');
  assertSplit(after, 0.75);
  assertSplit(await rates(page, 'b-north', 'b-south'), 0.5);
  assert.equal(await page.locator('#loadValue').textContent(), offered);
  const beforeTotal = before[0] + before[1];
  assert.ok(Math.abs(after[0] + after[1] - beforeTotal) < 0.3 * beforeTotal,
    'the same Offered Load is now distributed differently');
});

test('invalid edits keep the previous decimal Connection Weight and Traffic Split', browserCheck, async (t) => {
  const { fetch } = await openShares(t);
  const { base, openDesign, openPage } = await launchSimulator(t, { shareHandler: fetch });
  const page = await openDesign(design, { permissions: ['clipboard-read', 'clipboard-write'] });
  const inspector = await inspectClientA(page);
  const weight = inspector.getByRole('spinbutton', { name: 'Weight to East API' });

  await page.clock.runFor(500); // Let the initial design autosave before the edit.
  await weight.fill('1.5');
  await weight.press('Enter');
  await page.clock.runFor(1250);
  assertSplit(await rates(page, 'a-east', 'a-west'), 0.6);

  for (const invalid of ['', '0', '-1', 'e', '1e309']) {
    await weight.fill('');
    if (invalid) await weight.pressSequentially(invalid);
    await weight.press('Tab');
    assert.equal(await weight.inputValue(), '1.5', `rejected ${JSON.stringify(invalid)}`);
  }
  await page.clock.runFor(1150);
  assertSplit(await rates(page, 'a-east', 'a-west'), 0.6);

  await page.getByRole('button', { name: /Copy Link$/ }).click();
  await page.getByText('Link copied ✓', { exact: true }).waitFor();
  const shared = await page.getByRole('textbox', { name: 'Design link' }).inputValue();
  for (const url of [base, shared]) {
    const reopened = await openPage(url, { context: page.context() });
    const reopenedInspector = await inspectClientA(reopened);
    assert.equal(await reopenedInspector.getByRole('spinbutton', { name: 'Weight to East API' }).inputValue(), '1.5');
    await reopened.close();
  }
});

test('the open Client Inspector shows a new Connection at its default Connection Weight', browserCheck, async (t) => {
  const { openDesign } = await launchSimulator(t);
  const page = await openDesign({
    ...design,
    edges: design.edges.map((edge) => edge.id === 'a-east' ? { ...edge, weight: -2 } : edge),
  });
  const inspector = await inspectClientA(page);
  const weight = inspector.getByRole('spinbutton', { name: 'Weight to East API' });
  assert.equal(await weight.inputValue(), '1', 'an invalid saved Connection Weight defaults to 1');

  const hit = await page.locator('[data-edge-hit="a-east"]').boundingBox();
  await page.mouse.move(hit.x + hit.width / 2, hit.y + hit.height / 2);
  await page.locator('[data-edge-del="a-east"] circle').click();
  assert.equal(await page.locator('[data-edge="a-east"]').count(), 0, 'the Connection was removed');
  assert.equal(await weight.count(), 0, 'the removed Connection no longer has a Weight control');

  const east = page.locator('#canvasContainer').getByText('East API', { exact: true });
  await page.locator('.lf-port[data-port="client-a"]').dragTo(east);
  assert.equal(await weight.inputValue(), '1', 'the new Connection appears in the open Inspector');

  await east.click();
  assert.equal(await inspector.getByRole('spinbutton', { name: /^Weight to / }).count(), 0);
});

test("adding a Client Connection respects its active partition and preserves another Client's Traffic Split", browserCheck, async (t) => {
  const { openDesign } = await launchSimulator(t);
  const page = await openDesign({
    ...design,
    nodes: design.nodes.map((node) => node.id === 'client-b' ? { ...node, rps: 5 } : node),
    faults: [{ type: 'partition', nodeId: 'client-a', atMs: 0 }],
  });
  await inspectClientA(page);
  const step = page.getByRole('button', { name: 'Step one tick', exact: true });
  async function stepUntilSends(count) {
    for (let tick = 0; tick < 30; tick++) {
      await step.click();
      const counts = await rates(page, 'b-north', 'b-south');
      if (counts[0] + counts[1] >= count) return counts;
    }
    assert.fail(`Client B did not send ${count} requests within 30 ticks`);
  }
  assert.deepEqual(await stepUntilSends(1), [1, 0]);

  const north = page.locator('#canvasContainer').getByText('North API', { exact: true });
  await page.locator('.lf-port[data-port="client-a"]').dragTo(north);

  assert.deepEqual(await rates(page, 'b-north', 'b-south'), [1, 0], 'Client B keeps its Connection RPS');
  assert.equal(await page.getByText('Cut · 0 RPS', { exact: true }).count(), 3, 'the new Connection is also cut');
  assert.deepEqual(await stepUntilSends(2), [1, 1], 'the next send from Client B uses the other Available Connection');
});
