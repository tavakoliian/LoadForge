import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createSharesHandler } from '../server/shares.js';

export async function openShares(t) {
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(await readFile(new URL('../../db/001-design-snapshots.sql', import.meta.url), 'utf8'));
  const fetch = createSharesHandler(async (text, params) => (await db.query(text, params)).rows);
  return { db, fetch };
}
