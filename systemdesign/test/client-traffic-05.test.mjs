import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserCheck, launchSimulator, rateLabel, rates } from '../test-support/browser.mjs';
import { openShares } from '../test-support/shares.mjs';

const design = {
  version: 1,
  seed: 1,
  nodes: [
    { id: 'client', kind: 'client', label: 'Checkout Client', x: 60, y: 200, rps: 120 },
    { id: 'east', kind: 'service', label: 'East API', x: 460, y: 200, serviceMs: 0 },
    { id: 'west', kind: 'service', label: 'West API', x: 460, y: 380, serviceMs: 0 },
  ],
  edges: [
    { id: 'to-east', from: 'client', to: 'east' },
    { id: 'to-west', from: 'client', to: 'west' },
  ],
};

async function inspectClient(page) {
  const toggle = page.getByRole('button', { name: /Inspect$/ });
  if (await toggle.getAttribute('aria-pressed') === 'false') await toggle.click();
  await page.getByRole('button', { name: 'Fit diagram', exact: true }).click();
  await page.getByRole('region', { name: 'Canvas' }).getByText('Checkout Client', { exact: true }).click();
  return page.getByRole('complementary', { name: 'Inspector' });
}

function connectionRow(inspector, destination) {
  return inspector.locator('.conn-row').filter({ has: weightInput(inspector.page(), destination) });
}

function weightInput(panel, destination) {
  return panel.getByRole('spinbutton', { name: `Weight to ${destination}` });
}

async function cutEast(inspector) {
  const weight = weightInput(inspector, 'East API');
  await weight.fill('1.5');
  await weight.press('Tab');
  await connectionRow(inspector, 'East API').getByRole('button', { name: 'Cut', exact: true }).click();
}

async function assertReopenedCut(page) {
  const inspector = await inspectClient(page);
  assert.equal(await weightInput(inspector, 'East API').inputValue(), '1.5');
  assert.equal(await rateLabel(page, 'to-east'), 'Cut · 0 RPS');
  const restore = connectionRow(inspector, 'East API').getByRole('button', { name: 'Restore', exact: true });
  await restore.waitFor();
  return restore;
}

async function assertLegacySplit(page) {
  const inspector = await inspectClient(page);
  assert.equal(await weightInput(inspector, 'East API').inputValue(), '1');
  assert.equal(await weightInput(inspector, 'West API').inputValue(), '1');
  await page.clock.runFor(1150);
  const [east, west] = await rates(page, 'to-east', 'to-west');
  assert.ok(east > 0 && west > 0 && Math.abs(east - west) <= 1,
    `${east}/${west} RPS should show an equal Traffic Split across Available Connections`);
  return inspector;
}

test('a copied design link retains a manually Cut Connection and starts a fresh run', browserCheck, async (t) => {
  const { fetch } = await openShares(t);
  const simulator = await launchSimulator(t, { shareHandler: fetch });
  const scenario = {
    ...design,
    faults: [{ type: 'partition', atMs: 2500, nodeId: 'west', edgeIds: ['to-west'] }],
  };
  const page = await simulator.openDesign(scenario, { permissions: ['clipboard-read', 'clipboard-write'] });
  await page.clock.runFor(2800);
  assert.match(await rateLabel(page, 'to-west'), /^Cut · /);
  await cutEast(await inspectClient(page));
  assert.match(await rateLabel(page, 'to-east'), /^Cut · [1-9]\d* RPS$/);

  await page.getByRole('button', { name: /Copy Link$/ }).click();
  await page.getByText('Link copied ✓').waitFor();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(copied, await page.getByRole('textbox', { name: 'Design link' }).inputValue());

  const reopened = await simulator.openPage(copied);
  const restore = await assertReopenedCut(reopened);
  assert.equal(await rateLabel(reopened, 'to-west'), '0 RPS', 'the partition did not persist as a manually Cut Connection');

  await reopened.clock.runFor(1150);
  assert.equal(await rateLabel(reopened, 'to-east'), 'Cut · 0 RPS');
  assert.match(await rateLabel(reopened, 'to-west'), /^[1-9]\d* RPS$/, 'the copied design sends without changing the Offered Load or pressing Play');
  assert.equal(await reopened.locator('#loadValue').textContent(), '120');

  await restore.click();
  await reopened.clock.runFor(1150);
  const [east, west] = await rates(reopened, 'to-east', 'to-west');
  assert.ok(east > 0 && west > 0 && Math.abs(east - (east + west) * 0.6) <= 1,
    `${east}/${west} RPS should show the restored 60/40 Traffic Split`);
});

test('a legacy browser save defaults Connection Weights and autosaves routing edits for reload', browserCheck, async (t) => {
  const { openDesign } = await launchSimulator(t);
  const page = await openDesign(design);
  const inspector = await assertLegacySplit(page);
  assert.equal(await page.locator('#loadValue').textContent(), '120', 'the toolbar shows the saved Offered Load');
  await cutEast(inspector);
  await page.clock.runFor(500);
  await page.getByText('Saved', { exact: true }).waitFor();

  await page.reload();
  await assertReopenedCut(page);
  assert.equal(await rateLabel(page, 'to-west'), '0 RPS');
});

test('opening a saved design with an unusable Offered Load starts traffic at the default', browserCheck, async (t) => {
  const saved = { ...design, nodes: [{ ...design.nodes[0], rps: 0 }, ...design.nodes.slice(1)] };
  const { openDesign } = await launchSimulator(t);
  const page = await openDesign(saved);
  await page.clock.runFor(1150);
  const [east, west] = await rates(page, 'to-east', 'to-west');
  assert.ok(east > 0 && west > 0, `expected traffic on both Available Connections; saw ${east}/${west} RPS`);
  assert.equal(await page.locator('#loadValue').textContent(), '50');
});

test('a version 1 share link with no saved Connection Weights or cuts opens with an equal Traffic Split', browserCheck, async (t) => {
  const simulator = await launchSimulator(t);
  const saved = { ...design, nodes: [{ ...design.nodes[0], rps: 30 }, ...design.nodes.slice(1)] };
  const page = await simulator.openDesign(saved);
  const payload = Buffer.from(JSON.stringify({ v: 1, d: design })).toString('base64url');
  await page.goto(`${simulator.base}#d=${payload}`);
  await page.getByText('Shared copy', { exact: true }).waitFor();
  await assertLegacySplit(page);

  await page.getByRole('link', { name: 'My design', exact: true }).click();
  await page.locator('#loadValue').filter({ hasText: /^30$/ }).waitFor();
});

async function firstSend(page) {
  const step = page.getByRole('button', { name: 'Step one tick', exact: true });
  for (let tick = 0; tick < 60; tick++) {
    await step.click();
    const counts = await rates(page, 'to-west', 'to-north');
    if (counts.some((count) => count > 0)) return counts;
  }
  assert.fail('No Client send in the first simulated second');
}

test('reimporting a design file restores Connection Weights and cuts and restarts the rotation', browserCheck, async (t) => {
  const { openDesign } = await launchSimulator(t);
  // Leave two Available Connections with different Connection Weights after cutting East.
  // The low Offered Load and seed let us stop after one send, partway through the rotation.
  const scenario = {
    ...design,
    seed: 2,
    nodes: [
      { ...design.nodes[0], rps: 25 }, ...design.nodes.slice(1),
      { id: 'north', kind: 'service', label: 'North API', x: 460, y: 560, serviceMs: 0 },
    ],
    edges: [design.edges[0], { ...design.edges[1], weight: 1.5 }, { id: 'to-north', from: 'client', to: 'north' }],
  };
  const page = await openDesign(scenario);
  await cutEast(await inspectClient(page));
  const first = await firstSend(page);
  assert.deepEqual(first, [1, 0]);

  const designButton = page.getByRole('button', { name: 'Design ▾', exact: true });
  await designButton.click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Save to a file/ }).click();
  const path = await (await download).path();

  await designButton.click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Open a file/ }).click();
  await (await chooser).setFiles(path);
  await page.getByText('Design opened.', { exact: true }).waitFor();

  await assertReopenedCut(page);
  assert.deepEqual(await rates(page, 'to-west', 'to-north'), [0, 0]);
  assert.deepEqual(await firstSend(page), first);
});

test('restoring a Download everything backup reopens the saved Connection Weight and Cut Connection', browserCheck, async (t) => {
  const { openDesign } = await launchSimulator(t);
  const page = await openDesign(design);
  const inspector = await inspectClient(page);
  await cutEast(inspector);

  const menu = page.getByRole('button', { name: 'Design ▾', exact: true });
  await menu.click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Download everything/i }).click();
  const path = await (await download).path();

  await connectionRow(inspector, 'East API').getByRole('button', { name: 'Restore', exact: true }).click();
  const weight = weightInput(inspector, 'East API');
  await weight.fill('4');
  await weight.press('Tab');
  assert.equal(await rateLabel(page, 'to-east'), '0 RPS');
  assert.equal(await weight.inputValue(), '4');

  await menu.click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Restore from a file/i }).click();
  await (await chooser).setFiles(path);
  const outcome = await page.getByText(/^(Design opened|Not a valid design file)\.$/).textContent();
  assert.equal(outcome, 'Design opened.');
  await assertReopenedCut(page);
});
