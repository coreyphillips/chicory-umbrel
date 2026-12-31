'use strict';

/**
 * Asset wallets: a second kind of wallet beside the ordinary ones, whose one
 * channel can hold an asset. The engine runs them with a module of its own.
 *
 * They share the registry file, the log and the process table with ordinary
 * wallets and nothing else: Registry.list() and get() do not know them, so no
 * function of an ordinary wallet ever meets one. Each has its own words, its own
 * engine and its own settings.
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { AssetChannel } = require('./asset-channel');
const { LEFTOVER_SATS } = require('./asset-close');
const { AssetCoins } = require('./asset-coins');
const { AssetSwitch } = require('./asset-switch');
const { MAKES_ON, assetPaths, checkDisk, filesDigest, httpError, makeAssetWallet, remember } = require('./asset-maker');
const { config } = require('./config');
const { electrumTlsEnv } = require('./electrum-tls');
const { assetModule, assetWalletsAvailable, assetWalletsOnMainnet, refusesWithoutModule } = require('./engine');
const { PORCH_UNSUPPORTED, parseNodeUri } = require('./lfbw');
const netmode = require('./network-mode');

const INFO = '/x/assets/info';
const ASK_MS = 250;
const WATCH_MS = 5000;
const ANSWER_MS = 3000;
// How long a daemon may take to its first answer before it counts as silent.
const FIRST_ANSWER_MS = 120000;
const KEEP_MS = 30000;
const ELECTRUM_WAIT_MS = 5000;
const UPDATE_WAIT_MS = 600000;
// A wallet that was well for this long starts counting its failures anew.
const WELL_MS = 60000;
const MODULE_TRIES = 3;
const DEVICE_TRIES = 5;
const REFUSED_EXIT_MS = 5000;

const REASONS = {
	STOPPED: 'This wallet is stopped.',
	STARTING: 'This wallet is starting.',
	ELECTRUM_UNREACHABLE: 'Its Electrum server does not answer. The wallet starts when the server does.',
	NOT_ANSWERING: 'This wallet does not answer.',
	MODULE_FAILED: 'The part of the engine that runs asset channels did not start.',
	UPDATE_NEEDED: 'This version of the app cannot run this wallet. It needs an update of the app.',
	CANNOT_START_HERE: 'The files of this wallet are not the ones it was made with: they were copied, moved, restored or damaged. It can never start here again.'
};
const FOR_GOOD = new Set(['CANNOT_START_HERE']);

// What the engine says when the wallet's own files are not what they were, and of a wallet that only a later one runs.
const OTHER_FILES = /original wallet device|Original opening signer files have changed/;
const LATER_ENGINE = /Final wallet requires \w+, encrypted local SQLite|the enrolled \w+ final wallet identity|This final wallet generation requires|Final wallet binding does not match/;

class AssetWallets {
	constructor(manager) {
		this.manager = manager;
		this.registry = manager.registry;
		this.making = new Map();
		this.turns = new Map();
		this.coins = new AssetCoins(this);
		this.channel = new AssetChannel(this);
		this.switches = new AssetSwitch(this);
		this.supported = assetWalletsAvailable();
		this.onMainnet = assetWalletsOnMainnet();
		this.refusesAlone = refusesWithoutModule();
	}

	/** Starts what should run. Puts back what an app from before asset wallets may have changed. */
	resume() {
		for (const rec of this.registry.assetList()) {
			if (rec.running !== false || rec.restoreHold !== true) {
				try {
					this._save(rec, { running: false, restoreHold: true });
				} catch (err) {
					this.manager._log(rec.id, `the wallet list could not be written: ${err.message}`);
				}
			}
			this._start(rec.id);
		}
	}

	has(id) {
		return !!this.registry.asset(id);
	}

	/** The networks on which this app can make one. */
	networks() {
		if (!this.supported || !assetModule()) return [];
		return Object.keys(MAKES_ON).filter((network) => network !== 'mainnet' || this.onMainnet);
	}

	overview() {
		this._refuseIfUnread();
		return {
			networks: this.networks(),
			making: [...this.making.keys()],
			wallets: this.registry.assetList().map((rec) => this.state(rec.id))
		};
	}

	/**
	 * `running`: its daemon answers. While it does not, nothing watches this
	 * wallet's channels. `ready`: its module says that it runs. `reason` says why
	 * it is not ready.
	 */
	state(id) {
		const { name, network, electrum, primary, phrasePending, createdAt, wanted } = this._record(id);
		const { answers, info, ready, reason } = this._live(id).asset;
		return { id, name, network, electrum, primary, phrasePending, createdAt, wanted, running: answers, ready, reason, module: info };
	}

	/** A list that could not be read looks empty. */
	_refuseIfUnread() {
		if (this.registry.loadError) throw httpError(409, 'REGISTRY_UNREADABLE', 'The list of wallets on this Umbrel could not be read.');
	}

	/**
	 * One wallet a network. Whoever asks while it is being made gets the same one. On mainnet each who asks has to say that
	 * it is `understood` what can be lost, also who comes to a making that is under way or was left half done.
	 */
	async make(input) {
		const { network, understood } = input;
		this._refuseIfUnread();
		const there = this.registry.assetList().find((rec) => rec.network === network);
		if (there) return { wallet: this.state(there.id), made: false };
		if (!this.networks().includes(network))
			throw httpError(409, 'ASSETS_UNAVAILABLE', 'This version of the app cannot make an asset wallet on this network.');
		if (network === 'mainnet' && understood !== true)
			throw httpError(409, 'NOT_UNDERSTOOD', 'Read what can be lost, and say that you understand it.');
		if (!this.making.has(network)) {
			this.making.set(network, this._make(input).finally(() => this.making.delete(network)));
		}
		return this.making.get(network);
	}

	async _make(input) {
		const { network } = input;
		if (!this.registry.list().length)
			throw httpError(409, 'ORDINARY_WALLET_FIRST', 'Make a bitcoin wallet first. The asset wallet comes beside it.');
		const settings = {
			name: this._name(input.name ?? 'Asset wallet'),
			electrum: await this._electrum(input.electrum, network),
			primary: this._primary(input.primary)
		};
		// Without a free port nothing is to be written.
		this.manager._allocatePort();
		const id = await makeAssetWallet(this.manager, network, settings);
		this._start(id);
		return { wallet: this.state(id), made: true };
	}

	edit(id, patch) {
		return this._turn(id, async (rec, rt) => {
			const others = Object.keys(patch).filter((key) => !['name', 'electrum', 'primary'].includes(key));
			if (others.length) throw httpError(400, 'BAD_EDIT', `An asset wallet has no such setting: ${others.join(', ')}.`);
			const next = {};
			if (patch.name !== undefined) next.name = this._name(patch.name);
			if (patch.electrum !== undefined) next.electrum = await this._electrum(patch.electrum, rec.network);
			if (patch.primary !== undefined) {
				next.primary = this._primary(patch.primary);
				if (next.primary !== rec.primary) await this._refuseIfChannels(rec, rt, 'given another primary');
			}
			this._save(rec, next);
			await this._afresh(id, rt);
		});
	}

	recoveryPhrase(id) {
		this._record(id);
		let mnemonic;
		try {
			mnemonic = fs.readFileSync(assetPaths(this.manager, id).mnemonicFile, 'utf8').trim();
		} catch (err) {
			if (err.code !== 'ENOENT') throw err;
			throw httpError(404, 'NO_SEED', "This wallet's recovery phrase is not on this Umbrel.");
		}
		this.manager._log(id, 'recovery phrase shown in the dashboard');
		return { mnemonic };
	}

	phraseSaved(id) {
		return this._turn(id, (rec) => this._save(rec, { phrasePending: false }));
	}

	/** The owner's start tries again whatever was found before. */
	start(id) {
		return this._turn(id, async (rec, rt) => {
			this._save(rec, { wanted: true });
			if (rt.asset.ready || (rt.proc && rt.asset.reason.code === 'STARTING')) return;
			await this._afresh(id, rt);
		});
	}

	/** Only while it has no channel: a channel is safe as long as its wallet runs and watches it. */
	stop(id) {
		return this._turn(id, async (rec, rt) => {
			const lost = FOR_GOOD.has(rt.asset.reason?.code);
			if (rec.wanted && !lost) await this._refuseIfChannels(rec, rt, 'stopped');
			this._save(rec, { wanted: false });
			if (!lost) this._say(rt, 'STOPPED');
			await this._halt(rt);
		});
	}

	/**
	 * Takes it off the list when it holds nothing any more, or when it can never
	 * start here again. Its folder stays, with its words. With `giveUp` it goes
	 * without what may still come of a channel that nobody can tell the end of.
	 */
	async remove(id, { name, giveUp = false } = {}) {
		await this._turn(id, async (rec, rt) => {
			if (name !== rec.name) throw httpError(400, 'NAME_MISMATCH', 'Type the name of this wallet to remove it.');
			if (!FOR_GOOD.has(rt.asset.reason?.code)) {
				const sure = await this._refuseIfChannels(rec, rt, 'removed', giveUp);
				await this.coins.refuseIfSending(rec);
				await this._refuseIfCoins(rec, giveUp || sure);
			}
			remember(rec.network, null);
			this.registry.removePersisted(id);
			await this._halt(rt);
			this.manager.runtime.delete(id);
			this.turns.delete(id);
		}, () => null);
	}

	/**
	 * Asks its daemon. Resolves with the answer, also when that is a refusal, and
	 * rejects when there is none. Under one `key` the daemon does a thing once.
	 */
	async call(rec, method, route, timeoutMs = 20000, body = undefined, key = undefined) {
		const response = await fetch(`http://127.0.0.1:${rec.port}${route}`, {
			method,
			headers: { Authorization: `Bearer ${this.manager.token(rec.id)}`, ...(body && { 'Content-Type': 'application/json' }),
				...(key && { 'X-Idempotency-Key': key }) },
			body: body && JSON.stringify(body),
			signal: AbortSignal.timeout(timeoutMs)
		});
		return { status: response.status, ...(await response.json()) };
	}

	/** Everything its daemon is told. Built from nothing, so that no setting of an ordinary wallet reaches it. */
	environment(rec, loader) {
		const p = assetPaths(this.manager, rec.id);
		return {
			PATH: process.env.PATH,
			HOME: p.engine,
			BEIGNET_DATA_DIR: p.data,
			BEIGNET_API_TOKEN: this.manager.token(rec.id),
			BEIGNET_NETWORK: rec.network,
			BEIGNET_ALIAS: rec.name,
			BEIGNET_DAEMON_HOST: '127.0.0.1',
			BEIGNET_DAEMON_PORT: String(rec.port),
			BEIGNET_ELECTRUM_HOST: rec.electrum.host,
			BEIGNET_ELECTRUM_PORT: String(rec.electrum.port),
			BEIGNET_ELECTRUM_TLS: String(!!rec.electrum.tls),
			...electrumTlsEnv(rec.electrum),
			BEIGNET_LOG_LEVEL: process.env.BEIGNET_LOG_LEVEL || 'info',
			...netmode.proxyEnv({ mode: netmode.DEFAULT_MODE, torProxy: config.torProxy, scopeSupported: this.manager.torProxyScopeAvailable() }),
			...(rec.primary && {
				...netmode.irohEnv({ network: rec.network, lfbw: { enabled: true, mode: 'external', primaryUri: rec.primary } },
					this.manager.irohAvailable()),
				CHICORY_ASSET_PRIMARY: parseNodeUri(rec.primary).pubkey
			}),
			...(loader && { BEIGNET_EXTENSIONS: loader })
		};
	}

	_record(id) {
		const rec = this.registry.asset(id);
		if (!rec) {
			this._refuseIfUnread();
			throw httpError(404, 'NOT_FOUND', 'Wallet not found');
		}
		return rec;
	}

	/** The manager's entry for this wallet, whose process and timers the end of the app stops, and what is known of it now. */
	_live(id) {
		const rt = this.manager.runtimeState(id);
		rt.asset ??= nothingKnown();
		return rt;
	}

	/** What did not reach the disk is not so. */
	_save(rec, change) {
		this.registry.upsertPersisted({ ...rec, ...change });
	}

	/** One change of a wallet at a time, each on what the one before left. */
	_turn(id, change, answer = () => this.state(id)) {
		const turn = (this.turns.get(id) ?? Promise.resolve()).catch(() => {}).then(async () => {
			await change(this._record(id), this._live(id));
			return answer();
		});
		this.turns.set(id, turn);
		return turn;
	}

	_name(name) {
		const plain = String(name).replace(/\p{Cc}+/gu, ' ').trim();
		if (!plain) throw httpError(400, 'BAD_NAME', 'Give this wallet a name.');
		return plain;
	}

	/** A server that answers and is on this chain. The engine binds the wallet to its network, so there is no "anyway". */
	async _electrum(input, network) {
		const { electrum, reachable, chainMatches } = await this.manager.testElectrum({ ...this.manager._resolveElectrum(input), network });
		const at = `The Electrum server at ${electrum.host}:${electrum.port}`;
		if (!reachable) throw httpError(409, 'ELECTRUM_UNREACHABLE', `${at} does not answer.`);
		if (chainMatches !== true) throw httpError(400, 'ELECTRUM_WRONG_CHAIN', `${at} does not say that it is on ${network}.`);
		return electrum;
	}

	_primary(uri) {
		if (uri === undefined || uri === null) return null;
		let node;
		try {
			node = parseNodeUri(uri);
		} catch (err) {
			throw httpError(400, 'BAD_PRIMARY', err.message);
		}
		if (node.transport?.type === 'iroh' && !this.manager.irohAvailable())
			throw httpError(400, 'IROH_UNSUPPORTED', 'This app cannot connect through Iroh here. Use another address of this node.');
		if (node.transport?.type === 'ws' && !this.manager.porchPrimaryAvailable())
			throw httpError(400, 'PORCH_UNSUPPORTED', PORCH_UNSUPPORTED);
		return node.uri;
	}

	async _refuseIfChannels(rec, rt, what, giveUp) {
		if (!rt.asset.ready)
			throw httpError(409, 'CHANNELS_UNKNOWN', `This wallet cannot be ${what}: its channels cannot be read while it is not running.`);
		return this.channel.refuseUnlessOver(rec, what, giveUp);
	}

	/** With `over` it does not matter that the module still waits for something of a channel. */
	async _refuseIfCoins(rec, over) {
		// Until its first sync a wallet says that it holds nothing. This one waits for a sync, or fails.
		const answers = [];
		for (const [method, route] of [['POST', '/wallet/refresh'], ['GET', '/balance'], ['GET', '/x/assets/state']]) {
			answers.push(await this.call(rec, method, route, 120000).catch(() => null));
		}
		const [, balance, state] = answers.map((answer) => answer?.result);
		const units = state?.onChain?.assets;
		if (!answers.every((answer) => answer?.ok) || !Number.isFinite(balance?.onchain) || !Array.isArray(units))
			throw httpError(409, 'COINS_UNKNOWN', 'This wallet cannot be removed: what it holds cannot be read. Try again when it is synced.');
		// Every figure of the balance but the sum of two of them, how many channels it does not know, and that of channels
		// with an asset that close: it stays after their end, and the state says which do.
		const { total, assetChannelClosingSats, unknownBalanceChannels, ...figures } = balance;
		const sats = Object.values(figures).filter(Number.isFinite).reduce((sum, figure) => sum + figure, 0);
		// `othersClosing` leaves out the channel that the state shows. Of several that closed in a switch it shows and counts none.
		const closing = state.channel !== null || state.othersClosing > 0 || state.send?.reason === 'SEVERAL_CHANNELS';
		if (units.some((row) => String(row.units) !== '0'))
			throw httpError(409, 'WALLET_HAS_ASSETS', 'This wallet cannot be removed while it holds an asset. This version cannot send it.');
		if (sats >= LEFTOVER_SATS || (closing && !over))
			throw httpError(409, 'WALLET_HAS_COINS', 'This wallet cannot be removed while it holds money. Move it out first.');
	}

	_say(rt, code, message = REASONS[code], retrying = false) {
		rt.asset.reason = { code, message, retrying };
	}

	/** Its daemon is gone, or is to be: what it said last counts no more. */
	_silence(rt) {
		clearTimeout(rt.chainWatch);
		clearTimeout(rt.electrumWait);
		Object.assign(rt.asset, { answers: false, ready: false, info: null });
		if (!rt.asset.reason) this._say(rt, 'STARTING', undefined, true);
	}

	async _halt(rt) {
		rt.stopping = true;
		this._silence(rt);
		await rt.starting;
		const { proc } = rt;
		if (proc) await this.manager._killProc(proc);
		if (rt.proc === proc) rt.proc = null;
	}

	/** A start that the owner asked for. What went wrong before does not count for it. */
	async _afresh(id, rt) {
		await this._halt(rt);
		rt.asset = nothingKnown();
		this._start(id);
	}

	_again(id, rt, ms) {
		clearTimeout(rt.electrumWait);
		rt.electrumWait = setTimeout(() => this._halt(rt).then(() => this._start(id)), ms);
	}

	_start(id) {
		const rec = this.registry.asset(id);
		if (!rec?.wanted || this.manager.shuttingDown) return;
		const rt = this._live(id);
		if (rt.proc || rt.starting) return;
		rt.stopping = false;
		rt.starting = this._spawn(rec, rt)
			.catch((err) => rt.stopping || this._failed(rec, rt, err.message))
			.finally(() => { rt.starting = null; });
	}

	async _spawn(rec, rt) {
		const { manager } = this;
		// What it is tried again for stays its reason until it is ready.
		if (!rt.asset.reason.retrying) this._say(rt, 'STARTING', undefined, true);
		const reached = await manager._probeElectrum(rec.electrum);
		if (rt.stopping) return;
		if (!reached) {
			this._say(rt, 'ELECTRUM_UNREACHABLE', undefined, true);
			this._again(rec.id, rt, ELECTRUM_WAIT_MS);
			return;
		}
		if (rt.asset.reason.code === 'ELECTRUM_UNREACHABLE') this._say(rt, 'STARTING', undefined, true);
		// Told to load a file that is gone, the engine refuses every wallet. Told
		// nothing, one that refuses by itself runs a wallet that holds no units.
		const loader = assetModule();
		Object.assign(rt.asset, { loader: !!loader, readyAt: null });
		if (!loader && !this.refusesAlone) return this._say(rt, 'UPDATE_NEEDED');
		const p = assetPaths(manager, rec.id);
		fs.rmSync(path.join(p.engine, '.beignet', 'daemon.pid'), { force: true });
		manager._clearStaleInstanceLock(rec, p);
		manager._log(rec.id, `starting on 127.0.0.1:${rec.port} (network ${rec.network}, electrum ${rec.electrum.host}:${rec.electrum.port})`);
		const proc = spawn(process.execPath, [process.env.BEIGNET_BIN, 'start'], { cwd: p.engine, env: this.environment(rec, loader) });
		rt.proc = proc;
		Object.assign(rt, { startedAt: Date.now(), lastStartError: null, chainStallPolls: 0 });
		for (const stream of [proc.stdout, proc.stderr]) {
			readline.createInterface({ input: stream }).on('line', (line) => {
				manager._log(rec.id, line.trim());
				manager._noteStartFailure(rt, line.trim());
			});
		}
		proc.on('error', (err) => this._ended(rec, rt, proc, err.message));
		proc.on('close', (code, signal) => this._ended(rec, rt, proc, `code=${code} signal=${signal}`));
		void this._ask(rec, rt, proc);
	}

	_ended(rec, rt, proc, how) {
		if (rt.proc !== proc) return;
		rt.proc = null;
		this._silence(rt);
		if (rt.stopping) return;
		this.manager._log(rec.id, `exited ${how}`);
		this._failed(rec, rt, rt.lastStartError?.message ?? `The engine ended (${how}).`);
	}

	/** Why it does not run, and when it is tried again. */
	_failed(rec, rt, said) {
		if (LATER_ENGINE.test(said)) return this._say(rt, 'UPDATE_NEEDED');
		if (OTHER_FILES.test(said)) return this._otherFiles(rec, rt, said);
		if (/extension/i.test(said)) return this._moduleFailed(rec, rt, said);
		this._retry(rec, rt, 'START_FAILED', said);
	}

	/** Tries again later. Resolves with how many failures of this kind there were in a row. */
	_retry(rec, rt, code, said) {
		const { failed } = rt.asset;
		const times = failed.code === code ? failed.times + 1 : 1;
		rt.asset.failed = { code, times };
		this._say(rt, code, said, true);
		this._again(rec.id, rt, Math.min(30000, 1000 * 2 ** Math.min(times, 5)));
		return times;
	}

	/**
	 * The engine says the same of a wallet whose files are copies and of one
	 * whose signer it could not read just now. The first is over for good.
	 */
	async _otherFiles(rec, rt, said) {
		const { asset } = rt;
		const p = assetPaths(this.manager, rec.id);
		const times = this._retry(rec, rt, 'START_FAILED', said);
		let same;
		try {
			same = filesDigest(p, rec.network) === rec.files;
		} catch (err) {
			same = err.code !== 'ENOENT';
		}
		if (same) {
			if (times < DEVICE_TRIES) return;
			// A full or broken disk is no reason to give a wallet up.
			const works = await checkDisk(path.join(p.data, '.disk-check')).then(() => true, () => false);
			if (!works || rt.asset !== asset || rt.starting || rt.proc || rt.stopping) return;
		}
		clearTimeout(rt.electrumWait);
		this._say(rt, 'CANNOT_START_HERE');
	}

	/** Starting again heals a passing fault of the module. For a lasting one the app needs an update, and says so. */
	_moduleFailed(rec, rt, said) {
		if (!rt.asset.loader) return this._say(rt, 'UPDATE_NEEDED', said);
		if (this._retry(rec, rt, 'MODULE_FAILED', said) < MODULE_TRIES) return;
		this._say(rt, 'UPDATE_NEEDED', said, true);
		this._again(rec.id, rt, UPDATE_WAIT_MS);
	}

	/** Only the module's last answer makes this wallet ready, and nothing else is asked of it before. */
	async _ask(rec, rt, proc) {
		const { asset } = rt;
		const said = await this.call(rec, 'GET', INFO, ANSWER_MS).catch(() => null);
		if (rt.proc !== proc || rt.stopping) return;
		asset.answers = !!said;
		asset.info = said?.ok ? said.result : null;
		asset.ready = asset.info?.ready === true && asset.info.role === 'wallet';
		// That is no fault of its primary, so it stops the clocks of the way out.
		if (!asset.ready) this.channel._stuck(rt, null);
		if (asset.ready) {
			clearTimeout(rt.electrumWait);
			asset.reason = null;
			asset.readyAt ??= Date.now();
			if (Date.now() - asset.readyAt > WELL_MS) asset.failed = { code: null, times: 0 };
			if (Date.now() - asset.keptAt >= KEEP_MS) {
				asset.keptAt = Date.now();
				this._keep(rec, rt, proc).catch(() => {});
			}
			asset.stepping ??= this.channel.step(rec.id).finally(() => { asset.stepping = null; });
		} else if (asset.info) {
			this._say(rt, asset.info.failing?.some(({ step }) => step === 'start') ? 'MODULE_FAILED' : 'STARTING', undefined, true);
		} else if (!said) {
			// The engine may refuse a start and not end (coreyphillips/beignet#2408).
			if (Date.now() - Date.parse(rt.lastStartError?.at) > REFUSED_EXIT_MS) proc.kill('SIGKILL');
			if (asset.readyAt || Date.now() - rt.startedAt > FIRST_ANSWER_MS) this._say(rt, 'NOT_ANSWERING', undefined, true);
		} else if (asset.without !== proc) {
			asset.without = proc;
			this.manager._log(rec.id, `its module does not run: ${said.error?.message}`);
			// An engine that does not refuse by itself runs on with channels that nobody serves.
			if (!this.refusesAlone) await this._halt(rt);
			if (!rec.wanted) return;
			this._moduleFailed(rec, rt, asset.loader ? said.error?.message : undefined);
		}
		if (rt.proc !== proc || rt.stopping) return;
		const known = asset.readyAt || asset.without === proc;
		rt.chainWatch = setTimeout(() => this._ask(rec, rt, proc), known ? WATCH_MS : ASK_MS);
	}

	/** What a wallet that is ready needs from outside: a network that has what it sent, its primary, and an Electrum server whose blocks arrive. */
	async _keep(rec, rt, proc) {
		const { manager } = this;
		const { asset } = rt;
		await this.coins.keep(rec, rt).catch(() => {});
		if (rec.primary && !asset.info.primary?.connected) {
			await manager._connectPrimary(rec, await manager._primaryEndpoint({ mode: 'external', primaryUri: rec.primary })).catch((err) => {
				if (asset.unreached !== err.message) manager._log(rec.id, `its primary cannot be reached: ${err.message}`);
				asset.unreached = err.message;
			});
		}
		const { result: health } = await this.call(rec, 'GET', '/health');
		// Connected and still at block 0, while its server is not: it lost the server's headers, and only a new start asks for them again.
		const stalled = health?.electrumConnected === true && health.blockHeight === 0 && (await manager._electrumTip(rec.electrum)) > 0;
		rt.chainStallPolls = stalled ? rt.chainStallPolls + 1 : 0;
		if (rt.chainStallPolls < 3 || rt.proc !== proc || rt.stopping) return;
		manager._log(rec.id, 'electrum connected but block height stuck at 0; starting again');
		rt.chainStallPolls = 0;
		await this._halt(rt);
		this._start(rec.id);
	}
}

function nothingKnown() {
	return {
		answers: false,
		info: null,
		ready: false,
		reason: { code: 'STOPPED', message: REASONS.STOPPED, retrying: false },
		readyAt: null,
		keptAt: 0,
		// Whether its daemon was told to load the module, and the daemon whose module does not run.
		loader: false,
		without: null,
		failed: { code: null, times: 0 },
		// Of its coins and its channel, what others said last, and what its daemon was told to do.
		fee: { at: -Infinity, rate: null },
		offers: { at: -Infinity, some: null, list: [] },
		ends: new Map(),
		closings: new Map(),
		called: null,
		closeBusy: null,
		seen: null,
		heldSince: null,
		freed: null,
		paid: {},
		did: {},
		stuck: {},
		noOffer: null
	};
}

module.exports = { AssetWallets, REASONS };
