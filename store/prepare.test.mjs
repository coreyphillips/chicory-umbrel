import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { publicIndexDigest } from './verify-image.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const hash = value => 'sha256:' + createHash('sha256').update(value).digest('hex');
const release = '0.0.0-test';
const index = {
  schemaVersion: 2,
  mediaType: 'application/vnd.oci.image.index.v1+json',
  manifests: ['amd64', 'arm64'].map(architecture => ({
    platform: { os: 'linux', architecture }, digest: hash(architecture),
  })),
};
function registry(document, advertised = hash(JSON.stringify(document))) {
  const replies = [
    Response.json({ token: 'test-pull-token' }),
    Response.json(document, { headers: { 'Docker-Content-Digest': advertised } }),
  ];
  return async (url, options) => {
    if (replies.length === 2) assert.equal(new URL(url).searchParams.get('scope'), 'repository:coreyphillips/chicory-umbrel:pull');
    else {
      assert.equal(url, 'https://ghcr.io/v2/coreyphillips/chicory-umbrel/manifests/' + release);
      assert.equal(options.headers.Authorization, 'Bearer test-pull-token');
    }
    return replies.shift();
  };
}

test('verify the exact downloaded public index and both supported platforms', async () => {
  assert.equal(await publicIndexDigest(release, registry(index)), hash(JSON.stringify(index)));
  await assert.rejects(publicIndexDigest(release, registry(index, hash('other bytes'))), /content digest/);
  await assert.rejects(publicIndexDigest(release, registry({ ...index, manifests: index.manifests.slice(0, 1) })), /linux\/arm64/);
  await assert.rejects(publicIndexDigest(release, registry({ ...index, mediaType: 'application/vnd.oci.image.manifest.v1+json' })), /multi-architecture/);
  await assert.rejects(publicIndexDigest(release, async () => new Response(null, { status: 403 })), /Anonymous/);
});

test('render a complete store root with public assets and the selected index', async t => {
  const out = await mkdtemp(path.join(tmpdir(), 'chicory-store-test-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const args = [path.join(here, 'prepare.mjs'), '--version', release, '--image', 'ghcr.io/coreyphillips/chicory-umbrel:' + release,
    '--digest', hash(JSON.stringify(index)), '--out', out];
  const render = (...extra) => execFileSync(process.execPath, [...args, ...extra], { stdio: 'pipe' });
  assert.throws(() => render('--store-repo', '../private'), /owner\/name/);
  render('--store-repo', 'publisher/wallet-store', '--store-branch', 'master');
  assert.deepEqual((await readdir(out)).sort(), ['chicory-wallet', 'umbrel-app-store.yml']);
  const manifest = await readFile(path.join(out, 'chicory-wallet/umbrel-app.yml'), 'utf8');
  assert.match(manifest, /id: chicory-wallet/);
  assert.match(manifest, /category: bitcoin/);
  assert.doesNotMatch(manifest, /coreyphillips|__[A-Z]+__/);
  // It would have umbrelOS offer to move the app's data, and an asset wallet runs only where it was made.
  assert.doesNotMatch(manifest, /dataRoot/);
  const images = Array.from(manifest.matchAll(/https:\/\/raw\.githubusercontent\.com\/publisher\/wallet-store\/master\/(\S+)/g), match => match[1]);
  assert.deepEqual(images, ['chicory-wallet/icon.png', 'chicory-wallet/gallery/1.jpg', 'chicory-wallet/gallery/2.jpg']);
  for (const file of images) assert.ok((await readFile(path.join(out, file))).length > 1000);
  const compose = await readFile(path.join(out, 'chicory-wallet/docker-compose.yml'), 'utf8');
  assert.ok(compose.includes('ghcr.io/coreyphillips/chicory-umbrel:' + release + '@' + hash(JSON.stringify(index))));
  assert.match(compose, /APP_HOST: chicory-wallet_manager_1/);
  assert.match(compose, /APP_PORT: 3000/);
  assert.match(compose, /\$\{APP_DATA_DIR\}\/data:\/data/);
  assert.match(compose, /20101-20130:9101-9130/);
  assert.equal(compose.split('TOR_PASSWORD: "${APP_PASSWORD:?Umbrel app password is required}"').length - 1, 2);
  assert.doesNotMatch(compose, /beignetonionbrrr/);
  const tor = await readFile(path.join(out, 'chicory-wallet/torrc.template'), 'utf8');
  assert.match(tor, /^DataDirectory \/data\/app-chicory-wallet-tor$/m);
  assert.throws(() => render(), /must be empty/);
});

test('the checked-in installable store matches its release inputs', async t => {
  const root = path.resolve(here, '..');
  const published = path.join(root, 'chicory-wallet');
  const manifest = await readFile(path.join(published, 'umbrel-app.yml'), 'utf8');
  const compose = await readFile(path.join(published, 'docker-compose.yml'), 'utf8');
  const version = manifest.match(/^version: "([^"]+)"$/m)?.[1];
  const pinned = compose.match(/^    image: (ghcr\.io\/coreyphillips\/chicory-umbrel:[^@\s]+)@(sha256:[0-9a-f]{64})$/m);
  assert.ok(version && pinned, 'expected a version and a digest-pinned Chicory image');
  const dir = await mkdtemp(path.join(tmpdir(), 'chicory-release-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync(process.execPath, [path.join(here, 'prepare.mjs'),
    '--version', version, '--image', pinned[1], '--digest', pinned[2],
    '--store-repo', 'coreyphillips/chicory-umbrel', '--out', dir], { stdio: 'pipe' });
  for (const name of ['umbrel-app-store.yml', ...['umbrel-app.yml', 'docker-compose.yml', 'torrc.template', 'icon.png', 'gallery/1.jpg', 'gallery/2.jpg'].map(file => 'chicory-wallet/' + file)]) {
    assert.deepEqual(await readFile(path.join(root, name)), await readFile(path.join(dir, name)), name);
  }
});
