import { randomBytes } from 'node:crypto';
import { isDesignSnapshot, isShareId, MAX_SNAPSHOT_BYTES, snapshotDesign } from '../src/design-snapshot.js';

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

async function insertSnapshot(query, design) {
  const payload = JSON.stringify(snapshotDesign(design));
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = randomBytes(16).toString('base64url');
    const [row] = await query(
      `INSERT INTO design_snapshots (id, design) VALUES ($1, $2::jsonb)
       ON CONFLICT (id) DO NOTHING RETURNING id`,
      [id, payload],
    );
    if (row) return row.id;
  }
  throw new Error('Could not allocate a Share Link ID.');
}

export function createSharesHandler(query) {
  return async function fetchShare(request) {
    try {
      if (request.method === 'GET') {
        const id = new URL(request.url).searchParams.get('id');
        const notFound = () => json({ error: 'This share link was not found.' }, 404);
        if (!isShareId(id)) return notFound();
        const [row] = await query('SELECT design FROM design_snapshots WHERE id = $1', [id]);
        return row ? json({ design: row.design }) : notFound();
      }

      if (request.method === 'POST') {
        const type = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
        if (type !== 'application/json') return json({ error: 'Send a JSON design snapshot.' }, 415);
        const tooLarge = () => json({ error: 'This design is too large to share.' }, 413);
        if (Number(request.headers.get('Content-Length')) > MAX_SNAPSHOT_BYTES) return tooLarge();

        let design;
        try {
          const bytes = await request.arrayBuffer();
          if (bytes.byteLength > MAX_SNAPSHOT_BYTES) return tooLarge();
          design = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        } catch {
          return json({ error: 'The design is not valid JSON.' }, 400);
        }
        if (!isDesignSnapshot(design)) return json({ error: 'This design has invalid or unsupported settings.' }, 400);
        return json({ id: await insertSnapshot(query, design) }, 201);
      }

      return json({ error: 'Method not allowed.' }, 405, { Allow: 'GET, POST' });
    } catch (error) {
      console.error(`Design snapshot ${request.method} failed:`, error?.code ?? 'database request failed');
      return json({ error: 'Sharing is temporarily unavailable.' }, 503);
    }
  };
}
