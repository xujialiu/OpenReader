import { TranslationScreen } from './translation-screen';
import { AcknowledgementScreen, AcknowledgementsScreen } from './acknowledgements-screen';
/**
 * The screens of ADR 0019, and the one way back from each of them.
 *
 * ```
 * Library ──┬─→ Folder ─→ Folder … (each ─→ Reader)
 *           ├─→ Reader ──→ (Appearance, a sheet over it)
 *           └─→ Settings ──┬─→ General
 *                          └─→ Providers ──→ one Provider
 * ```
 *
 * `Library` is the initial route, with the Folders down to the one browsed
 * last pushed over it at launch (#317). The route list and the shell's own context are
 * in `routes.ts`, which imports no screen, so this file can import every screen
 * without a cycle.
 *
 * ## Why a real stack and not a `useState<Screen>` switch
 *
 * ADR 0019 rejected the switch on three counts, and the middle one is the reason
 * this file exists at all: **the reader must not be rebuilt.** Going to Settings
 * and back must not remount the WebView, reparse the EPUB or lose the highlight.
 * A stack keeps the screen below mounted; a switch unmounts it by construction.
 * The other two are the platform's back gesture, which `native-stack` gets by
 * rendering a real `UINavigationController`, and Android, where a back *button*
 * is not optional (ADR 0001).
 *
 * The **settings** and the **Library** are held here because both outlive any
 * one screen. Both are persisted locally; credentials have their own Keychain store.
 */

// WALKTHROUGH-HARNESS
import { File as HxFile, Paths as HxPaths } from 'expo-file-system';
import { hlog, useHarnessCommands, breakFetch, unbreakFetch, watchFetch, type HarnessCommand } from './walkthrough-harness';
import { walkthroughDownload } from './walkthrough-download';
import { asDocumentId } from '../core/document';
import { readProviderKey, saveProviderKey } from '../keys/store';

import { CommonActions, DarkTheme, DefaultTheme, NavigationContainer, type InitialState } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { StatusBar } from 'expo-status-bar';
import { AudioManager } from 'react-native-audio-api';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { PortalProvider } from 'react-native-teleport';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, Appearance, AppState, useColorScheme, useWindowDimensions } from 'react-native';


import { readingAccent } from './accent';
import { AccentContext, PALETTE, SchemeContext, SETTINGS_SURFACE } from './controls';
import { folderPageNames, folderRoutes, reconcileFolderStack } from './folder-stack';
import { GeneralScreen } from './general-screen';
import { LibraryScreen } from './library-screen';
import { importDocument } from './import-document';
import { MarkdownSelection } from './markdown-selection';
import { useHandedOverDocuments, type HandedOverFile } from './opened-document';
import { ProviderScreen } from './provider-screen';
import { ProvidersScreen } from './providers-screen';
import { purchaseScreen } from './purchase-ui';
import { ReaderScreen } from './reader-screen';
import { navigationRef, ShellContext, type RootStackParamList, type Shell } from './routes';
import { WindowTraitsObserver, type PhoneLandscapeEdge } from '../../modules/open-reader-window';
import { ReadingHost } from './reading-host';
import { configureConsent } from './consent';
import { askWithAlert } from './consent-alert';
import { startPurchases } from './purchase-setup';
import { DEFAULT_SETTINGS, resolveTheme, type AppSettings } from './settings';
import { OpenAIUpgradeRequired, readSettings, writeSettings } from './settings-storage';
import { upgradeOpenAI } from './openai-upgrade';
import { SettingsScreen } from './settings-screen';
import { SyncScreen } from './sync-screen';
import { barTitle } from './text-styles';
import { useLibrary } from './use-library';
import { voiceLists } from './use-voices';
import { useSync } from './use-sync';
import { configureDownloads, nameDocuments, startDownloads } from '../offline/runtime';
import { DownloadIndexer } from '../offline/indexer';

const Stack = createNativeStackNavigator<RootStackParamList>();

/** Apply the fields changed in a screen's settings snapshot to the latest saved values. */
function rebaseSettingsEdit<T>(shown: T, edited: T, saved: T): T {
  if (shown === saved) return edited;
  if (shown === edited) return saved;
  if (Array.isArray(edited) && Array.isArray(shown)) {
    // Settings lists contain strings. An unchanged copy still carries the old render's choices.
    return edited.length === shown.length && edited.every((item, i) => item === shown[i]) ? saved : edited;
  }
  // Objects are settings sections. Other values (numbers, strings, booleans or null) are individual choices.
  if (shown !== null && edited !== null && saved !== null
      && typeof shown === 'object' && typeof edited === 'object' && typeof saved === 'object') {
    const merged = { ...saved };
    for (const key in edited) merged[key] = rebaseSettingsEdit(shown[key], edited[key], saved[key]);
    return merged;
  }
  return edited;
}

// The saved switches may be off. A shared copy and a changed Reading
// Position can outlive this temporary fallback (#1104).
const UNAVAILABLE_SETTINGS: AppSettings = { ...DEFAULT_SETTINGS, shareHighlights: false, savePositionWhilePaused: false };
const UNAVAILABLE_NOTICE = 'Until settings load, Share won’t add OpenReader highlights or notes. Choosing a sentence while paused won’t save your place.';

function loadSettings(): AppSettings | null | 'upgrade' {
  try { return readSettings(); } catch (error) {
    if (error instanceof OpenAIUpgradeRequired) return 'upgrade';
    Alert.alert('Settings could not be loaded', `${UNAVAILABLE_NOTICE} Check device storage before editing settings.`);
    return null;
  }
}

function watchAudioRoute(onRoute: (reason: string) => void) {
  const subscription = AudioManager.addSystemEventListener('routeChange', event => onRoute(event.reason));
  return () => subscription?.remove();
}

// A Provider upgrade can delay or remount ReaderShell. Subscribe once for
// the app, and keep both queued and in-flight handoffs across retries (#1083).
function useImportQueue() {
  const pending = useRef<HandedOverFile[]>([]);
  const importing = useRef(false);
  const [arrival, setArrival] = useState(0);
  const arrived = useCallback((handed: HandedOverFile) => {
    pending.current.push(handed);
    setArrival(n => n + 1);
  }, []);
  useHandedOverDocuments(arrived);
  const take = useCallback(() => {
    if (importing.current) return;
    const handed = pending.current.shift();
    if (!handed) return;
    importing.current = true;
    return { ...handed, finish() {
      importing.current = false;
      setArrival(n => n + 1);
    } };
  }, []);
  return { arrival, take };
}

export function OpenReader() {
  // Keep pending StoreKit transactions while a Provider upgrade replaces
  // ReaderShell (#1118). Layout runs before its Download startup effect.
  useLayoutEffect(() => startPurchases(), []);
  const [initial, setInitial] = useState(loadSettings);
  const imports = useImportQueue();
  // An import can finish after the retry. Its Library must still be the live one.
  const library = useLibrary();
  const upgrade = useCallback(() => setInitial('upgrade'), []);
  useEffect(() => {
    if (initial !== 'upgrade') return;
    let active = true;
    void upgradeOpenAI().then(() => {
      if (active) setInitial(loadSettings());
    }, () => {
      if (!active) return;
      Alert.alert('Provider settings could not be updated', `${UNAVAILABLE_NOTICE} Unlock the device, check storage and reopen the app to try again.`);
      setInitial(null);
    });
    return () => { active = false; };
  }, [initial]);
  if (initial === 'upgrade') return null;
  return <ReaderShell initial={initial} upgrade={upgrade} library={library} imports={imports} />;
}

function ReaderShell({ initial, upgrade, library, imports }: {
  initial: AppSettings | null; upgrade(): void; library: Shell['library']; imports: ReturnType<typeof useImportQueue>;
}) {
  const [landscapeEdge, setLandscapeEdge] = useState<PhoneLandscapeEdge | null>(null);
  const [loaded, updateSettings] = useState(initial);
  const settings = loaded ?? UNAVAILABLE_SETTINGS;
  const settingsRef = useRef(loaded);
  // A Keychain edit does not go through setSettings. Recover the real lock
  // first, without writing back any of the defaults displayed at startup.
  const retryRead = useCallback(() => {
    if (settingsRef.current !== null) return;
    const restored = loadSettings();
    if (restored === 'upgrade') return upgrade();
    if (restored !== null) {
      settingsRef.current = restored;
      updateSettings(restored);
    }
  }, [upgrade]);
  const retrySettingsRead = loaded === null ? retryRead : undefined;
  const { sync, last: syncLast, syncSettingsSaved } = useSync(settings, library);
  const setSettings = useCallback<Shell['setSettings']>((next) => {
    let value: AppSettings;
    try {
      const previous = settingsRef.current ?? readSettings();
      value = typeof next === 'function' ? next(previous) : rebaseSettingsEdit(settings, next, previous);
      writeSettings(value);
    } catch (error) {
      if (error instanceof OpenAIUpgradeRequired) return upgrade();
      Alert.alert('Settings could not be saved', 'Check device storage and try again.');
      return;
    }
    settingsRef.current = value;
    syncSettingsSaved(value.sync);
    updateSettings(value);
  }, [settings, syncSettingsSaved, upgrade]);
  /**
   * The moments the whole app syncs at (issue #20): once the Library has been
   * read at launch, and whenever the app comes to the foreground or goes to the
   * background. The Reader and the Library screen add theirs — opening a book,
   * pausing, leaving, adding — and nothing runs on a timer.
   *
   * Both effects depend on `sync`, which is stable for the app's life; `syncLast`
   * changes on every completed run and must never be in a dependency list here,
   * or each completion pokes the next run for ever (`use-sync.ts`).
   */
  const libraryLoading = library.loading;
  useEffect(() => {
    if (!libraryLoading) sync.poke('launch');
  }, [libraryLoading, sync]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') sync.poke('foreground');
      else if (state === 'background') sync.poke('background');
    });
    return () => subscription.remove();
  }, [sync]);
  /**
   * The consent gate (#109, ADR 0064): the question is the phone's own alert,
   * and a yes is kept in these settings, on this device. Configured before the
   * downloads start, because a download left queued from before may be about
   * to send.
   */
  useEffect(() => configureConsent({
    kept: (key) => settingsRef.current?.consent.includes(key) ?? false,
    keep: (key) => setSettings((was) => was.consent.includes(key) ? was : { ...was, consent: [...was.consent, key] }),
    ask: askWithAlert,
  }), [setSettings]);
  useEffect(() => { configureDownloads(settings); }, [settings]);
  useEffect(() => startDownloads(), []);
  // The Debug Log names the Documents a continued task's Live Activity covers as the Library does (ADR 0053, #93).
  const libraryEntries = library.entries;
  useEffect(() => { nameDocuments(libraryEntries); }, [libraryEntries]);
  /**
   * Every enabled Provider's Voices, asked for in the background as the app
   * starts (#24), so the voice list is already there on the first tap. Once per
   * start: the lists stay in memory for the run, so coming back from the
   * background has nothing to fetch, and a failure here stays silent — the sheet
   * asks again, and reports, when it is opened.
   */
  useEffect(() => { voiceLists.prefetch(settingsRef.current ?? DEFAULT_SETTINGS); }, []);
  /**
   * How many credentials have been written this session. `routes.ts` says what
   * it is for; what it is *not* is a credential, or even whether there is one —
   * a number that only ever goes up, held here because the screen that writes
   * and the screens that have to notice are never the same screen.
   */
  const [secretsWritten, setSecretsWritten] = useState(0);
  const [secretRevisions, setSecretRevisions] = useState<Shell['secretRevisions']>({});
  const noteSecretWritten = useCallback<Shell['noteSecretWritten']>((provider) => {
    setSecretsWritten((was) => was + 1);
    if (provider) setSecretRevisions((was) => ({ ...was, [provider]: (was[provider] ?? 0) + 1 }));
  }, []);
  const shell = useMemo<Shell>(
    () => ({ settings, setSettings, retrySettingsRead, library, secretsWritten, secretRevisions, noteSecretWritten, sync, syncLast, watchAudioRoute }),
    [settings, setSettings, retrySettingsRead, library, secretsWritten, secretRevisions, noteSecretWritten, sync, syncLast],
  );

  // WALKTHROUGH-HARNESS
  useHarnessCommands((command: HarnessCommand) => {
    const what = String(command.do);
    if (what === 'downloadstatus' || what === 'resumedownload') return void walkthroughDownload(command);
    if (what === 'add') {
      void library.add(new HxFile(HxPaths.document, 'Inbox', String(command.file)), { move: false }).then(
        // Without `nameTaken` a name taken in the Folder is refused, never cancelled (#227).
        (added) => hlog(added ? `added ${added.entry.id} "${added.entry.title}"` : 'add cancelled'),
        (problem: unknown) => hlog(`add refused: ${String(problem)}`),
      );
      return;
    }
    if (what === 'shelf') {
      hlog(`shelf loading=${library.loading} note=${JSON.stringify(library.note)}`);
      for (const entry of library.entries) {
        hlog(
          `shelf ${entry.id.slice(7, 15)} "${entry.title}" ` +
            `place=${entry.position ? JSON.stringify(entry.position.anchor.exact.slice(0, 40)) : 'null'} stamp=${entry.stamp.at}`,
        );
      }
      return;
    }
    if (what === 'file') {
      try {
        hlog(`file ${String(command.name)} = ${new HxFile(HxPaths.document, String(command.name)).textSync()}`);
      } catch (problem) {
        hlog(`file ${String(command.name)} threw ${String(problem)}`);
      }
      return;
    }
    if (what === 'settings') {
      setSettings((was) => ({ ...was, ...(command.patch as Partial<AppSettings>) }));
      hlog(`settings patched ${JSON.stringify(command.patch)}`);
      return;
    }
    if (what === 'saysettings') {
      hlog(`settings ${JSON.stringify(settings)} secretsWritten=${secretsWritten}`);
      return;
    }
    if (what === 'open') {
      const id = asDocumentId(String(command.id));
      if (!id) return hlog(`open: ${String(command.id)} is not a Document Id`);
      if (navigationRef.isReady()) navigationRef.navigate('Reader', { id });
      return;
    }
    if (what === 'navstate') {
      hlog(`navstate ${JSON.stringify(navigationRef.isReady() ? navigationRef.getRootState() : null)}`);
      return;
    }
    if (what === 'shut') {
      // The back arrow, which is `goBack` — React Navigation 7's `navigate`
      // pushes rather than popping, and using it here stacked four screens.
      if (navigationRef.isReady() && navigationRef.canGoBack()) navigationRef.goBack();
      return;
    }
    if (what === 'go') {
      if (navigationRef.isReady()) {
        const route = String(command.route) as 'Settings';
        if (command.params) navigationRef.navigate(route, command.params as never);
        else navigationRef.navigate(route);
      }
      return;
    }
    if (what === 'back') {
      if (navigationRef.isReady()) navigationRef.goBack();
      return;
    }
    if (what === 'resave') {
      // The same two calls, in the same order, that `use-provider-secrets.ts`
      // makes when Save is pressed: write the Keychain, then tell the shell.
      void readProviderKey(String(command.provider)).then((found) => {
        if (found.outcome !== 'found') return hlog(`resave: no key held (${found.outcome})`);
        void saveProviderKey(String(command.provider), found.secret).then((change) => {
          noteSecretWritten(String(command.provider) as AppSettings['provider']);
          hlog(`resave ${String(command.provider)} ${change.outcome}`);
        });
      });
      return;
    }
    if (what === 'breakfetch') return breakFetch(String(command.host), Number(command.from));
    if (what === 'unbreakfetch') return unbreakFetch();
    if (what === 'watchfetch') return watchFetch(String(command.host));
  }, 'shell');

  /**
   * Imports from Files, Mail or a messaging app leave the current screen
   * alone. Only the explicit choice to open an existing Document navigates.
   *
   * `navigate` rather than `push`, so a second tap on the same book while its
   * Reader is already on screen does not stack a second copy of a 34 MB document
   * — the route params are compared and the screen already there is kept.
   */
  const { arrival, take } = imports;
  const [navigationReady, setNavigationReady] = useState(false);
  // A cold launch must finish loading the Library before duplicate detection,
  // and mount navigation before a duplicate can be opened.
  useEffect(() => {
    if (!navigationReady || library.loading || library.folderSnapshot.busy) return;
    const handed = take();
    if (!handed) return;
    void importDocument(library, handed.file, { move: handed.move, onSuccess: () => sync.poke('add') }, (id) => {
      navigationRef.navigate('Reader', { id });
    }).catch((problem: unknown) => {
      library.report(`That document could not be opened: ${problem instanceof Error ? problem.message : String(problem)}`, 'import');
    }).finally(handed.finish);
  }, [arrival, library, navigationReady, sync, take]);

  /**
   * A Folder is a page of the stack (#317), so a relaunch opens on the pages
   * from the Library down to the Folder browsed last (design 0069), and a back
   * swipe goes up through them. Read once: the navigator takes it at mount.
   */
  const [initialNavigation] = useState<InitialState | undefined>(() => {
    const { tree } = library.folders.getSnapshot();
    if (tree.current === null) return undefined;
    const routes = folderRoutes(tree, tree.current);
    return { index: routes.length - 1, routes };
  });
  /** Keep the stack on the current path when an open Folder is moved or deleted. */
  const folderTree = library.folderSnapshot.tree;
  useEffect(() => {
    if (!navigationReady) return;
    const state = navigationRef.getRootState();
    if (!state) return;
    const routes = reconcileFolderStack(state.routes, folderTree);
    if (routes) navigationRef.dispatch(CommonActions.reset({ ...state, index: routes.length - 1, routes }));
  }, [folderTree, navigationReady]);

  /**
   * The theme, resolved once for the whole app (ADR 0022).
   *
   * `useColorScheme()` is only consulted for `'system'` — `resolveTheme` decides —
   * so an owner who chose Light keeps it whatever the phone does at sunset.
   */
  const scheme = resolveTheme(settings.theme, useColorScheme());
  /** The reading accent for that theme, from the word's Highlight Colour (`useAccent()`, #118): a new colour reaches every screen with the change. */
  const highlight = settings.appearance.highlight;
  const accent = useMemo(() => readingAccent(highlight, scheme), [highlight, scheme]);
  /** The phone's text size, which the bars' titles follow as far as the phone's own do (#100). */
  const { fontScale } = useWindowDimensions();
  const navigationTheme = useMemo(() => {
    const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
    return { ...base, colors: { ...base.colors, background: PALETTE[scheme].page,
      card: PALETTE[scheme].page, text: PALETTE[scheme].text, border: PALETTE[scheme].line } };
  }, [scheme]);
  /**
   * The settings screens sit on the settings page's grey rather than on the
   * white the Library and the reader have, header included, so the header and
   * the page under it are one surface as on the phone's own Settings (design
   * 0041). Plain strings, for the reason `screenOptions` gives below.
   */
  const settingsScreen = useMemo(() => ({
    headerStyle: { backgroundColor: SETTINGS_SURFACE[scheme].page },
    contentStyle: { backgroundColor: SETTINGS_SURFACE[scheme].page },
  }), [scheme]);

  /**
   * Tell UIKit, which is what actually repaints.
   *
   * `INK`'s colours are iOS dynamic colours, and a dynamic colour is resolved from
   * the trait collection of the view it is drawn in — so forcing a theme is
   * forcing the **window's** `overrideUserInterfaceStyle`, which is exactly what
   * this call does (`RCTAppearance.mm` walks `connectedScenes`, which is why it
   * still works under the UIScene life cycle of ADR 0018). Nothing re-renders;
   * every screen repaints itself.
   *
   * `'unspecified'` gives the window back to the system rather than pinning it to
   * whatever the system happened to be when Follow was chosen — it is the value
   * `RCTConvert` maps to `UIUserInterfaceStyleUnspecified`, and the one
   * `useColorScheme()` then reports until the system answers.
   */
  useEffect(() => {
    Appearance.setColorScheme(settings.theme === 'system' ? 'unspecified' : settings.theme);
  }, [settings.theme]);

  return (
    <ShellContext.Provider value={shell}>
      {/* The same answer the header and the status bar take, for the borders (`useBorders`, #29). */}
      <SchemeContext.Provider value={scheme}>
      <AccentContext.Provider value={accent}>
        <DownloadIndexer />
          {/* The clock and the battery, over `PALETTE[scheme].panel`. Stated rather
              than left to `auto`, which reads the system's scheme and would be the
              one thing still light when the owner has chosen Dark on a light phone. */}
          <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
          {/*
            * The Reading lives here, above the navigator, so that it outlives the
            * Reader screen (#68, ADR 0049): `ReadingHost` renders the page behind
            * the navigator and moves it into the Reader's slot while the Reader is
            * on screen. The portal registry has to hold both ends, and the safe
            * area is read above the navigator's own provider.
            */}
          <SafeAreaProvider>
          <WindowTraitsObserver watchPhoneEdge pointerEvents="none" style={{ position: 'absolute', width: 1, height: 1 }}
            onVerticalBarChange={({ nativeEvent }) => setLandscapeEdge(nativeEvent.phoneLandscapeEdge ?? null)} />
          <PortalProvider>
          <ReadingHost landscapeEdge={landscapeEdge}>
          <NavigationContainer ref={navigationRef} theme={navigationTheme} initialState={initialNavigation} onReady={() => setNavigationReady(true)}>
            <Stack.Navigator
              initialRouteName="Library"
              screenOptions={{
                // Plain strings and not `INK`: the navigation library types these as
                // `string` and will not take a dynamic colour, so this is the one
                // place the theme is resolved in JavaScript rather than by UIKit.
                headerStyle: { backgroundColor: PALETTE[scheme].page },
                headerShadowVisible: false,
                // The way back is the arrow alone, as on the phone's own Settings,
                // which no longer names the screen behind it (#48). VoiceOver calls
                // it `Back` (measured), where the phone's own Settings says the
                // screen's name; minimal mode offers no label of its own. The
                // screens keep their `headerBackTitle` for the back button's
                // long-press menu, which still lists it.
                headerBackButtonDisplayMode: 'minimal',
                headerTintColor: PALETTE[scheme].text,
                headerTitleStyle: { ...barTitle(fontScale), color: PALETTE[scheme].text },
                contentStyle: { backgroundColor: PALETTE[scheme].page },
              }}
            >
              <Stack.Screen name="Library" component={LibraryScreen} options={{ title: 'Library' }} />
              {/*
                * One page per Folder (#317). Its id is the Folder's, so a second tap on a row
                * before the first push has drawn brings the same page forward instead of
                * pushing a copy. The name is here as well as set by the screen, so the bar
                * has it from the push's first frame; the back title names the page behind,
                * the back button's label and its menu entry (`folderPageNames`).
                */}
              <Stack.Screen name="Folder" component={LibraryScreen} getId={({ params }) => params.id}
                options={({ route }) => {
                  const { title, backTitle } = folderPageNames(folderTree, route.params.id);
                  return { title, headerBackTitle: backTitle };
                }} />
              <Stack.Screen name="Reader" component={ReaderScreen} />
              <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: 'Settings', ...settingsScreen }} />
              <Stack.Screen name="General" component={GeneralScreen} options={{ title: 'General', headerBackTitle: 'Settings', ...settingsScreen }} />
              <Stack.Screen name="Translation" component={TranslationScreen} options={{ title: 'Dictionary & Translation', headerBackTitle: 'Settings', ...settingsScreen }} />
              <Stack.Screen name="Providers" component={ProvidersScreen} options={{ title: 'Providers', headerBackTitle: 'Settings', ...settingsScreen }} />
              {/* Its title is the Provider's own name and is set by the screen, which is the one place that knows the route's id. */}
              <Stack.Screen name="Provider" component={ProviderScreen} options={settingsScreen} />
              <Stack.Screen name="Sync" component={SyncScreen} options={{ title: 'Sync', headerBackTitle: 'Settings', ...settingsScreen }} />
              {purchaseScreen(Stack, settingsScreen)}
              <Stack.Screen name="Acknowledgements" component={AcknowledgementsScreen} options={{ title: 'Acknowledgements', headerBackTitle: 'Settings', ...settingsScreen }} />
              {/* Its title is the component's name and is set by the screen, as the Provider screen sets its own. */}
              <Stack.Screen name="Acknowledgement" component={AcknowledgementScreen} options={settingsScreen} />
            </Stack.Navigator>
          </NavigationContainer>
          <MarkdownSelection />
          </ReadingHost>
          </PortalProvider>
          </SafeAreaProvider>
      </AccentContext.Provider>
      </SchemeContext.Provider>
    </ShellContext.Provider>
  );
}
