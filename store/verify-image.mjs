import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const repository = 'coreyphillips/chicory-umbrel';
const indexTypes = ['application/vnd.oci.image.index.v1+json', 'application/vnd.docker.distribution.manifest.list.v2+json'];

export function releaseImage(image, version) {
  if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/.test(version || ''))
    throw new Error('Supply --version as a release version.');
  if (image !== 'ghcr.io/' + repository + ':' + version)
    throw new Error('Image must be the published Chicory GHCR image tagged with that exact version.');
}

export async function publicIndexDigest(version, request = fetch) {
  releaseImage('ghcr.io/' + repository + ':' + version, version);
  const signal = AbortSignal.timeout(30_000);
  const auth = await request('https://ghcr.io/token?service=ghcr.io&scope=repository:' + repository + ':pull', { signal });
  if (!auth.ok) throw new Error('Anonymous GHCR pull authorization failed (' + auth.status + ').');
  const { token } = await auth.json();
  if (!token) throw new Error('GHCR did not issue an anonymous pull token.');
  const response = await request('https://ghcr.io/v2/' + repository + '/manifests/' + version, {
    signal, headers: { Accept: indexTypes.join(', '), Authorization: 'Bearer ' + token },
  });
  if (!response.ok) throw new Error('Could not pull the tagged public image (' + response.status + ').');
  const bytes = Buffer.from(await response.arrayBuffer());
  const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  if (response.headers.get('docker-content-digest') !== digest)
    throw new Error('GHCR content digest does not match the downloaded manifest.');
  const index = JSON.parse(bytes);
  if (index.schemaVersion !== 2 || !indexTypes.includes(index.mediaType) || !Array.isArray(index.manifests))
    throw new Error('The tag must point to a multi-architecture image index.');
  for (const arch of ['amd64', 'arm64']) {
    if (!index.manifests.some(item => item?.platform?.os === 'linux' && item.platform.architecture === arch &&
      /^sha256:[a-f0-9]{64}$/.test(item.digest)))
      throw new Error('The public image index is missing linux/' + arch + '.');
  }
  return digest;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { version: { type: 'string' } } });
  console.log(await publicIndexDigest(values.version));
}
