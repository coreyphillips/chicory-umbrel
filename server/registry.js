'use strict';

const fs = require('fs');
const path = require('path');
const { parseElectrumAddress } = require('./electrum-address.ts');

/**
 * Persists wallet metadata (not secrets) to a JSON file on the data volume.
 * Secrets (mnemonic, api token) live per-wallet under wallets/<id>/secrets.
 */
class Registry {
	constructor(file) {
		this.file = file;
		this.records = new Map();
		// A file that exists but could not be read: { message, backup, at }.
		// While it is set, save() refuses, because the only copy of every
		// other wallet's record is in that file and a save would replace it
		// with whatever few records were added since. Missing is not an
		// error: a fresh data dir has no registry yet.
		this.loadError = null;
	}

	load() {
		try {
			const raw = fs.readFileSync(this.file, 'utf8');
			const arr = JSON.parse(raw);
			for (const rec of arr) {
				// Older forms stored a pasted endpoint verbatim as the DNS name.
				if (typeof rec.electrum?.host === 'string') {
					const endpoint = parseElectrumAddress(rec.electrum);
					if (endpoint.tls || !(rec.electrum.tlsVerify || rec.electrum.tlsFingerprints?.length)) rec.electrum = endpoint;
				}
				this.records.set(rec.id, rec);
			}
		} catch (err) {
			if (err.code === 'ENOENT') return;
			if (this.loadError) return;
			const backup = this._keepUnreadable();
			this.loadError = { message: err.message, backup, at: Date.now() };
			console.error(`registry: failed to read ${this.file}: ${err.message}`);
			console.error(
				`registry: refusing to write ${this.file} until it is repaired or removed` +
					(backup ? `; a copy was kept at ${backup}` : '')
			);
		}
	}

	/** Copy the unreadable file aside so nothing is lost while it is looked at. */
	_keepUnreadable() {
		const backup = `${this.file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
		try {
			fs.copyFileSync(this.file, backup);
			return backup;
		} catch (err) {
			console.error(`registry: could not copy ${this.file} to ${backup}: ${err.message}`);
			return null;
		}
	}

	save(records = this.records.values()) {
		if (this.loadError) {
			throw new Error(
				`registry file could not be parsed; refusing to overwrite it (${this.loadError.message})` +
					(this.loadError.backup ? `; a copy was kept at ${this.loadError.backup}` : '')
			);
		}
		fs.mkdirSync(path.dirname(this.file), { recursive: true });
		const tmp = `${this.file}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify([...records], null, 2));
		fs.renameSync(tmp, this.file);
	}

	/**
	 * The ordinary wallets. An asset wallet (asset-wallets.js) is in the same
	 * file and never among them: whatever asks here for a wallet to run, move,
	 * pair or show would treat it as a bitcoin wallet.
	 */
	list() {
		return this.all().filter((rec) => rec.assets !== true);
	}

	get(id) {
		const rec = this.records.get(id);
		return rec?.assets === true ? undefined : rec;
	}

	assetList() {
		return this.all().filter((rec) => rec.assets === true);
	}

	asset(id) {
		const rec = this.records.get(id);
		return rec?.assets === true ? rec : undefined;
	}

	/** Both kinds: what no two wallets here may share is looked for among all of them. */
	all() {
		return [...this.records.values()];
	}

	upsert(rec) {
		this.records.set(rec.id, rec);
		this.save();
	}

	// First-open retries must see only identities and acknowledgements that
	// reached disk. Leave the current record untouched when persistence fails.
	upsertPersisted(rec) {
		const records = new Map(this.records).set(rec.id, rec);
		this.save(records.values());
		// Daemon callbacks may hold the live record while an owner confirms
		// backup. Their next save must retain that acknowledgement.
		const current = this.records.get(rec.id);
		if (current) Object.assign(current, rec);
		else this.records.set(rec.id, rec);
	}

	remove(id) {
		this.records.delete(id);
		this.save();
	}

	/** remove() for a wallet that runs on when the file could not be written. */
	removePersisted(id) {
		const records = new Map(this.records);
		records.delete(id);
		this.save(records.values());
		this.records.delete(id);
	}
}

module.exports = { Registry };
