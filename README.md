# LoadForge

LoadForge is a browser-based system design simulator. **Copy Link** creates an unlisted, short URL (`/?s=…`) and saves a fixed Design Snapshot in Neon Postgres. Recipients can edit their copy and run a fresh simulation. Use **My design** to return to the editor's autosaved draft. Older `#d=…` links still open.

## Deploy to Vercel

1. Import the repository in Vercel and keep the **Root Directory** at the repository root. [`vercel.json`](vercel.json) sets the build and the public output directory.
2. In the [Vercel Marketplace](https://vercel.com/marketplace/neon), add Neon Postgres and connect it to the project for **Production**. The integration adds `DATABASE_URL`; use the default variable name. Select **Development** too if you want to run sharing locally.
3. In Neon's SQL Editor, select the database and branch connected to Vercel Production and run [`db/001-design-snapshots.sql`](db/001-design-snapshots.sql) once. Apply it to any separate development or preview branch before testing sharing there.
4. Deploy or redeploy to Production so the function receives `DATABASE_URL`. Open the stable public production URL, click **Copy Link**, and paste the result into a private browser window to check that the saved design opens.

Share Links have no automatic expiration. To remove one, delete its row from `design_snapshots` in Neon using the ID after `?s=`.

## Develop locally

Use Node.js 22 and run `npm ci`. For sharing, run `npx vercel dev` from the project root with a Development `DATABASE_URL` from the Vercel integration or in `.env.local` (see [`.env.example`](.env.example)). Run the migration on the branch that URL points to. Serving `index.html` by itself runs the editor, but creating and loading short Share Links needs the Vercel function.

`npm test` includes the SQL migration and share API tests against embedded Postgres. Install Playwright (`npm install --no-save playwright`) and have Google Chrome available to also run the browser tests. `npm run build` creates the static frontend in `dist/`.
