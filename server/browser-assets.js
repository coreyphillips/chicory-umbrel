'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Only versioned build files can use an immutable cache. HTML must revalidate
// on every launch so an Umbrel update picks up the new bundle.
function mountBrowserAssets(app, publicDir) {
	const root = path.resolve(publicDir, 'assets');
	let files;
	try {
		files = new Set(fs.readdirSync(root));
	} catch (error) {
		if (error.code === 'ENOENT') return;
		throw error;
	}
	app.get('/assets/:name', (req, res, next) => {
		const { name } = req.params;
		if (!/^[\w.-]+-[\w-]{8,}\.(js|css)$/.test(name) || !files.has(name)) return next();
		const variants = {};
		if (files.has(name + '.br')) variants.br = name + '.br';
		if (files.has(name + '.gz')) variants.gzip = name + '.gz';
		variants.identity = name;
		res.vary('Accept-Encoding');
		const encoding = req.acceptsEncodings(Object.keys(variants));
		if (!encoding) return res.sendStatus(406);
		if (encoding !== 'identity') res.set('Content-Encoding', encoding);
		res.type(path.extname(name));
		res.sendFile(variants[encoding], { root, immutable: true, maxAge: '1y' });
	});
}

module.exports = { mountBrowserAssets };
