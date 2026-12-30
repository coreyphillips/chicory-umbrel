'use strict';

/*
 * The primary of the asset wallet's check: the module's own role for a node that others switch with, at a fixed
 * price, and two routes of the check's own that issue the asset it offers.
 */
const path = require('node:path');
const { createAssetExtension } = require('@ts-tap/beignet/extension');
const { createBeignetAdapter } = require('@ts-tap/beignet');
const { asset, store } = require('ts-tap');
const { assetBackend } = require(path.join(path.dirname(require.resolve('@ts-tap/beignet')), 'extension-rows.js'));

const extension = createAssetExtension({ role: 'primary', price: () => ({ rate: 10000000, time: Date.now() }) });
const route = (name) => ({ method: 'POST', path: '/' + name, summary: 'Issues an asset for a check' });

exports.beignetExtension = {
	...extension,
	routes: [...extension.routes, route('issue'), route('issued')],
	attach(context) {
		const made = extension.attach(context);
		const { minter } = createBeignetAdapter(context.wallet, {
			...store.keyValueStores(assetBackend(context.storage)), tapNetwork: 'regtest', activationHeight: 1, pollIntervalMs: 200, timeoutMs: 20000
		});
		let batch;
		Object.assign(made.handlers, {
			async 'POST /issue'({ body: { name, units, decimals } }) {
				const meta = { type: 1, data: Buffer.from('{}'), decimalDisplay: decimals, universeCommitments: false, unknownOddTypes: [] };
				await minter.queue({ name, type: asset.AssetType.Normal, amount: BigInt(units), meta });
				batch = await minter.finalize({ feeRate: 2 });
				return { issued: true };
			},
			async 'POST /issued'() {
				await minter.waitForConfirmation(batch.batchId);
				return (await minter.listAssets()).map(({ assetId }) => Buffer.from(assetId).toString('hex'));
			}
		});
		return made;
	}
};
