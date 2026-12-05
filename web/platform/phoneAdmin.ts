export async function phoneAdmin<T>(path: string, method = 'GET', body: object = {}, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    method, signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    headers: { 'X-Chicory-Pairing': '1', ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
  });
  const packet = await response.json().catch(() => null);
  if (!response.ok || !packet?.ok) throw new Error(packet?.error?.message || 'Could not reach the wallet.');
  return packet.result;
}
