import React, { useEffect } from 'react';
import { editableTarget } from './keyboard';
import { primariesConnected, receiveTargetOf } from '../chicory/src/scenes/home/visual';
import type { PropsWithChildren } from 'react';
import { Glyph } from '../chicory/src/design/glyphs';
import type { GlyphName } from '../chicory/src/design/glyphs';
import { Bloom } from '../chicory/src/glyphs/Bloom';
import { PairedPhones } from './PairedPhones';
import { HostedBackups } from './HostedBackups';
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
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (blocked || document.querySelector('dialog[open]') || event.defaultPrevented || editableTarget(event.target) || event.repeat ||
          event.isComposing || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey)) return;
      const item = navigation.find(item => shortcuts[item.name] === event.key);
      if (!item) return;
      event.preventDefault();
      actions.navigate(item.name);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [actions, blocked]);
  const snapshot = session.snapshot;
  const network = wallet?.network || session.activeProfile.network;
  const connected = snapshot ? receiveTargetOf(snapshot).connected : false;
  const counts = primariesConnected(snapshot ?? {});
  const connection = counts.total > 1
    ? `${counts.connected} of ${counts.total} primaries connected`
    : connected ? 'Primary connected' : 'Primary disconnected';
  const showBackups = document.documentElement.dataset.demo !== 'true' && !state.busy &&
    !state.overlay && !choosing && ((ready && active === 'settings') || phase.kind === 'picker');
  const modifier = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+';
  return (
    <div className="browser-shell">
      <a className="skip-link" href="#wallet-workspace">Skip to wallet</a>
      <aside className="browser-sidebar" aria-label="Chicory navigation">
        <div className="browser-brand"><Bloom size={36} detail="mark" tone={wallet?.network && wallet.network !== 'mainnet' ? 'test' : 'live'} /><span>chicory</span></div>
        <nav aria-label="Wallet">
          {navigation.map(item => <button key={item.name} type="button"
            aria-current={active === item.name ? 'page' : undefined}
            disabled={blocked} aria-label={item.label} title={`${item.label} (${modifier}${shortcuts[item.name]})`}
            onClick={() => actions.navigate(item.name)}>
            <Glyph name={item.glyph} size={20} color="currentColor" />
            <span>{item.label}</span>
          </button>)}
        </nav>
        {phase.kind !== 'locked' && <div className="browser-wallet-identity">
          <label htmlFor="browser-wallet-selector" className="browser-wallet-caption">Wallet</label>
          <select id="browser-wallet-selector" aria-label="Wallet" value={session.walletId}
            disabled={!session.client || state.busy || choosing || !!state.overlay}
            onChange={event => {
              const selected = session.wallets.find(item => item.id === event.target.value);
              if (selected && !state.busy && !choosing && !state.overlay)
                void session.selectWallet(selected).catch(() => {});
            }}>
            {!session.walletId && <option value="">Choose wallet</option>}
            {session.wallets.map(item => <option key={item.id} value={item.id}>
              {item.name}{session.wallets.filter(other => other.name === item.name).length > 1 ? ` (${item.id.slice(0, 6)})` : ''}
            </option>)}
          </select>
          <span className="browser-network" title={connection} aria-label={`${network}, ${connection}`}><i data-connected={connected} />{network}{counts.total > 1 && ` · ${counts.connected}/${counts.total}`}</span>
        </div>}
      </aside>
      <main id="wallet-workspace" className="browser-stage" tabIndex={-1}>
        {ready && !choosing && session.snapshot && !session.snapshot.demo && session.walletId === wallet.id &&
          <HostedReceiptAlerts key={`${wallet.network}:${wallet.id}`} snapshot={session.snapshot}
            showPreference={active === 'settings' && !state.busy && !state.overlay} />}
        {ready && !choosing && session.snapshot && !session.snapshot.demo && session.walletId === wallet.id &&
          active === 'settings' && !state.busy && !state.overlay &&
          <PairedPhones key={wallet.network + wallet.id} walletId={wallet.id} name={wallet.name} network={wallet.network} />}
        {showBackups && <HostedBackups onRestored={() => {
          void session.openWallet({ restore: true }).catch(() => {});
        }} />}
        {ready && session.showingLastBalance && snapshot && (
          <div className="browser-last-balance" role="status">
            Last confirmed balance as of {new Date(snapshot.updatedAt).toLocaleString()}. Waiting for the wallet.
          </div>
        )}
        {children}
      </main>
    </div>
  );
}
