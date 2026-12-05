import { parseArgs } from 'node:util';
import { mkdir, readFile, readdir, writeFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseImage } from './verify-image.mjs';

const { values } = parseArgs({ options: {
  version: { type: 'string' }, image: { type: 'string' },
  digest: { type: 'string' }, out: { type: 'string' },
  'store-repo': { type: 'string', default: 'coreyphillips/chicory-umbrel' },
  'store-branch': { type: 'string', default: 'main' },
} });
const { version, image, digest, out } = values;
releaseImage(image, version);
if (!/^sha256:[a-f0-9]{64}$/.test(digest || '')) throw new Error('Supply a verified SHA-256 image index digest.');
const repo = values['store-repo'];
const branch = values['store-branch'];
if (!/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_-][a-z0-9._-]{0,99}$/i.test(repo))
  throw new Error('Supply --store-repo as the GitHub owner/name that will serve the store.');
if (!/^[a-z0-9_-][a-z0-9._-]*$/i.test(branch) || branch.includes('..'))
  throw new Error('Supply --store-branch as a branch name such as main or master.');
if (!out) throw new Error('Supply --out as an empty release directory.');
const target = path.resolve(out);
await mkdir(target, { recursive: true });
if ((await readdir(target)).length) throw new Error('Release output directory must be empty.');

const source = path.dirname(fileURLToPath(import.meta.url));
const app = 'chicory-wallet';
const outputApp = path.join(target, app);
await mkdir(path.join(outputApp, 'gallery'), { recursive: true });
await copyFile(path.join(source, 'umbrel-app-store.yml'), path.join(target, 'umbrel-app-store.yml'));
for (const name of ['torrc.template', 'icon.png'])
  await copyFile(path.join(source, app, name), path.join(outputApp, name));
for (const [index, name] of ['browser-desktop.jpg', 'browser-home.jpg'].entries())
  await copyFile(path.join(source, '../docs/screenshots', name), path.join(outputApp, 'gallery', (index + 1) + '.jpg'));
for (const name of ['docker-compose.yml', 'umbrel-app.yml']) {
  const template = await readFile(path.join(source, app, name + '.in'), 'utf8');
  await writeFile(path.join(outputApp, name), template
    .replaceAll('__IMAGE__', image).replaceAll('__DIGEST__', digest).replaceAll('__VERSION__', version)
    .replaceAll('__GITHUB__', 'https://github.com/' + repo)
    .replaceAll('__ASSETS__', 'https://raw.githubusercontent.com/' + repo + '/' + branch + '/' + app));
}
console.log('Prepared Chicory ' + version + ' for ' + repo + ' in ' + target);
