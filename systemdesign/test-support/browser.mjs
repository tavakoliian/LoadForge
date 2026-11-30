import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

// Requires Chrome and Playwright (set NODE_PATH to npm root -g for a global install).
const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require.resolve('playwright');
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}
export const browserCheck = { skip: !playwright && 'Playwright is not installed' };

export async function launchSimulator(t, { shareHandler } = {}) {
  const root = new URL('../../', import.meta.url);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/shares' && shareHandler) {
      const options = { method: req.method, headers: req.headers };
      if (req.method === 'POST') Object.assign(options, { body: req, duplex: 'half' });
      const response = await shareHandler(new Request(url, options));
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    if (!/^\/(index\.html|systemdesign\/src\/[\w-]+\.(js|css))$/.test(path)) {
      res.writeHead(404).end();
      return;
    }
    const type = path.endsWith('.js') ? 'javascript' : path.endsWith('.css') ? 'css' : 'html';
    try {
      const data = await readFile(new URL(path.slice(1), root));
      res.writeHead(200, { 'Content-Type': `text/${type}` }).end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  browser = await require(playwright).chromium.launch({ channel: 'chrome' });
  const base = `http://127.0.0.1:${server.address().port}/`;

  async function openPage(url = base, { context, initScript, ...options } = {}) {
    const browserContext = context ?? await browser.newContext({ viewport: { width: 1600, height: 1000 }, ...options });
    const page = await browserContext.newPage();
    page.setDefaultTimeout(3000);
    if (initScript) await page.addInitScript(initScript);
    const time = new Date('2026-01-01T00:00:00Z');
    await page.clock.install({ time });
    // Let each test decide when the automatically running simulation first advances.
    await page.clock.pauseAt(new Date(time.getTime() + 10_000));
    await page.goto(url);
    return page;
  }

  function openDesign(design, options) {
    return openPage(base, {
      ...options,
      storageState: {
        cookies: [],
        origins: [{
          origin: new URL(base).origin,
          localStorage: [{ name: 'loadforge.current.v1', value: JSON.stringify({ version: 1, design }) }],
        }],
      },
    });
  }

  return { base, openPage, openDesign };
}

export function simulationTime(page) {
  return page.evaluate(() => window.__loadforge.engine.now);
}

export function rateLabel(page, id) {
  return page.locator(`[data-edge="${id}"] .lf-edge-rate`).textContent();
}

export async function rates(page, ...ids) {
  return Promise.all(ids.map(async (id) => {
    const label = await rateLabel(page, id);
    assert.match(label, /^\d+ RPS$/);
    return Number.parseInt(label, 10);
  }));
}
