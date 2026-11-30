import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';

const dist = new URL('../dist/', import.meta.url);
const src = new URL('../systemdesign/src/', import.meta.url);
const assets = new URL('systemdesign/src/', dist);

await rm(dist, { recursive: true, force: true });
await mkdir(assets, { recursive: true });
await copyFile(new URL('../index.html', import.meta.url), new URL('index.html', dist));
for (const entry of await readdir(src, { withFileTypes: true })) {
  if (entry.isFile() && /\.(js|css)$/.test(entry.name)) {
    await copyFile(new URL(entry.name, src), new URL(entry.name, assets));
  }
}
