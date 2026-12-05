import type { ReactNode } from 'react';
import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { copyText } from './clipboard';
import { Glyph } from '../chicory/src/design/glyphs';
import { palette } from '../chicory/src/design/palette';

type Device = { deviceId: string; label: string; spend?: boolean };
type Claim = Device & { code: string; expires: number };
type Invite = { uri: string; image: string; expires: number };
type Phones = { pending: Claim[]; devices: Device[] };

async function admin<T>(walletId: string, path = '', method = 'GET', body: object = {}): Promise<T> {
  const response = await fetch('/api/wallets/' + encodeURIComponent(walletId) + '/phones' + path, {
    method, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    headers: { 'X-Chicory-Pairing': '1', ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
  });
  const packet = await response.json();
  if (!response.ok || !packet.ok) throw new Error(packet.error?.message || 'Could not reach the wallet.');
  return packet.result;
}

function PairingCode({ invite, onExpire }: { invite: Invite; onExpire: () => void }) {
  const [copied, setCopied] = useState<'ready' | 'copied' | 'manual'>('ready');
  async function copy(button: HTMLButtonElement) {
    if (Date.now() >= invite.expires) { onExpire(); return; }
    const container = button.closest('dialog');
    if (!container) return;
    const success = await copyText(invite.uri, container);
    setCopied(success ? 'copied' : 'manual');
  }
  return <section>
    <button type="button" className="paired-phone-qr" aria-label="Copy pairing code"
      onClick={event => void copy(event.currentTarget)}>
      <img width={250} height={250} src={invite.image} alt="" />
    </button>
    <p role="status">{copied === 'copied' ? 'Pairing code copied.' : copied === 'manual'
      ? 'Select and copy the pairing code below.' : 'Scan with Chicory on your phone, or tap the QR code to copy it.'}</p>
    {copied === 'manual' && <input className="pairing-code-text" aria-label="Pairing code" readOnly
      value={invite.uri} onFocus={event => event.currentTarget.select()} />}
    <p className="pairing-expiry">Expires at {new Date(invite.expires).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</p>
  </section>;
}

export function PairedPhones({ walletId, name, network, children }: {
  walletId: string; name: string; network: string;
  children: (open: () => void) => ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [phones, setPhones] = useState<Phones>({ pending: [], devices: [] });
  const [invite, setInvite] = useState<Invite | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [spend, setSpend] = useState('');
  const sequence = useRef(0);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; sequence.current++; }; }, []);
  useEffect(() => {
    if (!open) return;
    const modal = dialog.current;
    modal?.showModal();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const version = sequence.current;
      try {
        const result = await admin<Phones>(walletId);
        if (stopped || version !== sequence.current) return;
        setPhones(result);
        if (result.pending.length) setInvite(null);
      } catch { if (!stopped && version === sequence.current) setError('Could not refresh the list of paired phones.'); }
      finally {
        if (!stopped) {
          timer = setTimeout(refresh, 2000);
        }
      }
    }
    void refresh();
    return () => { stopped = true; clearTimeout(timer); modal?.close(); };
  }, [open, walletId]);

  useEffect(() => {
    if (!invite) return;
    const expiry = setTimeout(() => setInvite(null), Math.max(0, invite.expires - Date.now()));
    return () => clearTimeout(expiry);
  }, [invite]);

  async function change(fn: () => Promise<void>) {
    if (busy) return;
    const version = ++sequence.current;
    setBusy(true); setError('');
    try {
      await fn();
      const result = await admin<Phones>(walletId);
      if (mounted.current && sequence.current === version) {
        setPhones(result);
        if (result.pending.length) setInvite(null);
      }
    } catch (e) {
      if (mounted.current && sequence.current === version) setError(e instanceof Error ? e.message : 'Could not update phone pairing.');
    } finally {
      if (mounted.current && sequence.current === version) { sequence.current++; setBusy(false); }
    }
  }
  function close() {
    dialog.current?.close();
    sequence.current++;
    setBusy(false); setInvite(null); setSpend(''); setError(''); setOpen(false);
  }
  async function showCode() {
    const version = sequence.current;
    const { uri, expires } = await admin<{ uri: string; expires: number }>(walletId, '/invite', 'POST');
    const image = await QRCode.toDataURL(uri, {
      scale: 6, margin: 4, errorCorrectionLevel: 'M', color: { dark: palette.ink, light: palette.cream },
    });
    if (mounted.current && version === sequence.current) { setInvite({ uri, image, expires }); setSpend(''); }
  }
  return <>
    {children(() => setOpen(true))}
    {open && <dialog className="host-wallet-dialog" ref={dialog} onCancel={event => { event.preventDefault(); close(); }} aria-labelledby="paired-phones-title">
      <header><h2 id="paired-phones-title">Paired phones</h2>
        <button type="button" className="host-dialog-close" aria-label="Close" onClick={close}><Glyph name="close" size={20} /></button>
      </header>
      <p className="host-wallet-caption">{name} · {network}</p>
      {invite && <PairingCode invite={invite} onExpire={() => setInvite(null)} />}
      {phones.pending.map(phone => <section key={phone.deviceId}>
        <h3>{phone.label}</h3>
        <p>Compare this code with the one displayed on your phone.</p>
        <strong className="paired-phones-code">{phone.code}</strong>
        <label><input type="checkbox" checked={spend === phone.code} onChange={e => setSpend(e.target.checked ? phone.code : '')} /> Allow this phone to send payments</label>
        <button type="button" className="host-dialog-primary" disabled={busy} onClick={() => void change(async () => {
          await admin(walletId, '/approve', 'POST', { deviceId: phone.deviceId, code: phone.code, spend: spend === phone.code });
          setInvite(null); setSpend('');
        })}>Codes match, approve phone</button>
        <button type="button" className="host-dialog-link" disabled={busy} onClick={() => void change(async () => { await admin(walletId, '/' + phone.deviceId, 'DELETE'); })}>Decline</button>
      </section>)}
      {!invite && !phones.pending.length && <button type="button" className="host-dialog-primary" disabled={busy} onClick={() => void change(showCode)}>
        {busy ? 'Please wait…' : 'Pair a phone'}
      </button>}
      {phones.devices.map(phone => <section key={phone.deviceId}>
        <h3>{phone.label}</h3>
        <p>{phone.spend ? 'Can view, receive and send payments' : 'Can view and receive payments'}</p>
        <button type="button" className="host-dialog-danger" disabled={busy} onClick={() => void change(async () => { await admin(walletId, '/' + phone.deviceId, 'DELETE'); })}>Revoke access</button>
      </section>)}
      {error && <p role="alert">{error}</p>}
    </dialog>}
  </>;
}
