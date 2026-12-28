'use strict';

/* The primary of the asset wallet's check: the module's own role for a node that others switch with, at a fixed price. */
const { createAssetExtension } = require('@ts-tap/beignet/extension');

exports.beignetExtension = createAssetExtension({ role: 'primary', price: () => ({ rate: 100000000, time: Date.now() }) });
