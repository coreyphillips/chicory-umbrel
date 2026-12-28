'use strict';

const { createAssetExtension } = require('@ts-tap/beignet/extension');

exports.beignetExtension = ({ env }) => createAssetExtension({
	role: 'wallet',
	primaryPeer: () => env.CHICORY_ASSET_PRIMARY || undefined,
	backup: 'app'
});
