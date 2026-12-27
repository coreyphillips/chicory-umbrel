import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { FundingHold } from '@beignet/wallet-core';
import { announce } from '../../design/announce';
import { copy } from '../../design/copy';
import { haptics } from '../../design/haptics';
import { recordDiagnostic } from '../../services/diagnosticLog';
import type {
  ChannelRecoveryAdapter,
  ForceCloseQuote,
} from '../../services/recovery';
import { errorMessage } from '../../services/useWalletSession';
import { space } from '../../theme';
import type { Unit } from '../../theme';
import { CHANNEL_FLOOR_SATS } from '../home/visual';
import { errorCode } from '../send/model';
import { amountText } from './EmptyWallet';
import { closeRefusal, closeTerms, heldPanel } from './heldChannelModel';
import type { HeldChannelRow } from './heldChannelModel';
import { HoldConfirm } from './HoldConfirm';
import { Body, Line, Note, Section } from './ui';

const words = copy.settings.hold;

/**
 * A channel on hold after a cancelled transfer, or being checked for one, at
 * the head of Channel recovery (REDESIGN.md 6, Settings): what is held, why,
 * and what ends it. The wallet can close the channel by itself only where the
 * engine says so (`exit: 'close'`); then the price, the wait and the hold that
 * starts it are here, and otherwise the reason there is no way out yet, with no
 * control that would fail.
 *
 * It stays drawn while the row is open, so that what a close answered can still
 * be read once the hold itself has gone.
 */
export function HeldChannel({
  hold,
  adapter,
  unit,
  symbol,
  onRefresh,
}: {
  hold: FundingHold | undefined;
  adapter: Pick<ChannelRecoveryAdapter, 'quoteForceClose' | 'executeForceClose'>;
  unit: Unit;
  symbol: boolean;
  /** Reads the wallet again, which is what ends the hold on screen. */
  onRefresh: () => unknown;
}) {
  // What each close would cost: null once it could not be worked out.
  const [quotes, setQuotes] = useState<Record<string, ForceCloseQuote | null>>(
    {},
  );
  const [starting, setStarting] = useState(false);
  const [started, setStarted] = useState<HeldChannelRow[]>([]);
  const [error, setError] = useState('');
  // Counts the closes that did not start, each of which gives the hold back.
  const [attempt, setAttempt] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const panel = hold ? heldPanel(hold) : null;
  const closable = (panel?.channels ?? [])
    .filter(channel => channel.close)
    .map(channel => channel.channelId)
    .join(' ');
  useEffect(() => {
    let active = true;
    for (const id of closable.split(' ').filter(Boolean)) {
      const keep = (quote: ForceCloseQuote | null) => {
        if (active) setQuotes(old => ({ ...old, [id]: quote }));
      };
      adapter.quoteForceClose(id).then(keep, () => keep(null));
    }
    return () => {
      active = false;
    };
  }, [adapter, closable]);

  async function close(channel: HeldChannelRow) {
    if (starting) return;
    setStarting(true);
    setError('');
    try {
      await adapter.executeForceClose(channel.channelId);
      haptics.success();
      announce(words.started(channel.returns), { assertive: true });
      if (mounted.current) setStarted(old => [...old, channel]);
    } catch (reason) {
      haptics.error();
      recordDiagnostic({
        phase: 'ui',
        code: errorCode(reason) || undefined,
        message: errorMessage(reason),
      });
      if (mounted.current) {
        setError(closeRefusal(reason));
        setAttempt(count => count + 1);
      }
    }
    if (mounted.current) setStarting(false);
    await onRefresh();
  }

  const amount = (sats: number) => amountText(sats, unit, symbol);
  return (
    <>
      {panel ? (
        <Section glyph={panel.glyph} title={panel.title} tone="honey">
          {panel.why ? <Body>{panel.why}</Body> : null}
          {panel.figures.map(({ label, sats }) => (
            <Line
              key={label}
              label={label}
              value={amount(sats)}
              said={copy.amount.spoken(sats)}
            />
          ))}
          {panel.includes ? (
            <Body>
              {words.includes(
                panel.includes.kind,
                panel.includes.sats === null
                  ? null
                  : amount(panel.includes.sats),
              )}
            </Body>
          ) : null}
          {panel.channels.map(channel => {
            const quote = quotes[channel.channelId];
            const terms = closeTerms(quote ?? null);
            const done = started.some(
              ({ channelId }) => channelId === channel.channelId,
            );
            return (
              <View
                key={channel.channelId}
                testID={`held-${channel.channelId}`}
                style={styles.channel}
              >
                {channel.name ? <Body>{channel.name}</Body> : null}
                <Body>{channel.words}</Body>
                {channel.waiting ? <Body>{channel.waiting}</Body> : null}
                {!channel.close || done ? null : starting ? (
                  <Note tone="pending">{words.starting}</Note>
                ) : (
                  <>
                    {channel.returns ? (
                      <>
                        <Line
                          label={words.fees}
                          value={
                            quote === undefined
                              ? words.feesReading
                              : terms.feeSats === null
                              ? words.feesUnknown
                              : amount(terms.feeSats)
                          }
                          said={
                            terms.feeSats === null
                              ? undefined
                              : copy.amount.spoken(terms.feeSats)
                          }
                        />
                        <Line label={words.time} value={terms.time} />
                      </>
                    ) : null}
                    <Note tone="warning">
                      {words.after(
                        channel.returns ? amount(CHANNEL_FLOOR_SATS) : null,
                      )}
                    </Note>
                    <HoldConfirm
                      key={attempt}
                      label={words.button}
                      hint={words.buttonHint}
                      onCommit={() => void close(channel)}
                    />
                  </>
                )}
              </View>
            );
          })}
        </Section>
      ) : null}
      {started.length > 0 ? (
        <Note tone="success">
          {words.started(started.some(({ returns }) => returns))}
        </Note>
      ) : null}
      {error ? <Note tone="error">{error}</Note> : null}
    </>
  );
}

const styles = StyleSheet.create({
  channel: { gap: space.md },
});
