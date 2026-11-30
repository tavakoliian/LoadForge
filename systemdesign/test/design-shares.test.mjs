import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openShares } from '../test-support/shares.mjs';

const sharesUrl = 'https://loadforge.example/api/shares';
const design = {
  version: 1,
  seed: 493,
  nodes: [
    { id: 'client', kind: 'client', label: 'درخواست', x: 42.5, y: 80, rps: 17 },
    { id: 'region', kind: 'region', label: 'Region', x: 250, y: 80, extra: { failoverMs: 2500 } },
  ],
  edges: [{ id: 'route', from: 'client', to: 'region', weight: 1.5, duplicateRate: 0.05, cutAnswers: true }],
  faults: [{ type: 'region-down', nodeId: 'region', atMs: 4000, downMs: 2500 }],
  notes: ['Primary region'],
};

function post(body) {
  return new Request(sharesUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
}

test('identical snapshots create independent links with all design settings in Postgres', async (t) => {
  const { db, fetch } = await openShares(t);
  const body = JSON.stringify(design);
  const ids = await Promise.all([post(body), post(body)].map(async (request) => {
    const response = await fetch(request);
    assert.equal(response.status, 201);
    const { id } = await response.json();
    assert.match(id, /^[A-Za-z0-9_-]{22}$/);
    return id;
  }));
  assert.notEqual(ids[0], ids[1]);

  const openLink = (id) => fetch(new Request(`${sharesUrl}?id=${id}`));
  const response = await openLink(ids[0]);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { design });

  await db.query('DELETE FROM design_snapshots WHERE id = $1', [ids[0]]);
  assert.equal((await openLink(ids[0])).status, 404);
  assert.deepEqual(await (await openLink(ids[1])).json(), { design });
});

test('invalid and oversized designs cannot create a share', async (t) => {
  const { db, fetch } = await openShares(t);
  assert.equal((await fetch(post('{'))).status, 400);
  assert.equal((await fetch(post(JSON.stringify({ ...design, nodes: [] })))).status, 400);
  assert.equal((await fetch(post(JSON.stringify({ ...design, notes: ['界'.repeat(100_000)] })))).status, 413);
  assert.equal((await fetch(new Request(sharesUrl))).status, 404, 'shares cannot be listed');
  const { rows } = await db.query('SELECT id FROM design_snapshots');
  assert.deepEqual(rows, []);
});
