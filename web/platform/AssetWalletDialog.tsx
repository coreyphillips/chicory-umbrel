import type { FormEvent, ReactNode } from 'react';
import React, { useEffect, useId, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { problemText, words } from './assetWallet';
import type { ActName, WalletFace } from './assetWallet';
import { focusBrowserNode } from './browserFocus';
import { copyText } from './clipboard';
import { useAssetWallet } from './useAssetWallet';
import { RecoveryPhraseBody } from '../chicory/src/components/RecoveryPhrase';
import type { PhraseLanding } from '../chicory/src/components/RecoveryPhrase';
import { copy } from '../chicory/src/design/copy';
import { Glyph } from '../chicory/src/design/glyphs';
import { palette } from '../chicory/src/design/palette';
import { nodeAddressText } from '../chicory/src/scenes/settings/ui';

type Page = ReturnType<typeof useAssetWallet>;

/** A button of this page. While something is under way it keeps the focus and does nothing. */
function Press({ page, act, value, ready = true, look = 'primary', type = 'button', children }: {
  page: Page; act: ActName; value?: string; ready?: boolean;
  look?: 'primary' | 'danger' | 'link'; type?: 'button' | 'submit'; children: ReactNode;
}) {
  const { pending, online } = page;
  const usable = ready && online && !pending;
  return <button type={type} className={`host-dialog-${look}`} aria-disabled={!usable}
    onClick={event => {
      if (!usable) event.preventDefault();
      else if (type === 'button') void page.run(act, value);
    }}>
    {pending?.name === act && !pending.lost ? words.busy[act] : children}
  </button>;
}

/** What became of the last of these presses. */
function Outcome({ page: { pending, problem }, network, acts }: { page: Page; network: string; acts: ActName[] }) {
  if (pending?.lost && acts.includes(pending.name)) return <p role="alert">{words.unknown(pending.name)}</p>;
  if (problem && acts.includes(problem.act)) return <p role="alert">{problemText(problem.act, problem.code, network)}</p>;
  return null;
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return <section aria-labelledby={id}><h3 id={id} tabIndex={-1}>{title}</h3>{children}</section>;
}

function Phrase({ page, face: { wallet, phrase } }: { page: Page; face: WalletFace }) {
  const [landing, setLanding] = useState<PhraseLanding>(null);
  const part = useRef<HTMLDivElement>(null);
  const first = phrase === 'first';
  useEffect(() => {
    if (landing === 'heading') focusBrowserNode(part.current?.querySelector('h3'));
  }, [landing]);
  /** The button cannot have the focus while it waits. It has it again when there are no words to go to. */
  async function load() {
    setLanding(null);
    try {
      return await page.phrase(wallet.id);
    } catch (error) {
      setLanding('reveal');
      throw error;
    }
  }
  return <div ref={part}>
    <Part title={first ? copy.settings.recovery.pending : copy.settings.recovery.heading}>
      <div className="asset-wallet-phrase">
        <RecoveryPhraseBody loadPhrase={load} limits={words.phrase.only}
          onSaved={first ? () => void page.run('saved', wallet.id) : undefined}
          landing={landing} onLanding={setLanding} />
      </div>
      <Outcome page={page} network={wallet.network} acts={['saved']} />
    </Part>
  </div>;
}

function PrimaryForm({ page, suggested, onDone, children }: {
  page: Page; suggested: string; onDone: () => void; children?: ReactNode;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const address = draft ?? suggested;
  const text = words.primary;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (await page.run('primary', address)) onDone();
  }
  return <form onSubmit={event => void submit(event)}>
    <label>{text.label}
      <textarea rows={4} autoCapitalize="none" autoCorrect="off" spellCheck={false} value={address}
        onChange={event => setDraft(event.target.value.replace(/\s+/g, ''))} />
    </label>
    {!!suggested && address === suggested && <p>{text.suggested}</p>}
    <Press page={page} act="primary" type="submit" ready={!!address}>{text.use}</Press>
    {children}
  </form>;
}

function Primary({ page, network, primary, editing, onEdit }: {
  page: Page; network: string; primary: NonNullable<WalletFace['primary']>;
  editing: boolean; onEdit: (editing: boolean) => void;
}) {
  const { offers, uri } = primary;
  const text = words.primary;
  return <Part title={text.title}>
    <p role="status" data-wrong={primary.wrong}>{primary.says}</p>
    {uri && <p>{text.label}<br /><code>{nodeAddressText(uri)}</code></p>}
    {primary.converts && <>
      {offers?.length ? <>
        <p>{text.offers}</p>
        <ul>{offers.map(({ assetId, shortId, name, ticker }) => <li key={assetId}>
          {(name ?? ticker) && <><bdi>{name ?? ticker}</bdi>{' '}</>}<code>{shortId}</code>
        </li>)}</ul>
        <p>{text.proof}</p>
      </> : <p>{offers ? text.nothing : text.unknown}</p>}
      <p>{words.bitcoinOnly}</p>
    </>}
    {uri && !editing
      ? <button type="button" className="host-dialog-link" onClick={() => onEdit(true)}>{text.change}</button>
      : <PrimaryForm page={page} suggested={uri ? '' : page.other?.primary ?? ''} onDone={() => onEdit(false)}>
        {uri && <button type="button" className="host-dialog-link" onClick={() => onEdit(false)}>{text.keep}</button>}
      </PrimaryForm>}
    <Outcome page={page} network={network} acts={['primary']} />
  </Part>;
}

function Address({ address }: { address: string }) {
  const [code, setCode] = useState<{ address: string; image: string } | null>(null);
  const [copied, setCopied] = useState('');
  useEffect(() => {
    let stale = false;
    setCopied('');
    void QRCode.toDataURL('bitcoin:' + address, {
      scale: 6, margin: 4, errorCorrectionLevel: 'M', color: { dark: palette.ink, light: palette.cream },
    }).then(image => { if (!stale) setCode({ address, image }); });
    return () => { stale = true; };
  }, [address]);
  async function onCopy(button: HTMLButtonElement) {
    const container = button.closest('dialog');
    if (container) setCopied(await copyText(address, container) ? words.deposit.copied : words.deposit.manual);
  }
  return <>
    {code?.address === address && <div className="paired-phone-qr"><img width={250} height={250} src={code.image} alt={words.deposit.code} /></div>}
    <p className="asset-wallet-address"><code>{address}</code></p>
    <button type="button" className="host-dialog-link" onClick={event => void onCopy(event.currentTarget)}>{words.deposit.copy}</button>
    <p role="status">{copied}</p>
  </>;
}

function Deposit({ deposit }: { deposit: NonNullable<WalletFace['deposit']> }) {
  const text = words.deposit;
  return <Part title={text.title}>
    {deposit.says && <p>{deposit.says}</p>}
    {deposit.address ? <Address address={deposit.address} /> : deposit.confirmed && <p>{text.seeking}</p>}
    <dl aria-live="polite">
      {deposit.confirmed && <div><dt>{text.confirmed}</dt><dd>{deposit.confirmed}</dd></div>}
      {deposit.arriving && <div><dt>{text.arriving}</dt><dd>{deposit.arriving}</dd></div>}
    </dl>
    {deposit.note && <p>{deposit.note}</p>}
  </Part>;
}

const SENDS: ActName[] = ['review', 'send', 'cancel'];

function SendBack({ page, network, sending }: { page: Page; network: string; sending: WalletFace['sending'] }) {
  const [address, setAddress] = useState('');
  // While nobody knows what the wallet holds there is only what became of the press.
  const { form, says, last } = sending ?? { form: false, says: '', last: null };
  const text = words.sending;
  function submit(event: FormEvent) {
    event.preventDefault();
    void page.run('review', address);
  }
  return <Part title={text.title}>
    <p role="status">{says}</p>
    {last && <>
      {last.status !== 'review' && <p>{text.amounts(last.amountSats, last.feeSats)}</p>}
      <p>{text.label}<br /><code>{last.address}</code></p>
      {last.status === 'review' ? <>
        <Press page={page} act="send" value={last.requestId}>{text.send}</Press>
        <Press page={page} act="cancel" value={last.requestId} look="link">{text.cancel}</Press>
      </> : <p>{text.transaction}<br /><code>{last.txid}</code></p>}
    </>}
    {form && <form onSubmit={submit}>
      {last && <p>{text.how}</p>}
      <label>{text.label}
        <input autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} value={address}
          onChange={event => setAddress(event.target.value.trim())} />
      </label>
      <Press page={page} act="review" type="submit" ready={!!address}>{text.see}</Press>
    </form>}
    <Outcome page={page} network={network} acts={SENDS} />
  </Part>;
}

function Removal({ page, face: { wallet, removable }, open, onOpen }: {
  page: Page; face: WalletFace; open: boolean; onOpen: (open: boolean) => void;
}) {
  const [typed, setTyped] = useState('');
  const text = words.remove;
  function submit(event: FormEvent) {
    event.preventDefault();
    void page.run('remove', typed);
  }
  return <div className="asset-wallet-removal">
    <button type="button" className="host-dialog-link" aria-expanded={open} onClick={() => { setTyped(''); onOpen(!open); }}>{text.title}</button>
    {open && (removable ? <form onSubmit={submit}>
      <p>{text.loses}</p>
      <label>{text.name(wallet.name)}
        <input autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} value={typed}
          onChange={event => setTyped(event.target.value)} />
      </label>
      <Press page={page} act="remove" look="danger" type="submit" ready={typed === wallet.name}>{text.remove}</Press>
    </form> : <p>{text.notNow}</p>)}
    {open && <Outcome page={page} network={wallet.network} acts={['remove']} />}
  </div>;
}

function AssetWalletPage({ id, network, onClose }: { id: string; network: string; onClose: () => void }) {
  const page = useAssetWallet({ id, network });
  const { face } = page;
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const focused = useRef<{ node: Element; part: Element | null } | null>(null);
  // The form that the owner opened.
  const [form, setForm] = useState<'primary' | 'removal' | null>(null);
  const [had, setHad] = useState(false);
  const uri = face.kind === 'wallet' ? face.wallet.primary : null;
  const usable = face.kind === 'wallet' && !!face.primary;
  const offered = face.kind === 'before' && face.makes;
  const last = page.pending?.name ?? page.problem?.act;
  const sends = usable && !!last && SENDS.includes(last);
  if (face.kind === 'wallet' && !had) setHad(true);
  if (face.kind !== 'wallet' && form) setForm(null);

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);
  useEffect(() => setForm(null), [uri]);
  // What had the focus can go with the state that drew it. The heading over it has the focus then. If that is
  // gone too, the next step has it, or the title, over the line that says why the wallet cannot be used.
  useEffect(() => {
    const { node, part } = focused.current ?? {};
    if (!node || node.isConnected) return;
    const next = part?.isConnected ? part : usable ? dialog.current?.querySelector('section') : null;
    focusBrowserNode(next?.querySelector('h3, button') ?? title.current);
    next?.scrollIntoView({ block: 'nearest' });
  });

  /** Closed while it is still there, it gives the focus back to the row. */
  function close() {
    dialog.current?.close();
    onClose();
  }
  function openForm(next: typeof form) {
    page.forget();
    setForm(next);
  }
  function onCancel(event: { preventDefault(): void }) {
    event.preventDefault();
    if (form) openForm(null);
    else close();
  }
  const acts: ActName[] = ['make', 'start', 'server'];
  if (face.kind !== 'wallet') acts.push('remove', 'saved');
  else {
    if (form !== 'removal') acts.push('remove');
    if (!face.primary) acts.push('primary');
    if (!face.sending && !sends) acts.push(...SENDS);
  }
  return <dialog className="host-wallet-dialog asset-wallet" ref={dialog} aria-labelledby="asset-wallet-title" onCancel={onCancel}
    onFocus={({ target }) => { focused.current = { node: target, part: target.closest('section, .asset-wallet-removal') }; }}>
    <header><h2 id="asset-wallet-title" ref={title} tabIndex={-1}>{words.title}</h2>
      <button type="button" className="host-dialog-close" aria-label={words.close} onClick={close}><Glyph name="close" size={20} /></button>
    </header>
    <p className="host-wallet-caption">{network}</p>
    <p role="status" data-wrong={face.kind === 'wallet' && face.wrong}>{face.status || (had && words.removed)}</p>
    <p role="status" className="asset-wallet-busy">{page.pending && !page.pending.lost && words.busy[page.pending.name]}</p>
    {face.kind === 'wallet' && face.help && <Press page={page} act={face.help}>{words[face.help]}</Press>}
    <Outcome page={page} network={network} acts={acts} />
    {offered && <>
      <p>{words.about}</p>
      <p>{words.bitcoinOnly}</p>
    </>}
    {(offered || face.kind === 'wallet') && <p className="asset-wallet-warning">{words.warning}</p>}
    {offered && <Press page={page} act="make">{words.make}</Press>}
    {face.kind === 'before' && !offered && <p>{problemText('make', 'ASSETS_UNAVAILABLE', network)}</p>}
    {face.kind === 'wallet' && <React.Fragment key={face.wallet.id}>
      {face.phrase === 'first' && <Phrase page={page} face={face} />}
      {face.primary && <Primary page={page} network={network} primary={face.primary} editing={form === 'primary'} onEdit={editing => openForm(editing ? 'primary' : null)} />}
      {face.deposit && <Deposit deposit={face.deposit} />}
      {(face.sending || sends) && <SendBack page={page} network={network} sending={face.sending} />}
      {face.phrase === 'again' && <Phrase page={page} face={face} />}
      <Removal page={page} face={face} open={form === 'removal'} onOpen={open => openForm(open ? 'removal' : null)} />
    </React.Fragment>}
  </dialog>;
}

/** Settings > Asset wallet: a wallet of its own beside the one that is open, made and kept by this Umbrel. */
export function AssetWallet({ walletId, network, children }: {
  walletId: string; network: string; children: (open: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return <>
    {children(() => setOpen(true))}
    {open && <AssetWalletPage id={walletId} network={network} onClose={() => setOpen(false)} />}
  </>;
}
