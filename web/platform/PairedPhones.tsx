import type { ReactNode } from 'react';
import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { copyText } from './clipboard';
import { AndroidReceiptSettings } from './AndroidReceiptSettings';
import { phoneAdmin, phonesPath, phoneWords } from './phoneAdmin';
import { Glyph } from '../chicory/src/design/glyphs';
import { palette } from '../chicory/src/design/palette';

type Device = { deviceId: string; label: string; spend?: boolean };
type Claim = Device & { code: string; expires: number };
type Invite = { uri: string; image: string; expires: number };
type Phones = { pending: Claim[]; devices: Device[] };

function PairingCode({ invite, onExpire }: { invite: Invite; onExpire: () => void }) {
  const [copied, setCopied] = useState<'ready' | 'copied' | 'manual'>('ready');
  const manual = useRef<HTMLInputElement>(null);
  const qr = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) qr.current?.focus();
  }, []);
  useEffect(() => { if (copied === 'manual') manual.current?.focus(); }, [copied]);
  async function copy(button: HTMLButtonElement) {
    if (Date.now() >= invite.expires) { onExpire(); return; }
    const container = button.closest('dialog');
    if (!container) return;
    const success = await copyText(invite.uri, container);
    setCopied(success ? 'copied' : 'manual');
  }
  return <section className="pairing-invitation">
    <button type="button" ref={qr} className="paired-phone-qr" aria-label="Copy pairing code"
      onClick={event => void copy(event.currentTarget)}>
      <img width={250} height={250} src={invite.image} alt="" />
    </button>
    <p role="status">{copied === 'copied' ? 'Pairing code copied.' : copied === 'manual'
      ? 'Select and copy the pairing code below.' : 'In Chicory on your phone, open Settings and scan this code. Tap the code to copy it.'}</p>
    {copied === 'manual' && <input ref={manual} className="pairing-code-text" aria-label="Pairing code" readOnly
      value={invite.uri} onFocus={event => event.currentTarget.select()} />}
    <p className="pairing-expiry">Expires at {new Date(invite.expires).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.</p>
  </section>;
}

export function PairedPhones({ walletId, name, network, asset = false, children }: {
  walletId: string; name: string; network: string; asset?: boolean;
  children: (open: () => void) => ReactNode;
}) {
  const path = phonesPath(walletId, asset);
  const text = phoneWords[asset ? 'asset' : 'bitcoin'];
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [phones, setPhones] = useState<Phones>({ pending: [], devices: [] });
  const [invite, setInvite] = useState<Invite | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const changing = useRef(false);
  const [actionError, setActionError] = useState<{ action: string; message: string } | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [expired, setExpired] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const revokeButton = useRef<HTMLButtonElement | null>(null);
  const pairButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const focusAfterConfirmation = useRef<'trigger' | 'pair' | null>(null);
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
        if (changing.current) return;
        const result = await phoneAdmin<Phones>(path);
        if (stopped || version !== sequence.current) return;
        applyList(result);
      } catch { if (!stopped && version === sequence.current) setRefreshFailed(true); }
      finally {
        if (!stopped) {
          timer = setTimeout(refresh, 2000);
        }
      }
    }
    void refresh();
    return () => { stopped = true; clearTimeout(timer); modal?.close(); };
  }, [open, path]);

  const expires = invite?.expires ?? phones.pending[0]?.expires;
  function expire() {
    if (document.activeElement?.closest('.pairing-invitation, .pairing-claim'))
      focusAfterConfirmation.current = 'pair';
    setExpired(true); setInvite(null); setSpend('');
    setPhones(current => ({ ...current, pending: current.pending.filter(phone => phone.expires > Date.now()) }));
  }
  useEffect(() => {
    if (!expires) return;
    const timer = setTimeout(expire, Math.max(0, expires - Date.now()));
    return () => clearTimeout(timer);
  }, [expires]);

  useEffect(() => {
    if (!open || busy) return;
    if (confirming) { keepButton.current?.focus(); return; }
    const dest = focusAfterConfirmation.current;
    if (dest) {
      const trigger = revokeButton.current;
      const button = dest === 'trigger' && trigger?.isConnected ? trigger : pairButton.current ?? closeButton.current;
      button?.focus();
      focusAfterConfirmation.current = null;
    }
  }, [open, busy, confirming, expired]);

  function applyList(result: Phones) {
    setPhones(result);
    setRefreshFailed(false);
    if (result.pending.length) { setInvite(null); setExpired(false); }
    setConfirming(current => current && result.devices.some(phone => phone.deviceId === current) ? current : null);
  }

  async function change(action: string, fn: () => Promise<unknown>, succeeded?: () => void) {
    if (changing.current) return;
    const version = ++sequence.current;
    const current = () => mounted.current && sequence.current === version;
    changing.current = true;
    setBusy(action); setActionError(null);
    try {
      await fn();
      if (!current()) return;
      succeeded?.();
      try {
        const result = await phoneAdmin<Phones>(path);
        if (current()) applyList(result);
      } catch { if (current()) setRefreshFailed(true); }
    } catch (e) {
      if (current()) setActionError({ action, message: e instanceof Error ? e.message : 'Could not update phone pairing.' });
    } finally {
      if (current()) { sequence.current++; changing.current = false; setBusy(null); }
    }
  }
  function errorFor(action: string) {
    return actionError?.action === action ? <p role="alert">{actionError.message}</p> : null;
  }
  function cancelRevoke() {
    if (changing.current) return;
    setActionError(null); focusAfterConfirmation.current = 'trigger'; setConfirming(null);
  }
  function close() {
    dialog.current?.close();
    sequence.current++;
    changing.current = false;
    focusAfterConfirmation.current = null;
    setBusy(null); setConfirming(null); setExpired(false); setInvite(null); setSpend('');
    setActionError(null); setRefreshFailed(false); setPhones({ pending: [], devices: [] }); setOpen(false);
  }
  async function showCode() {
    const version = sequence.current;
    const { uri, expires } = await phoneAdmin<{ uri: string; expires: number }>(path + '/invite', 'POST');
    const image = await QRCode.toDataURL(uri, {
      scale: 6, margin: 4, errorCorrectionLevel: 'M', color: { dark: palette.ink, light: palette.cream },
    });
    if (mounted.current && version === sequence.current) { setInvite({ uri, image, expires }); setExpired(false); setSpend(''); }
  }
  return <>
    {children(() => setOpen(true))}
    {open && <dialog className="host-wallet-dialog paired-phones-dialog" ref={dialog} onCancel={event => { event.preventDefault(); if (confirming) cancelRevoke(); else close(); }} aria-labelledby="paired-phones-title">
      <header><h2 id="paired-phones-title">Paired phones</h2>
        <button type="button" ref={closeButton} className="host-dialog-close" aria-label="Close" onClick={close}><Glyph name="close" size={20} /></button>
      </header>
      <p className="host-wallet-caption">{name} · {network}</p>
      {invite && <PairingCode invite={invite} onExpire={expire} />}
      {invite && text.scan && <p>{text.scan}</p>}
      {phones.pending.map(phone => <section key={phone.deviceId} className="pairing-claim">
        <h3>{phone.label}</h3>
        <p>Compare this code with the one displayed on your phone.</p>
        <strong className="paired-phones-code">{phone.code}</strong>
        <label><input type="checkbox" checked={spend === phone.code} onChange={e => setSpend(e.target.checked ? phone.code : '')} /> {text.spend}</label>
        {text.gives && <p>{text.gives}</p>}
        <button type="button" className="host-dialog-primary" disabled={!!busy}
          onClick={() => void change(phone.code, () => phoneAdmin(path + '/approve', 'POST',
            { deviceId: phone.deviceId, code: phone.code, spend: spend === phone.code }), () => setSpend(''))}>Codes match, approve phone</button>
        <button type="button" className="host-dialog-link" disabled={!!busy}
          onClick={() => void change(phone.code, () => phoneAdmin(path + '/' + phone.deviceId, 'DELETE'))}>Decline</button>
        {errorFor(phone.code)}
      </section>)}
      {expired && <p role="status">Pairing code expired.</p>}
      {!invite && !phones.pending.length && <button type="button" ref={pairButton} className="host-dialog-primary" disabled={!!busy}
        onClick={() => void change('invite', showCode)}>
        {busy === 'invite' ? 'Creating pairing code…' : expired ? 'Create a new code' : 'Pair a phone'}
      </button>}
      {errorFor('invite')}
      {phones.devices.map(phone => <section key={phone.deviceId} className="paired-device">
        <div className="paired-device-row">
          <div><h3>{phone.label}</h3><p>{phone.spend ? text.can : 'Can view and receive payments'}</p></div>
          <button type="button" className="paired-device-action" hidden={confirming === phone.deviceId} disabled={!!busy}
            onClick={event => {
              revokeButton.current = event.currentTarget; setActionError(null);
              focusAfterConfirmation.current = 'pair'; setConfirming(phone.deviceId);
            }}>Revoke access</button>
        </div>
        {confirming === phone.deviceId && <div className="paired-revoke" role="group" aria-label={'Revoke access for ' + phone.label}>
          <p><strong>Revoke access for {phone.label}?</strong><br />This phone will need to pair again.</p>
          <div className="paired-revoke-actions">
            <button type="button" ref={keepButton} disabled={!!busy} onClick={cancelRevoke}>Keep paired</button>
            <button type="button" className="paired-confirm-revoke" disabled={!!busy}
              onClick={() => void change(phone.deviceId, () => phoneAdmin(path + '/' + phone.deviceId, 'DELETE'), () => {
                setPhones(list => ({ ...list, devices: list.devices.filter(device => device.deviceId !== phone.deviceId) }));
                setConfirming(null);
              })}>{busy === phone.deviceId ? 'Revoking…' : 'Revoke phone'}</button>
          </div>
          {errorFor(phone.deviceId)}
        </div>}
      </section>)}
      {refreshFailed && <p role="alert">Could not refresh the list of paired phones. Retrying…</p>}
      <AndroidReceiptSettings />
    </dialog>}
  </>;
}
