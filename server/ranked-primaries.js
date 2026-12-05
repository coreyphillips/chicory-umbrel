'use strict';

const express = require('express');

function mountRankedPrimaries(app, manager) {
	app.post('/wallets/:id/api/primaries/:action(add|remove|reorder|threshold)', express.json({ limit: '64kb' }), async (req, res, next) => {
		try {
			const result = await manager.writePrimaries(req.params.id, req.params.action, req.body || {});
			res.json({ ok: true, result });
		} catch (error) {
			next(error);
		}
	});
}

module.exports = { mountRankedPrimaries };
