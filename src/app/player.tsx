/**
 * The player: the strip that floats over the page (ADR 0020).
 *
 * Ten decisions are in here and every one of them is in that ADR and its design
 * file. The ones this file is the whole of:
 *
 * - **It floats, and never pushes the page.** It is absolutely positioned over the
 *   document, so the text does not reflow when it appears, disappears, collapses or
 *   expands. The price is that it covers the last few lines, and the price of
 *   *that* is `onHeight` below: the centring has to know how much is covered, and
 *   the number changes when the player collapses (ADR 0011, ADR 0020).
 * - **It never scrolls, and a drag on it moves nothing** (#312). When it needs
 *   more room, at the largest text sizes or with notes, it grows, up to the
 *   bottom of the navigation bar. Only when even that is not enough do the
 *   notes, and only the notes, scroll; the controls never move under a finger.
 *   It was one scroll view capped at 75 % of the window until #312, and React
 *   Native's `alwaysBounceVertical`, on by default, bounced it at every size.
 * - **There is no progress bar**, and the design file is the argument. On the
 *   owner's novel — one file, two thousand chapters — a bar would answer "how far
 *   through am I" with a number too small to read and destroy the reading position
 *   if it were dragged. Tapping a sentence and the contents list replace it.
 * - **Collapsing leaves the Reading Button and nothing else**, and takes the
 *   navigation bar with it (#67, ADR 0048). Pressing the button brings the player
 *   and the bar back and never plays or pauses; an explicit Pause still
 *   re-opens both. It was the player's own Play/Pause until #67, chosen so that
 *   someone reaching out to stop the reading always had a button to press; the
 *   button is still always there, so that is kept, and stopping from collapsed
 *   now takes two presses instead of one (`reading-button.tsx`).
 * - **A or M says whether the page follows the reading** (#71, ADR 0050), in the
 *   place left free for it beside the Voice name, drawn as Zotero-TTS draws it.
 *   **A** is a mark and nothing else: a tap on it does nothing. **M** is the one
 *   button that brings the page back to the reading without starting it (#53).
 *   Collapsed to the Reading Button, neither is shown, because collapsed the
 *   page only follows.
 * - **It is a card that floats clear of the home bar** (#325, #326, after the
 *   owner's reference, Speechify): normally `CARD_MARGIN` in from the usable
 *   sides, with bounded clearance reduction to recover a compact row (#348).
 *   Its bottom edge is `playerBottomGap` above the window bottom, rounded on all four
 *   corners, so nothing of it lies over the phone's home bar and no control's
 *   touch area reaches it. Two rows at the default size: the head, with the
 *   Tap Lock beside A or M and the Sleep Timer beside the collapse arrow, and
 *   the transport. The head row is drawn 32 points tall and its controls keep
 *   44-point touch areas by a negative margin on the row (React Native never
 *   lets a `hitSlop` reach past the parent's bounds, and the row is the
 *   parent). On an iPhone 16 Pro at the default size the card is 102 points
 *   tall and stands 20 above the bottom: 122 points of the page, against 184
 *   for the first version with a row of its own for the lock and the timer,
 *   and 134 before either existed. On a phone in landscape the Voice name
 *   gives way to one row of controls whenever the usable width allows (#748).
 *
 * Transport icons share their visual language with Zotero-TTS (design 0026).
 */

import { Group, Host, Popover, RNHostView } from '@expo/ui/swift-ui';
import { frame } from '@expo/ui/swift-ui/modifiers';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type LayoutChangeEvent, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MAX_STEPPER_RATE, MIN_STEPPER_RATE, snapRate, stepRate } from '../playback';

import { INK, useAccent, useBorders } from './controls';
import { Icon, type IconName } from './icon';
import { LAYOUT_WIDTH } from './layout-widths';
import { LoadingSpinner } from './loading-spinner';
import { CARD_PADDING, CARD_RADIUS_BOTTOM, CARD_RADIUS_TOP, cardWidth, ICON_TARGET, landscapePlayerLayout,
  PLAY_TARGET, playerBottomGap, playerLayout, TRANSPORT_END } from './player-layout';
import { LANDSCAPE_BUTTON_HEIGHT } from './reader-landscape';
import { READING_BUTTON_PLACE, ReadingButton } from './reading-button';
import { type AppSettings, PROVIDER_LABELS } from './settings';
import type { SleepChoice } from './sleep-timer';
import { SleepTimerButton } from './sleep-timer-button';
import { TEXT, TEXT_EMPHASIZED } from './text-styles';
import type { SkipTarget } from './use-reading';
import type { SleepTimerState } from './use-sleep-timer';

/**
 * The open player's padding above and below its rows: part of the height the
 * Line Position is measured above (`onOpenHeight`), with the gap under the
 * card (`playerBottomGap`, #325). Close to equal, so the head row's marks sit
 * as far from the card's top as Play does from its bottom.
 */
const PLAYER_PADDING_TOP = 6;
const PLAYER_PADDING_BOTTOM = CARD_PADDING;

/**
 * How a held stepper button repeats, and why it is not simply "fast".
 *
 * Every rate change re-sends the whole Word Timing array to the WebView, scaled by
 * the new rate (`engine.setRate` → `cue` + `correct`), so the repeat cadence is a
 * message cadence on the bridge that ADR 0005 is about. It is held at eight a
 * second, which is the order of a word's own cadence and the most that rule
 * tolerates; what grows instead is the **number of steps each repeat takes**, which
 * is exactly what `stepRate`'s count parameter exists for ("a caller that coalesces
 * a burst of presses passes the count").
 *
 * So holding is slow enough to land on a value for the first second and then covers
 * the range: 0.50 to 4.00 is seventy steps, which is `8 + (70 - 8) / 3` repeats,
 * about three seconds.
 */
const HOLD_DELAY_MS = 350;
const HOLD_INTERVAL_MS = 120;
const HOLD_FINE_REPEATS = 8;
const HOLD_COARSE_STEPS = 3;

export interface PlayerProps {
  settings: AppSettings;
  /** A playing Reading can stay mounted behind the Library. */
  shown?: boolean;
  playing: boolean;
  buffering?: boolean;
  phoneLandscape?: boolean;
  /**
   * Whether the player is down to its one button.
   *
   * Held by the screen rather than in here, beside the two sheets' visibility, for
   * one reason: **pausing re-opens the player**, and the pause is the screen's. A
   * state that lived in here would have to be told about a pause that happened
   * anywhere else.
   */
  collapsed: boolean;
  onCollapsed(collapsed: boolean): void;
  /**
   * Whether Play can do anything at all. False disables it and the skips, exactly
   * as the desktop plugin's own player disables its five "only when no session is
   * open" — never at a document boundary, where ADR 0020 records that Zotero's
   * popup carries no disabled state on any of the five and the ends re-speak
   * instead.
   */
  enabled: boolean;
  /**
   * The Voice in use as the Provider describes it — its own name and its locale —
   * or null until a list holding it has been asked for. See `voiceLine`.
   */
  voiceInUse: { label: string; locale: string } | null;
  /**
   * What the player says when attention is needed, in the words of whatever said it.
   * Never swallowed (philosophy rule 1).
   *
   * `attention` and not one style for all of them: the screen that builds this list
   * already knows which of them is a failure and which is a statement of fact —
   * `ReadingStatus` keeps a resume that worked out of `note` precisely so — and
   * painting both in the attention colour threw that away, so a book that came back
   * to the right sentence said so in the colour of an error
   * (notes/NOTES_2026-09-20.md, 07:27).
   */
  notes: readonly { said: string; attention: boolean }[];
  onPlay(): void;
  onPause(): void;
  onSkip(target: SkipTarget): void;
  onRate(rate: number): void;
  onContents(): void;
  onVoices(): void;
  /**
   * Whether the page follows the reading (**A**) or the owner is browsing (**M**),
   * as the renderer last said (#71).
   */
  following: boolean;
  /** M: bring the page back to the reading and follow it again, without starting it (#71, #53). */
  onReturn(): void;
  /**
   * How tall the player is, in points — the height it is covering at the bottom of
   * the page.
   *
   * The centring's input (ADR 0011, ADR 0020). It is the height of the **band** the
   * player occupies rather than the area it paints: collapsed, the button sits at
   * one end of a band that is mostly clear, and the centring aims at a scalar. The
   * error that costs is one button's height of extra margin at the bottom, in the
   * direction that keeps the spoken sentence visible.
   */
  onHeight(height: number): void;
  /**
   * How tall the player is when it is **open and has nothing to say**, in points:
   * its controls, padding and border, without the notes above them (#71).
   *
   * The Line Position is measured above this rather than above `onHeight`'s
   * band, which grows with every note and shrinks to one button when collapsed
   * (ADR 0050). Measured from the controls themselves, so it is reported only
   * when they change. A turn while collapsed still needs the new reference
   * height, so showing the controls again keeps the same Line Position.
   */
  onOpenHeight(height: number): void;
  /**
   * How tall the navigation bar over the top of the page is, in points: the open
   * player grows no higher than its bottom (#312). The bar is always shown while
   * the player is open (#67), so this is never a bar that is not there.
   */
  barHeight: number;
  /** A touch on the Player interrupts a pair of taps on the page (#555). */
  onTouchStart?(): void;
  /** The Tap Lock (#325): whether a tap on the page can choose a sentence. */
  tapLock: boolean;
  onTapLock(on: boolean): void;
  /** The Sleep Timer (#326), as `useSleepTimer` holds it. */
  sleep: SleepTimerState;
  /** Whether the Document has Contents rows, so `When Current Chapter Ends` is offered. */
  chapterOffered: boolean;
  onSleep(choice: SleepChoice | null): void;
}

/**
 * A known name survives leaving the reader; internal ids are never a caption.
 * Without a Voice no Provider was chosen, so none is named (#103).
 */
function voiceLine(settings: AppSettings, inUse: { label: string; locale: string } | null): string {
  if (!settings.voice) return 'Choose a Voice';
  const provider = PROVIDER_LABELS[settings.provider];
  if (!inUse) return `${provider} · Voice`;
  return inUse.label;
}

export function Player({
  settings,
  shown = true,
  playing,
  buffering = false,
  phoneLandscape = false,
  collapsed,
  onCollapsed,
  enabled,
  voiceInUse,
  notes,
  onPlay,
  onPause,
  onSkip,
  onRate,
  onContents,
  onVoices,
  following,
  onReturn,
  onHeight,
  onOpenHeight,
  barHeight,
  onTouchStart,
  tapLock,
  onTapLock,
  sleep,
  chapterOffered,
  onSleep,
}: PlayerProps) {
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  // The row must fit the usable card, not the window behind system side bars.
  const { left, right } = insets;
  const usable = width - left - right;
  const landscape = phoneLandscape ? landscapePlayerLayout(usable, fontScale, StyleSheet.hairlineWidth) : null;
  const card = landscape?.card ?? cardWidth(usable, LAYOUT_WIDTH.player, fontScale, StyleSheet.hairlineWidth);
  const layout = playerLayout(card, fontScale, StyleSheet.hairlineWidth);
  const bottomGap = playerBottomGap(insets.bottom);
  /** How far a head-row control's 44-point touch area reaches past its drawn row, above and below. */
  const headReach = (layout.headEnd - layout.headHeight) / 2;
  const [speedOpen, setSpeedOpen] = useState(false);
  const geometry = `${fontScale}:${width}:${height}:${left}:${right}:${phoneLandscape}:${bottomGap}`;
  const [speedGeometry, setSpeedGeometry] = useState(geometry);
  // Close before children commit against a moved popover anchor, not in an
  // effect after that commit. Remembering the dimensions also keeps it closed
  // when the owner returns to the previous text size or width (#124).
  if (speedGeometry !== geometry || (speedOpen && (!shown || (collapsed && !notes.length)))) {
    setSpeedGeometry(geometry);
    setSpeedOpen(false);
  }
  const closeSpeed = useCallback(() => setSpeedOpen(false), []);
  /**
   * Play or pause, and nothing else.
   *
   * **Pausing re-opens the player**, and that used to be a second line here.
   * It moved to `reading-view.tsx`, which owns `collapsed`, when ADR 0016 gave the
   * lock screen a pause of its own: a press on the lock screen has to leave the app
   * in a state this screen agrees with, and the only way that stays true is for
   * there to be one pause rather than two that were written to match.
   */
  const toggle = useCallback(() => {
    if (playing) {
      onPause();
      return;
    }
    onPlay();
  }, [playing, onPause, onPlay]);

  const borders = useBorders();
  const measure = useCallback(
    (event: LayoutChangeEvent) => {
      // The band of the page it takes, the gap under the floating card
      // included: no sentence is read in that strip either.
      onHeight(event.nativeEvent.layout.height + (collapsed && notes.length === 0 ? 0 : bottomGap));
    },
    [onHeight, collapsed, notes.length, bottomGap],
  );
  // The controls plus what the player puts around them, which is the whole open
  // player whenever no note is showing: its padding and its hairline border.
  // A wrapped Voice can change the height even if the number of rows stays
  // the same. Reuse a measurement only for the same card and label (#750).
  const label = phoneLandscape ? '' : voiceLine(settings, voiceInUse);
  const measurement = `${card}:${fontScale}:${bottomGap}:${phoneLandscape}:${label}`;
  const [measuredFor, setMeasuredFor] = useState<string | null>(null);
  const measureControls = useCallback(
    (event: LayoutChangeEvent) => {
      setMeasuredFor(measurement);
      onOpenHeight(event.nativeEvent.layout.height + PLAYER_PADDING_TOP + PLAYER_PADDING_BOTTOM + 2 * StyleSheet.hairlineWidth + bottomGap);
    },
    [onOpenHeight, bottomGap, measurement],
  );

  const mark = <FollowingMark following={following} onReturn={onReturn} size={layout.headEnd} />;
  let button = null;
  if (collapsed && notes.length === 0) {
    button = (
      // `box-none` so the strip the button sits in does not eat taps on the text
      // beside it: with the controls hidden, tapping the page is the reading
      // position moving, and a band of dead page would be a puzzle.
      // Keep this wrapper distinct from the open room, which has no onLayout.
      // Otherwise Fabric can skip the button's repeated frame on the next collapse (#750).
      <View key="reading-button" style={[styles.collapsed, { right: READING_BUTTON_PLACE.right + insets.right }]}
        pointerEvents="box-none" onLayout={measure} onTouchStart={onTouchStart}>
        <ReadingButton playing={playing} buffering={buffering} label="Show the player" onPress={() => onCollapsed(false)} />
      </View>
    );
    if (measuredFor === measurement) return button;
  }

  const lock = <TapLockButton on={tapLock} onPress={() => onTapLock(!tapLock)}
    width={landscape || layout.splitVoice ? ICON_TARGET : layout.sideWidth} height={layout.headEnd} />;
  // Fixed-size native hosts have no role in a hidden layout pass.
  const timerSize = { width: layout.sideWidth, height: layout.headEnd };
  const timer = button ? <View style={timerSize} /> :
    <SleepTimerButton sleep={sleep} chapterOffered={chapterOffered} onSleep={onSleep} {...timerSize} />;
  const collapse = <Pressable accessibilityRole="button" accessibilityLabel="Collapse the player"
    onPress={() => onCollapsed(true)} style={({ pressed }) => [styles.chevronTap,
      { width: landscape ? ICON_TARGET : layout.headEnd, height: layout.headEnd }, pressed && styles.pressed]}>
    <Icon name="down" color={INK.quiet} size={20} />
  </Pressable>;
  const contents = <Pressable accessibilityRole="button" accessibilityLabel="Contents" onPress={onContents}
    style={({ pressed }) => [styles.footTap, !landscape && !layout.splitTransport && { width: layout.endWidth }, pressed && styles.pressed]}>
    <Icon name="contents" color={INK.text} />
  </Pressable>;
  const playback = <>
    <Transport icon="previousParagraph" label="Previous paragraph" onPress={() => onSkip('previous-paragraph')} disabled={!enabled} />
    <Transport icon="previous" label="Previous sentence" onPress={() => onSkip('previous-sentence')} disabled={!enabled} />
    <Transport loading={buffering} icon={playing ? 'pause' : 'play'} label={playing ? 'Pause' : 'Play'} primary onPress={toggle} disabled={!enabled} />
    <Transport icon="next" label="Next sentence" onPress={() => onSkip('next-sentence')} disabled={!enabled} />
    <Transport icon="nextParagraph" label="Next paragraph" onPress={() => onSkip('next-paragraph')} disabled={!enabled} />
  </>;
  const speedSize = { width: layout.endWidth, height: layout.rateHeight };
  const speed = button ? <View style={speedSize} /> :
    <SpeedBubble rate={settings.rate} onRate={onRate} open={speedOpen} onOpen={setSpeedOpen}
      {...speedSize} landscapeWidth={landscape ? usable : undefined} />;
  const voice = !landscape && <View style={styles.voiceSlot}>
    <Pressable accessibilityRole="button" accessibilityLabel="Choose a Voice" onPress={onVoices}
      style={({ pressed }) => [styles.voice, { minHeight: layout.headEnd }, pressed && styles.pressed]}>
      {/* Wraps rather than being cut short (#101). A longer name can make
          the head taller; only an independently crowded head moves it (#348). */}
      <Text style={styles.voiceLabel}>{label}</Text>
    </Pressable>
  </View>;

  // The full-height landscape page has no header reservation. A long
  // message still needs to scroll clear of Back and More actions (#758).
  const roomTop = phoneLandscape ? insets.top + LANDSCAPE_BUTTON_HEIGHT : barHeight;
  const panel = (
    // The room the open player may take, from the bottom of the navigation bar
    // to the bottom of the screen (#312); it sits at the bottom of it and grows
    // upwards. `box-none`, so the part it does not cover is still the page.
    <View style={[styles.room, { top: roomTop, left, right }, button && styles.measuring]}
      pointerEvents={button ? 'none' : 'box-none'} accessibilityElementsHidden={!!button}
      importantForAccessibility={button ? 'no-hide-descendants' : 'auto'}>
    <View style={[styles.player, phoneLandscape && styles.landscapeCorners, { borderColor: borders.line, width: card, marginBottom: bottomGap }]}
      onLayout={button ? undefined : measure} onTouchStart={button ? undefined : onTouchStart}>
      {/* A changed bottom gap also needs a fresh report when the rows themselves
          keep their size. A hidden measurement lasts only until onLayout. */}
      <View key={button ? measurement : `${fontScale}:${bottomGap}`} style={styles.rows}>
      {/* The one part that may scroll, and only once the room above runs out:
          it gives way first, and does not bounce while the notes fit (#312). */}
      {notes.length > 0 ? (
        <ScrollView style={styles.notes} alwaysBounceVertical={false} contentContainerStyle={styles.notesBody}>
          {notes.map((note) => (
            <Text key={note.said} style={[styles.note, note.attention && styles.noteAttention]}>{note.said}</Text>
          ))}
        </ScrollView>
      ) : null}
      {/* The controls in a box of their own, so they can be measured without the
          notes above them (onOpenHeight, #71). The box carries the gap the
          player puts between its rows. */}
      <View style={styles.controls} onLayout={measureControls}>
        {landscape ? (
          landscape.singleRow ? <View style={styles.transport}>
            {mark}{lock}{contents}{playback}{speed}{timer}{collapse}
          </View> : <>
            {/* Keep the five transport buttons together. If the scaled speed
                crowds that row, exchange its two ends for A/M and Tap Lock. */}
            <View style={[styles.transport, styles.wrap]}>
              {landscape.transportFits ? <>{mark}{lock}{timer}{collapse}</> : <>{contents}{timer}{collapse}{speed}</>}
            </View>
            <View style={[styles.transport, styles.wrap]}>
              {landscape.transportFits ? <>{contents}{playback}{speed}</> : <>{mark}{lock}{playback}</>}
            </View>
          </>
        ) : <>
          <View style={[styles.head, { marginVertical: -headReach, flexWrap: layout.splitVoice ? 'wrap' : 'nowrap' }]}>
            <View style={styles.headSide}>{mark}{lock}</View>
            {!layout.splitVoice ? voice : null}
            <View style={styles.headSide}>{timer}{collapse}</View>
          </View>
          {layout.splitVoice ? <View style={{ marginVertical: -headReach }}>{voice}</View> : null}
          <View style={styles.transport}>
            {!layout.splitTransport ? contents : null}
            {playback}
            {!layout.splitTransport ? speed : null}
          </View>
          {layout.splitTransport ? <View style={styles.transport}>{contents}{speed}</View> : null}
        </>}
      </View>
      </View>
      {/* A tap outside the phone's bubble closes it, and without this it also
          pressed whatever React Native button it landed on: measured, a tap on
          Contents closed the bubble and opened the contents too (notes,
          2026-09-23). The page and the header take no such tap. Laid over the
          player and nothing else, so an outside tap only closes, as the phone's
          own bubbles and the drawer this replaced both behave. */}
      {speedOpen && !button ? <Pressable style={StyleSheet.absoluteFill} onPress={closeSpeed}
        accessible={false} importantForAccessibility="no-hide-descendants" /> : null}
    </View>
    </View>
  );
  return button ? <>{button}{panel}</> : panel;
}

/**
 * A or M (#71, ADR 0050), drawn as Zotero-TTS's player draws it: one letter in a
 * small rounded block, A on the spoken word's own mark and M on nothing, in the
 * player's text colour, with no animation. The mark is the word's Highlight
 * Colour at the word's opacity (#118, owner's Q5 = A), as the page paints it;
 * at an opacity of 0 the A stands on nothing, as the word does.
 *
 * **A is a mark, not a button.** It has no press at all, so a tap on it lands on
 * this plain box and does nothing, and a screen reader reads it as text: the
 * page is following, and there is nothing to ask for. **M is a button**, the
 * whole 44-point box, and it brings the page back to the reading without
 * starting it (#53).
 */
function FollowingMark({ following, onReturn, size }: { following: boolean; onReturn(): void; size: number }) {
  const accent = useAccent();
  const mark = (
    <View style={[styles.mark, following && { backgroundColor: accent.following }]}>
      <Text style={styles.markLetter}>{following ? 'A' : 'M'}</Text>
    </View>
  );
  if (following) {
    return (
      <View style={[styles.headEnd, { width: size, minHeight: size }]} accessible accessibilityRole="text" accessibilityLabel="Following the reading">
        {mark}
      </View>
    );
  }
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Return to the reading" onPress={onReturn}
      style={({ pressed }) => [styles.headEnd, { width: size, minHeight: size }, pressed && styles.pressed]}>
      {mark}
    </Pressable>
  );
}

/**
 * The Tap Lock's button (#325, ADR 0087): an open padlock in the ink of the
 * Player's other icons, or a shut one in the App Colour. One tap switches it,
 * with nothing to confirm; a screen reader is told what a tap will do.
 */
function TapLockButton({ on, onPress, width, height }: { on: boolean; onPress(): void; width: number; height: number }) {
  const accent = useAccent();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={on ? 'Unlock Taps' : 'Lock Taps'} onPress={onPress}
      style={({ pressed }) => [styles.footTap, { width, height }, pressed && styles.pressed]}>
      <Icon name={on ? 'lock' : 'unlock'} color={on ? accent.reading : INK.text} />
    </Pressable>
  );
}

/** One transport button: an icon, a label for anyone who cannot see it, and a tap. */
function Transport({
  icon,
  label,
  onPress,
  primary,
  disabled,
  loading,
}: {
  icon: IconName;
  label: string;
  onPress(): void;
  primary?: boolean;
  disabled?: boolean;
  loading?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: loading, disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.button,
        primary && styles.buttonPrimary,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      {loading ? <LoadingSpinner color={primary ? INK.page : INK.text} /> : <Icon name={icon} color={primary ? INK.page : INK.text} size={primary ? 26 : 24} />}
    </Pressable>
  );
}

/**
 * The speed at the end of the transport row, and the phone's own bubble it
 * opens above itself (design 0041, #48).
 *
 * The bubble is the system's popover, drawn and dismissed by the phone, with the
 * stepper inside it as React Native (`RNHostView`), which keeps the stepper's
 * own taps and hold-to-repeat: measured, one tap is 0.05 and a two-second hold
 * 21 steps, the same as in the drawer it replaces. It opens where the number is
 * because a drawer for one number was taller than the player it adjusted (175
 * points against 134), and a short choice opens where it was tapped (design
 * 0035). A second tap on the number closes it again.
 *
 * `Host` is the size the label's tap target always was; the label fills it.
 */
function SpeedBubble({ rate, onRate, open, onOpen, width, height, landscapeWidth }: {
  rate: number; onRate(next: number): void; open: boolean; onOpen(open: boolean): void; width: number; height: number;
  landscapeWidth?: number;
}) {
  const shown = snapRate(rate).toFixed(2);
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const beside = landscapeWidth !== undefined || insets.left > 0 || insets.right > 0;
  const usable = landscapeWidth ?? (windowWidth - insets.left - insets.right);
  const bubbleWidth = Math.max(0, Math.min(usable - 48, Math.max(196, Math.ceil(64 * fontScale + 132))));
  return (
    // The Player already places the card clear of system controls/home bar.
    // A second SwiftUI bottom inset clipped this 44-point Host to 42.33 on
    // the folded Duo (both old/new triggers ended at its safe edge, y644).
    <Host style={{ width, height }} ignoreSafeArea="container">
      <Popover isPresented={open} onIsPresentedChange={onOpen}
        attachmentAnchor={beside ? 'leading' : 'top'} arrowEdge={beside ? 'trailing' : 'bottom'}>
        <Popover.Trigger>
          <RNHostView>
            <Pressable accessibilityRole="button" accessibilityLabel={`Playback speed, ${shown} times`}
              onPress={() => onOpen(!open)} style={({ pressed }) => [styles.rateTap, pressed && styles.pressed]}>
              <Text style={styles.rateLabel}>{shown}×</Text>
            </Pressable>
          </RNHostView>
        </Popover.Trigger>
        <Popover.Content>
          <Group modifiers={beside ? [frame({ minWidth: 0, idealWidth: bubbleWidth, maxWidth: bubbleWidth })] : []}>
            {/* UIKit can grant less width beside the trigger than requested.
                Take that width back from SwiftUI; only the wrapping height is
                content-sized. A fixed RN width would overflow its native host. */}
            <RNHostView matchContents={beside ? { vertical: true } : true}>
              <View style={[styles.bubble, { width: beside ? '100%' : bubbleWidth }]} accessibilityLabel="Playback speed">
                <Speed open={open} rate={rate} onRate={onRate} />
              </View>
            </RNHostView>
          </Group>
        </Popover.Content>
      </Popover>
    </Host>
  );
}

/**
 * The speed: two round buttons and a number, holding to repeat (ADR 0020).
 *
 * Sized to the player it belongs to rather than to a drawer of its own: the
 * number at the phone's body size, a step above the player's own, and the
 * buttons small round ones with a full-size target (design 0041). A first
 * version drew a 34-point number between 56-point buttons, and next to the
 * player's 13-point number it read as belonging to something else.
 *
 * A stepper and not a menu of presets, because people settle on a pace that is
 * theirs and it is rarely one of five. It goes **slower** than natural speech as
 * well as faster: a dense paragraph or an unfamiliar language is a reason to slow
 * down, and the reading machinery costs nothing to run slowly.
 *
 * Every number shown comes out of `stepRate`, which walks an integer grid in
 * hundredths — so the value displayed is the value the node and the Word Timings
 * are both given, and no sum of 0.05s ever reaches the screen (`rate.ts` is the
 * argument, and it is not a small one).
 */
function Speed({ open, rate, onRate }: { open: boolean; rate: number; onRate(next: number): void }) {
  /** The live rate for the repeat below, which fires from a timer and cannot read a prop. */
  const rateRef = useRef(rate);
  useEffect(() => {
    rateRef.current = rate;
  }, [rate]);

  const held = useRef<1 | -1 | null>(null);
  const delay = useRef<ReturnType<typeof setTimeout> | null>(null);
  const repeat = useRef<ReturnType<typeof setInterval> | null>(null);

  const release = useCallback((direction?: 1 | -1) => {
    // A short tap's delayed press-out can arrive during the opposite hold (#1008).
    if (direction !== undefined && direction !== held.current) return;
    held.current = null;
    if (delay.current) clearTimeout(delay.current);
    if (repeat.current) clearInterval(repeat.current);
    delay.current = null;
    repeat.current = null;
  }, []);

  // Popover.Content stays mounted on dismissal. End the hold as soon as
  // the control closes, even if Pressable has not sent onPressOut (#841).
  useLayoutEffect(() => {
    if (open) return release;
  }, [open, release]);

  const hold = useCallback(
    (direction: 1 | -1) => {
      if (!open) return;
      release();
      held.current = direction;
      onRate(stepRate(rateRef.current, direction));
      delay.current = setTimeout(() => {
        delay.current = null;
        let repeats = 0;
        repeat.current = setInterval(() => {
          repeats++;
          // Slow enough to land on a value at first, then covering the range — by
          // taking more steps per repeat rather than repeating faster. See the
          // constants above for why the cadence is the thing held down.
          const steps = repeats > HOLD_FINE_REPEATS ? HOLD_COARSE_STEPS : 1;
          onRate(stepRate(rateRef.current, direction * steps));
        }, HOLD_INTERVAL_MS);
      }, HOLD_DELAY_MS);
    },
    [open, onRate, release],
  );

  const shown = snapRate(rate);
  return (
    <View style={styles.speed}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Slower"
        onPressIn={() => hold(-1)}
        onPressOut={() => release(-1)}
        disabled={shown <= MIN_STEPPER_RATE}
        hitSlop={4}
        style={({ pressed }) => [styles.step, pressed && styles.pressed, shown <= MIN_STEPPER_RATE && styles.disabled]}
      >
        <Icon name="minus" color={INK.text} size={18} strokeWidth={2} />
      </Pressable>
      {/* Two decimals always, so the number does not change width as it is held and
          the two buttons do not move under the finger. */}
      <Text style={styles.rate}>{shown.toFixed(2)}×</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Faster"
        onPressIn={() => hold(1)}
        onPressOut={() => release(1)}
        disabled={shown >= MAX_STEPPER_RATE}
        hitSlop={4}
        style={({ pressed }) => [styles.step, pressed && styles.pressed, shown >= MAX_STEPPER_RATE && styles.disabled]}
      >
        <Icon name="plus" color={INK.text} size={18} strokeWidth={2} />
      </Pressable>
    </View>
  );
}

/**
 * Both states are `position: absolute` against the reader's own box, the open one
 * through the room it grows in, which is the whole of "it floats over the page":
 * the document's layout does not mention it, so nothing about the document
 * changes when it appears or goes.
 */
const styles = StyleSheet.create({
  button: {
    alignItems: 'center',
    backgroundColor: INK.panel,
    borderRadius: 22,
    height: 48,
    justifyContent: 'center',
    minWidth: ICON_TARGET,
    paddingHorizontal: 0,
  },
  // A circle, as tall as the player already was. It was 56 wide by 52 tall, a
  // capsule that read as an oval (#48); a larger circle would make the player
  // taller, and every point of it is a point of the page it covers.
  buttonPrimary: { backgroundColor: INK.text, width: PLAY_TARGET, minWidth: PLAY_TARGET, height: PLAY_TARGET, borderRadius: 26 },
  chevronTap: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  headSide: { alignItems: 'center', flexDirection: 'row', flexShrink: 0 },
  collapsed: { alignItems: 'flex-end', ...READING_BUTTON_PLACE },
  // The player's own gap between its rows, carried by the box the rows are
  // measured in (onOpenHeight). Never shrunk: the notes give way instead.
  controls: { flexShrink: 0, gap: 4 },
  disabled: { opacity: 0.35 },
  footTap: { width: TRANSPORT_END, height: 44, alignItems: 'center', justifyContent: 'center' },
  head: { alignItems: 'center', flexDirection: 'row', gap: 4, justifyContent: 'space-between' },
  // The box A or M sits in: as wide as the collapse arrow opposite (#70), and as
  // tall, so M's whole box is its 44-point target.
  headEnd: { alignItems: 'center', justifyContent: 'center' },
  // Zotero-TTS's block, measured out of its player.css: 27 by 26, corners of 4,
  // the letter at 13 in the system font (#71).
  mark: { alignItems: 'center', borderRadius: 4, minHeight: 26, justifyContent: 'center', minWidth: 27, padding: 4 },
  markLetter: { ...TEXT_EMPHASIZED.footnote, color: INK.text },
  measuring: { opacity: 0 },
  note: { ...TEXT.caption1, color: INK.quiet },
  noteAttention: { color: INK.attention },
  // A scroll view grows by default; this one only ever gives way.
  notes: { flexGrow: 0, flexShrink: 1 },
  notesBody: { gap: 6 },
  // A card, centred, as wide as `cardWidth` and lifted by `playerBottomGap`
  // (#325). Its corners follow the phone's: `continuous`, as the system draws
  // its own, and larger at the bottom, near the screen's own curve.
  player: {
    alignSelf: 'center',
    backgroundColor: INK.panel,
    borderBottomLeftRadius: CARD_RADIUS_BOTTOM,
    borderBottomRightRadius: CARD_RADIUS_BOTTOM,
    borderCurve: 'continuous',
    borderTopLeftRadius: CARD_RADIUS_TOP,
    borderTopRightRadius: CARD_RADIUS_TOP,
    borderWidth: StyleSheet.hairlineWidth,
    flexShrink: 1,
    paddingBottom: PLAYER_PADDING_BOTTOM,
    paddingHorizontal: CARD_PADDING,
    paddingTop: PLAYER_PADDING_TOP,
  },
  landscapeCorners: { borderBottomLeftRadius: CARD_RADIUS_TOP, borderBottomRightRadius: CARD_RADIUS_TOP },
  pressed: { opacity: 0.65 },
  rateTap: { alignItems: 'center', flex: 1, justifyContent: 'center' },
  room: { bottom: 0, justifyContent: 'flex-end', left: 0, position: 'absolute', right: 0 },
  rows: { flexShrink: 1, gap: 4 },
  // A step above the voice's 14 beside it; at 13 it was the smallest thing on
  // the row of 24-point icons it ends.
  rateLabel: { ...TEXT_EMPHASIZED.subhead, color: INK.text, fontVariant: ['tabular-nums'] },
  bubble: { paddingHorizontal: 14, paddingVertical: 12 },
  rate: { ...TEXT.headline, color: INK.text, fontVariant: ['tabular-nums'], minWidth: 64, textAlign: 'center' },
  speed: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 16 },
  // Filled rather than outlined, the player's family of round buttons, at 36 with
  // `hitSlop` making up the 44-point target.
  step: { alignItems: 'center', backgroundColor: INK.line, borderRadius: 18, height: 36, justifyContent: 'center', width: 36 },
  transport: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  wrap: { flexWrap: 'wrap', rowGap: 4 },
  voice: { alignItems: 'center', justifyContent: 'center', maxWidth: '100%', minWidth: 44 },
  voiceLabel: { ...TEXT.subhead, color: INK.text, textAlign: 'center' },
  voiceSlot: { alignItems: 'center', flexShrink: 1, flexGrow: 1 },
});
