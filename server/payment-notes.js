'use strict';

const path = require('node:path');
const { SUPPORTED_NETWORKS } = require('./config');
const fs = require('node:fs');
const { browserOrigin } = require('./browser-origin');
const crypto = require('node:crypto');
const { atomicSave } = require('./browser-wallet');

// This directory belongs to the wallet, outside the daemon and both backup formats.
const DIRECTORY = 'payment-notes';
const MAX_BYTES = 8 * 1024 * 1024;

function fail(statusCode, message) {
  throw Object.assign(new Error(message), { statusCode, code: 'PAYMENT_NOTES_UNAVAILABLE' });
}

const validKey = key => typeof key === 'string' && key.length > 0;
const validNote = note => note && typeof note.text === 'string' &&
  (note.address === undefined || typeof note.address === 'string');

/** Read, edit and atomically replace the encrypted file in a single manager turn. */
function openPaymentNotes(manager, id, network) {
  const record = manager.registry.get(id);
  if (!record || !/^[a-zA-Z0-9_-]+$/.test(id) || !SUPPORTED_NETWORKS.includes(network) || record.network !== network)
    fail(404, 'This wallet is unavailable on the selected network.');
  const directory = path.join(manager.paths(id).base, DIRECTORY);
  const file = path.join(directory, network + '.json');
  const keyFile = path.join(directory, 'key');
  const aad = Buffer.from(JSON.stringify(['chicory-notes-v1', id, network]));
  let entries = new Map();
  function loadKey(create) {
    try { return fs.readFileSync(keyFile); }
    catch (error) {
      if (!create || error.code !== 'ENOENT') throw error;
    }
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const key = crypto.randomBytes(32);
    const temporary = path.join(directory, '.key-' + crypto.randomUUID());
    const fd = fs.openSync(temporary, 'wx', 0o600);
    try {
      try { fs.writeFileSync(fd, key); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      // Link a complete key into place without replacing an existing key.
      // A failed first write can then be retried without losing any notes.
      try { fs.linkSync(temporary, keyFile); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        return fs.readFileSync(keyFile);
      }
      return key;
    } finally { fs.rmSync(temporary, { force: true }); }
  }
  let packet;
  try { packet = fs.readFileSync(file, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') fail(503, 'The saved private notes could not be read.'); }
  if (packet !== undefined) try {
    const { iv, tag, data } = JSON.parse(packet);
    const decipher = crypto.createDecipheriv('aes-256-gcm', loadKey(false), Buffer.from(iv, 'base64'), { authTagLength: 16 });
    decipher.setAAD(aad);
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    const saved = JSON.parse(Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8'));
    if (!Array.isArray(saved) || !saved.every(pair => Array.isArray(pair) && pair.length === 2 &&
      validKey(pair[0]) && validNote(pair[1]))) throw new Error();
    entries = new Map(saved);
  } catch {
    fail(503, 'The saved private notes could not be read.');
  }
  function commit() {
    const bytes = JSON.stringify([...entries]);
    if (Buffer.byteLength(bytes) > MAX_BYTES) fail(413, 'There is too much private note text to save.');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', loadKey(true), iv);
    cipher.setAAD(aad);
    const data = Buffer.concat([cipher.update(bytes, 'utf8'), cipher.final()]);
    atomicSave(file, { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') });
  }
  return {
    read: () => [...entries],
    save({ key, note } = {}) {
      if (!validKey(key) || !validNote(note)) fail(400, 'Choose a payment and enter its private note.');
      const text = note.text.trim();
      const address = note.address ?? entries.get(key)?.address;
      if (text) entries.set(key, { text, ...(address !== undefined ? { address } : {}) });
      else entries.delete(key);
      commit();
      return [...entries];
    },
    move({ moves } = {}) {
      if (!Array.isArray(moves) || !moves.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(validKey)))
        fail(400, 'The private notes could not be matched to their payments.');
      let changed = false;
      for (const [from, to] of moves) {
        if (!entries.has(from) || entries.has(to)) continue;
        entries.set(to, entries.get(from));
        entries.delete(from);
        changed = true;
      }
      if (changed) commit();
      return [...entries];
    },
  };
}

/** Removing a wallet also forgets its notes when the daemon data is retained. */
function removePaymentNotes(base) {
  const directory = path.join(base, DIRECTORY);
  fs.rmSync(directory, { recursive: true, force: true });
}

function mountPaymentNotes(api, manager, strictGuard) {
  const notes = req => openPaymentNotes(manager, req.params.id, req.params.network);
  api.route('/wallets/:id/payment-notes/:network')
    .all(strictGuard, browserOrigin('x-chicory-notes', 'Open payment details in Chicory.'))
    .get((req, res) => res.json({ ok: true, result: notes(req).read() }))
    .put((req, res) => res.json({ ok: true, result: notes(req).save(req.body) }))
    .post((req, res) => res.json({ ok: true, result: notes(req).move(req.body) }));
}

module.exports = { openPaymentNotes, removePaymentNotes, mountPaymentNotes };
