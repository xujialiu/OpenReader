/**
 * The **Reading** (CONTEXT.md, #68, ADR 0049): at most one, held here, above the
 * navigator, so that it outlives the Reader screen.
 *
 * The Reader used to own it, so going back to the Library ended it: the screen
 * unmounted and took the engine and the page with it. The page cannot be left
 * behind, because it supplies the Blocks being read, lays out the next section
 * (ADR 0023) and paints the highlight. So the whole `<ReadingView>`, WebView and
 * engine, is rendered here, once, and moved rather than remounted: into the
 * Reader's slot while the Reader is on screen, and back into a place of its own
 * behind the navigator when it is not. The move is a native reparent
 * (`react-native-teleport`), so the WebView keeps its document, its JavaScript
 * and its size, and the voice does not stop.
 *
 * A Reading ends in three ways and no others, each through the same unmount the
 * Reader's back arrow used to cause. The unmount writes the Reading Position and
 * pokes sync on the way out, as leaving always has:
 *
 * - the Reader goes while the reading is **not** playing (`left`);
 * - another document is opened (`show` with another id);
 * - this document is deleted (`end`).
 *
 * Everything the Reader screen used to work out for its `<ReadingView>` is
 * worked out here instead, from the entry of the document that is held: the
 * bytes, a place adopted from another device, and the callbacks that write
 * back to the Library. Not a Voice: the app has one, in the settings (ADR 0089).
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Portal } from 'react-native-teleport';

import type { DocumentId, ReadingPlace, ReadingPosition, ReadingSpineItem } from '../core/document';
import type { ProviderId } from '../core/providers/types';
import { debugLog, shortId } from '../debug/debug-log';
import { prioritizeRecheck, setReadingPlays } from '../offline/runtime';

import { loadPdfViewComponent } from './pdf-view-module';
import { openDocument, type OpenDocument } from './document';
import type { readMarkdownLinks } from './markdown-links';
import { PhoneLandscape } from './reader-landscape';
import { ReadingView, type ReadingViewProps, type SamplePage } from './reading-view';
import { type ReaderVisit, useShell } from './routes';
import { speechProvider } from '../core/providers/recording';
import { selectSavedVoice, selectVoice } from './settings';
import { samePlace } from './sync-items';
import { useProviderKey } from './use-provider-secrets';

/** What the screens are told about the Reading. */
export interface HeldReading {
  id: DocumentId;
  /** The Reader still owns the page, including during a native back transition. */
  shown: boolean;
  /** Whether its page has been read and handed to the view yet. */
  opened: boolean;
  /** Why it would not open, or null. */
  note: string | null;
  playing: boolean;
  buffering: boolean;
  pendingModel?: string;
  voiceError?: string | null;
  /** Whether the player is shown in full, and the navigation bar with it (#67). */
  chrome: boolean;
  /** The speech cursor, even when the page is being browsed elsewhere. */
  place: ReadingSpineItem | null;
  /** Before speech, only the foreground page can locate the Download mark. */
  samplePage?: SamplePage;
}

export interface ReadingHandle {
  current: HeldReading | null;
  /** The Reader for `id` is on screen: keep the Reading if it is this one, or end it and open this one. */
  show(id: DocumentId, visit?: ReaderVisit): void;
  showHighlights(id: DocumentId): void;
  showVoice(id: DocumentId): void;
  landscapeEdge: 'left' | 'right' | null;
  /** The Reader for `id` has gone: keep the Reading if it is playing, end it if it is not. */
  left(id: DocumentId, key?: string): void;
  /** End the Reading of `id`, whatever it is doing: the document is being deleted. */
  end(id: DocumentId): void;
  /** The navigation bar's height, which the Reader measures and the page keeps room for (#67). */
  setBarHeight(points: number): void;
  /**
   * The one Voice, chosen away from the Voice drawer: the Download drawer's
   * Switch voice (#329), for the Document being read or any other (#327,
   * ADR 0089). A Reading playing anywhere is read in it next.
   *
   * An enabled Provider's Voice is handed over as the Voice drawer hands one
   * over (ADR 0026): the old Voice reads on until the new one is ready, and a
   * failure leaves the old one in place, saying why. A disabled Provider's Voice
   * cannot be prepared ahead of the place, so it is taken at once, which stops
   * a playing Reading as disabling its Provider would; the next Play reads what
   * is saved in it and stops at the first sentence that is not.
   */
  chooseVoice: ReadingViewProps['onVoice'];
}

const ReadingContext = createContext<ReadingHandle | null>(null);

export function useHeldReading(): ReadingHandle {
  const handle = useContext(ReadingContext);
  if (!handle) throw new Error('useHeldReading() was called outside the shell, which is what holds the Reading.');
  return handle;
}

/** A cycle of links can put the same Document on the stack twice. */
export function readerSlot(id: DocumentId, key?: string): string {
  return key ? `reader:${id}:${key}` : `reader:${id}`;
}

interface Opened {
  PdfView: ReadingViewProps['PdfView'];
  document: OpenDocument;
  markdownLinks?: ReturnType<typeof readMarkdownLinks>;
  /** The entry's place when it was opened: both things that read it happen once, at the open. */
  position: ReadingPosition | null;
  /** The adoption that place already carries, so it is not news later (#55). */
  adoptedAt: number | null;
}

type Live = Pick<HeldReading, 'playing' | 'buffering' | 'chrome' | 'place' | 'samplePage' | 'pendingModel' | 'voiceError'>;
const BEFORE_OPEN: Live = { playing: false, buffering: false, chrome: true, place: null, voiceError: null };

export function ReadingHost({ children, landscapeEdge = null }: {
  children: ReactNode; landscapeEdge?: 'left' | 'right' | null;
}) {
  const { settings, setSettings, library, secretRevisions, sync } = useShell();
  const insets = useSafeAreaInsets();
  // Live reports belong to one Reading, even if the next one opens the same
  // Document. Only parking keeps that Reading's controls and speech (#863).
  const [held, setHeld] = useState<{
    id: DocumentId; request: symbol; shown: boolean; opened: Opened | null; note: string | null; live: Live;
    visit?: ReaderVisit;
  } | null>(null);
  const live = held?.live ?? BEFORE_OPEN;
  const [voiceDocument, showVoice] = useState<DocumentId | null>(null);
  // A pre-Play Sync can settle after navigation but before unmount. Cancel
  // only that press, leaving Sync and an already playing Reading alone (#1140).
  const pendingPlay = useRef<{ id: DocumentId; key?: string; cancel(): void } | null>(null);
  // The landscape controls reserve no strip, even while parked. Keep the
  // measured portrait height for the return trip. With a landscape first
  // open and a collapsed Player, native-stack reports zero until Show. Seed
  // that case with the phone bar from ADR 0048 (44 before iOS 26).
  const [barHeight, setBarHeight] = useState(0);
  if (landscapeEdge && barHeight === 0) {
    setBarHeight(Number.parseInt(String(Platform.Version), 10) >= 26 ? 54 : 44);
  }
  const show = useCallback(
    (id: DocumentId, visit?: ReaderVisit) => {
      const pending = pendingPlay.current;
      if (pending) {
        if (pending.id !== id || visit?.browseHref) pending.cancel();
        // Returning from the Library keeps the Reading under the new route.
        else pending.key = visit?.key;
      }
      // A paused Reader can leave and reopen the same Document in one
      // commit. Its Id never changes between renders, but its request does.
      const request = Symbol('open');
      setHeld((was) => {
        if (was?.id === id && !visit?.browseHref) {
          return was.shown && was.visit === visit ? was : { ...was, shown: true, visit };
        }
        return { id, request, visit, shown: true, opened: null, note: null, live: BEFORE_OPEN };
      });
    },
    [],
  );
  const [highlightList, showHighlights] = useState<DocumentId | null>(null);
  const left = useCallback((id: DocumentId, key?: string) => {
    const pending = pendingPlay.current;
    if (pending?.id === id && (!key || key === pending.key)) pending.cancel();
    showHighlights((was) => was === id ? null : was);
    showVoice((was) => was === id ? null : was);
    setHeld((was) => {
      if (!was || was.id !== id || (key && key !== was.visit?.key)) return was;
      return was.live.playing ? { ...was, shown: false, visit: undefined } : null;
    });
  }, []);
  const end = useCallback((id: DocumentId) => {
    if (pendingPlay.current?.id === id) pendingPlay.current.cancel();
    setHeld((was) => (was?.id === id ? null : was));
  }, []);

  const heldId = held?.id ?? null;
  const request = held?.request;
  const visitKey = held?.visit?.key;
  const onPlayWait = useCallback((cancel: () => void) => {
    if (!heldId) return;
    const pending = { id: heldId, key: visitKey, cancel };
    pendingPlay.current = pending;
    return () => {
      if (pendingPlay.current === pending) pendingPlay.current = null;
    };
  }, [heldId, visitKey]);
  const setVoicesOpen = useCallback((open: boolean) => {
    if (open) showVoice(heldId);
    else showVoice((was) => was === heldId ? null : was);
  }, [heldId]);
  const plays = live.playing;
  const recheckSection = live.place?.sectionIndex ?? 0;
  useEffect(() => {
    prioritizeRecheck(heldId, recheckSection);
    return () => prioritizeRecheck(null);
  }, [heldId, recheckSection]);
  /**
   * Speech is being heard: playing, and not still waiting for a Clip. Play that
   * is building, asking for Consent or fetching its first Clip is not yet, and a
   * refused one never is.
   */
  const speaking = plays && !live.buffering;
  const speakingRef = useRef(false);
  /**
   * Hearing a Document moves it up the Library (#228): here as speech
   * starts, and with each place written while it goes on (`reached`). Opening it
   * moves nothing; opted-in paused choices are handled separately below (#367).
   */
  useEffect(() => {
    speakingRef.current = speaking;
    if (speaking && heldId) library.heard(heldId);
    // Once per start of speech, not once per Library write.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speaking]);
  /** Told here, which outlives every screen: a playing Reading's audio keeps the app running away from the screen, and a download with it (#75). */
  useEffect(() => {
    if (!plays) return;
    setReadingPlays(true);
    return () => setReadingPlays(false);
  }, [plays]);

  /**
   * Read the bytes, once per Reading. Opening a book is a sync moment (issue
   * #20). It does not move the book up the Library: only hearing it does (#228).
   */
  useEffect(() => {
    if (!heldId || !request) return;
    // The Reader asks only for a Document the Library has (`reader-screen.tsx`).
    const entry = library.current(heldId);
    if (!entry) return;
    let alive = true;
    sync.poke('open');
    const adoptedAt = library.adoptedAt[heldId] ?? null;
    const started = Date.now();
    debugLog('document', `opening ${shortId(heldId)} `, { documentText: entry.title });
    openDocument(entry, entry.title)
      .then(async (document) => {
        debugLog('document', `opened ${shortId(heldId)} in ${Date.now() - started} ms`);
        if (!alive) return;
        const PdfView = document.identity.format === 'pdf' ? loadPdfViewComponent() : null;
        let markdownLinks: Opened['markdownLinks'];
        if (entry.format === 'md') {
          // Unavailable bindings leave their labels readable. A storage
          // exception may include an address and must not reach the Debug Log.
          try {
            const links = await import('./markdown-links');
            if (alive) markdownLinks = links.readMarkdownLinks(heldId);
          } catch { /* Keep the current page readable without cross-Document links. */ }
          if (!alive) return;
        }
        const opened = { document, PdfView, position: entry.pdfCandidate ?? entry.position, adoptedAt, markdownLinks };
        setHeld((was) => (was?.request === request ? { ...was, opened } : was));
      })
      .catch((problem: unknown) => {
        const said = problem instanceof Error ? problem.message : String(problem);
        debugLog('document', `${shortId(heldId)} would not open: ${said}`);
        if (alive) setHeld((was) => (was?.request === request ? { ...was, note: said } : was));
      });
    return () => {
      alive = false;
      debugLog('document', `closed ${shortId(heldId)}`);
    };
    // Once per Reading: the entry is rebuilt on every Library write, and
    // re-reading a 34 MB book for that would be absurd.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heldId, request]);

  const opened = held?.opened ?? null;
  const openedId = opened?.document.identity.id ?? null;
  /** This Document's own entry, read live: its title can change, and a place can arrive from another device. */
  const openedEntry = useMemo(
    () => (openedId ? library.entries.find((one) => one.id === openedId) ?? null : null),
    [library.entries, openedId],
  );
  /** A place taken from another device since the open, and only since (#20, #55). */
  const adoptedAt = openedId ? library.adoptedAt[openedId] ?? null : null;
  const adoptedPosition = openedEntry?.pdfCandidate ?? openedEntry?.position ?? null;
  const adopted = useMemo(
    () =>
      opened && adoptedAt !== null && adoptedAt !== opened.adoptedAt && adoptedPosition
        ? { at: adoptedAt, position: adoptedPosition }
        : null,
    // The position object is rebuilt on every Library write; `adoptedAt` is the event.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [adoptedAt, opened],
  );
  const key = useProviderKey(settings.provider);

  /** The one Voice, for every Document (ADR 0089). */
  const setVoice = useCallback(
    (provider: ProviderId, voice: string, fishModel?: string) => setSettings((previous) => selectVoice(previous, provider, voice, fishModel)),
    [setSettings],
  );
  /** The mounted view's handover, while there is one (`ReadingHandle.chooseVoice`). */
  const chooserRef = useRef<ReadingViewProps['onVoice'] | null>(null);
  const onVoiceChooser = useCallback((choose: ReadingViewProps['onVoice'] | null) => {
    chooserRef.current = choose;
  }, []);
  const chooseVoice = useCallback(
    (provider: ProviderId, voice: string, fishModel?: string) => {
      const active = speechProvider(settings, provider);
      if (active && settings.enabledProviders.includes(active) && chooserRef.current) chooserRef.current(active, voice, fishModel);
      else if (fishModel) setVoice(provider, voice, fishModel);
      else setSettings((previous) => selectSavedVoice(previous, provider, voice));
    },
    [settings, setSettings, setVoice],
  );
  const setRate = useCallback((rate: number) => setSettings((previous) => ({ ...previous, rate })), [setSettings]);
  /**
   * Bound to the Document that is open, never to whatever is held next: a view on its way out writes its own place.
   *
   * A place written while speech is heard (every ten seconds or so, and at its own pause) keeps the Document
   * moving up the Library with it (#228). An opted-in, changed paused choice
   * does too (#367); a stop/leave flush alone never promotes it.
   */
  const reached = useCallback((place: ReadingPlace, source?: 'paused-choice') => {
    if (!openedId) return;
    if (source === 'paused-choice') {
      const entry = library.current(openedId);
      if (entry?.position && samePlace(entry.position, place, entry.format)) return;
    }
    library.reached(openedId, place);
    if (speakingRef.current || source === 'paused-choice') library.heard(openedId);
  }, [library, openedId]);
  const report = useCallback((update: (previous: Live) => Live) => {
    setHeld(was => {
      if (!was || was.opened !== opened) return was;
      const next = update(was.live);
      return next === was.live ? was : { ...was, live: next };
    });
  }, [opened]);
  const onChrome = useCallback(
    (chrome: boolean) => report(was => was.chrome === chrome ? was : { ...was, chrome }),
    [report],
  );
  const onSection = useCallback(
    (place: ReadingSpineItem | null, samplePage?: SamplePage) =>
      report(was => was.place === place && was.samplePage === samplePage ? was : { ...was, place, samplePage }),
    [report],
  );
  const onState = useCallback(
    (playing: boolean, buffering: boolean, pendingModel?: string, voiceError?: string | null) =>
      report(was => was.playing === playing && was.buffering === buffering && was.pendingModel === pendingModel && was.voiceError === voiceError
        ? was : { ...was, playing, buffering, pendingModel, voiceError }),
    [report],
  );

  const closeHighlights = useCallback(() => showHighlights(null), []);
  const handle = useMemo<ReadingHandle>(
    () => ({
      current: held
        ? {
            id: held.id,
            shown: held.shown,
            opened: held.opened !== null,
            note: held.note,
            ...live,
            samplePage: held.shown ? live.samplePage : undefined,
          }
        : null,
      show,
      left,
      end,
      setBarHeight,
      showHighlights,
      showVoice,
      landscapeEdge,
      chooseVoice,
    }),
    [held, live, show, left, end, landscapeEdge, chooseVoice],
  );

  return (
    <ReadingContext.Provider value={handle}>
      <PhoneLandscape.Provider value={!!landscapeEdge}>
      {/*
        * Behind the navigator, and the size of the Reader's slot: the page's
        * place while the Reader is not on screen. Nothing is ever seen or
        * touched here, because every screen above it is opaque. The size is
        * what matters: the view keeps the one it had in the slot, so no resize
        * reaches epub.js.
        */}
      <Portal hostName={held?.shown ? readerSlot(held.id, held.visit?.key) : undefined} style={[styles.parked, { top: landscapeEdge ? 0 : insets.top }]}>
        {opened && held ? (
          /*
           * Hidden from VoiceOver while parked. The page is behind the navigator,
           * out of sight and out of reach of a finger, but still in the window,
           * and its buttons would otherwise be read out over the Library's
           * (measured: an XCTest query for a Library row matched the parked
           * player's `Playback speed, 1.50 times`).
           */
          <View style={styles.page} accessibilityElementsHidden={!held.shown}
            importantForAccessibility={held.shown ? 'auto' : 'no-hide-descendants'}>
          <ReadingView
            PdfView={opened.PdfView}
            landscapeEdge={landscapeEdge}
            voicesOpen={held.shown && voiceDocument === held.id}
            setVoicesOpen={setVoicesOpen}
            highlightList={held.shown && highlightList === held.id}
            closeHighlights={closeHighlights}
            shown={held.shown}
            visit={held.visit}
            markdownLinks={opened.markdownLinks}
            key={opened.document.identity.id}
            document={{ ...opened.document, title: openedEntry?.title ?? opened.document.title }}
            settings={settings}
            keyPresence={key.presence}
            credentialsWrittenAt={secretRevisions[settings.provider] ?? 0}
            position={opened.position}
            adopted={adopted}
            onRate={setRate}
            onVoice={setVoice}
            onVoiceChooser={onVoiceChooser}
            onPlayWait={onPlayWait}
            onReached={reached}
            barHeight={landscapeEdge ? 0 : barHeight}
            onChrome={onChrome}
            onState={onState}
            onSection={onSection}
          />
          </View>
        ) : null}
      </Portal>
      {children}
      </PhoneLandscape.Provider>
    </ReadingContext.Provider>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  parked: { bottom: 0, left: 0, position: 'absolute', right: 0 },
});
