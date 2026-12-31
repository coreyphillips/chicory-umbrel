'use strict';

/*
 * The Bitcoin server of the check with mainnet's rules. The chain's own one stands behind it and answers all but two
 * things. The fees are what the check said last, since regtest has none. And while the check says so, wallets get no
 * header of a block. The primary asks at a port of its own, where it always gets them.
 */
const fs = require('node:fs');
const net = require('node:net');

const [host, port] = process.argv.slice(2);
const TOLD = '/tmp/told.json';
const told = () => ({ rate: 1, headers: true, ...(fs.existsSync(TOLD) && JSON.parse(fs.readFileSync(TOLD, 'utf8'))) });

/** The answer that is not the chain's, if there is one. */
function own({ id, method }, wallet) {
	if (method === 'blockchain.estimatefee') return { id, result: told().rate / 1e5 };
	if (wallet && !told().headers && /^blockchain\.block\.headers?$/.test(method)) return { id, error: { code: 1, message: 'not now' } };
	return null;
}

function eachLine(socket, take) {
	let rest = '';
	socket.setEncoding('utf8').on('data', (text) => {
		const lines = (rest + text).split('\n');
		rest = lines.pop();
		lines.filter(Boolean).forEach(take);
	});
}

for (const [at, wallet] of [[60401, true], [60402, false]]) {
	net.createServer((asks) => {
		const chain = net.connect(Number(port), host);
		eachLine(asks, (line) => {
			const answer = own(JSON.parse(line), wallet);
			if (answer) asks.write(JSON.stringify({ jsonrpc: '2.0', ...answer }) + '\n');
			else chain.write(line + '\n');
		});
		eachLine(chain, (line) => asks.write(line + '\n'));
		for (const [one, other] of [[asks, chain], [chain, asks]]) one.on('error', () => {}).on('close', () => other.destroy());
	}).listen(at, '0.0.0.0');
}
