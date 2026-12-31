'use strict';

/**
 * Making an asset wallet. `beignet init` chooses its words, makes its database
 * and binds it to the place, the inode and the birth time of its files, so a
 * wallet left half made can only be finished in its own folder.
 * asset-making.json keeps the name of that folder until the wallet is on the
 * list, and nobody is shown its words before it is.
 */
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bip39 = require('bip39');
const { atomicSave, atomicWrite, syncFolder } = require('./atomic-save');
const { seedDigest } = require('./backup');
const { config } = require('./config');

// Where this app makes one, and what the engine is told for it. On mainnet the engine wants a word that its owner knows
// what is lost with the disk, and the page asks for that.
const MAKES_ON = {
	regtest: ['--network', 'regtest', '--asset-conversion'],
	mainnet: ['--network', 'mainnet', '--asset-conversion', '--accept-device-bound']
};

const MARKER = path.join(config.dataDir, 'asset-making.json');
const INIT_TIMEOUT_MS = 120000;

function httpError(status, code, message) {
	return Object.assign(new Error(message), { statusCode: status, code });
}

/** An ordinary wallet's folder, whose `home` stays empty, and `engine`, where the engine keeps its settings of this one. */
function assetPaths(manager, id) {
	const base = path.resolve(manager.paths(id).base);
	const [home, engine, data, secrets] = ['home', 'engine', 'data', 'secrets'].map((dir) => path.join(base, dir));
	return { base, home, engine, data, secrets, mnemonicFile: path.join(secrets, 'mnemonic'), tokenFile: path.join(secrets, 'api_token') };
}

/**
 * Whether files of this disk stay what the engine takes them for. A birth time
 * that is missing, or that is the last change under another name, and a link
 * that is another file would have the engine refuse the wallet at some later
 * start. `file` is made here and gone afterwards.
 */
async function checkDisk(file) {
	const link = file + '-link';
	const clear = () => [file, link].forEach((name) => fs.rmSync(name, { force: true }));
	const look = (name) => fs.statSync(name, { bigint: true });
	try {
		clear();
		fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
		const made = look(file);
		let changed = made;
		for (let i = 0; changed.ctimeNs === made.ctimeNs; i++) {
			if (i === 300) throw new Error('it does not date changes');
			await new Promise((resolve) => setTimeout(resolve, 10));
			fs.chmodSync(file, i % 2 ? 0o600 : 0o400);
			changed = look(file);
		}
		fs.linkSync(file, link);
		const linked = look(link);
		fs.unlinkSync(file);
		if (made.ino <= 0n || made.birthtimeNs <= 0n) throw new Error('it does not say when a file was made');
		if (![changed, linked, look(link)].every((now) => now.ino === made.ino && now.birthtimeNs === made.birthtimeNs))
			throw new Error('a file does not stay the same file on it');
	} catch (err) {
		throw httpError(409, 'DISK_UNSUPPORTED', `This disk cannot hold an asset wallet: ${err.message}.`);
	} finally {
		try {
			clear();
		} catch (_) {
			/* the next check clears it */
		}
	}
}

/** What the engine binds the wallet to, as a digest. */
function filesDigest(p, network) {
	const db = path.join(fs.realpathSync(p.data), network + '.db');
	const files = [db, db + '.opening-signer'].map((file) => {
		const { ino, birthtimeNs } = fs.statSync(file, { bigint: true });
		return [file, String(ino), String(birthtimeNs)];
	});
	return crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex');
}

function unfinished() {
	try {
		return JSON.parse(fs.readFileSync(MARKER, 'utf8')) ?? {};
	} catch (_) {
		return {};
	}
}

/** Remembers the folder of a wallet that is being made, or forgets it. */
function remember(network, id) {
	const { [network]: _, ...others } = unfinished();
	const now = id ? { ...others, [network]: id } : others;
	if (Object.keys(now).length) atomicSave(MARKER, now);
	else fs.rmSync(MARKER, { force: true });
}

function failed(reason) {
	return httpError(502, 'MAKING_FAILED', `The asset wallet was not made: ${reason}`);
}

function alive(pid) {
	try {
		return process.kill(pid, 0);
	} catch (err) {
		return err.code === 'EPERM';
	}
}

/** The engine leaves an init lock alone for ever when another container wrote it, or when its process number is in use again. */
function clearInitLock(p) {
	const file = path.join(p.engine, '.beignet', 'config.json.init-lock');
	let lock;
	try {
		lock = JSON.parse(fs.readFileSync(file, 'utf8'));
	} catch (_) {
		return; // none, or one the engine takes over
	}
	const young = Math.abs(Date.now() - lock?.createdAt) < INIT_TIMEOUT_MS;
	if (young && lock.hostname === os.hostname() && alive(lock.pid))
		throw httpError(409, 'MAKING_BUSY', 'This wallet is still being made. Try again in two minutes.');
	fs.rmSync(file, { force: true });
}

/**
 * `init` prints the words it chose. What it says is read for a refusal only,
 * and never logged or passed on. Its process is the wallet's until it ends, so
 * that the end of the app ends it.
 */
function init(manager, id, p, network) {
	clearInitLock(p);
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [process.env.BEIGNET_BIN, 'init', ...MAKES_ON[network]], {
			cwd: p.engine,
			env: {
				PATH: process.env.PATH,
				HOME: p.engine,
				BEIGNET_DATA_DIR: p.data,
				BEIGNET_API_TOKEN: fs.readFileSync(p.tokenFile, 'utf8')
			},
			stdio: ['ignore', 'pipe', 'ignore']
		});
		const rt = manager.runtimeState(id);
		rt.proc = child;
		let said = '';
		child.stdout.on('data', (chunk) => { said += chunk; });
		const timer = setTimeout(() => child.kill('SIGKILL'), INIT_TIMEOUT_MS);
		child.on('error', (err) => reject(failed(err.message)));
		child.on('close', (code) => {
			const refusal = /^\{"ok":false.*$/m.exec(said);
			if (refusal) {
				let reason = 'the engine refused.';
				try { reason = JSON.parse(refusal[0]).error.message; } catch (_) { /* cut short */ }
				reject(Object.assign(failed(reason), { said: true }));
			}
			else if (code !== 0) reject(failed('the engine stopped before it was done.'));
			else resolve();
		});
		for (const end of ['error', 'close']) child.on(end, () => {
			clearTimeout(timer);
			rt.proc = null;
		});
	});
}

/** The words that `init` left, from a wallet that is the one it was asked for. */
function readWords(manager, id, p, network) {
	const refuse = (reason) => Object.assign(failed(reason), { said: true });
	let made;
	try {
		made = JSON.parse(fs.readFileSync(path.join(p.engine, '.beignet', 'config.json'), 'utf8'));
	} catch (_) {
		throw refuse('what the engine left cannot be read.'); // The parser's own message quotes the file.
	}
	const { mnemonic, dataDir, finalTaprootWallet, assetConversion } = made ?? {};
	if (made?.network !== network || dataDir !== p.data || finalTaprootWallet !== true || assetConversion !== true ||
			!bip39.validateMnemonic(mnemonic))
		throw refuse('the engine left another kind of wallet.');
	if (manager._identities().some((other) => other.id !== id && other.seedHash === seedDigest(mnemonic)))
		throw refuse('another wallet here has its recovery phrase.');
	return mnemonic;
}

/**
 * Every write is a place where this can stop. Whatever is there when it runs
 * again is used, so that the same wallet comes of it or none.
 */
async function makeAssetWallet(manager, network, { name, electrum, primary }) {
	const wallets = path.resolve(config.dataDir, 'wallets');
	await checkDisk(path.join(wallets, '.disk-check-' + network));
	const before = unfinished()[network];
	const id = before ?? crypto.randomUUID();
	const p = assetPaths(manager, id);
	remember(network, id);
	for (const dir of [p.home, p.engine, p.data, p.secrets]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	for (const dir of [p.base, wallets]) syncFolder(dir);
	if (!fs.existsSync(p.tokenFile)) atomicWrite(p.tokenFile, crypto.randomBytes(32).toString('hex'));
	try {
		await init(manager, id, p, network);
		atomicWrite(p.mnemonicFile, readWords(manager, id, p, network));
	} catch (err) {
		// Nobody saw the words of this one. If the engine will not finish it, the next try is another wallet.
		if (before && err.said) remember(network, null);
		throw err;
	}
	manager.registry.upsertPersisted({
		id,
		name,
		network,
		electrum,
		primary,
		port: manager._allocatePort(),
		assets: true,
		wanted: true,
		phrasePending: true,
		files: filesDigest(p, network),
		// An app from before asset wallets reads these two: it leaves alone a wallet that is held.
		running: false,
		restoreHold: true,
		createdAt: new Date().toISOString()
	});
	try {
		remember(network, null);
	} catch (_) {
		/* a wallet on the list is made, whatever this file says */
	}
	return id;
}

module.exports = { MAKES_ON, assetPaths, checkDisk, filesDigest, httpError, makeAssetWallet, remember };
