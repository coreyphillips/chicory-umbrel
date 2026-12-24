import React, { useCallback, useEffect, useState } from 'react';
import type { ReactNode, Ref } from 'react';
import {
  PixelRatio,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import type { HostInstance, LayoutChangeEvent } from 'react-native';
import Reanimated, {
  cancelAnimation,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import type {
  EntryAnimationsValues,
  EntryExitAnimationFunction,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Network } from '@beignet/wallet-core';
import { copy } from '../../design/copy';
import { Glyph } from '../../design/glyphs';
import { palette } from '../../design/palette';
import { Bloom } from '../../glyphs/Bloom';
import { Whisper } from '../../glyphs/Whisper';
import { useFocus } from '../../motion/focus';
import { fadeIn, fadeOut, riseIn, stagger } from '../../motion/presets';
import { curves, durations, overlap, springs } from '../../motion/tokens';
import { useMotionPrefs } from '../../motion/useMotionPrefs';
import { motionReduced } from '../../services/motion';
import {
  activityWidth,
  useDesktopLayout,
} from '../../../../platform/browserLayout';
import {
  DAY_HEIGHT,
  FILTERS,
  NOTE_GAP,
  ROW_GAP,
  ROW_HEIGHT,
  ROW_RING,
} from '../activity/model';
import { BAR_HEIGHT, GRIP_HEIGHT } from '../activity/sheet';
import { StillGround } from '../home/Backdrop';
import { BACKUP_TILE_ROOM } from '../home/BackupTile';
import { isTestNetwork } from '../home/visual';
import {
  HERO_MAX_SCALE,
  HOME,
  TIGHT_HOME,
  tightHome,
  PANE_SETTLE_MS,
  STATUS_ROW,
  heroBox,
  stops,
} from '../../stage/layout';
import { CORNER_REACH, CORNER_TARGET } from '../../stage/panes/CornerControl';
import {
  desktopStyles,
  HEADING_GAP,
  headingLeft,
} from '../../stage/panes/desktopStyles';
import type { Rect } from '../../stage/scene';
import { radius, space, type as typography } from '../../theme';
import { takeHandOff } from './handoff';
import { GlyphButton, useRunning } from './parts';
import { bloomTone, flightFrom, SIZES, WAVE } from './visual';

/**
 * The wallet page before its first figures, drawn as the canvas will be and
 * where the canvas will be (REDESIGN.md 6, loading): the ground, the mark in
 * the status row, husk blocks the size of the balance's figures breathing in
 * a wave where it will stand, the vessel's pill under them, the actions as
 * dim discs that cannot be used yet, and the history as skeleton rows under
 * their days. On the desktop the history is the panel at the right, under
 * its own heading and filters; elsewhere it is the sheet at its home stop.
 * Every part sits where the canvas draws its own, from the same measures
 * (`HOME`, `stops`, `STATUS_ROW`, `desktopStyles`), so the live canvas that
 * replaces it builds in over it without anything jumping (R-3).
 *
 * The cog stands where the canvas's will, with the lock beside it, since a
 * wallet that never answers must still be closable, so nothing the wallet is
 * still doing disables it. On the desktop the sidebar's Settings is the cog,
 * and the lock takes the place of the canvas's eye. A recovery phrase still
 * to save puts its `tile` beside the mark, where the canvas puts it. The
 * wallet's `name` is only spoken, as the canvas leaves it to Settings.
 *
 * Like the canvas it runs edge to edge, under the system bars, and keeps its
 * content clear of them itself.
 *
 * A wallet chosen in the picker a moment ago brings its mark with it: the
 * mark flies from that row to the status row, still chasing, and comes to
 * rest as it lands (R-2).
 */
export function OpeningWallet({
  name,
  network,
  onDisconnect,
  onNetwork,
  tile,
}: {
  name?: string;
  network: Network;
  onDisconnect: () => void;
  onNetwork: () => void;
  /** The shield tile of a recovery phrase still to save, if one is. */
  tile?: ReactNode;
}) {
  const { reduced } = useMotionPrefs();
  // Taken once, as the page mounts; a hand-off is only good for one arrival.
  const [origin] = useState(takeHandOff);
  const flying = !!origin && !reduced;
  const [landed, setLanded] = useState(!flying);
  useEffect(() => {
    if (landed) return;
    const settle = setTimeout(() => setLanded(true), PANE_SETTLE_MS);
    return () => clearTimeout(settle);
  }, [landed]);
  const focus = useFocus();
  const insets = useSafeAreaInsets();
  const desktop = useDesktopLayout();
  // Measured, as the canvas is: the sidebar and any banner over the page
  // take from the window. The window stands in until the first layout.
  const { width: windowWidth, height: windowHeight, fontScale } =
    useWindowDimensions();
  const [measured, setMeasured] = useState({ width: 0, height: 0 });
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setMeasured({ width, height });
  }, []);
  const height = measured.height || windowHeight;
  const sideWidth = desktop
    ? activityWidth(measured.width || windowWidth)
    : 0;
  const at = stops(height, insets);
  const belowStatus = insets.top + STATUS_ROW;
  const homeHeight = (desktop ? height : at.home) - belowStatus;
  const tight = tightHome(homeHeight);
  const test = isTestNetwork(network);
  const [page] = useState(() => ({
    ground: fadeIn(),
    entering: riseIn(overlap.rise, flying ? 0 : overlap.enterDelay),
    // It leaves as the canvas builds in over it, fading in place: a page
    // that shrank or moved as it went would not line up with what replaces
    // it.
    exiting: fadeOut(),
  }));
  const lock = (
    <GlyphButton
      glyph="lock"
      size={SIZES.cog}
      label={copy.phase.lockDevice}
      onPress={onDisconnect}
    />
  );
  return (
    <Reanimated.View
      entering={page.ground}
      exiting={page.exiting}
      onLayout={onLayout}
      style={[
        styles.page,
        { marginLeft: insets.left, marginRight: insets.right },
      ]}
    >
      <StillGround test={test} />
      <Reanimated.View entering={page.entering} style={styles.page}>
        <View
          style={[
            styles.status,
            { paddingTop: insets.top, height: belowStatus },
          ]}
        >
          <View style={styles.identity}>
            <View style={styles.mark}>
              <Reanimated.View
                entering={origin && flying ? arriveFrom(origin) : undefined}
              >
                <Bloom
                  size={SIZES.mark}
                  tone={bloomTone(network)}
                  mode={landed ? 'still' : 'chase'}
                  accessibilityLabel={name || copy.phase.yourWallet}
                />
              </Reanimated.View>
            </View>
            {test ? (
              <Glyph name="flask" size={14} color={palette.slate} />
            ) : null}
            {tile}
          </View>
        </View>
        {desktop ? (
          <View
            style={[
              desktopStyles.heading,
              {
                left: headingLeft(test, tile ? BACKUP_TILE_ROOM : 0),
                right: sideWidth + HEADING_GAP,
              },
            ]}
          >
            <Text style={desktopStyles.title}>Overview</Text>
            <View style={desktopStyles.control}>{lock}</View>
          </View>
        ) : (
          <View style={[styles.corner, { top: insets.top }]}>
            {lock}
            <GlyphButton
              glyph="cog"
              size={SIZES.cog}
              label={copy.phase.changeNetwork}
              onPress={onNetwork}
            />
          </View>
        )}
        <View
          style={[
            styles.home,
            { top: belowStatus, height: homeHeight, right: sideWidth },
          ]}
        >
          <View style={styles.stack}>
            <View style={[styles.middle, tight && { gap: TIGHT_HOME.gap }]}>
              <Wave
                ref={focus}
                label={copy.phase.opening}
                height={heroBox(fontScale, PixelRatio.get(), tight)}
                scale={
                  Math.min(fontScale, HERO_MAX_SCALE) *
                  (tight ? TIGHT_HOME.figureSize / HERO_SIZE : 1)
                }
              />
              <View style={styles.vessel} />
            </View>
            <View
              style={[
                styles.bar,
                tight && {
                  paddingTop: TIGHT_HOME.rowTop,
                  paddingBottom: TIGHT_HOME.rowBottom,
                },
              ]}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              {ACTIONS.map(({ glyph, disc, size, primary }) => (
                <View key={glyph} style={styles.slot}>
                  <View
                    style={[
                      styles.action,
                      disc,
                      primary && {
                        backgroundColor: test
                          ? palette.slateSoft
                          : palette.bloomSoft,
                      },
                    ]}
                  >
                    <Glyph name={glyph} size={size} color={palette.dust} />
                  </View>
                </View>
              ))}
            </View>
          </View>
        </View>
        <View
          style={
            desktop
              ? [desktopStyles.activity, styles.clip, { width: sideWidth }]
              : [styles.sheet, styles.clip, { top: at.home }]
          }
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {desktop ? (
            <>
              <View style={desktopStyles.activityHeader}>
                <Text style={desktopStyles.title}>Activity</Text>
                <Text style={desktopStyles.caption}>Payments & requests</Text>
              </View>
              <View style={styles.filters}>
                {FILTERS.map(({ glyph }) => (
                  <View key={glyph} style={styles.filter}>
                    <Glyph name={glyph} size={18} color={palette.bark} />
                  </View>
                ))}
                <View style={styles.spacer} />
                <View style={styles.filter}>
                  <Glyph name="search" size={20} color={palette.bark} />
                </View>
              </View>
            </>
          ) : (
            <View style={styles.grip}>
              <View style={styles.grabber} />
            </View>
          )}
          <View style={styles.rows}>
            {HISTORY.map((entry, index) => (
              <Reanimated.View key={index} entering={stagger(index)}>
                {'day' in entry ? (
                  <View style={styles.day}>
                    <View style={[styles.small, { width: entry.day }]} />
                  </View>
                ) : (
                  <SkeletonRow {...entry} />
                )}
              </Reanimated.View>
            ))}
          </View>
        </View>
      </Reanimated.View>
    </Reanimated.View>
  );
}

/** A payment's row: its ring, its amount over its note, its time and rail. */
function SkeletonRow({ amount, note }: { amount: number; note: number }) {
  return (
    <View style={styles.row}>
      <View style={styles.ringBox}>
        <View style={styles.ring} />
      </View>
      <View style={styles.lines}>
        <View style={styles.figureLine}>
          <View style={[styles.figure, { width: amount }]} />
        </View>
        <View style={styles.metaLine}>
          <View style={[styles.small, { width: note }]} />
        </View>
      </View>
      <View style={styles.side}>
        <View style={styles.metaLine}>
          <View style={[styles.small, styles.time]} />
        </View>
        <View style={styles.rail} />
      </View>
    </View>
  );
}

/**
 * The action row as Home draws it, Send, Scan and Receive, dimmed: there, so
 * the page reads as the wallet, and plainly not yet of use. Each disc and
 * glyph is the size Home's circle draws.
 */
const ACTIONS = (
  [
    ['send', HOME.circle, 24],
    ['scan', HOME.row, 30],
    ['receive', HOME.circle, 24],
  ] as const
).map(([glyph, disc, size]) => ({
  glyph,
  disc: { width: disc, height: disc, borderRadius: disc / 2 },
  size,
  primary: glyph === 'scan',
}));

/** How much the mark lifts as it leaves the picker row. */
const LIFT = 1.25;

/**
 * The mark leaving the picker row it was chosen on: it lifts as it lets go,
 * then settles into the status row on the pane spring.
 */
function arriveFrom(origin: Rect): EntryExitAnimationFunction {
  return (values: EntryAnimationsValues) => {
    'worklet';
    const flight = flightFrom(origin, {
      x: values.targetGlobalOriginX,
      y: values.targetGlobalOriginY,
      width: values.targetWidth,
      height: values.targetHeight,
    });
    return {
      initialValues: {
        transform: [
          { translateX: flight.dx },
          { translateY: flight.dy },
          { scale: flight.scale },
        ],
      },
      animations: {
        transform: [
          { translateX: withSpring(0, springs.pane) },
          { translateY: withSpring(0, springs.pane) },
          {
            scale: withSequence(
              withTiming(flight.scale * LIFT, {
                duration: durations.tick,
                easing: curves.enter,
              }),
              withSpring(1, springs.pane),
            ),
          },
        ],
      },
    };
  };
}

/**
 * The history as the list will draw it, days over their payments, in the
 * widths a day, an amount and a note usually run to.
 */
const HISTORY: ReadonlyArray<
  { day: number } | { amount: number; note: number }
> = [
  { day: 44 },
  { amount: 86, note: 70 },
  { day: 76 },
  { amount: 62, note: 86 },
  { amount: 76, note: 94 },
  { day: 56 },
  { amount: 72, note: 64 },
  { amount: 84, note: 82 },
];
const FIGURES = Array.from({ length: WAVE.figures }, (_, i) => i);
/** The size the balance's figures are set at when there is room. */
const HERO_SIZE = typography.hero.fontSize;

/** Where a block rests when the wave cannot run: a still, dim row. */
const STILL = 0.4;

/**
 * Husk blocks in place of the balance's figures, breathing one after
 * another, which is the whole of the wait: a screen reader hears it as busy,
 * and a long press whispers it. It stands in the balance's own box, `height`
 * tall, its blocks drawn at `scale` of the full hero size. When the figures
 * arrive the blocks shrink away as the digits roll in (R-3).
 */
function Wave({
  ref,
  label,
  height,
  scale,
}: {
  ref?: Ref<HostInstance>;
  label: string;
  height: number;
  scale: number;
}) {
  const running = useRunning(true);
  return (
    <Whisper label={label}>
      <Reanimated.View
        ref={ref}
        exiting={shrinkOut()}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={label}
        accessibilityState={{ busy: true }}
        style={[styles.wave, { height }]}
      >
        {FIGURES.map(index => (
          <WaveFigure
            key={index}
            index={index}
            scale={scale}
            running={running}
          />
        ))}
      </Reanimated.View>
    </Whisper>
  );
}

function shrinkOut(): EntryExitAnimationFunction {
  const reduced = motionReduced();
  return () => {
    'worklet';
    const config = {
      duration: reduced ? durations.crossfade : durations.exit,
      easing: curves.exit,
      reduceMotion: ReduceMotion.Never,
    };
    return {
      initialValues: { opacity: 1, transform: [{ scale: 1 }] },
      animations: {
        opacity: withTiming(0, config),
        transform: [{ scale: withTiming(reduced ? 1 : 0.3, config) }],
      },
    };
  };
}

function WaveFigure({
  index,
  scale,
  running,
}: {
  index: number;
  scale: number;
  running: boolean;
}) {
  const breath = useSharedValue(STILL);
  useEffect(() => {
    if (!running) {
      cancelAnimation(breath);
      breath.set(withTiming(STILL, { duration: durations.crossfade }));
      return;
    }
    breath.set(0);
    breath.set(
      withDelay(
        index * WAVE.step,
        withRepeat(
          withTiming(1, { duration: durations.pulse / 2, easing: curves.sine }),
          -1,
          true,
        ),
      ),
    );
    return () => cancelAnimation(breath);
  }, [running, index, breath]);
  const style = useAnimatedStyle(() => ({
    opacity: 0.35 + 0.65 * breath.get(),
    transform: [{ scale: 0.94 + 0.06 * breath.get() }],
  }));
  const gap =
    index === 0 ? 0 : index === WAVE.figures - 3 ? WAVE.group : WAVE.gap;
  return (
    <Reanimated.View
      style={[
        styles.block,
        {
          width: WAVE.width * scale,
          height: WAVE.height * scale,
          marginLeft: gap * scale,
          borderRadius: radius.sm * scale,
        },
        style,
      ]}
    />
  );
}

/** The mark's touch target in the status row, as the canvas's. */
const MARK_TARGET = 48;
/** How tall the bars standing in for the small text are. */
const SMALL = 8;
/** The circle StatusRing draws in a row, across its stroke. */
const RING = 32.5;

const styles = StyleSheet.create({
  page: { ...StyleSheet.absoluteFill },
  // The status row, as the canvas's: the mark's target hangs its petals at
  // the page edge.
  status: {
    paddingLeft: space.xl - (MARK_TARGET - SIZES.mark) / 2,
    flexDirection: 'row',
    alignItems: 'center',
  },
  identity: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
  },
  mark: {
    width: MARK_TARGET,
    height: MARK_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Where the canvas's corner control stands, its glyph on the same spot.
  corner: {
    position: 'absolute',
    right: space.xl - CORNER_REACH + (CORNER_TARGET - SIZES.cog) / 2,
    height: STATUS_ROW,
    flexDirection: 'row', alignItems: 'center', gap: space.xs,
  },
  // Home's pane, laid out as Home lays it out.
  home: { position: 'absolute', left: 0 },
  stack: {
    flex: 1,
    paddingHorizontal: HOME.edge,
    maxWidth: 640,
    width: '100%',
    alignSelf: 'center',
  },
  middle: { flex: 1, justifyContent: 'center', gap: HOME.gap },
  wave: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  block: { backgroundColor: palette.husk },
  vessel: {
    height: HOME.vessel,
    marginHorizontal: HOME.vesselInset,
    borderRadius: radius.round,
    backgroundColor: palette.husk,
  },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-evenly',
    paddingBottom: HOME.rowBottom,
  },
  slot: {
    height: HOME.row,
    alignItems: 'center',
    justifyContent: 'center',
  },
  action: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: palette.husk,
    backgroundColor: palette.mocha,
  },
  // The sheet at its home stop, full bleed, as the canvas's.
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: radius.pane,
    borderTopRightRadius: radius.pane,
    backgroundColor: palette.espresso,
  },
  clip: { overflow: 'hidden' },
  grip: {
    height: GRIP_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  grabber: {
    width: 36,
    height: 4,
    borderRadius: radius.round,
    backgroundColor: palette.husk,
  },
  // The filter bar, as the list draws it over the desktop's panel.
  filters: {
    height: BAR_HEIGHT,
    paddingHorizontal: space.xl,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xxs,
  },
  filter: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  spacer: { flex: 1 },
  rows: {
    paddingHorizontal: space.xl,
    maxWidth: 640,
    width: '100%',
    alignSelf: 'center',
  },
  // The bar stands on the middle of the day's one line of text.
  day: {
    height: DAY_HEIGHT,
    paddingTop: space.md + (typography.micro.lineHeight - SMALL) / 2,
  },
  row: {
    height: ROW_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: ROW_GAP,
  },
  // StatusRing draws its circle a little inside its box.
  ringBox: {
    width: ROW_RING,
    height: ROW_RING,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: {
    width: RING,
    height: RING,
    borderRadius: RING / 2,
    borderWidth: 2.5,
    borderColor: palette.husk,
  },
  lines: { flex: 1, gap: NOTE_GAP },
  figureLine: { height: typography.row.lineHeight, justifyContent: 'center' },
  metaLine: { height: typography.meta.lineHeight, justifyContent: 'center' },
  figure: { height: 12, borderRadius: radius.sm, backgroundColor: palette.husk },
  small: { height: SMALL, borderRadius: radius.sm, backgroundColor: palette.husk },
  side: { alignItems: 'flex-end', gap: space.xxs },
  time: { width: 50 },
  rail: {
    width: 14,
    height: 14,
    borderRadius: 7,
    transform: [{ scale: 0.6 }],
    backgroundColor: palette.husk,
  },
});
