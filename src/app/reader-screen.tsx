/**
 * The **Reader**: a screen you arrive at and leave (ADR 0019).
 *
 * The route names a **Document Id** and optionally a place to browse within
 * that Document. Each route keeps its own return page for Back (ADR 0106).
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
import { type LayoutChangeEvent, type NativeSyntheticEvent, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PortalHost } from 'react-native-teleport';

import { type WindowTraits, WindowTraitsObserver } from '../../modules/open-reader-window';
import { DEBUG_MODE } from '../debug/mode';
import { AppearanceSheet } from './appearance-sheet';
import { HeaderButton, INK, LandscapeHeaderButton, Note } from './controls';
import { ReaderActions } from './reader-actions';
import { LANDSCAPE_BUTTON_HEIGHT } from './reader-landscape';
import { ReaderTitle } from './reader-title';
import { readerSlot, useHeldReading } from './reading-host';
import { type ScreenProps, useShell } from './routes';
import { TEXT } from './text-styles';
// WALKTHROUGH-HARNESS
import { type HarnessCommand, useHarnessCommands } from './walkthrough-harness';

export function ReaderScreen({ route, navigation }: ScreenProps<'Reader'>) {
  const { id, browseHref } = route.params;
  const focused = useIsFocused();
  const { settings, setSettings, library } = useShell();
  const { colors } = useTheme();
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
  const { landscapeEdge } = reading;
  const observeVerticalBar = useCallback((event: NativeSyntheticEvent<WindowTraits>) => {
    setVerticalBar(event.nativeEvent.edge !== 'none');
  }, []);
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
  const { push, isFocused } = navigation;
  const returnPage = useRef<{ id: typeof id; href: string } | null>(null);
  useEffect(() => {
    if (!present || !focused) return;
    // A pushed Reader leaves this screen mounted. On Back, reopen the source
    // at the link, even if its Reading was following a different sentence.
    const back = returnPage.current;
    returnPage.current = null;
    let active = true;
    show(id, {
      key: route.key,
      browseHref: back?.id === id ? back.href : browseHref,
      current: () => active && isFocused(),
      open(target, origin) {
        if (!active || !isFocused()) return;
        active = false;
        returnPage.current = { id, href: origin };
        push('Reader', { id: target.id, browseHref: target.href });
      },
    });
    return () => {
      active = false;
      left(id, route.key);
    };
  }, [id, present, focused, route.key, browseHref, show, left, push, isFocused]);

  useLayoutEffect(() => {
    navigation.setOptions({
      // Still set: the back button's long-press menu names the screen by it.
      title,
      // Leave only the system buttons in phone landscape. On Duo's vertical
      // bar the existing two-line title is drawn separately below.
      headerTitle: verticalBar || landscapeEdge ? '' : () => <ReaderTitle title={title} />,
      // An explicit undefined overrides the navigator's page colour and makes
      // the floating horizontal bar see-through (#366). Paint it, not its layout.
      // The empty vertical bar stays clear above its own opaque title overlay.
      headerStyle: { backgroundColor: verticalBar || landscapeEdge ? 'transparent' : colors.background },
      // UIKit places a native item in Duo's vertical bar; a custom React view
      // stays in the horizontal header. Other platforms keep the existing view.
      unstable_headerRightItems: () => [{
        type: 'button', label: 'More actions', accessibilityLabel: 'More actions',
        icon: { type: 'sfSymbol', name: 'ellipsis' },
        onPress: () => setActions(true),
      }],
      headerRight: () => <HeaderButton label="More actions" icon="more" onPress={() => setActions(true)} />,
    });
  }, [navigation, title, verticalBar, landscapeEdge, colors.background]);

  const mine = focused && reading.current?.id === id ? reading.current : null;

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
   * Outside ordinary phone landscape the renderer positions text clear of
   * the floating bar. In phone landscape only the two buttons cover the page.
   */
  const shownBar = headerHeight - insets.top;
  const { setBarHeight } = reading;
  useEffect(() => {
    // ReadingHost keeps the last positive measurement through collapse,
    // landscape and time spent behind Library (#750).
    if (!focused || landscapeEdge || (!chrome && !verticalBar)) return;
    const height = verticalBar ? titleHeight : shownBar;
    if (height > 0) setBarHeight(height);
  }, [focused, landscapeEdge, chrome, shownBar, verticalBar, titleHeight, setBarHeight]);

  // WALKTHROUGH-HARNESS
  useHarnessCommands((command: HarnessCommand) => {
    if (String(command.do) === 'appearsheet') setAppearance(Boolean(command.on));
  }, 'screen');

  // Keep short messages centered. Longer copy can scroll from below the
  // header to above the home indicator, without resizing the page.
  const waitingTop = landscapeEdge ? insets.top + LANDSCAPE_BUTTON_HEIGHT : verticalBar ? titleHeight : shownBar;
  const waiting = !entry || !mine?.opened;
  return (
    <View style={[styles.screen, { paddingTop: landscapeEdge ? 0 : insets.top }]}>
      <View style={styles.slot}>
        {/* Where the page is moved to while this screen shows it (`reading-host.tsx`). */}
        <PortalHost name={readerSlot(id, route.key)} style={styles.slot} />
        {waiting ? (
          <ScrollView key={id} alwaysBounceVertical={false}
            style={[StyleSheet.absoluteFill, styles.waiting, { marginLeft: insets.left, marginRight: insets.right }]}
            contentContainerStyle={[styles.waitingContent, { paddingVertical: Math.max(24, waitingTop, insets.bottom) }]}>
            <Text style={styles.waitingWords}>{entry && !mine?.note ? `Reading ${title}…` : `${title} would not open.`}</Text>
            {entry ? null : (
              <Note attention>
                That book is not in the Library. It may have been opened by a version of the app that has since been
                replaced, or the Library file may be one this build will not rewrite — the Library screen says which.
              </Note>
            )}
            {mine?.note ? <Note attention>{mine.note}</Note> : null}
          </ScrollView>
        ) : null}
      </View>
      {landscapeEdge && chrome ? (
        <View testID="LandscapeReaderButtons" pointerEvents="box-none" style={[styles.cornerButtons,
          { top: insets.top, paddingLeft: Math.max(16, insets.left), paddingRight: Math.max(16, insets.right) }]}>
          <LandscapeHeaderButton label="Back" systemImage="chevron.backward" onPress={navigation.goBack} />
          <LandscapeHeaderButton label="More actions" systemImage="ellipsis" onPress={() => setActions(true)} />
        </View>
      ) : null}
      <WindowTraitsObserver style={styles.traitObserver} pointerEvents="none" onVerticalBarChange={observeVerticalBar} />
      {verticalBar && !landscapeEdge ? (
        <View testID="ReaderTitleOverlay" pointerEvents="none" onLayout={measureTitle}
          accessibilityElementsHidden={!chrome}
          style={[styles.titleOverlay, { left: insets.left, right: insets.right, opacity: chrome ? 1 : 0 }]}>
          <ReaderTitle title={title} reserveButtons={false} />
        </View>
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

const styles = StyleSheet.create({
  screen: { backgroundColor: INK.page, flex: 1 },
  slot: { flex: 1 },
  cornerButtons: {
    position: 'absolute', left: 0, right: 0, flexDirection: 'row',
    alignItems: 'center', justifyContent: 'space-between', paddingVertical: 2,
  },
  traitObserver: { position: 'absolute', width: 1, height: 1, top: 0, left: 0 },
  titleOverlay: { position: 'absolute', top: 0, paddingVertical: 8, alignItems: 'center', backgroundColor: INK.page },
  waiting: { backgroundColor: INK.page },
  waitingContent: { alignItems: 'flex-start', flexGrow: 1, gap: 12, justifyContent: 'center', paddingHorizontal: 24 },
  waitingWords: { ...TEXT.subhead, color: INK.quiet },
});
