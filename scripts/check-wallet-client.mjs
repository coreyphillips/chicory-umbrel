// The wallet client is pinned to one commit. npm installs the one that
// package.json names and is silent when the lock file or sources.json has
// another, or when an older install is still there. So every build asks,
// the image's too.
import { readFile } from 'node:fs/promises';

const read = async (path) => JSON.parse(await readFile(new URL(`../${path}`, import.meta.url), 'utf8'));
const name = '@beignet/wallet-core';
const places = {
  'package.json': (await read('package.json')).dependencies[name],
  'package-lock.json': (await read('package-lock.json')).packages[`node_modules/${name}`]?.resolved,
  'sources.json': (await read('sources.json'))['wallet-core'].commit,
  'node_modules': (await read('node_modules/.package-lock.json')).packages[`node_modules/${name}`]?.resolved,
};
const commits = Object.entries(places).map(([place, value]) => [place, /[0-9a-f]{40}$/.exec(value ?? '')?.[0]]);
if (commits.some(([, commit]) => !commit || commit !== commits[0][1])) {
  console.error('The wallet client is not the same commit everywhere. Run npm ci, or correct the pin.');
  for (const [place, commit] of commits) console.error(`  ${place}: ${commit ?? 'no commit'}`);
  process.exit(1);
}
