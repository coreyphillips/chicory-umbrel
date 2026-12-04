import React from 'react';
import type { PropsWithChildren } from 'react';
import { Glyph } from '../chicory/src/design/glyphs';
import type { GlyphName } from '../chicory/src/design/glyphs';
import { Bloom } from '../chicory/src/glyphs/Bloom';
import { PairedPhones } from './PairedPhones';
import { HostedReceiptAlerts } from './HostedReceiptAlerts';
import { useStage } from '../chicory/src/stage/StageContext';
import type { useWalletSession } from './useWalletSession';
import type { Phase } from '../chicory/src/stage/phase';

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
  const choosing = session.connecting || session.selecting || session.switching || session.closing;
  return (
    <div className="browser-shell">
      <a className="skip-link" href="#wallet-workspace">Skip to wallet</a>
      <aside className="browser-sidebar" aria-label="Chicory navigation">
        <div className="browser-brand"><Bloom size={36} detail="mark" tone={wallet?.network && wallet.network !== 'mainnet' ? 'test' : 'live'} /><span>chicory</span></div>
        <nav aria-label="Wallet">
          {navigation.map(item => <button key={item.name} type="button"
            aria-current={active === item.name ? 'page' : undefined}
            disabled={!ready || state.busy || !!state.overlay}
            onClick={() => actions.navigate(item.name)}>
            <Glyph name={item.glyph} size={20} color="currentColor" />
            <span>{item.label}</span>
          </button>)}
        </nav>
        <div className="browser-wallet-identity">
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
          <span className="browser-network"><i data-connected={!!session.snapshot?.primary.connected} />{wallet?.network || session.activeProfile.network}</span>
        </div>
      </aside>
      <main id="wallet-workspace" className="browser-stage" tabIndex={-1}>
        {ready && !choosing && session.snapshot && !session.snapshot.demo && session.walletId === wallet.id &&
          <HostedReceiptAlerts key={`${wallet.network}:${wallet.id}`} snapshot={session.snapshot}
            showPreference={active === 'settings' && !state.busy && !state.overlay} />}
        {ready && !choosing && session.snapshot && !session.snapshot.demo && session.walletId === wallet.id &&
          active === 'settings' && !state.busy && !state.overlay &&
          <PairedPhones key={wallet.network + wallet.id} walletId={wallet.id} name={wallet.name} network={wallet.network} />}
        {children}
      </main>
    </div>
  );
}
