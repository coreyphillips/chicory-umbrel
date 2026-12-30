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
	router.get('/:id/coins', answer((id) => assets.coins.read(id)));
	router.post('/:id/deposit-address', answer((id) => assets.coins.depositAddress(id)));
	router.post('/:id/sending', answer((id, body) => assets.coins.review(id, body.address)));
	router.post('/:id/sending/confirm', answer((id, body) => assets.coins.send(id, body.requestId)));
	router.post('/:id/sending/cancel', answer((id, body) => assets.coins.cancel(id, body.requestId)));
	router.post('/:id/channel', answer((id) => assets.channel.again(id)));
	router.post('/:id/switch', answer((id, body) => assets.switches.review(id, body.to)));
	router.post('/:id/switch/confirm', answer((id, body) => assets.switches.agree(id, body)));
	router.post('/:id/switch/cancel', answer((id, body) => assets.switches.forget(id, body)));
	router.post('/:id/leaving', answer((id, body) => assets.channel.review(id, body.address)));
	router.post('/:id/leaving/confirm', answer((id, body) => assets.channel.agree(id, body)));
	router.post('/:id/leaving/cancel', answer((id, body) => assets.channel.stay(id, body)));
	router.post('/:id/leaving/force', answer((id, body) => assets.channel.force(id, body)));
	api.use('/asset-wallets', ownerGuard, browserOrigin('x-chicory-asset-wallet', 'Open your asset wallet in Chicory.'), router);
}

module.exports = { mountAssetRoutes };
