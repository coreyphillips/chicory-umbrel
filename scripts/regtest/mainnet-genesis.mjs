// An empty, genesis-only mainnet chain for the network-switch browser check.
// The wallet can start and subscribe without connecting to public servers.
import { createServer } from 'node:net';

const header = '01000000' + '00'.repeat(32) +
  '3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a' +
  '29ab5f49ffff001d1dac2b7c';
const genesis = '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f';

function reply({ id, method, params }) {
  let result;
  switch (method) {
    case 'server.version': result = ['Chicory genesis fixture', '1.4']; break;
    case 'server.features':
      result = { genesis_hash: genesis, server_version: 'Chicory genesis fixture', protocol_min: '1.4', protocol_max: '1.4' };
      break;
    case 'blockchain.headers.subscribe': result = { height: 0, hex: header }; break;
    case 'blockchain.block.header':
      if (params[0] !== 0) return { id, error: { code: 1, message: 'Unknown block' } };
      result = header;
      break;
    case 'blockchain.block.headers':
      result = params[0] === 0 ? { count: 1, hex: header, max: 2016 } : { count: 0, hex: '', max: 2016 };
      break;
    case 'server.ping':
    case 'blockchain.scripthash.subscribe': result = null; break;
    case 'blockchain.scripthash.get_balance': result = { confirmed: 0, unconfirmed: 0 }; break;
    case 'blockchain.estimatefee':
    case 'blockchain.relayfee': result = 0.00001; break;
    case 'mempool.get_fee_histogram':
    case 'blockchain.scripthash.get_history':
    case 'blockchain.scripthash.get_mempool':
    case 'blockchain.scripthash.listunspent': result = []; break;
    default: return { id, error: { code: -32601, message: 'Unsupported fixture method' } };
  }
  return { id, result };
}

const server = createServer(socket => {
  let buffer = '';
  socket.setEncoding('utf8');
  socket.on('error', () => {});
  socket.on('data', chunk => {
    buffer += chunk;
    if (buffer.length > 1_048_576) return socket.destroy();
    for (let end; (end = buffer.indexOf('\n')) !== -1;) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        const message = JSON.parse(line);
        const response = Array.isArray(message) ? message.map(reply) : reply(message);
        socket.write(JSON.stringify(response) + '\n');
      } catch { socket.destroy(); return; }
    }
  });
});
server.listen(Number(process.argv[2] ?? 0), process.env.NETWORK_TEST_BIND ?? '127.0.0.1', () => {
  console.log('Mainnet genesis fixture listening on port ' + server.address().port);
});
