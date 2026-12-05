import type { HostConfig, WalletDiagnostics } from '@beignet/wallet-core';
import type { DiagnosticEntry } from '../chicory/src/services/diagnosticLog';

type Capabilities = HostConfig & {
  irohAvailable?: boolean;
  irohEngineAvailable?: boolean;
  porchDialAvailable?: boolean;
};

/** The support report may leave the device. Project only the fields needed for diagnosis. */
export function hostDiagnostics(
  config: Capabilities | null,
  wallet: WalletDiagnostics | null,
  events: DiagnosticEntry[],
) {
  const transport = (value: unknown) =>
    ['iroh-direct', 'iroh-relay', 'iroh-unknown', 'tcp', 'tor', 'ws'].includes(String(value)) ? value : null;
  const status = (value: unknown) =>
    typeof value === 'string' && /^[a-z_-]{1,32}$/i.test(value) ? value : null;
  const version = config?.engineVersion;
  const funding = wallet?.wallet;
  const decision = funding?.lastChannelize;
  const offer = funding?.lastOffer;
  return {
    host: config ? {
      engineVersion: version && /^v?\d+\.\d+\.\d+(?:[-+.][a-z0-9.-]{1,32})?$/i.test(version) ? version : null,
      torAvailable: config.torAvailable ?? null,
      irohAvailable: config.irohAvailable ?? null,
      irohEngineAvailable: config.irohEngineAvailable ?? null,
      porchDialAvailable: config.porchDialAvailable ?? null,
      primariesAvailable: config.primariesAvailable ?? null,
      drainAvailable: config.drainAvailable ?? null,
    } : null,
    wallet: wallet ? {
      checkedAt: wallet.checkedAt,
      setup: status(funding?.setup),
      lastChannelize: decision ? {
        at: decision.at, action: status(decision.action), code: status(decision.code),
        feeSats: decision.feeSats, amountSats: decision.amountSats, retryAt: decision.retryAt,
      } : null,
      lastOffer: offer ? { at: offer.at, state: status(offer.state) } : null,
      lastSplice: funding?.lastSplice ? {
        at: funding.lastSplice.at, state: status(funding.lastSplice.state),
      } : null,
      blockHeight: wallet.blockHeight ?? null,
      electrumConnected: wallet.electrumConnected ?? null,
      primaryConnected: wallet.primaryConnected ?? null,
      primaryTransport: transport(wallet.primaryTransport),
      primaryRttMs: wallet.primaryRttMs ?? null,
      primaries: wallet.primaries?.map(({ rank, connected, transport: path, rttMs }) =>
        ({ rank, connected, transport: transport(path), rttMs })) ?? null,
      balance: wallet.balance ? {
        onchain: wallet.balance.onchain, lightning: wallet.balance.lightning, splicingSats: wallet.balance.splicingSats,
      } : null,
      sendableSats: wallet.sendableSats ?? null,
      graph: wallet.graph ? {
        nodes: wallet.graph.nodes, channels: wallet.graph.channels, lastSyncAt: wallet.graph.lastSyncAt,
      } : null,
      utxos: wallet.utxos?.length ?? null,
      channels: wallet.channels?.map(channel => ({
        peerRank: channel.peerRank ?? null,
        withPrimary: channel.withPrimary,
        state: status(channel.state),
        htlcUsable: channel.htlcUsable,
        fundingConfirmed: channel.fundingConfirmed,
        capacitySats: channel.capacitySats,
        localBalanceSats: channel.localBalanceSats,
        remoteBalanceSats: channel.remoteBalanceSats,
        payThroughSplice: channel.payThroughSplice,
        restoreRecencyUnproven: channel.restoreRecencyUnproven,
        fundingUnaccounted: channel.fundingUnaccounted,
      })) ?? null,
      directFunding: wallet.directFunding ? {
        allowSplice: wallet.directFunding.allowSplice,
        allowUnpairedSplice: wallet.directFunding.allowUnpairedSplice,
        unpairedSpliceDepth: wallet.directFunding.unpairedSpliceDepth,
        minAmountSat: wallet.directFunding.minAmountSat,
      } : null,
    } : null,
    events: events.slice(-50).map(({ at, phase, code }) => ({
      at, phase: status(phase), code: code && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : null,
    })),
  };
}
