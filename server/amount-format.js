'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { atomicSave } = require('./atomic-save');
const { browserOrigin } = require('./browser-origin');

const formats = new Set(['symbol', 'sats', 'btc']);

// The manager is the single writer for this host preference. Its synchronous
// check and atomic save keep a late browser migration from replacing a choice.
function mountAmountFormat(app, dataDir, strictGuard) {
  const route = '/api/amount-format';
  const file = path.join(dataDir, 'amount-format.json');
  function getFormat() {
    let data;
    try { data = fs.readFileSync(file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const { format } = JSON.parse(data);
    if (!formats.has(format)) throw new Error('Invalid saved amount format.');
    return format;
  }
  function handle(req, res) {
    try {
      if (req.method === 'PUT') {
        const { format, onlyIfUnset } = req.body ?? {};
        if (!formats.has(format) || (onlyIfUnset !== undefined && typeof onlyIfUnset !== 'boolean'))
          return res.status(400).json({ ok: false, error: { code: 'INVALID_AMOUNT_FORMAT', message: 'Choose a valid Bitcoin amount format.' } });
        if (!onlyIfUnset || getFormat() === null) atomicSave(file, { format });
      }
      return res.json({ ok: true, result: { format: getFormat() } });
    } catch {
      return res.status(503).json({ ok: false, error: { code: 'AMOUNT_FORMAT_UNAVAILABLE', message: 'Could not access the amount format on this Umbrel.' } });
    }
  }
  app.use(route, strictGuard, browserOrigin('x-chicory-pairing', 'Open amount settings in Chicory.'));
  app.get(route, handle);
  app.put(route, handle);
  return getFormat;
}

module.exports = { mountAmountFormat };
