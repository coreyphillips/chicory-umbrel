import React, { useCallback, useEffect } from 'react';
import { editableTarget } from './keyboard';
import { primariesConnected, receiveTargetOf } from '../chicory/src/scenes/home/visual';
import type { PropsWithChildren } from 'react';
import { Glyph } from '../chicory/src/design/glyphs';
import type { GlyphName } from '../chicory/src/design/glyphs';
import { Bloom } from '../chicory/src/glyphs/Bloom';
import { HostedSettings, useReceiptPreference } from './HostedSettings';
import { HostedReceiptAlerts } from './HostedReceiptAlerts';
import { useStage } from '../chicory/src/stage/StageContext';
import type { useWalletSession } from './useWalletSession';
import type { Phase } from '../chicory/src/stage/phase';

const shortcuts: Record<string, string> = { home: '1', send: '2', receive: '3', activity: '4', settings: ',' };
const navigation: { name: 'home' | 'send' | 'receive' | 'activity' | 'settings'; label: string; glyph: GlyphName }[] = [
  { name: 'home', label: 'Overview', glyph: 'wallet' },
  { name: 'send', label: 'Send', glyph: 'send' },
  { name: 'receive', label: 'Receive', glyph: 'receive' },
  { name: 'activity', label: 'Activity', glyph: 'clock' },
  { name: 'settings', label: 'Settings', glyph: 'cog' },
];

export function BrowserShell({ session, phase, children }: PropsWithChildren<{
  session: ReturnType<typeof useWalletSession>; phase: Phase;
}>) {
  const { state, actions } = useStage();
  const wallet = session.snapshot?.wallet;
  const active = state.scene.name === 'detail' ? 'activity' : state.scene.name;
  const ready = phase.kind === 'wallet' && !!wallet;
  const choosing = session.showingLastBalance || session.connecting || session.selecting || session.switching || session.closing;
  const blocked = !ready || choosing || state.busy || !!state.overlay;
  const opening = phase.kind === 'loading' || phase.kind === 'offline';
  const canOpenSettings = (ready || opening) && !state.busy && !state.overlay &&
    !session.selecting && !session.switching && !session.closing;
  const { setNetworkEditor } = session;
  const navigate = useCallback((name: typeof navigation[number]['name']) => {
    if (opening && name === 'settings') setNetworkEditor(true);
    else actions.navigate(name);
  }, [actions, opening, setNetworkEditor]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open]') || event.defaultPrevented || editableTarget(event.target) || event.repeat ||
          event.isComposing || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey)) return;
      const item = navigation.find(item => shortcuts[item.name] === event.key);
      if (!item || (blocked && !(canOpenSettings && item.name === 'settings'))) return;
      event.preventDefault();
      navigate(item.name);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, blocked, canOpenSettings]);
  const snapshot = session.snapshot;
  const network = wallet?.network || session.activeProfile.network;
  const connected = snapshot ? receiveTargetOf(snapshot).connected : false;
  const counts = primariesConnected(snapshot ?? {});
  const connection = counts.total > 1
    ? `${counts.connected} of ${counts.total} primaries connected`
    : connected ? 'Primary connected' : 'Primary disconnected';
  const hostWallet = ready && !choosing && snapshot && !snapshot.demo && session.walletId === wallet.id ? wallet : null;
  const receipts = useReceiptPreference(hostWallet?.network, hostWallet?.id);
  const picker = phase.kind === 'picker' && document.documentElement.dataset.demo !== 'true';
  const inHostSettings = ready && canOpenSettings && snapshot && !snapshot.demo && active === 'settings';
  const hostedSettings = (picker && !choosing && !state.busy && !state.overlay) || inHostSettings
    ? {
        receipts, wallets: session.wallets,
        selectWallet: (record: (typeof session.wallets)[number]) => { void session.selectWallet(record).catch(() => {}); },
        onRestored: () => { void session.openWallet({ restore: true }).catch(() => {}); },
      }
    : null;
  const modifier = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+';
  return (
    <div className="browser-shell">
      <a className="skip-link" href="#wallet-workspace">Skip to wallet</a>
      <aside className="browser-sidebar" aria-label="Chicory navigation">
        <div className="browser-brand"><Bloom size={36} detail="mark" tone={wallet?.network && wallet.network !== 'mainnet' ? 'test' : 'live'} /><span>chicory</span></div>
        <nav aria-label="Wallet">
          {navigation.map(item => <button key={item.name} type="button"
            aria-current={active === item.name ? 'page' : undefined}
            data-scene={item.name} disabled={blocked && !(canOpenSettings && item.name === 'settings')} aria-label={item.label} title={`${item.label} (${modifier}${shortcuts[item.name]})`}
            onClick={() => navigate(item.name)}>
            <Glyph name={item.glyph} size={20} color="currentColor" />
            <span className="browser-nav-label">{item.label}</span>
            <kbd aria-hidden="true">{modifier}{shortcuts[item.name]}</kbd>
          </button>)}
        </nav>
        {phase.kind !== 'locked' && <div className="browser-wallet-identity" data-wallet={session.walletId || undefined}>
          <span className="browser-network" title={`${network}, ${connection}`} aria-label={`${network}, ${connection}`}>
            <i data-connected={connected} /><span>{network}</span>
          </span>
        </div>}
      </aside>
      <main id="wallet-workspace" className="browser-stage" tabIndex={-1}>
        {hostWallet && snapshot && receipts?.enabled &&
          <HostedReceiptAlerts key={hostWallet.network + hostWallet.id} snapshot={snapshot} />}
        {ready && session.showingLastBalance && snapshot && (
          <div className="browser-last-balance" role="status">
            Last confirmed balance as of {new Date(snapshot.updatedAt).toLocaleString()}. Waiting for the wallet.
          </div>
        )}
        <HostedSettings.Provider value={hostedSettings}>{children}</HostedSettings.Provider>
      </main>
    </div>
  );
}
