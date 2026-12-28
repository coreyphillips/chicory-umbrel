import React, {
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Reanimated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { validatePrimaryUri, WalletError } from '@beignet/wallet-core';
import type { Network, WalletSnapshot } from '@beignet/wallet-core';
import { AssetWallet } from '../../../platform/AssetWalletDialog';
import { HostedBackups } from '../../../platform/HostedBackups';
import { HostedSettings } from '../../../platform/HostedSettings';
import { PairedPhones } from '../../../platform/PairedPhones';
import { useAssetWalletRow } from '../../../platform/useAssetWallet';
import { RecoveryPhraseBody } from '../components/RecoveryPhrase';
import type { PhraseLanding } from '../components/RecoveryPhrase';
import { announce } from '../design/announce';
import { copy } from '../design/copy';
import { Glyph } from '../design/glyphs';
import { haptics } from '../design/haptics';
import { palette } from '../design/palette';
import { useFocus } from '../motion/focus';
import {
  dropOut,
  fadeIn,
  fadeOut,
  riseIn,
  smooth,
  stagger,
} from '../motion/presets';
import { durations, springs } from '../motion/tokens';
import { useMotionPrefs } from '../motion/useMotionPrefs';
import { EmptyWallet } from '../scenes/settings/EmptyWallet';
import { ChannelRecoveryPanel } from '../scenes/settings/ChannelRecovery';
import { HeldChannel } from '../scenes/settings/HeldChannel';
import { holdValue } from '../scenes/settings/heldChannelModel';
import {
  recoveryAdapterOf,
  recoveryNeedsAttention,
} from '../services/recovery';
import type { DetailedRecoveryStatus } from '../services/recovery';
import { PrimariesPanel } from '../scenes/settings/PrimariesPanel';
import {
  DEFAULT_FILL_TARGET_SATS,
  looksLikePorchLink,
} from '../scenes/settings/primariesModel';
import { DiagnosticsPanel } from '../scenes/settings/Diagnostics';
import { useFieldScan } from '../scenes/settings/fieldScan';
import {
  AutoPayGlyph,
  ShackleGlyph,
  useShackle,
} from '../scenes/settings/glyphMotion';
import { ShareSlider } from '../scenes/settings/ShareSlider';
import { autoPayLimit } from '../scenes/send/autoPay';
import { Odometer } from '../glyphs/Odometer';
import { steady } from '../motion/steady';
import {
  ActionRow,
  DISC,
  DisclosureRow,
  GlyphDisc,
  GroupHeader,
  HubItem,
  LeadTitle,
  ROW_GLYPH,
  RowContent,
  ToggleLine,
  ToggleRow,
  haloOut,
  hubStyles,
  useDip,
  useRevealOnOpen,
} from '../scenes/settings/hub';
import { anyPrimaryConnected } from '../scenes/home/visual';
import {
  answering,
  cardBloom,
  cardStatus,
  cardWords,
  drainState,
  drainWords,
  hubItems,
  networkWords,
  nextOpen,
  primariesWords,
  primaryWords,
} from '../scenes/settings/hubModel';
import type {
  HubEdge,
  HubEntry,
  HubGroup,
  HubRow,
} from '../scenes/settings/hubModel';
import { WalletCard } from '../scenes/settings/WalletCard';
import {
  Action,
  Chevron,
  CopyLine,
  Field,
  HaloRing,
  Line,
  Link,
  NetworkChoice,
  Note,
  Row,
  SettingsNetwork,
  nodeAddressText,
  testNetwork,
  unbroken,
  useAccent,
  useGlyphSize,
  wholeWords,
} from '../scenes/settings/ui';
import { duringSystemPrompt } from '../stage/systemPrompt';
import { usePaneActive } from '../stage/panes/Pane';
import {
  setAutoPayPreference,
  useAutoPay,
} from '../services/autoPayPreference';
import type { WalletAdapter } from '../services/wallet';
import { NETWORKS, defaultProfile, loadNetworkPreferences } from '../services/networks';
import type { NetworkProfile } from '../services/networks';
import { NetworkSettings } from './NetworkSettings';
import { useSettingsOutcome } from '../services/settingsOutcome';
import type { SettingsOutcome } from '../services/settingsOutcome';
import { requireUnlock } from '../services/lock';
import { APP_VERSION } from '../version';
import { space, type } from '../theme';
import type { Unit } from '../theme';

// The new wallet sheet and the picker are drawn in the Settings language
// too, and the suites find them here.
export { CreateWalletScreen } from '../scenes/settings/CreateWallet';
import { OtherWallets } from '../scenes/settings/WalletPicker';
export { WalletPicker } from '../scenes/settings/WalletPicker';

const words = copy.settings;

/** Each group's header, in the words a screen reader hears. */
const GROUP_TITLES: Record<HubGroup, string> = {
  wallet: words.wallet.heading,
  phone: words.phone.heading,
  funds: words.funds.heading,
  help: words.help.heading,
};

/**
 * A setting's outcome is felt and said once, as it lands: success, a
 * caveat, or a refusal with its reason, each with its haptic and its words
 * read out, since it may land well after the tap. The screen keeps the
 * outcome while the row that shows it is closed and opened again, so this
 * is the screen's to do and never the drawing's: opening the row again
 * replays nothing.
 */
function useOutcomeFeedback(outcome: SettingsOutcome) {
  useEffect(() => {
    if (outcome.phase === 'success') haptics.success();
    if (outcome.phase === 'warning') haptics.warning();
    if (outcome.phase === 'error') haptics.error();
    if (
      outcome.phase === 'success' ||
      outcome.phase === 'warning' ||
      outcome.phase === 'error'
    ) {
      announce(outcome.message);
    }
  }, [outcome]);
}

/**
 * A setting's result, as the browser app reports it: in flight, saved, saved
 * with a caveat, or refused with the reason. It rises in with its glyph
 * drawing each time it is drawn; it is felt and said once, by the screen
 * (`useOutcomeFeedback`).
 */
function Outcome({ outcome }: { outcome: SettingsOutcome }) {
  if (outcome.phase === 'idle') return null;
  return (
    <Note
      key={`${outcome.phase}:${outcome.message}`}
      tone={outcome.phase}
      announce={false}
    >
      {outcome.message}
    </Note>
  );
}

/** Selecting a configured network opens its wallet; a new network opens its server editor. */
function NetworkPanel({
  snapshot,
  busy,
  switchError,
  onNetwork,
}: {
  snapshot: WalletSnapshot;
  busy: boolean;
  switchError: string;
  onNetwork: (profile: NetworkProfile, editServers?: boolean) => Promise<void>;
}) {
  const current = snapshot.wallet.network;
  const [editing, setEditing] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [problem, setProblem] = useState('');
  // The network the editor opens on, when a switch sent it there.
  const [shown, setShown] = useState<Network | undefined>(undefined);
  async function switchTo(network: Network) {
    if (switching || network === current) return;
    setSwitching(true); setProblem('');
    try {
      const preferences = await loadNetworkPreferences();
      const profile = preferences.profiles[network];
      if (snapshot.demo && !profile.electrum.host.trim()) {
        setShown(network);
        setEditing(true);
        return;
      }
      await onNetwork(profile, false);
    } catch (cause) {
      if (cause instanceof WalletError && ['PRIMARY_REQUIRED', 'BAD_ELECTRUM'].includes(cause.code)) {
        setShown(network);
        setEditing(true);
      }
      setProblem(cause instanceof Error ? cause.message : words.network.failed);
    } finally {
      setSwitching(false);
    }
  }
  return (
    <>
      {editing ? null : (
        <NetworkChoice
          options={NETWORKS}
          value={current}
          disabled={switching || busy}
          onChange={switchTo}
        />
      )}
      {switchError || problem ? <Note tone="error">{switchError || problem}</Note> : null}
      <Row
        glyph="cog"
        label={words.wallet.editServers}
        expanded={editing}
        onPress={() => {
          setShown(undefined);
          setEditing(!editing);
        }}
      />
      {editing ? (
        <Reanimated.View entering={riseIn()} exiting={dropOut(8)}>
          <NetworkSettings
            initialNetwork={current}
            showNetwork={shown}
            sourceNetwork={current}
            busy={busy}
            defaultPrimary={false}
            onApply={onNetwork}
          />
        </Reanimated.View>
      ) : null}
    </>
  );
}

/**
 * Where the primary node's setup is, in words: ready, setting up or failed
 * (REDESIGN.md 6, Wallet health), and waiting while the engine has reported
 * nothing. Never the engine's own value, which is a lowercase code.
 */
export function setupWord(primary: WalletSnapshot['primary']): string {
  const p = words.primary;
  if (primary.setup === 'ready') return p.setupReady;
  if (primary.setupError || primary.setup === 'failed') return p.setupFailed;
  return primary.setup ? p.setupPending : p.waiting;
}

/**
 * What Primary node opens: the node trusted for instant funding, how its
 * setup went and why it stopped if it did, its address, and a change that
 * reports saving and reconnecting as two separate outcomes. Whether it is
 * connected is the row's value, above.
 *
 * Its address can be scanned. The scan opens over Settings, which stays
 * drawn and in place beneath it, and a code read fills the field, where a
 * screen reader lands (`useFieldScan`); nothing is saved until Save is
 * pressed. A draft half typed goes with the row as it closes, as a row
 * that opens in place lets go of what it held; the outcome of a save is
 * the screen's and stays.
 */
function PrimaryPanel({
  snapshot,
  outcome,
  busy,
  onSave,
  onRetry,
}: {
  snapshot: WalletSnapshot;
  outcome: SettingsOutcome;
  busy: boolean;
  onSave: (
    uri: string,
    done: () => void,
    fallbackUri?: string,
  ) => Promise<void>;
  onRetry: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [fallback, setFallback] = useState(snapshot.primary.fallbackUri || '');
  // Closing the editor removes the field a screen reader was on, so it goes
  // back to the control that opened it.
  const [closed, setClosed] = useState(false);
  const close = () => {
    setEditing(false);
    setClosed(true);
  };
  const [primary, setPrimary] = useState(
    snapshot.primary.uri || defaultProfile(snapshot.wallet.network).primaryUri,
  );
  // The node field follows the wallet it describes: a wallet whose primary is
  // filled in once setup completes, or a different wallet altogether, must not
  // leave the previous address one tap from being saved.
  useEffect(() => {
    setPrimary(snapshot.primary.uri || defaultProfile(snapshot.wallet.network).primaryUri);
    setFallback(snapshot.primary.fallbackUri || '');
  }, [snapshot.primary.uri, snapshot.primary.fallbackUri, snapshot.wallet.network]);
  const p = words.primary;
  const scan = useFieldScan({
    purpose: 'primary',
    validate: validatePrimaryUri,
    onCode: setPrimary,
    test: testNetwork(snapshot.wallet.network),
  });
  return (
    <>
      <Line label={p.setup} value={setupWord(snapshot.primary)} />
      {snapshot.primary.setupError ? (
        <Note tone="error">{snapshot.primary.setupError}</Note>
      ) : null}
      <Outcome outcome={outcome} />
      {editing ? (
        <Reanimated.View
          entering={riseIn()}
          exiting={dropOut(8)}
          style={styles.stack}
        >
          {/* Measured as the scan opens: a code read collapses into the
              field, and the disc grows out of the button. */}
          <View ref={scan.into} collapsable={false}>
            <Field
              label={p.address}
              value={primary}
              onChangeText={setPrimary}
              autoCapitalize="none"
              multiline
              mono
              editable={!busy}
              focus={scan.landOn === 'field'}
            />
          </View>
          {scan.camera}
          <View ref={scan.from} collapsable={false}>
            <Action
              label={p.scan}
              glyph="scan"
              tone="quiet"
              focus={scan.landOn === 'control'}
              onPress={scan.open}
            />
          </View>
          {/@iroh:/i.test(primary) ? (
            <>
              <Note>{p.iroh}</Note>
              <Field
                label={p.fallback}
                value={fallback}
                onChangeText={setFallback}
                autoCapitalize="none"
                multiline
                mono
                editable={!busy}
              />
              <Note>{p.fallbackHint}</Note>
            </>
          ) : null}
          {looksLikePorchLink(primary) ? <Note>{p.porch}</Note> : null}
          <Note>{p.keeps}</Note>
          <Action
            label={p.save}
            glyph="check"
            onPress={() =>
              onSave(
                primary.trim(),
                close,
                /@iroh:/i.test(primary) ? fallback.trim() : undefined,
              )
            }
            busy={busy}
            disabled={!primary.trim()}
          />
          <Link label={p.cancel} tone="steam" disabled={busy} onPress={close} />
        </Reanimated.View>
      ) : (
        <>
          <CopyLine
            label={p.address}
            value={snapshot.primary.uri || p.none}
            shown={
              snapshot.primary.uri
                ? nodeAddressText(snapshot.primary.uri)
                : undefined
            }
            copyLabel={p.copy}
            copiedLabel={p.copied}
          />
          <Link
            label={p.change}
            glyph="pencil"
            disabled={busy}
            focus={closed}
            onPress={() => {
              setEditing(true);
              setClosed(false);
              scan.land('field');
            }}
          />
          {!snapshot.primary.connected ? (
            <Action
              label={p.retry}
              glyph="refresh"
              tone="quiet"
              onPress={onRetry}
              busy={busy}
            />
          ) : null}
        </>
      )}
    </>
  );
}

function HostedRow({ id, wallet, edge, step }: {
  id: 'phones' | 'assets' | 'backups' | 'receipts';
  wallet: WalletSnapshot['wallet'];
  edge: HubEdge; step: number;
}) {
  const host = useContext(HostedSettings);
  const { accent } = useAccent();
  const size = useGlyphSize(ROW_GLYPH);
  if (!host?.receipts) return null;
  switch (id) {
    case 'phones':
      return <PairedPhones walletId={wallet.id} name={wallet.name} network={wallet.network}>
        {open => <ActionRow edge={edge} step={step} label="Paired phones"
          glyph={<Glyph name="scan" size={size} color={accent} />} onPress={open} />}
      </PairedPhones>;
    case 'assets':
      return <AssetWallet walletId={wallet.id} network={wallet.network}>
        {open => <ActionRow edge={edge} step={step} label="Asset wallet"
          glyph={<Glyph name="twin" size={size} color={accent} />} onPress={open} />}
      </AssetWallet>;
    case 'backups':
      return <HostedBackups onRestored={host.onRestored}>
        {open => <ActionRow edge={edge} step={step} label="Wallet backups"
          glyph={<Glyph name="restore" size={size} color={accent} />} onPress={open} />}
      </HostedBackups>;
    case 'receipts':
      return <ToggleRow edge={edge} step={step} label="Receipt alerts"
        accessibilityLabel="Show receipt alerts while this wallet is open"
        glyph={<Glyph name="receive" size={size} color={accent} />}
        value={host.receipts.enabled} onValueChange={host.receipts.setEnabled} />;
  }
}

/**
 * Settings > Auto-pay (REDESIGN.md rule 5): a switch, off until it is
 * turned on, whose limit opens under it while it is on. Its glyph is the
 * scan frame round a bolt, which closes on the bolt as it turns on. On, the
 * row grows to show the share of the balance a scanned Lightning code may
 * spend and still pay itself: the share in large figures, popping at each
 * detent, the sats it stands for today rolling beside it, the slider in
 * detents of 5%, and what it does. The share is 50% the first time and kept
 * while it is off; the thumb grows out to it as the row opens. A save that
 * fails keeps what was there and says so under the switch.
 *
 * Switched on, the row is brought into view as it grows (`useRevealOnOpen`),
 * so a limit opened at the foot of the page is not opened out of sight; a
 * Settings opened with Auto-pay already on stays where it is.
 */
const AutoPayRow = memo(function AutoPayLine({
  edge,
  step,
  availableSats,
  unit,
  symbol,
  stale,
}: {
  edge: HubEdge;
  step: number;
  availableSats: number;
  unit: Unit;
  symbol: boolean;
  stale: boolean;
}) {
  const { on, share } = useAutoPay();
  const { accent } = useAccent();
  const { reduced } = useMotionPrefs();
  const size = useGlyphSize(ROW_GLYPH);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The share under the thumb while it moves, and whether the switch was
  // turned on here: then the thumb grows out to the share, the readout with
  // it, and the grown row is brought into view. A Settings opened with
  // Auto-pay already on is drawn at rest, where it is.
  const [moving, setMoving] = useState<number | null>(null);
  const [turned, setTurned] = useState(false);
  const woke = turned && !reduced;
  const shown = moving ?? share;
  const { frame, onLayout } = useRevealOnOpen(on && turned);

  const save = async (next: { on: boolean; share: number }) => {
    setBusy(true);
    setError('');
    try {
      await setAutoPayPreference(next);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : words.phone.autoPayFailed);
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <HubItem edge={edge} step={step} frame={frame} onLayout={onLayout}>
      <ToggleLine
        glyph={<AutoPayGlyph on={on} size={size} color={accent} />}
        label={words.phone.autoPay}
        accessibilityLabel={words.phone.autoPayLabel}
        value={on}
        disabled={busy}
        error={error}
        onValueChange={async next => {
          // Opened, the thumb grows out from 0 to the share it keeps.
          setTurned(next);
          setMoving(next && !reduced ? 0 : null);
          if (!(await save({ on: next, share }))) setMoving(null);
        }}
      />
      {on ? (
        <RowContent>
          <AutoPayLimit
            shown={shown}
            share={share}
            availableSats={availableSats}
            unit={unit}
            symbol={symbol}
            stale={stale}
            wake={woke}
            onPreview={setMoving}
            onChoose={async next => {
              setMoving(next);
              await save({ on: true, share: next });
              setMoving(null);
            }}
          />
        </RowContent>
      ) : null}
    </HubItem>
  );
});

/** How far the share's figures pop as it lands on a new detent. */
const SHARE_POP = 1.06;

/**
 * Auto-pay's limit: the share and the sats it stands for, the slider, and
 * what it does. The readout is drawn for the eye; a screen reader hears it
 * all as the slider's value.
 */
function AutoPayLimit({
  shown,
  share,
  availableSats,
  unit,
  symbol,
  stale,
  wake,
  onPreview,
  onChoose,
}: {
  shown: number;
  share: number;
  availableSats: number;
  unit: Unit;
  symbol: boolean;
  stale: boolean;
  wake: boolean;
  onPreview: (share: number) => void;
  onChoose: (share: number) => void;
}) {
  const { reduced } = useMotionPrefs();
  const scale = useSharedValue(1);
  const seen = useRef(shown);
  useEffect(() => {
    if (seen.current === shown) return;
    seen.current = shown;
    if (reduced) return;
    scale.set(
      steady(
        withSequence(
          withTiming(SHARE_POP, { duration: durations.tick }),
          withSpring(1, springs.snap),
        ),
      ),
    );
  }, [shown, reduced, scale]);
  const popping = useAnimatedStyle(() => ({
    transform: [{ scale: scale.get() }],
  }));
  const limit = autoPayLimit(availableSats, shown);
  const spoken = useCallback(
    (at: number) =>
      words.phone.autoPaySpoken(at, autoPayLimit(availableSats, at)),
    [availableSats],
  );
  return (
    <>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={styles.limitReadout}
      >
        <Reanimated.View style={[styles.limitShare, popping]}>
          <Text style={styles.limitFigures} maxFontSizeMultiplier={1.6}>
            {words.phone.autoPayShare(shown)}
          </Text>
        </Reanimated.View>
        {shown === 0 ? (
          <Text style={styles.limitWords}>{words.phone.autoPayNothing}</Text>
        ) : (
          <View style={styles.limitSats}>
            <Text style={styles.limitWords}>{words.phone.autoPayUpTo}</Text>
            <Odometer
              sats={limit}
              unit={unit}
              symbol={symbol}
              stale={stale}
              variant="row"
              color={palette.steam}
            />
          </View>
        )}
      </View>
      <ShareSlider
        share={share}
        spoken={spoken}
        wake={wake}
        onPreview={onPreview}
        onChoose={onChoose}
      />
      <Text style={styles.limitNote}>{words.phone.autoPayNote}</Text>
    </>
  );
}

/**
 * Lock device wallet: it acts at once, whatever is open, since it is a way
 * out. Its lock's shackle closes as the finger lands and lifts back if the
 * finger slides away (`useShackle`).
 */
const LockRow = memo(function LockLine({
  edge,
  step,
  onDisconnect,
}: {
  edge: HubEdge;
  step: number;
  onDisconnect: () => void;
}) {
  const { accent } = useAccent();
  const size = useGlyphSize(ROW_GLYPH);
  const shackle = useShackle();
  return (
    <ActionRow
      edge={edge}
      step={step}
      label={words.wallet.lock}
      glyph={<ShackleGlyph size={size} color={accent} shut={shackle.shut} />}
      onPressIn={shackle.pressIn}
      onPressOut={shackle.pressOut}
      onPress={() => {
        shackle.release();
        return onDisconnect();
      }}
    />
  );
});

/**
 * What Erase wallet from this phone opens: the warning, felt as it opens
 * and where a screen reader lands, then the explicit button, behind the app
 * lock when one is on, because it deletes keys and channel state that a
 * phrase alone does not bring back. The lock's prompt is one the app raised
 * (`duringSystemPrompt`), so the warning stays in view behind it. Keep my
 * wallet closes the row, and a screen reader goes back to it.
 */
function ErasePanel({
  onErase,
  onKeep,
}: {
  onErase: () => Promise<void>;
  onKeep: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const e = words.erase;
  useEffect(() => {
    haptics.warning();
  }, []);
  return (
    <>
      <Note tone="warning" focus>
        {e.warning}
      </Note>
      {error ? <Note tone="error">{error}</Note> : null}
      <Action
        label={e.confirm}
        tone="danger"
        glyph="alert"
        busy={busy}
        onPress={async () => {
          if (busy) return;
          setBusy(true);
          setError('');
          try {
            const confirmed = await duringSystemPrompt(() =>
              requireUnlock(e.prompt),
            );
            if (!confirmed) throw new Error(e.unconfirmed);
            await onErase();
          } catch (reason) {
            setError(reason instanceof Error ? reason.message : e.failed);
          } finally {
            setBusy(false);
          }
        }}
      />
      <Link label={e.keep} tone="steam" disabled={busy} onPress={onKeep} />
    </>
  );
}

/**
 * The recovery phrase, which is one item wherever it is drawn.
 *
 * While it is still to be saved it leads the page (`lead`): honey, open,
 * and pinned so, outside the one-row-at-a-time of the rest, with its
 * shield on a honey disc whose halo breathes, and its heading the first on
 * the page. Once the hold confirms it, it moves to the top of the Wallet
 * group as the same item: its wash and outline fade to the plain frame and
 * its lower corners square off over the move, the halo shrinks into the
 * disc, the shield turns to a key and the heading to the row's label, each
 * crossfading where it stands, and what it held drops away. A screen
 * reader goes from the heading it landed on as the hold confirmed to the
 * row it became.
 *
 * As a row it opens in place, as the others do. Its frame and its line are
 * the same views in both places, so nothing is drawn anew as it moves.
 */
const RecoveryItem = memo(function RecoveryLine({
  lead,
  edge,
  step,
  open,
  back,
  onToggle,
  loadPhrase,
  onSaved,
}: {
  lead: boolean;
  edge: HubEdge;
  step: number;
  open: boolean;
  back: boolean;
  onToggle: (id: HubRow) => void;
  loadPhrase: () => Promise<string>;
  onSaved?: () => void;
}) {
  const live = usePaneActive();
  const { reduced } = useMotionPrefs();
  const { accent, soft } = useAccent();
  const size = useGlyphSize(ROW_GLYPH);
  const disc = useGlyphSize(DISC);
  const press = useDip();
  const [landing, setLanding] = useState<PhraseLanding>(null);
  // Whether it has led the page while drawn: once saved, it moves to its
  // row over a move rather than a crossfade, and a screen reader goes on
  // to the row it became.
  const [led, setLed] = useState(lead);
  useEffect(() => {
    if (lead) setLed(true);
  }, [lead]);
  // A row closed forgets where focus was to land, so opening it again
  // moves nothing.
  useEffect(() => {
    if (!lead && !open) setLanding(null);
  }, [lead, open]);
  const heading = useFocus(lead && landing === 'heading');
  const row = useFocus(!lead && (back || led));
  // As a row it is brought into view as it opens; leading, it is already
  // at the top of the page.
  const shown = useRevealOnOpen(!lead && open);
  const usable = live && !lead;
  const r = words.recovery;
  return (
    <HubItem
      edge={edge}
      step={step}
      tone={lead ? 'honey' : 'plain'}
      style={lead ? styles.lead : undefined}
      frame={shown.frame}
      onLayout={shown.onLayout}
    >
      <Pressable
        ref={row}
        accessible={!lead}
        accessibilityRole={lead ? 'none' : 'button'}
        accessibilityLabel={r.heading}
        accessibilityState={{ expanded: !lead && open, disabled: lead }}
        disabled={lead}
        onPressIn={usable ? press.down : undefined}
        onPressOut={usable ? press.up : undefined}
        onPress={
          usable
            ? () => {
                haptics.tick();
                onToggle('recovery');
              }
            : undefined
        }
        style={({ pressed }) => [hubStyles.row, pressed && hubStyles.pressed]}
      >
        <View style={{ width: disc, height: disc }}>
          {lead ? (
            <Reanimated.View
              exiting={haloOut(reduced)}
              style={StyleSheet.absoluteFill}
            >
              <HaloRing disc={disc} />
            </Reanimated.View>
          ) : null}
          <GlyphDisc
            fill={lead ? palette.honeySoft : open ? soft : palette.mocha}
            dip={press.dip}
            duration={led ? durations.move : durations.crossfade}
          >
            <Reanimated.View
              key={lead ? 'shield' : 'key'}
              entering={fadeIn()}
              exiting={fadeOut()}
              style={styles.glyphLayer}
            >
              <Glyph
                name={lead ? 'shieldAlert' : 'key'}
                size={size}
                color={lead ? palette.honey : accent}
              />
            </Reanimated.View>
          </GlyphDisc>
        </View>
        <Reanimated.View
          key={lead ? 'lead' : 'row'}
          entering={fadeIn()}
          exiting={fadeOut()}
          style={hubStyles.words}
        >
          {lead ? (
            <LeadTitle title={r.pending} heading={heading} />
          ) : (
            <Text {...wholeWords(r.heading)} style={hubStyles.label}>
              {r.heading}
            </Text>
          )}
        </Reanimated.View>
        {lead ? null : (
          <Reanimated.View entering={fadeIn()}>
            <Chevron open={open} />
          </Reanimated.View>
        )}
      </Pressable>
      {lead || open ? (
        <RowContent>
          <RecoveryPhraseBody
            loadPhrase={loadPhrase}
            onSaved={lead ? onSaved : undefined}
            landing={landing}
            onLanding={setLanding}
          />
        </RowContent>
      ) : null}
    </HubItem>
  );
});

/** A space a line never breaks at. */
const GLUE = '\u00A0';

/**
 * The app's version and, once the wallet reports it, the engine's, at the
 * foot of the page. Each version is one piece a line never breaks inside
 * (`unbroken`): P12 saw "Engine 0.22.0-" over "portable" at the largest text
 * size. The two sit on one line while they fit and wrap as two, each
 * keeping its words whole and shrinking rather than break one (`wholeWords`),
 * the dot between them kept at the end of the first. A screen reader hears
 * them as the one line they read as. It arrives with the last of the page,
 * and moves with it as rows open above it.
 */
function About({ engine, step }: { engine: string | null; step: number }) {
  const app = words.about.app(unbroken(APP_VERSION));
  const said = engine
    ? `${words.about.app(APP_VERSION)} · ${words.about.engine(engine)}`
    : words.about.app(APP_VERSION);
  const parts = engine
    ? [
        // The dot is glued to the version before it, not counted as a word.
        { text: `${app}${GLUE}·`, fit: wholeWords(app) },
        {
          text: words.about.engine(unbroken(engine)),
          fit: wholeWords(words.about.engine(engine)),
        },
      ]
    : [{ text: app, fit: wholeWords(app) }];
  return (
    <Reanimated.View
      entering={stagger(step)}
      layout={smooth()}
      style={styles.aboutFrame}
    >
      <View
        accessible
        accessibilityRole="text"
        accessibilityLabel={said}
        style={styles.about}
      >
        {parts.map(part => (
          <Text key={part.text} {...part.fit} style={styles.aboutText}>
            {part.text}
          </Text>
        ))}
      </View>
    </Reanimated.View>
  );
}

/**
 * Settings, the one scene that keeps words (REDESIGN.md rule 2), as a
 * grouped hub (REDESIGN.md 6, Settings): the wallet's card on top, then
 * its rows in four groups, Wallet (the recovery phrase, the primary node,
 * the network and its servers), This phone (the app lock, haptics and
 * auto-pay), Funds and exits (emptying the wallet, locking it and erasing
 * it) and Help (diagnostics), and the versions at the foot. Every safety line stays,
 * inside the row it belongs to.
 *
 * A row opens in place, one at a time (`nextOpen`), and what it opens is
 * drawn only while it is open, so Settings arrives light and each row opens
 * fresh. The switches and Lock device wallet act at once and open nothing.
 * What closes itself, Keep my wallet or Keep my channel, closes its row and
 * hands a screen reader back to it.
 *
 * While the recovery phrase still has to be saved, it leads the page in
 * honey, open and pinned. Once the hold confirms it, it slides to the top
 * of the Wallet group, the same item throughout (`RecoveryItem`).
 *
 * A switch that failed comes back to Settings with its reason, which
 * Network & servers holds, so that row opens to show it; a wallet emptying,
 * or one whose emptying has not been confirmed (REDESIGN.md rule 4), opens
 * Empty wallet as the engine says it can empty one, as it was always shown
 * on the page before. Home's tile of a channel on hold opens the page on
 * Channel recovery (`row`), where that is explained and ended.
 *
 * The page is one flat list of keyed items (`hubItems`), each a row of its
 * group's card by where it sits, so an item moves as itself and everything
 * below a row that opens moves with it on one linear transition. The rows
 * that hold nothing of the wallet are drawn again only when what they show
 * changes, so the 12s read draws the card and an open row, and little else.
 *
 * On a test network the page draws in slate wherever it would draw bloom.
 */
export function SettingsScreen({
  snapshot,
  client,
  switchError,
  onDisconnect,
  onRefresh,
  onRead,
  onNetwork,
  onErase,
  backupPending = false,
  onBackupSaved,
  unit = 'sats',
  symbol = false,
  connecting = false,
  refreshing = false,
  stale = false,
  row,
}: {
  snapshot: WalletSnapshot;
  client: WalletAdapter;
  /** Why the last network switch failed. It outlives the screen that ran it. */
  switchError: string;
  onDisconnect: () => void;
  /**
   * Restarts and resyncs the wallet behind the pull to refresh's spinner,
   * for a change that moved it, such as a new primary node.
   */
  onRefresh: () => void;
  /**
   * Reads the wallet again quietly, with no spinner and no resync, for
   * Empty wallet following its progress. `onRefresh` stands in without one.
   */
  onRead?: () => unknown;
  onNetwork: (profile: NetworkProfile, editServers?: boolean) => Promise<void>;
  /** Erase every device wallet from this phone. Device mode only. */
  onErase?: () => Promise<void>;
  /** The recovery phrase has not been confirmed as saved yet. */
  backupPending?: boolean;
  /** The owner held to confirm the phrase is written down. */
  onBackupSaved?: () => void;
  /** The unit the balance is shown in, which Empty wallet's amounts take. */
  unit?: Unit;
  /** Sats are drawn as `₿2,000` (`unitAffixes`). */
  symbol?: boolean;
  /** The engine is still starting, so the figures are the saved ones. */
  connecting?: boolean;
  /** A refresh is under way. */
  refreshing?: boolean;
  /** The balance is too old to spend against. */
  stale?: boolean;
  /** The row it opens on, for what led here (`Scene`). */
  row?: HubRow;
}) {
  // null while the wallet is being asked; '' when it reports no version.
  const [engineVersion, setEngineVersion] = useState<string | null>(null);
  const [drainAvailable, setDrainAvailable] = useState(false);
  // The engine ranks several primaries (coreyphillips/beignet#1924): the
  // Primary node row then lists them. Off, the one-primary panel is unchanged.
  const [primariesAvailable, setPrimariesAvailable] = useState(false);
  const { outcome, run, busy } = useSettingsOutcome();
  useOutcomeFeedback(outcome);

  // The row open now, one at a time, and the row a screen reader goes back
  // to as what it opened closes itself.
  const [open, setOpen] = useState<HubRow | null>(() =>
    switchError ? 'network' : row ?? null,
  );
  const [back, setBack] = useState<HubRow | null>(null);
  const toggle = useCallback((id: HubRow) => {
    setBack(null);
    setOpen(at => nextOpen(at, id));
  }, []);
  const close = useCallback((id: HubRow) => {
    setOpen(at => (at === id ? null : at));
    setBack(id);
  }, []);
  const keepWallet = useCallback(() => close('erase'), [close]);
  const keepChannel = useCallback(() => close('empty'), [close]);
  const loadPhrase = useCallback(() => client.getRecoveryPhrase(), [client]);

  useEffect(() => {
    let active = true;
    // A version label is a courtesy. It must never be able to take Settings
    // down, which is the one screen someone reaches for when things are wrong.
    Promise.resolve()
      .then(() => client.getConfig?.())
      .then(config => {
        if (active) {
          setEngineVersion(config?.engineVersion || '');
          setDrainAvailable(config?.drainAvailable === true);
          setPrimariesAvailable(config?.primariesAvailable === true);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [client]);

  // A switch that failed brings its reason back to Settings, in Network &
  // servers, which opens to show it.
  useEffect(() => {
    if (switchError) setOpen('network');
  }, [switchError]);

  // A drain under way, or one whose start is unconfirmed, opens Empty
  // wallet once, as soon as the engine says it can empty a wallet, unless
  // another row was opened first.
  const drain = drainState(snapshot.activity);
  const drainShown = useRef(false);
  useEffect(() => {
    if (!drainAvailable || !drain || drainShown.current) return;
    drainShown.current = true;
    setOpen(at => at ?? 'empty');
  }, [drainAvailable, drain]);

  async function savePrimary(
    uri: string,
    done: () => void,
    fallbackUri?: string,
  ) {
    await run(words.primary.saving, async () => {
      if (fallbackUri === undefined) await client.updatePrimary(uri);
      else await client.updatePrimary(uri, fallbackUri);
      done();
      onRefresh();
      // The change has committed. Whether the wallet has reconnected to it is a
      // separate question, answered by a fresh read rather than the snapshot
      // this screen rendered with, which still describes the old node. Saying
      // "saved" when it has not reconnected would invite a second change that
      // is not needed.
      let connected = false;
      try {
        const fresh = await client.snapshot();
        connected =
          fresh.primary.connected && fresh.wallet.lfbw?.setup !== 'failed';
      } catch {
        // The change is committed either way; an unreadable snapshot is a
        // warning, never an unsaved setting.
      }
      return connected
        ? { phase: 'success' as const, message: words.primary.updated }
        : { phase: 'warning' as const, message: words.primary.notReconnected };
    });
  }

  async function retry() {
    await run(words.primary.reconnecting, async () => {
      await client.retrySetup();
      onRefresh();
      return { phase: 'success' as const, message: words.primary.retried };
    });
  }

  // The ranked primaries' edits (coreyphillips/beignet#1924). Each asks the
  // engine, then reads the wallet again, so the list on screen is the
  // engine's; whether a new node has connected is answered by a fresh read,
  // as a primary change's is.
  async function addPrimaryEntry(
    uri: string,
    done: () => void,
    fallbackUri?: string,
  ) {
    await run(words.primaries.adding, async () => {
      const policy = await client.addPrimary(
        fallbackUri === undefined ? { uri } : { uri, fallbackUri },
      );
      // A second node brings the fill target: without one every receive
      // would still go to rank 1 while it answers. The field under the list
      // shows it, so it is the owner's to change.
      if (policy.primaries.length >= 2 && policy.thresholdSat == null) {
        try { await client.setPrimariesThreshold(DEFAULT_FILL_TARGET_SATS); }
        catch {
          done();
          onRefresh();
          return { phase: 'warning' as const, message: words.primaries.targetUnconfirmed };
        }
      }
      done();
      onRefresh();
      const added = policy.primaries.find(entry => uri.toLowerCase().startsWith(entry.pubkey.toLowerCase()));
      return added?.connected
        ? { phase: 'success' as const, message: words.primaries.added }
        : {
            phase: 'warning' as const,
            message: words.primaries.addedNotConnected,
          };
    });
  }
  async function removePrimaryEntry(pubkey: string) {
    await run(words.primaries.removing, async () => {
      await client.removePrimary(pubkey);
      onRefresh();
      return { phase: 'success' as const, message: words.primaries.removed };
    });
  }
  // A drop in the list asks for the whole order. The panel keeps the
  // dropped order drawn while the engine is asked, and goes back to the
  // engine's if it refuses, so it is told whether the engine took it.
  async function reorderPrimaryList(order: string[]): Promise<boolean> {
    let saved = false;
    await run(words.primaries.reordering, async () => {
      await client.reorderPrimaries(order);
      saved = true;
      onRefresh();
      return { phase: 'success' as const, message: words.primaries.reordered };
    });
    return saved;
  }
  async function saveThreshold(sats: number) {
    await run(words.primaries.savingThreshold, async () => {
      await client.setPrimariesThreshold(sats);
      onRefresh();
      return {
        phase: 'success' as const,
        message: words.primaries.thresholdSaved,
      };
    });
  }

  const lead = backupPending && !!onBackupSaved;
  const erasable = !!onErase;
  const host = useContext(HostedSettings);
  const hosted = !!host?.receipts;
  const assets = useAssetWalletRow(hosted ? snapshot.wallet.network : null);
  const multipleWallets = !!host && host.wallets.length > 1;
  const recoveryAdapter = useMemo(() => recoveryAdapterOf(client), [client]);
  const [recoveryInfo, setRecoveryInfo] = useState<DetailedRecoveryStatus | null>(null);
  useEffect(() => {
    setRecoveryInfo(null);
  }, [snapshot.wallet.id]);
  useEffect(() => {
    if (!recoveryAdapter) {
      setRecoveryInfo(null);
      return;
    }
    let active = true;
    recoveryAdapter
      .getDetailedRecoveryStatus()
      .then(next => {
        if (active) setRecoveryInfo(next);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [recoveryAdapter, snapshot.wallet.id, snapshot.updatedAt]);
  const channelRecovery = !!recoveryAdapter;
  // A restore that needs its owner comes first in the row, then a channel on
  // hold after a cancelled transfer.
  const hold = holdValue(snapshot.fundingHold);
  const recoveryAttention = recoveryNeedsAttention(recoveryInfo);
  const recoveryHold = recoveryAttention ? null : hold;
  const recoveryValue = recoveryHold
    ? recoveryHold.words
    : !recoveryInfo
    ? undefined
    : recoveryAttention
      ? recoveryInfo.importPending
        ? 'Restoring...'
        : 'Action needed'
      : recoveryInfo.mode === 'quorum'
        ? 'Quorum 2-of-3'
        : recoveryInfo.mode === 'async-remote'
          ? 'Async 2-of-3'
          : recoveryInfo.mode === 'off'
            ? 'Off'
            : 'Peer storage';
  const items = useMemo(
    () =>
      hubItems({
        lead,
        drain: drainAvailable,
        erase: erasable,
        hosted,
        assets,
        multipleWallets,
        channelRecovery,
      }),
    [lead, drainAvailable, erasable, hosted, assets, multipleWallets, channelRecovery],
  );
  const live = answering({ snapshot, connecting, stale });
  const bloom = cardBloom({
    snapshot,
    refreshing,
    connecting,
    stale,
    backupPending,
  });
  const status = cardStatus(snapshot, live);
  const primary = primariesAvailable
    ? primariesWords(snapshot, live)
    : primaryWords(snapshot, live);
  const network = networkWords(snapshot.wallet.network);
  const draining = drainWords(drain);
  // Emptying needs a primary node connected, so the row waits for one,
  // unless a drain is already shown in it or it is open to be closed.
  const primaryUp = primariesAvailable
    ? anyPrimaryConnected(snapshot)
    : snapshot.primary.connected;
  const emptyHeld = (busy || !primaryUp) && !drain && open !== 'empty';

  const drawRow = (item: HubEntry): ReactNode => {
    const at = { edge: item.edge, step: item.step };
    switch (item.row) {
      case 'channelRecovery':
        return recoveryAdapter ? (
          <DisclosureRow
            key="channelRecovery"
            id="channelRecovery"
            {...at}
            glyph="shield"
            tone={recoveryAttention || recoveryHold ? 'honey' : undefined}
            label="Channel recovery"
            value={recoveryValue}
            look={
              recoveryHold
                ? recoveryHold.look
                : recoveryAttention
                ? recoveryInfo?.importPending
                  ? 'working'
                  : 'stopped'
                : recoveryInfo?.mode === 'quorum'
                  ? 'live'
                  : null
            }
            attention={recoveryAttention || !!recoveryHold}
            open={open === 'channelRecovery'}
            back={back === 'channelRecovery'}
            onToggle={toggle}
          >
            {open === 'channelRecovery' ? (
              <View style={styles.stack}>
                <HeldChannel
                  hold={snapshot.fundingHold}
                  adapter={recoveryAdapter}
                  unit={unit}
                  symbol={symbol}
                  onRefresh={onRead ?? onRefresh}
                />
                <ChannelRecoveryPanel
                  adapter={recoveryAdapter}
                  onRefresh={onRead ?? onRefresh}
                />
              </View>
            ) : null}
          </DisclosureRow>
        ) : null;
      case 'switchWallet':
        return host && (
          <DisclosureRow key="switchWallet" id="switchWallet" {...at} glyph="wallet" label="Switch wallet"
            value={snapshot.wallet.name} open={open === 'switchWallet'} onToggle={toggle}>
            {open === 'switchWallet' && <OtherWallets wallets={host.wallets} current={snapshot.wallet.id} onSelect={host.selectWallet} />}
          </DisclosureRow>
        );
      case 'phones':
      case 'assets':
      case 'backups':
      case 'receipts':
        return <HostedRow key={item.row + snapshot.wallet.network + snapshot.wallet.id}
          id={item.row} wallet={snapshot.wallet} {...at} />;
      case 'recovery':
        return (
          <RecoveryItem
            key="recovery"
            lead={item.kind === 'lead'}
            {...at}
            open={open === 'recovery'}
            back={back === 'recovery'}
            onToggle={toggle}
            loadPhrase={loadPhrase}
            onSaved={onBackupSaved}
          />
        );
      case 'primary':
        return (
          <DisclosureRow
            key="primary"
            id="primary"
            {...at}
            glyph="bolt"
            label={
              primariesAvailable
                ? words.primaries.heading
                : words.primary.heading
            }
            value={primary.words}
            look={primary.look}
            attention={primary.attention}
            said={primary.said}
            pip={primary.attention}
            open={open === 'primary'}
            back={back === 'primary'}
            onToggle={toggle}
          >
            {open === 'primary' ? (
              primariesAvailable ? (
                <PrimariesPanel
                  snapshot={snapshot}
                  feedback={<Outcome outcome={outcome} />}
                  busy={busy}
                  unit={unit}
                  symbol={symbol}
                  onAdd={addPrimaryEntry}
                  onEdit={savePrimary}
                  onRemove={removePrimaryEntry}
                  onReorder={reorderPrimaryList}
                  onThreshold={saveThreshold}
                  onRetry={retry}
                />
              ) : (
                <PrimaryPanel
                  snapshot={snapshot}
                  outcome={outcome}
                  busy={busy}
                  onSave={savePrimary}
                  onRetry={retry}
                />
              )
            ) : null}
          </DisclosureRow>
        );
      case 'network':
        return (
          <DisclosureRow
            key="network"
            id="network"
            {...at}
            glyph="chain"
            label={words.wallet.servers}
            accessibilityLabel={words.wallet.serversLabel}
            value={network.words}
            look={network.look}
            said={network.said}
            open={open === 'network'}
            back={back === 'network'}
            onToggle={toggle}
          >
            {open === 'network' ? (
              <NetworkPanel
                snapshot={snapshot}
                busy={busy}
                switchError={switchError}
                onNetwork={onNetwork}
              />
            ) : null}
          </DisclosureRow>
        );
      case 'autopay':
        return (
          <AutoPayRow
            key="autopay"
            {...at}
            availableSats={snapshot.balance.availableSats}
            unit={unit}
            symbol={symbol}
            stale={stale}
          />
        );
      case 'empty':
        return (
          <DisclosureRow
            key="empty"
            id="empty"
            {...at}
            glyph="send"
            tone="honey"
            label={words.empty.link}
            value={draining?.words}
            look={draining?.look}
            attention={draining?.attention}
            said={draining?.said}
            disabled={emptyHeld}
            open={open === 'empty'}
            back={back === 'empty'}
            onToggle={toggle}
          >
            {open === 'empty' ? (
              <EmptyWallet
                key={snapshot.wallet.id}
                client={client}
                snapshot={snapshot}
                disabled={busy || !primaryUp}
                onRead={onRead ?? onRefresh}
                unit={unit}
                symbol={symbol}
                onClose={keepChannel}
              />
            ) : null}
          </DisclosureRow>
        );
      case 'leave':
        return <LockRow key="leave" {...at} onDisconnect={onDisconnect} />;
      case 'erase':
        return (
          <DisclosureRow
            key="erase"
            id="erase"
            {...at}
            glyph="alert"
            tone="radish"
            danger
            label={words.erase.link}
            open={open === 'erase'}
            back={back === 'erase'}
            onToggle={toggle}
          >
            {open === 'erase' && onErase ? (
              <ErasePanel onErase={onErase} onKeep={keepWallet} />
            ) : null}
          </DisclosureRow>
        );
      case 'diagnostics':
        return (
          <DisclosureRow
            key="diagnostics"
            id="diagnostics"
            {...at}
            glyph="gauge"
            label={words.diagnostics.heading}
            accessibilityHint={words.diagnostics.hint}
            open={open === 'diagnostics'}
            back={back === 'diagnostics'}
            onToggle={toggle}
          >
            {open === 'diagnostics' ? (
              <DiagnosticsPanel client={client} />
            ) : null}
          </DisclosureRow>
        );
      default:
        return null;
    }
  };

  const drawItem = (entry: HubEntry): ReactNode => {
    switch (entry.kind) {
      case 'card':
        return (
          <WalletCard
            key="card"
            name={snapshot.wallet.name}
            network={snapshot.wallet.network}
            {...bloom}
            live={live}
            status={status.words}
            look={status.look}
            said={cardWords({ snapshot, live })}
            step={entry.step}
          />
        );
      case 'header':
        return (
          <GroupHeader
            key={entry.key}
            title={GROUP_TITLES[entry.group!]}
            tone={entry.group === 'funds' ? 'honey' : 'plain'}
            step={entry.step}
          />
        );
      case 'about':
        return <About key="about" engine={engineVersion} step={entry.step} />;
      default:
        return drawRow(entry);
    }
  };

  return (
    <SettingsNetwork network={snapshot.wallet.network}>
      <View>{items.map(drawItem)}</View>
    </SettingsNetwork>
  );
}

const styles = StyleSheet.create({
  stack: { gap: space.md },
  // Auto-pay's limit: the share and its sats on one line that wraps at
  // large text, the share's figures large and tabular.
  limitReadout: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    columnGap: space.sm,
  },
  limitShare: { transformOrigin: '0% 50%' },
  limitFigures: {
    ...type.title,
    color: palette.cream,
    fontVariant: ['tabular-nums'],
  },
  limitSats: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xxs,
  },
  limitWords: { ...type.body, color: palette.steam },
  limitNote: { ...type.caption, color: palette.steam },
  // The recovery phrase to save sits apart from the card above it; as a
  // row it joins its group.
  lead: { marginTop: space.md },
  glyphLayer: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // A row that waits for the phone to say what it offers keeps its place.
  aboutFrame: { marginTop: space.lg },
  // One line while both fit, centred; past that each takes a line.
  about: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    columnGap: space.xxs,
  },
  aboutText: {
    ...type.meta,
    color: palette.steam,
    textAlign: 'center',
    flexShrink: 1,
  },
});
