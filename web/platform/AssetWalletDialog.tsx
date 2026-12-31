import type { FormEvent, ReactNode } from 'react';
import React, { useEffect, useId, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { problemText, warningOf, words } from './assetWallet';
import type { ActName, Value, WalletFace } from './assetWallet';
import { focusBrowserNode } from './browserFocus';
import { copyText } from './clipboard';
import { PairedPhones } from './PairedPhones';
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
  page: Page; act: ActName; value?: Value; ready?: boolean;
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

/** On mainnet nobody makes one without a word that they know what can be lost. It is given anew each time this is drawn. */
function Make({ page, network }: { page: Page; network: string }) {
  const [understood, setUnderstood] = useState(false);
  const asks = network === 'mainnet';
  return <>
    {asks && <label className="asset-wallet-consent">
      <input type="checkbox" checked={understood} onChange={event => setUnderstood(event.target.checked)} />
      <span>{words.mainnet.understood}</span>
    </label>}
    <Press page={page} act="make" value={understood ? 'understood' : undefined} ready={!asks || understood}>{words.make}</Press>
  </>;
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return <section aria-labelledby={id}><h3 id={id} tabIndex={-1}>{title}</h3>{children}</section>;
}

function Figures({ figures }: { figures: [label: string, value: string][] }) {
  return figures.length ? <dl aria-live="polite">
    {figures.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl> : null;
}

const Notes = ({ notes }: { notes: string[] }) => <>{notes.map(note => <p key={note}>{note}</p>)}</>;

function AddressForm({ page, act, how, children }: { page: Page; act: ActName; how?: string; children: ReactNode }) {
  const [address, setAddress] = useState('');
  function submit(event: FormEvent) {
    event.preventDefault();
    void page.run(act, address);
  }
  return <form onSubmit={submit}>
    {how && <p>{how}</p>}
    <label>{words.sending.label}
      <input autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} value={address}
        onChange={event => setAddress(event.target.value.trim())} />
    </label>
    <Press page={page} act={act} type="submit" ready={!!address}>{children}</Press>
  </form>;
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

/** Copies this, and says what came of it. */
function Copy({ text, says }: { text: string; says: { copy: string; copied: string; manual: string } }) {
  const [came, setCame] = useState('');
  useEffect(() => setCame(''), [text]);
  async function onCopy(button: HTMLButtonElement) {
    const container = button.closest('dialog');
    if (container) setCame(await copyText(text, container) ? says.copied : says.manual);
  }
  return <>
    <button type="button" className="host-dialog-link" onClick={event => void onCopy(event.currentTarget)}>{says.copy}</button>
    <p role="status">{came}</p>
  </>;
}

/** What the operator of a primary node is given, where that sells only to wallets that are named. */
function OwnId({ id }: { id: string | null }) {
  return id && <>
    <p>{words.id.label}<br /><code>{id}</code></p>
    <Copy text={id} says={words.id} />
  </>;
}

function Primary({ page, network, primary, nodeId, editing, onEdit }: {
  page: Page; network: string; primary: NonNullable<WalletFace['primary']>; nodeId: string | null;
  editing: boolean; onEdit: (editing: boolean) => void;
}) {
  const { offers, uri, free } = primary;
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
    </>}
    {primary.names && <>
      <p>{text.names}</p>
      <OwnId id={nodeId} />
    </>}
    {uri && !editing
      ? free && <button type="button" className="host-dialog-link" onClick={() => onEdit(true)}>{text.change}</button>
      : <PrimaryForm page={page} suggested={uri ? '' : page.other?.primary ?? ''} onDone={() => onEdit(false)}>
        {uri && <button type="button" className="host-dialog-link" onClick={() => onEdit(false)}>{text.keep}</button>}
      </PrimaryForm>}
    <Outcome page={page} network={network} acts={['primary']} />
  </Part>;
}

function Address({ address }: { address: string }) {
  const [code, setCode] = useState<{ address: string; image: string } | null>(null);
  useEffect(() => {
    let stale = false;
    void QRCode.toDataURL('bitcoin:' + address, {
      scale: 6, margin: 4, errorCorrectionLevel: 'M', color: { dark: palette.ink, light: palette.cream },
    }).then(image => { if (!stale) setCode({ address, image }); });
    return () => { stale = true; };
  }, [address]);
  return <>
    {code?.address === address && <div className="paired-phone-qr"><img width={250} height={250} src={code.image} alt={words.deposit.code} /></div>}
    <p className="asset-wallet-address"><code>{address}</code></p>
    <Copy text={address} says={words.deposit} />
  </>;
}

function Channel({ page, network, channel }: { page: Page; network: string; channel: WalletFace['channel'] }) {
  return <Part title={words.channel.title}>
    {channel?.about && <p>{channel.about}</p>}
    <p role="status" data-wrong={channel?.wrong}>{channel?.says}</p>
    {channel && <>
      <Figures figures={channel.figures} />
      <Notes notes={channel.notes} />
      {channel.press && <Press page={page} act="channel">{channel.press}</Press>}
    </>}
    <Outcome page={page} network={network} acts={['channel']} />
  </Part>;
}

const TURNS: ActName[] = ['quote', 'switch', 'putAway'];

/** The switch of the channel between bitcoin and an asset. Who gets an asset compares its ID first, and all of it. */
function Switch({ page, network, face, nodeId }: { page: Page; network: string; face: WalletFace['switching']; nodeId: string | null }) {
  const text = words.switch;
  return <Part title={text.title}>
    <p role="status" data-wrong={face?.wrong}>{face?.says}</p>
    {face && <>
      <Figures figures={face.figures} />
      {face.asset && <>
        <p>{text.id}<br /><code>{face.asset.assetId.replace(/(.{4})(?=.)/g, '$1 ')}</code></p>
        <p>{text.proof}</p>
      </>}
      {face.names && <OwnId id={nodeId} />}
      <Notes notes={face.notes} />
      {face.agree && <Press page={page} act="switch" value={face.agree}>{text.confirm}</Press>}
      {face.choices.map(({ asks, label }) => <Press key={asks.to + (asks.satPerVbyte ?? '')} page={page} act="quote" value={asks}>{label}</Press>)}
      {face.forget && <Press page={page} act="putAway" value={face.forget.id} look="link">{face.forget.label}</Press>}
    </>}
    <Outcome page={page} network={network} acts={TURNS} />
  </Part>;
}

function OnChain({ face }: { face: NonNullable<WalletFace['onChain']> }) {
  return <Part title={words.switch.chain.title}>
    <p role="status">{face.says}</p>
    <Figures figures={face.figures} />
    <Notes notes={face.notes} />
  </Part>;
}

function Deposit({ deposit }: { deposit: NonNullable<WalletFace['deposit']> }) {
  const text = words.deposit;
  const { title, says, address, seeks, confirmed, arriving, note } = deposit;
  return <Part title={title}>
    {says && <p>{says}</p>}
    {address && <Address address={address} />}
    {seeks && <p>{text.seeking}</p>}
    <Figures figures={[...(confirmed ? [[text.confirmed, confirmed] as [string, string]] : []), ...(arriving ? [[text.arriving, arriving] as [string, string]] : [])]} />
    {note && <p>{note}</p>}
  </Part>;
}

const LEAVES: ActName[] = ['leave', 'agree', 'stay', 'force'];

/** The way out of the channel. While nobody knows what the wallet holds there is only what became of the press. */
function TakeOut({ page, network, leaving }: { page: Page; network: string; leaving: WalletFace['leaving'] }) {
  const text = words.leaving;
  return <Part title={text.title}>
    <p role="status" data-wrong={leaving?.wrong}>{leaving?.says}</p>
    {leaving && <>
      {leaving.address && <p>{words.sending.label}<br /><code>{leaving.address}</code></p>}
      {leaving.steps.length > 0 && <ol>{leaving.steps.map(step => <li key={step}>{step}</li>)}</ol>}
      <Figures figures={leaving.figures} />
      <Notes notes={leaving.notes} />
      {leaving.txid && <p>{words.sending.transaction}<br /><code>{leaving.txid}</code></p>}
      {leaving.agree && <Press page={page} act="agree" value={leaving.agree.value}>{leaving.agree.label}</Press>}
      {leaving.force && <>
        <Notes notes={leaving.force.notes} />
        <Press page={page} act="force" value={leaving.force.value} look="danger">{text.alone.press}</Press>
      </>}
      {leaving.stop && <>
        {leaving.stop.says && <p>{leaving.stop.says}</p>}
        <Press page={page} act="stay" value={leaving.stop.requestId} look="link">{leaving.stop.label}</Press>
      </>}
      {leaving.form && <AddressForm page={page} act="leave">{text.see}</AddressForm>}
    </>}
    <Outcome page={page} network={network} acts={LEAVES} />
  </Part>;
}

const SENDS: ActName[] = ['review', 'send', 'cancel'];

function SendBack({ page, network, sending }: { page: Page; network: string; sending: WalletFace['sending'] }) {
  // While nobody knows what the wallet holds there is only what became of the press.
  const { form, how, says, last, note } = sending ?? { form: false, how: '', says: '', last: null, note: null };
  const text = words.sending;
  return <Part title={text.title}>
    <p role="status">{says}</p>
    {last && <>
      {last.status !== 'review' && <p>{text.amounts(last.amountSats, last.feeSats)}</p>}
      <p>{text.label}<br /><code>{last.address}</code></p>
      {last.status === 'review' ? <>
        <Press page={page} act="send" value={last.requestId}>{text.send}</Press>
        <Press page={page} act="cancel" value={last.requestId} look="link">{text.cancel}</Press>
      </> : <p>{text.transaction}<br /><code>{last.txid}</code></p>}
      {(last.status === 'waiting' || last.status === 'sent') && <p>{words.channel.slow}</p>}
    </>}
    {note && <p>{note}</p>}
    {form && <AddressForm page={page} act="review" how={last ? how : undefined}>{text.see}</AddressForm>}
    <Outcome page={page} network={network} acts={SENDS} />
  </Part>;
}

function Removal({ page, face: { wallet, kept }, open, onOpen }: {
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
    {open && (kept ? <p>{kept}</p> : <form onSubmit={submit}>
      <p>{text.loses}</p>
      <label>{text.name(wallet.name)}
        <input autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} value={typed}
          onChange={event => setTyped(event.target.value)} />
      </label>
      <Press page={page} act="remove" look="danger" type="submit" ready={typed === wallet.name}>{text.remove}</Press>
    </form>)}
    {open && <Outcome page={page} network={wallet.network} acts={['remove']} />}
    {open && !kept && page.problem?.code === 'END_UNDECIDED' && typed === wallet.name &&
      <Press page={page} act="remove" value={{ name: typed, giveUp: true }} look="danger">{text.all}</Press>}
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
  const warning = warningOf(face, network);
  const last = page.pending?.name ?? page.problem?.act;
  /** A part stays while one of its presses is not settled, so that what became of it is in sight. */
  const stays = (acts: ActName[]) => usable && !!last && acts.includes(last);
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
    if (!usable) acts.push('primary', 'channel', ...TURNS, ...LEAVES, ...SENDS);
  }
  // Drawn anew once the list can be read again, so that an old answer is gone.
  const phrase = face.kind === 'wallet' && <Phrase key={`${face.phrase} ${page.unreadable}`} page={page} face={face} />;
  const { id: walletId, name } = face.kind === 'wallet' ? face.wallet : { id: '', name: '' };
  return <PairedPhones asset walletId={walletId} name={name} network={network}>{openPhones => <dialog
    className="host-wallet-dialog asset-wallet" ref={dialog} aria-labelledby="asset-wallet-title" onCancel={onCancel}
    onFocus={({ target }) => { focused.current = { node: target, part: target.closest('section, .asset-wallet-removal') }; }}>
    <header><h2 id="asset-wallet-title" ref={title} tabIndex={-1}>{words.title}</h2>
      <button type="button" className="host-dialog-close" aria-label={words.close} onClick={close}><Glyph name="close" size={20} /></button>
    </header>
    <p className="host-wallet-caption">{network}</p>
    <p role="status" data-wrong={face.kind === 'wallet' && face.wrong}>{face.status || (had && words.removed)}</p>
    <p role="status" className="asset-wallet-busy">{page.pending && !page.pending.lost && words.busy[page.pending.name]}</p>
    {face.kind === 'wallet' && face.advice && <p>{face.advice}</p>}
    {face.kind === 'wallet' && face.help && <Press page={page} act={face.help}>{words[face.help]}</Press>}
    <Outcome page={page} network={network} acts={acts} />
    {offered && <p>{words.about}</p>}
    {warning && <p className="asset-wallet-warning">{warning}</p>}
    {offered && <Make page={page} network={network} />}
    {face.kind === 'before' && !offered && <p>{problemText('make', 'ASSETS_UNAVAILABLE', network)}</p>}
    {face.kind === 'wallet' && <React.Fragment key={face.wallet.id}>
      {face.phrase === 'first' && phrase}
      {face.primary && <Primary page={page} network={network} primary={face.primary} nodeId={face.nodeId}
        editing={form === 'primary'} onEdit={editing => openForm(editing ? 'primary' : null)} />}
      {(face.channel || stays(['channel'])) && <Channel page={page} network={network} channel={face.channel} />}
      {(face.switching || stays(TURNS)) && <Switch page={page} network={network} face={face.switching} nodeId={face.nodeId} />}
      {face.onChain && <OnChain face={face.onChain} />}
      {face.deposit && <Deposit deposit={face.deposit} />}
      {(face.leaving || stays(LEAVES)) && <TakeOut page={page} network={network} leaving={face.leaving} />}
      {(face.sending || stays(SENDS)) && <SendBack page={page} network={network} sending={face.sending} />}
      {face.phrase === 'again' && <Part title={words.phones.title}>
        <p>{words.phones.about}</p>
        <button type="button" className="host-dialog-link" onClick={openPhones}>{words.phones.open}</button>
      </Part>}
      {face.phrase === 'again' && phrase}
      <Removal page={page} face={face} open={form === 'removal'} onOpen={open => openForm(open ? 'removal' : null)} />
    </React.Fragment>}
  </dialog>}</PairedPhones>;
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
