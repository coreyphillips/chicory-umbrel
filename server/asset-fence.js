'use strict';

/**
 * The one way to an asset wallet's daemon. What stands in this table is let
 * through and everything else is refused, so a route that a later engine or a
 * later version of this app brings is shut until somebody opens it here.
 * asset-fence.test.js names every route of the engine with its side.
 */
const ALLOWED = new Set([
	'GET /health',
	'GET /info',
	'GET /balance',
	'GET /channels',
	'GET /x/assets/info',
	'GET /x/assets/state',
	'GET /x/assets/assets'
]);

function mountAssetFence(app, assets) {
	const refuse = (res, status, code, message, details) =>
		res.status(status).json({ ok: false, error: { code, message, ...(details && { details }) } });

	app.use('/wallets/:id/api', (req, res, next) => {
		const { id } = req.params;
		if (!assets.has(id)) return next();
		res.set('Cache-Control', 'no-store');
		// As it came: a path that only means the same after decoding is not in the table.
		const [path, ...query] = req.originalUrl.split('?');
		const base = `/wallets/${id}/api`;
		const route = path.startsWith(base) ? path.slice(base.length) : null;
		if (!ALLOWED.has(`${req.method} ${route}`))
			return refuse(res, 403, 'NOT_FOR_ASSET_WALLETS', 'An asset wallet does not offer this.');
		const { ready, reason } = assets.state(id);
		if (!ready) return refuse(res, 503, 'NOT_READY', reason.message, { reason });
		return assets.call(assets.registry.asset(id), req.method, [route, ...query].join('?')).then(
			({ status, ...answer }) => res.status(status).json(answer),
			() => refuse(res, 502, 'NO_ANSWER', 'This wallet did not answer.')
		).catch(next);
	});

	// Its own routes are /api/asset-wallets. Of an ordinary wallet's only the removal knows it.
	app.use('/api/wallets/:id', (req, res, next) => {
		if (!assets.has(req.params.id) || (req.method === 'DELETE' && req.path === '/')) return next();
		return refuse(res, 404, 'NOT_FOUND', 'Wallet not found');
	});
}

module.exports = { ALLOWED, mountAssetFence };
