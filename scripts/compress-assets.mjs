// Vite gives each generated asset a content hash. Compress once at build time
// so the Umbrel can serve it directly on both HTTPS and plain LAN connections.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const assets = new URL('../dist/assets/', import.meta.url);
for (const name of await readdir(assets)) {
  if (!/\.(js|css)$/.test(name)) continue;
  const bytes = await readFile(new URL(name, assets));
  await writeFile(new URL(name + '.gz', assets), gzipSync(bytes, { level: 9 }));
  await writeFile(new URL(name + '.br', assets), brotliCompressSync(bytes, {
    params: { [constants.BROTLI_PARAM_QUALITY]: 6 },
  }));
}
