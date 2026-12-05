import assert from 'node:assert/strict';
import test from 'node:test';
import type { HostConfig, WalletDiagnostics } from '@beignet/wallet-core';
import { hostDiagnostics } from './hostDiagnostics.ts';

test('diagnostics expose actual transports and host capabilities without identifiers or raw messages', () => {
  const config = { torAvailable: true, irohAvailable: true, porchDialAvailable: true, defaultElectrum: { host: 'private-value' } } as unknown as HostConfig;
  const wallet = {
    checkedAt: 123, primaryTransport: 'iroh-relay', primaryRttMs: 12,
    primaries: [{ rank: 1, connected: true, pubkey: 'private-value', transport: 'tor', rttMs: null }],
    wallet: { primaryUri: 'private-value', setup: 'ready' },
    channels: [{ channelId: 'private-value', fundingTxid: 'private-value', state: 'ready' }],
  } as WalletDiagnostics;
  const events = [{ at: '2026-01-01', phase: 'ui', code: 'PEER_OFFLINE', message: 'private-value' }];
  const report = hostDiagnostics(config, wallet, events);
  assert.equal(report.wallet?.primaryRttMs, 12);
  assert.equal(report.wallet?.primaryTransport, 'iroh-relay');
  assert.equal(report.wallet?.primaries?.[0].transport, 'tor');
  assert.equal(report.events[0].code, 'PEER_OFFLINE');
  assert.ok(!JSON.stringify(report).includes('private-value'));
  assert.equal(hostDiagnostics(config, null, []).host?.irohAvailable, true);
});
