# LoadForge

LoadForge is a browser-based lab for learning system design. Connect clients, services, load balancers, caches, queues, and databases on a canvas, then send simulated traffic through them to see how latency, throughput, and failures change.

## Quick start

Use Node.js 22. From the repository root:

```sh
npm ci
npm run build
```

Serve the `dist/` folder over HTTP. With Python 3:

```sh
python -m http.server 8080 --bind 127.0.0.1 --directory dist
```

Open [http://127.0.0.1:8080](http://127.0.0.1:8080). The editor and simulator run entirely in the browser. Only share links need a backend.

## Try a traffic experiment

1. Start with the built-in **Client → API Server → Database** design. Add a component from the palette and drag from an output port to another component to connect them.
2. Raise **Offered load** and open **Charts** beside **Key**. Watch the last 60 seconds of latency, throughput, and failures, including system p99 (99th-percentile latency) and goodput (successful requests per second).
3. Open **Inspect** and select a component to tune its settings. Select a Client to adjust the traffic split by changing connection weights, or cut and restore a connection during the run. Use **Pin this run** in Charts to keep a baseline for comparison.

Drag the blank canvas to pan and click the zoom percentage to open the vertical slider. Press `Shift+1` to fit the diagram, `Space` to play or pause, `S` to step once, and `M` to toggle charts.

## Save, export, and share

- **Autosave** keeps your draft in the current browser.
- **Design** saves and opens editable JSON design files, exports diagrams as PNG or SVG, and downloads or restores a backup.
- **Copy Link** stores a snapshot in Neon Postgres and creates an unlisted URL (`/?s=…`). Anyone with the link can open an editable copy and start a fresh simulation. Their changes don't update the snapshot or overwrite their autosaved draft. Choose **My design** to return to your draft. Older `#d=…` links still open.

### Enable share links locally

1. Create a Neon Postgres database or branch and run [`db/001-design-snapshots.sql`](db/001-design-snapshots.sql) in its SQL Editor.
2. Set `DATABASE_URL` for the Vercel project's **Development** environment, or put the connection string in `.env.local` using [`.env.example`](.env.example) as a template.
3. Run `npx vercel dev` from the repository root. Open the URL it prints and try **Copy Link**.

### Deploy to Vercel

1. Import the repository into Vercel. Keep **Root Directory** at the repository root and use Node.js 22. [`vercel.json`](vercel.json) runs `npm run build` and serves `dist/`.
2. To enable sharing, connect [Neon Postgres](https://vercel.com/marketplace/neon) to the Vercel project with the default `DATABASE_URL` variable. Enable it for **Production** and any **Preview** or **Development** environment where you want sharing.
3. Apply the [snapshot migration](db/001-design-snapshots.sql) to each Neon branch used for sharing, then deploy or redeploy. Click **Copy Link** on the deployment and open the result in a private window to verify it.

Share links do not expire automatically. To revoke one, delete its row from `design_snapshots` using the ID after `?s=`.

## Tests and project layout

```sh
npm test
npm run build
```

The test suite covers the simulation engine and the sharing API, using embedded Postgres for database tests. To also run the browser tests, have Google Chrome installed and run `npm install --no-save --package-lock=false playwright` before `npm test`.

| Path | What's inside |
| --- | --- |
| [`index.html`](index.html) and [`systemdesign/src/`](systemdesign/src/) | The editor, SVG canvas, component inspector, and charts |
| [`systemdesign/src/engine.js`](systemdesign/src/engine.js) | The discrete-event request simulation |
| [`api/shares.js`](api/shares.js) and [`systemdesign/server/shares.js`](systemdesign/server/shares.js) | The Vercel share endpoint and snapshot storage |
| [`db/`](db/) | Postgres schema migrations |
| [`systemdesign/test/`](systemdesign/test/) | Simulation, sharing, and browser tests |
