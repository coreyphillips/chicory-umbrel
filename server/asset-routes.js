'use strict';

const express = require('express');
const { browserOrigin } = require('./browser-origin');

/** What the owner's page does with asset wallets. The words are answered to one request only, which asks for nothing else. */
function mountAssetRoutes(api, assets, ownerGuard) {
	const router = express.Router();
	const answer = (ask) => (req, res, next) => Promise.resolve()
		.then(() => ask(req.params.id, req.body ?? {}))
		.then((result) => res.json({ ok: true, result }))
		.catch(next);
	router.get('/', answer(() => assets.overview()));
	router.post('/', answer((_, body) => assets.make(body)));
	router.get('/:id', answer((id) => assets.state(id)));
	router.patch('/:id', answer((id, body) => assets.edit(id, body)));
	router.post('/:id/recovery-phrase', answer((id) => assets.recoveryPhrase(id)));
	router.post('/:id/phrase-saved', answer((id) => assets.phraseSaved(id)));
	router.post('/:id/start', answer((id) => assets.start(id)));
	router.post('/:id/stop', answer((id) => assets.stop(id)));
	api.use('/asset-wallets', ownerGuard, browserOrigin('x-chicory-asset-wallet', 'Open your asset wallet in Chicory.'), router);
}

module.exports = { mountAssetRoutes };
