/**
 * The **Reader**: a screen you arrive at and leave (ADR 0019).
 *
 * It takes a **Document Id** and nothing else, which is what makes the route
 * survivable: a route param is serialised, a content hash still names the same
 * book tomorrow, and a path does not (ADR 0004).
 *
 * It does not own the Reading any more (#68, ADR 0049). The shell does
 * (`reading-host.tsx`), and this screen is where the Reading is shown: it asks
 * for this Document's Reading when it arrives, gives the page a slot to be
 * moved into, and says it has gone when it leaves. Leaving while the reading
 * plays keeps it going, and the Library then offers the Reading Button back to
 * it; leaving while it is paused ends it, as leaving always did, and the place
 * is kept.
 *
 * The navigation bar is the platform's: a back arrow that is also the edge
 * swipe, the Document's own name, and More actions on the right. The name is
 * the one part drawn by the app, on up to two lines (`reader-title.tsx`, #85).
 * The bar floats over the page and goes when the player collapses (#67, ADR
 * 0048); the edge swipe works either way. With a native vertical bar, More
 * joins that bar and the same two-line title floats at the usable top (#362).
 *
 * It never shows nothing. A blank screen and a crashed app look identical, which
 * is the reason the screen this replaces existed (ADR 0018's launch crash
 * reports itself as nothing at all), and it is worth the few lines at every
 * stage: while the file is read, while the WebView lays it out, and when the
 * file turns out not to be there at all.
 */

import { useHeaderHeight } from '@react-navigation/elements';
import { useIsFocused, useTheme } from '@react-navigation/native';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type LayoutChangeEvent, type NativeSyntheticEvent, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PortalHost } from 'react-native-teleport';

import { type WindowTraits, WindowTraitsObserver } from '../../modules/open-reader-window';
import { DEBUG_MODE } from '../debug/mode';
import { AppearanceSheet } from './appearance-sheet';
import { HeaderButton, INK, LandscapeHeaderButton, Note } from './controls';
import { LANDSCAPE_TITLE_WIDTH } from './layout-widths';
import { ReaderActions } from './reader-actions';
import { ReaderTitle } from './reader-title';
import { readerSlot, useHeldReading } from './reading-host';
import { type ScreenProps, useShell } from './routes';
import { TEXT } from './text-styles';
// WALKTHROUGH-HARNESS
import { type HarnessCommand, useHarnessCommands } from './walkthrough-harness';

export function ReaderScreen({ route, navigation }: ScreenProps<'Reader'>) {
  const { id } = route.params;
  const { settings, setSettings, library } = useShell();
  const { colors } = useTheme();
  const focused = useIsFocused();
  const reading = useHeldReading();
  const entry = useMemo(() => library.entries.find((one) => one.id === id) ?? null, [library.entries, id]);
  const [appearance, setAppearance] = useState(false);
  const [actions, setActions] = useState(false);
  // Files can open another book by updating the current Reader route in place.
  const [drawerDocument, setDrawerDocument] = useState(id);
  if (drawerDocument !== id) {
    setDrawerDocument(id);
    setActions(false);
    setAppearance(false);
  }
  const [verticalBar, setVerticalBar] = useState(false);
  const [titleHeight, setTitleHeight] = useState(0);
  const { landscapeEdge, setLandscapeEdge } = reading;
  const observeVerticalBar = useCallback((event: NativeSyntheticEvent<WindowTraits>) => {
    setVerticalBar(event.nativeEvent.edge !== 'none');
    setLandscapeEdge(event.nativeEvent.phoneLandscapeEdge ?? null);
  }, [setLandscapeEdge]);
  useEffect(() => () => setLandscapeEdge(null), [setLandscapeEdge]);
  const measureTitle = useCallback((event: LayoutChangeEvent) => {
    const height = event.nativeEvent.layout.height;
    if (height > 0) setTitleHeight(height);
  }, []);

  /**
   * The title the header shows, held here rather than read from `entry`.
   *
   * `entry` changes every time a Reading Position is written, and
   * `navigation.setOptions` with a new title on every Clip would repaint the
   * navigation bar once per sentence.
   */
  const title = entry?.title ?? 'Reading';

  /**
   * This Document's Reading, asked for as the screen arrives and let go as it
   * leaves. The shell decides what that means: the one it holds already, kept;
   * another, ended first; and on the way out, kept if it is playing.
   *
   * A route that names no entry asks for nothing, and what is rendered says so.
   */
  const { show, left } = reading;
  const present = entry !== null;
  useEffect(() => {
    if (!present) return;
    show(id);
    return () => left(id);
  }, [id, present, show, left]);

  useLayoutEffect(() => {
    navigation.setOptions({
      // Still set: the back button's long-press menu names the screen by it.
      title,
      // An empty native title removes the horizontal band while keeping the
      // system's vertical Back/More items. The two-line title floats below.
      headerTitle: verticalBar ? '' : () => <ReaderTitle title={title} />,
      // An explicit undefined overrides the navigator's page colour and makes
      // the floating horizontal bar see-through (#366). Paint it, not its layout.
      // The empty vertical bar stays clear above its own opaque title overlay.
      headerStyle: { backgroundColor: verticalBar ? 'transparent' : colors.background },
      // UIKit places a native item in Duo's vertical bar; a custom React view
      // stays in the horizontal header. Other platforms keep the existing view.
      unstable_headerRightItems: () => [{
        type: 'button', label: 'More actions', accessibilityLabel: 'More actions',
        icon: { type: 'sfSymbol', name: 'ellipsis' },
        onPress: () => setActions(true),
      }],
      headerRight: () => <HeaderButton label="More actions" icon="more" onPress={() => setActions(true)} />,
    });
  }, [navigation, title, verticalBar, colors.background]);

  const mine = reading.current?.id === id ? reading.current : null;

  /**
   * The navigation bar comes and goes with the player (#67, ADR 0048), and it
   * **floats over the page** to do it, as the player does.
   *
   * A bar in the layout takes its height out of the page, so hiding it would
   * give that height back: the WebView would resize, the text would move by the
   * bar's height, and epub.js destroys every view on a resize (`highlighter.ts`,
   * "the blank open"). A floating bar painted in the page's own opaque colour
   * keeps document lettering out of the title without changing the page's size.
   * The page starts below the status bar, which stays: the clock is the owner's,
   * and the text never runs under it.
   *
   * Whether the player is shown in full is the Reading's, so a Reading returned
   * to from the Library comes back collapsed if it was left collapsed (#68).
   */
  const chrome = mine?.chrome ?? true;
  useLayoutEffect(() => {
    navigation.setOptions({ headerTransparent: true, headerShown: chrome && !landscapeEdge });
  }, [navigation, chrome, landscapeEdge]);
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  /**
   * The positive title-band height survives hiding chrome. A horizontal bar
   * reports its native height; with a vertical bar the title overlay is measured
   * instead. Neither hide/show path changes the reader slot or WebView size.
   */
  const shownBar = headerHeight - insets.top;
  const { setBarHeight } = reading;
  const previousTopBar = useRef(0);
  useEffect(() => {
    if (landscapeEdge) {
      setBarHeight(0);
      return;
    }
    const height = verticalBar ? titleHeight : shownBar;
    if (height > 0) previousTopBar.current = height;
    if (previousTopBar.current > 0) setBarHeight(previousTopBar.current);
  }, [landscapeEdge, shownBar, verticalBar, titleHeight, setBarHeight]);

  // WALKTHROUGH-HARNESS
  useHarnessCommands((command: HarnessCommand) => {
    if (String(command.do) === 'appearsheet') setAppearance(Boolean(command.on));
  }, 'screen');

  const waiting = !entry || !mine?.opened;
  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      {/* Where the page is moved to while this screen shows it (`reading-host.tsx`). */}
      <PortalHost name={readerSlot(id)} style={styles.slot} />
      <WindowTraitsObserver readerFocused={focused} style={styles.traitObserver} pointerEvents="none" onVerticalBarChange={observeVerticalBar} />
      {verticalBar && !landscapeEdge ? (
        <View testID="ReaderTitleOverlay" pointerEvents="none" onLayout={measureTitle}
          accessibilityElementsHidden={!chrome}
          style={[styles.titleOverlay, { left: insets.left, right: insets.right, opacity: chrome ? 1 : 0 }]}>
          <ReaderTitle title={title} reserveButtons={false} />
        </View>
      ) : null}
      {waiting ? (
        <View style={[StyleSheet.absoluteFill, styles.waiting, { marginLeft: insets.left, marginRight: insets.right }]}>
          <Text style={styles.waitingWords}>{entry && !mine?.note ? `Reading ${title}…` : `${title} would not open.`}</Text>
          {entry ? null : (
            <Note attention>
              That book is not in the Library. It may have been opened by a version of the app that has since been
              replaced, or the Library file may be one this build will not rewrite — the Library screen says which.
            </Note>
          )}
          {mine?.note ? <Note attention>{mine.note}</Note> : null}
        </View>
      ) : null}

      {landscapeEdge && chrome ? (
        <LandscapeTitleBar edge={landscapeEdge} title={title} onBack={navigation.goBack} onActions={() => setActions(true)} />
      ) : null}

      {/*
        * The Appearance is the app's and not this book's (`settings.ts`), so it is
        * written back into the same settings every other screen edits — and it
        * reaches the page through the bridge rather than by remounting anything,
        * which is what keeps the text behind the sheet visible while it changes.
        */}
      <AppearanceSheet
        visible={appearance}
        onClose={() => setAppearance(false)}
        document={title}
        appearance={settings.appearance}
        onChange={(edit) => setSettings((was) => ({ ...was, appearance: edit(was.appearance) }))}
      />
      {actions ? <ReaderActions document={id} appearance samplePage={mine?.samplePage}
        onOpenVoice={landscapeEdge && mine?.opened ? () => reading.showVoice(id) : undefined}
        onHighlights={mine?.opened ? () => { setActions(false); reading.showHighlights(id); } : undefined}
        debugNote={DEBUG_MODE} onClose={() => setActions(false)} /> : null}
    </View>
  );
}

/** The portrait bar's left end becomes the bottom end when the phone turns left. */
function LandscapeTitleBar({ edge, title, onBack, onActions }: {
  edge: 'left' | 'right'; title: string; onBack(): void; onActions(): void;
}) {
  const insets = useSafeAreaInsets();
  const [titleLength, setTitleLength] = useState(0);
  const left = edge === 'left';
  return (
    <View testID="LandscapeTitleBar" style={[styles.sideBar, {
      [edge]: insets[edge], top: insets.top, bottom: insets.bottom,
      flexDirection: left ? 'column-reverse' : 'column',
    }]}>
      <LandscapeHeaderButton label="Back" systemImage="chevron.backward" onPress={onBack} />
      <View style={styles.sideTitle} pointerEvents="none"
        onLayout={({ nativeEvent }) => setTitleLength(Math.max(0, nativeEvent.layout.height - 8))}>
        {titleLength > 0 ? <View style={[styles.turnedTitle, {
          width: titleLength, transform: [{ rotate: left ? '-90deg' : '90deg' }],
        }]}>
          <ReaderTitle title={title} availableWidth={titleLength} />
        </View> : null}
      </View>
      <LandscapeHeaderButton label="More actions" systemImage="ellipsis" onPress={onActions} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { backgroundColor: INK.page, flex: 1 },
  slot: { flex: 1 },
  sideBar: { alignItems: 'center', backgroundColor: INK.page, position: 'absolute', width: LANDSCAPE_TITLE_WIDTH },
  sideTitle: { flex: 1, width: '100%', alignItems: 'center', justifyContent: 'center' },
  turnedTitle: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  traitObserver: { position: 'absolute', width: 1, height: 1, top: 0, left: 0 },
  titleOverlay: { position: 'absolute', top: 0, paddingVertical: 8, alignItems: 'center', backgroundColor: INK.page },
  waiting: { alignItems: 'flex-start', backgroundColor: INK.page, gap: 12, justifyContent: 'center', padding: 24 },
  waitingWords: { ...TEXT.subhead, color: INK.quiet },
});
