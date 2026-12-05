/** A pasted Electrum address includes the port and the protocol (t for TCP, s for TLS). */
export function parseElectrumAddress<T extends { host: string; port: number; tls: boolean }>(server: T): T {
  const parts = /^(?:\[([\da-f:.]+)\]|([\w.-]+)):(\d{1,5}):([ts])$/i.exec(server.host.trim());
  if (!parts) return server;
  if (parts[1]) {
    try { new URL('http://[' + parts[1] + ']/'); }
    catch { return server; }
  }
  const port = Number(parts[3]);
  if (port < 1 || port > 65535) return server;
  return { ...server, host: parts[1] ?? parts[2], port, tls: parts[4].toLowerCase() === 's' };
}
