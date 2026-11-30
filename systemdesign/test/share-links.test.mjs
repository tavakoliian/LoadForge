import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserCheck, launchSimulator } from '../test-support/browser.mjs';
import { openShares } from '../test-support/shares.mjs';

const design = {
  version: 1,
  seed: 29,
  nodes: [
    { id: 'client', kind: 'client', label: 'Checkout', x: 120.5, y: 180, rps: 18 },
    { id: 'region', kind: 'region', label: 'Shared region', x: 450, y: 180, extra: { failoverMs: 1200 } },
  ],
  edges: [{ id: 'route', from: 'client', to: 'region', duplicateRate: 0.05, cutAnswers: true }],
  faults: [{ type: 'region-down', nodeId: 'region', atMs: 100, downMs: 2000 }],
  notes: ['Checkout exercises failover'],
};
const permissions = ['clipboard-read', 'clipboard-write'];
const copyButton = (page) => page.getByRole('button', { name: /Copy Link$/ });
const linkField = (page) => page.getByRole('textbox', { name: 'Design link' });
const clipboard = (page) => page.evaluate(() => navigator.clipboard.readText());
const canvas = (page) => page.getByRole('region', { name: 'Canvas' });

async function share(page) {
  await copyButton(page).click();
  await page.getByText('Link copied ✓', { exact: true }).waitFor();
  const url = await linkField(page).inputValue();
  assert.equal(await clipboard(page), url);
  const parsed = new URL(url);
  assert.match(parsed.searchParams.get('s'), /^[A-Za-z0-9_-]{22}$/);
  assert.equal(parsed.hash, '');
  return url;
}

test('Copy Link creates a new fixed snapshot and shared edits leave the recipient’s draft intact', browserCheck, async (t) => {
  const shares = await openShares(t);
  const { base, openDesign, openPage } = await launchSimulator(t, { shareHandler: shares.fetch });
  const sender = await openDesign(design, { permissions });
  await sender.clock.runFor(200);
  assert.ok(await sender.evaluate(() => window.__loadforge.design.nodes[1].extra.failingOverUntil > 0));

  const first = await share(sender);
  await sender.evaluate(() => navigator.clipboard.writeText('recopy sentinel'));
  await sender.getByRole('dialog', { name: 'Copy link' }).getByRole('button', { name: 'Copy link', exact: true }).click();
  await sender.getByText('Link copied ✓', { exact: true }).waitFor();
  assert.equal(await clipboard(sender), first);
  assert.equal(await linkField(sender).inputValue(), first);

  const second = await share(sender);
  assert.notEqual(first, second);
  const { rows } = await shares.db.query('SELECT id FROM design_snapshots');
  assert.equal(rows.length, 2, 'recopying did not create a third share');

  const draft = { ...design, nodes: [{ ...design.nodes[0], label: 'My private draft' }], edges: [], faults: [] };
  const original = JSON.stringify({ version: 1, design: draft });
  const receiver = await openPage(first, {
    permissions,
    storageState: {
      cookies: [],
      origins: [{ origin: new URL(base).origin, localStorage: [
        { name: 'loadforge.current.v1', value: original },
        { name: 'loadforge.backup.v1', value: original },
      ] }],
    },
  });
  await receiver.getByText('Shared copy', { exact: true }).waitFor();
  const opened = await receiver.evaluate(() => ({ design: window.__loadforge.design, time: window.__loadforge.engine.now }));
  assert.deepEqual(opened, { design, time: 0 }, 'the design keeps its full settings and starts at time zero');

  await receiver.getByRole('button', { name: 'Fit diagram', exact: true }).click();
  await canvas(receiver).getByText('Shared region', { exact: true }).click();
  const inspect = receiver.getByRole('button', { name: /Inspect$/ });
  if (await inspect.getAttribute('aria-pressed') === 'false') await inspect.click();
  const name = receiver.getByRole('textbox', { name: 'Node name' });
  await name.fill('My edited region');
  await name.press('Tab');
  await canvas(receiver).getByText('My edited region', { exact: true }).waitFor();
  await receiver.clock.runFor(450);
  assert.deepEqual(await receiver.evaluate(() => [
    localStorage.getItem('loadforge.current.v1'), localStorage.getItem('loadforge.backup.v1'),
  ]), [original, original]);

  const edited = await openPage(await share(receiver));
  await canvas(edited).getByText('My edited region', { exact: true }).waitFor();
  await receiver.reload();
  await canvas(receiver).getByText('Shared region', { exact: true }).waitFor();
  await receiver.getByRole('link', { name: 'My design', exact: true }).click();
  await canvas(receiver).getByText('My private draft', { exact: true }).waitFor();
});

test('a failed share can be retried and a missing share gives a way back to the editor', browserCheck, async (t) => {
  const shares = await openShares(t);
  const { base, openPage } = await launchSimulator(t, { shareHandler: shares.fetch });
  const page = await openPage(base, { permissions });
  await page.evaluate(() => navigator.clipboard.writeText('original clipboard'));
  await page.route('**/api/shares', (route) => route.fulfill({ status: 503 }), { times: 1 });
  await copyButton(page).click();
  await page.getByText('Could not save the shared design. Try again.', { exact: true }).waitFor();
  assert.equal(await linkField(page).inputValue(), '');
  assert.equal(await clipboard(page), 'original clipboard');
  await share(page);

  await page.goto(`${base}?s=${'A'.repeat(22)}`);
  await page.getByText('This share link was not found.', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Back to my design' }).click();
  await canvas(page).getByText('API Server', { exact: true }).waitFor();
});
