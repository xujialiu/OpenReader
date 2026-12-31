import { LookupDrawer } from './lookup-drawer';
import { SavedHighlights } from './saved-highlights';
import { useLookup } from './use-lookup';

/**
 * The reader screen: the document, and the player floating over it.
 *
 * The controls are `player.tsx` and the two sheets beside it; what is here is the
 * wiring, and three things worth reading twice.
 *
 * **The player floats.** The document fills the screen and the player is
 * positioned over the bottom of it, so the text does not reflow when the player
 * appears, goes, collapses or expands (ADR 0020). Nothing about `<Reader>`'s size
 * mentions the player, which is what makes that true rather than nearly true. The
 * navigation bar floats over the top the same way and comes and goes with the
 * player (#67, ADR 0048), so `<Reader>`'s size does not mention it either.
 *
 * **Which means the centring has to be told.** ADR 0011 centres the spoken
 * Utterance against the scroll container's own height, and the player now covers
 * the bottom of that container — so the middle of the *visible* text is not the
 * middle of the container, and the difference changes when the player collapses.
 * The player measures itself and the height goes straight to the renderer
 * (`bridge.setInset`), and the bar's goes with it (`bridge.setBar`). It is a live
 * coupling, not a constant: the centring runs once per Utterance on the Clip cue,
 * so an offset that went stale is not corrected by anything.
 *
 * **It says what it is doing.** Which Utterance is being read, at which Highlight
 * Level, and what the last thing to refuse said. `docs/PHILOSOPHY.md` rule 1 is
 * honest signals, and a player that cannot say whether it is highlighting the word
 * or the sentence leaves the owner to guess at exactly the thing this app is for.
 * Those lines live inside the player so that collapsing hides them with the rest.
 *
 * It is rendered by the shell (`reading-host.tsx`, #68) rather than by the
 * Reader screen, and moved into the screen's slot while the Reader shows it, so
 * that it goes on reading when the owner goes back to the Library.
 *
 * It is mounted per Document, keyed by it, so that opening another one starts with
 * a new bridge, a new engine and none of the previous book's Blocks. The renderer
 * keeps its section index outside React (`blocks.ts`), and a remount is the honest
 * way to clear it.
 */


import { illustrationSource } from './illustration-page';
import { IllustrationView, type OpenIllustration } from './illustration-view';
import { Reader, ReaderProvider, useReader } from '@epubjs-react-native/core';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PdfReader, skippedPages } from '../renderer/pdf-reader';
import type { PdfLayout, PdfSource } from '../core/document/pdf';
import { pdfNavigation } from './pdf-navigation';
import { AppState, type LayoutChangeEvent, StyleSheet, Text, View } from 'react-native';
import { documentSafeEdges } from './layout-widths';
import { SafeAreaView } from 'react-native-safe-area-context';
import { type ReadingPlace, type ReadingPosition, readLocator } from '../core/document';
import { anchoredStart, contentsOf, currentRow, fragmentOf, type NavigationEntry, type ReadingSpineItem } from '../core/document/contents';
import { MULTILINGUAL, type ProviderId } from '../core/providers/types';
import { cutText, debugLog, shortId } from '../debug/debug-log';
import { onDebugNote } from '../debug/debug-note';
import { DEBUG_MODE } from '../debug/mode';
import { chapterOf, restateNowPlaying, useNowPlaying } from '../now-playing';
import { playRequested } from '../now-playing/play-intent';
import type { OfflineVoice } from '../offline/model';
import { recordingProvider } from '../core/providers/recording';
import { narrationLabel, withFishModel } from '../offline/narration-voice';
import { chapterProgress, hasSavedVoice, inventoryError, inventoryReady, planOf, releaseProgress, requestInventory, requestProgress, savedVoices, useDownloads } from '../offline/runtime';
import { resolveMargins } from '../renderer/margins';
import { ContentsSheet } from './contents-sheet';
import { INK } from './controls';
import type { OpenDocument } from './document';
import { documentLinkPrompt } from './document-link';
import { useDocumentCover } from './document-cover';
import { downloadedRows } from './download-rows';
import { Player } from './player';
import { prepareIllustrationPage, useReaderFileSystem } from './reader-file-system';
import type { readMarkdownLinks } from './markdown-links';
import { type ReaderVisit, useShell } from './routes';
import { type AppSettings, NO_PROVIDER_SENTENCE, PROVIDER_LABELS, readiness, readinessNote } from './settings';
import { TEXT } from './text-styles';
import type { SecretPresence } from './use-provider-secrets';
import { type ReadingStatus, useReading } from './use-reading';
import { useSleepTimer } from './use-sleep-timer';
import { useVoiceLists } from './use-voices';
import { knownVoice } from './voice-catalog';
import { VoiceSheet } from './voice-sheet';
import { voiceInList } from './voices';
// WALKTHROUGH-HARNESS
import { type HarnessCommand, hlog, probeScript, statusLine, useHarnessCommands } from './walkthrough-harness';

/**
 * How often a Reading Position is written to the Library while the reading is
 * under way, at most.
 *
 * ADR 0019 says the Library file is written after every change, and a Reading
 * Position changes once an Utterance — every few seconds. Rewriting a few tens
 * of kilobytes that often is not expensive, but it is not free either, and the
 * thing being protected is a force-quit: at three seconds a sentence this loses
 * at most the last three or four sentences, which is inside the paragraph the
 * owner was listening to. The Reading's end writes unconditionally, so the
 * ordinary way out loses nothing at all.
 */
const POSITION_INTERVAL_MS = 10_000;

/**
 * How many times the page may be opened again within `PAGE_RESTART_WINDOW_MS`
 * after its web content process ended (#120). One more, and the page is left
 * as it is: a page that ends its process every time it opens would otherwise
 * be reopened for ever, at the cost of a book read in and laid out each time.
 */
const PAGE_RESTARTS = 3;
const PAGE_RESTART_WINDOW_MS = 60_000;

/** A one-shot measurement, only needed if Download has no speech cursor (#574). */
export type SamplePage = (receive: (place: ReadingSpineItem | null) => void) => void;

export interface ReadingViewProps {
  PdfView: typeof import('./pdf-view').default | null;
  landscapeEdge: 'left' | 'right' | null;
  voicesOpen: boolean;
  setVoicesOpen(open: boolean): void;
  highlightList?: boolean;
  closeHighlights?(): void;
  /** The held Reading can live above the navigator while its page is hidden. */
  shown: boolean;
  visit?: ReaderVisit;
  markdownLinks?: ReturnType<typeof readMarkdownLinks>;
  document: OpenDocument;
  settings: AppSettings;
  /**
   * What the Keychain says about the chosen Provider's key. The screen holds it,
   * because the sheet is what changes it.
   *
   * The whole value rather than a boolean: until the lookup has answered there is
   * nothing to claim, and "the Keychain would not say" is a third answer that is
   * worth showing rather than reading as "no key" (`src/keys/refusal.ts`).
   */
  keyPresence: SecretPresence;
  /**
   * The shell's count of credential writes, passed straight to `useReading`.
   *
   * Here rather than read from the shell inside this component because every
   * other thing it shows arrives as a prop from `reader-screen.tsx`, and a
   * component that takes its settings from one place and its credentials from
   * another is one that can show the two disagreeing.
   */
  credentialsWrittenAt: number;
  /**
   * Where the reading stopped (ADR 0008), or null for a Document that has not
   * been read. **The whole position, not the CFI**, because it does two things
   * and they are not the same thing.
   *
   * Its locator goes to `<Reader initialLocation>`, which the library applies
   * inside its own `onReady` by asking epub.js to display it. That moves the
   * **page** — a frame later: epub.js runs the display on its next animation
   * frame, and the highlighter installed just after the ask reports what is on
   * the page before then, which is the start of the book (#51).
   *
   * Its anchor is what moves the **reading**: `use-reading.ts` resolves it
   * against the Blocks as they report and hands the Utterance to the engine. The
   * two halves were written together by `readingPositionAt` precisely so that
   * they describe one place, and splitting them here — a CFI to the page and
   * nothing to the voice — is what ADR 0019 recorded as not done.
   */
  position: ReadingPosition | null;
  /**
   * A place that arrived from another device while this book is open, or null
   * (issue #20): `at` is when it arrived, which is what the effect keys on, and
   * `position` is where it points. The reading moves there unless it is playing;
   * then it may move there when it stops (`resumeAt`, #105).
   */
  adopted: { at: number; position: ReadingPlace } | null;
  onRate(rate: number): void;
  /** A Provider and a Voice together: a Voice belongs to exactly one Provider (CONTEXT.md). */
  onVoice(provider: ProviderId, voice: string, fishModel?: string): void;
  /**
   * This view's way of choosing a Voice, handed to the host while it is mounted
   * and taken back (`null`) as it goes: the Download drawer's "Use downloaded
   * voice" reaches a playing Reading through it, and is handed over as the Voice
   * drawer's choice is (#327, ADR 0089).
   */
  onVoiceChooser?(choose: ReadingViewProps['onVoice'] | null): void;
  /** Let the host cancel a pending Play as soon as the Reading ends. */
  onPlayWait?(cancel: () => void): (() => void) | undefined;
  /** Speech is throttled and flushed at stop/leave. An opted-in paused choice is immediate and also promotes the Document (#367). */
  onReached(place: ReadingPlace, source?: 'paused-choice'): void;
  /**
   * How tall the navigation bar over the top of the page is, in points, whether
   * or not it is shown (#67). The screen measures it; the page keeps that much
   * space above the document, and the centring leaves it out while it is shown.
   */
  barHeight: number;
  /**
   * Whether the player is shown in full, which is when the navigation bar is
   * too (#67): they come and go together, so that one state says what is on the
   * screen and any pause or note that brings the player back brings the bar.
   */
  onChrome(shown: boolean): void;
  /**
   * Whether the reading is playing and whether it is waiting for audio (#68):
   * what the Library's Reading Button shows while this view is held out of sight.
   */
  onState(playing: boolean, buffering: boolean, pendingModel?: string, voiceError?: string | null): void;
  /**
   * The Reading’s place, for the download drawer to
   * mark and open at the same chapter (#88, #212). The drawer is the screen's,
   * not this view's, so it hears it through the shell as the Reading Button does.
   * It changes when the reading enters another spine item or, in a file several
   * chapters share, another chapter, and not at every sentence.
   */
  onSection(place: ReadingSpineItem | null, samplePage?: SamplePage): void;
}

/**
 * Where the reading is, in one sentence.
 *
 * The two "no Utterances" states are kept apart, because they were one sentence
 * and it was false in the commoner of the two. Nothing having rendered is a
 * document that has not started. A section having rendered and yielded nothing is
 * a **cover page** — a `<svg><image/></svg>` with no text in it, which is how most
 * EPUBs begin — and telling the owner to wait for it is a dead end they cannot
 * leave, because the thing they are waiting for has already happened.
 */
function readingLine(status: ReadingStatus, settings: AppSettings): string {
  if (status.utterance !== null) {
    const where = `Utterance ${status.utterance + 1} of ${status.known}`;
    if (!status.playing) return `Paused at ${where}.`;
    /**
     * **No Highlight Level until a Clip has answered.** `utterance` is set the
     * moment Play is pressed and `level` only when a Clip arrives with or without
     * Word Timings, so for the second or two between them this line used to claim
     * "highlighting the whole Utterance" — the Level that means the Provider
     * reported no timings. Sub-second on a warm cache and a second or two on a cold
     * one, and it is a claim about the one thing this app exists to do
     * (notes/NOTES_2026-09-20.md, 07:02). Null is not a third Level to name: the
     * sentence simply does not make the claim yet.
     */
    if (status.level === null) return `Reading ${where}.`;
    return `Reading ${where}, highlighting ${status.level === 'word' ? 'the word' : 'the whole Utterance'}.`;
  }
  if (status.playing) return `Waiting for the first Clip from ${PROVIDER_LABELS[settings.provider]}.`;
  if (status.known > 0) return `${status.known} Utterances ready. Tap a word to read from there.`;
  if (!status.rendered) return 'Waiting for the document to render its first section.';
  if (status.seeking) return 'Looking for the first section of this document with text in it.';
  return `${status.rendered.href} has no text to read — a cover page usually has none. Play moves to the first section that has.`;
}

/**
 * What the owner is told about Word Timings, and when.
 *
 * Two different claims, and they are kept apart. Before a Clip has played, the
 * Provider's own `capabilities.wordTimestamps` is all there is. Once one has
 * played, whether it carried timings is a fact about this Voice on this server —
 * which is the one that matters, because a wrong address behind the Local
 * provider looks exactly like a Voice with no timings.
 */
function highlightLine(status: ReadingStatus): string | null {
  if (status.level === 'utterance') {
    return 'This Clip came with no Word Timings, so the whole Utterance is highlighted. Nothing is estimated (ADR 0005).';
  }
  if (status.level === 'word') return null;
  if (status.reportsWordTimings === false) {
    return 'This Provider reports no Word Timings, so the reading is highlighted an Utterance at a time.';
  }
  if (status.reportsWordTimings === true) return 'This Provider reports Word Timings, so the word being spoken is highlighted.';
  return null;
}

// ReadingHost keys this view by Document. Keep the EPUB library's Contents,
// language and last location through parking and page restarts, but never
// expose them to the next Reading while its own page is opening (#833).
export function ReadingView(props: ReadingViewProps) {
  return <ReaderProvider><ReadingPage {...props} /></ReaderProvider>;
}

function ReadingPage({
  landscapeEdge, voicesOpen, setVoicesOpen, highlightList, closeHighlights, shown, visit, markdownLinks,
  document,
  settings,
  keyPresence,
  credentialsWrittenAt,
  position,
  adopted,
  onRate,
  onVoice,
  onVoiceChooser,
  onPlayWait,
  onReached,
  barHeight,
  onChrome,
  onState,
  onSection,
  PdfView,
}: ReadingViewProps) {
  const fileSystem = useReaderFileSystem('visible', document.identity.id);
  const { sync, library, setSettings, watchAudioRoute } = useShell();
  /**
   * `toc` as well as `getMeta` now. The library's own template already posts the
   * whole navigation at load and stores it here; nothing in `src/` had read it. It
   * is the other half of the contents list, the first half being the spine's hrefs
   * from the document message.
   */
  // WALKTHROUGH-HARNESS: `injectJavascript` is the harness's only probe into the WebView.
  const { getMeta, toc, injectJavascript, currentLocation } = useReader();
  /**
   * `readLocator` rather than reaching into the position: a `Locator` is opaque
   * by construction (ADR 0007) and this is its one door — it hands back the CFI
   * only if the locator really is one this Document's format can resolve.
   */
  const resumeAt = useMemo(
    () => (position ? readLocator(position.locator, document.identity.format) : null),
    [position, document.identity.format],
  );
  /** Where the Reading reports a stop; filled in below, beside the place it writes. */
  const stoppedRef = useRef<(place: ReadingPlace | null) => void>(() => {});
  const onStopped = useCallback((place: ReadingPlace | null) => stoppedRef.current(place), []);
  const speechRef = useRef<(place: ReadingPlace | null) => void>(() => {});
  const onSpeech = useCallback((place: ReadingPlace | null) => speechRef.current(place), []);
  const pointedRef = useRef<(place: ReadingPlace) => void>(() => {});
  const onPointed = useCallback((place: ReadingPlace) => pointedRef.current(place), []);
  /** Where the Reading reports the Sleep Timer's pause (#326); filled in beside the timer below. */
  const sleptRef = useRef<() => void>(() => {});
  const onSlept = useCallback(() => sleptRef.current(), []);
  const [illustration, setIllustration] = useState<OpenIllustration | null>(null);
  const [illustrationError, setIllustrationError] = useState(false);
  const showIllustration = useCallback((source: string, background: string) => {
    const root = fileSystem.publicationRoot;
    if (!shown || !root || !fileSystem.documentDirectory) return;
    const src = illustrationSource(source, root);
    try {
      if (!src) throw new Error('Unavailable image');
      const page = prepareIllustrationPage(fileSystem.documentDirectory);
      setIllustrationError(false);
      setIllustration({ page, root, src, background });
    } catch {
      setIllustrationError(true);
    }
  }, [fileSystem, shown]);
  const [pdf] = useState(() => document.identity.format === 'pdf' ? new PdfReader() : undefined);
  const [pdfLayout, setPdfLayout] = useState<PdfLayout | null>(null);
  const [originalPdf, setOriginalPdf] = useState<PdfSource | null>(null);
  const pdfSource = pdfLayout?.source ?? originalPdf;
  const [pdfPage, setPdfPage] = useState(0);
  const [skipped, setSkipped] = useState<number[]>([]);
  const rememberSkip = useCallback((pages: number[]) =>
    setSkipped(held => [...new Set([...held, ...pages])].sort((a,b) => a-b)), []);
  useEffect(() => { pdf?.setColours(settings.appearance.highlight); }, [pdf, settings.appearance.highlight]);
  const hasKey = keyPresence.state === 'refused' || keyPresence.state === 'unknown' ? null : keyPresence.state === 'held';
  const { current: currentEntry } = library;
  // Only the raw, bound hrefs go into the page. It never chooses a Document Id.
  const activeLinks = useMemo(() => markdownLinks && [...markdownLinks]
    .filter(([, target]) => currentEntry(target.id)?.format === 'md')
    .map(([href]) => href), [markdownLinks, currentEntry]);
  const browseHref = document.identity.format === 'md' ? visit?.browseHref : undefined;
  const linkHandler = useRef<((href: string, origin: string) => void) | null>(null);
  const onDocumentLink = useCallback((href: string, origin: string) => {
    if (shown && (!visit || visit.current())) linkHandler.current?.(href, origin);
  }, [shown, visit]);
  const { confirmPdfPosition } = library;
  const pdfSync = useMemo(() => pdf && ({
    fallback(place: ReadingPlace) {
      const entry = currentEntry(document.identity.id);
      return entry?.pdfCandidate === place ? entry.position : null;
    },
    confirm(place: ReadingPlace) { confirmPdfPosition(document.identity.id, place); },
  }), [pdf, currentEntry, confirmPdfPosition, document.identity.id]);
  const reading = useReading(settings, { hasKey, writtenAt: credentialsWrittenAt }, position, document.identity.id,
    onStopped, onSpeech, onSlept, onPointed, showIllustration, pdf,
    pdf ? undefined : { onDocumentLink, markdownLinks: activeLinks }, browseHref, pdfSync);
  /** Set beside Play, which also owns the pre-Play sync wait. */
  const pauseRef = useRef<typeof reading.pauseForSelection>(() => undefined);
  const pauseForLookup = useCallback((carryOn: () => void) => pauseRef.current(carryOn), []);
  const lookup = useLookup(settings.lookup, reading, shown, pauseForLookup,
    (preferredMode) => setSettings((was) => ({ ...was, lookup: { ...was.lookup, preferredMode } })));
  const [lookupOnScreen, setLookupOnScreen] = useState(false);
  // A request can succeed even if the sheet never appears (#578). Keep the
  // Player available until the native content takes its place.
  const hidePlayer = !!lookup.selection && lookupOnScreen;
  const lookupSurface = !lookup.selection ? 'closed' : lookup.selection.directNote ? 'note' : lookupOnScreen ? 'shown' : 'unconfirmed';
  useEffect(() => {
    if (DEBUG_MODE) debugLog('lookup', `drawer=${lookupSurface} playerMounted=${!hidePlayer}`);
  }, [lookupSurface, hidePlayer]);
  useDownloads();
  const recording = recordingProvider(settings, settings.provider);
  useEffect(()=>{void requestInventory(document.identity.id,withFishModel({provider:recording,voice:settings.voice}, settings.fish.model)).catch(()=>{});},[document.identity.id,recording,settings.voice,settings.fish.model]);
  const savedVoice = hasSavedVoice(document.identity.id, recording, settings.voice, settings.fish.model);
  const { playing, buffering, pendingVoice, voiceError } = reading.status;
  useEffect(() => {
    onState(playing, buffering, pendingVoice?.fishModel, voiceError);
  }, [playing, buffering, pendingVoice, voiceError, onState]);
  const voices = useVoiceLists(settings);
  const [displayError, setDisplayError] = useState<string | null>(null);
  const pageUnavailable = !pdf && displayError !== null && reading.status.known === 0;
  // undefined means closed. An open Contents may have no identifiable page yet.
  const [visiblePlace, setVisiblePlace] = useState<ReadingSpineItem | null>();
  const contentsOpen = visiblePlace !== undefined;
  const opening = useRef(0);
  const openContents = () => {
    const request = ++opening.current;
    // Only the live page can distinguish chapters in the same file.
    setVisiblePlace(null);
    reading.bridge.contentsPlace((place) => {
      if (place && opening.current === request) setVisiblePlace(place);
    });
  };
  const closeContents = useCallback(() => {
    opening.current++;
    setVisiblePlace(undefined);
  }, []);
  const closeVoices = useCallback(() => setVoicesOpen(false), [setVoicesOpen]);
  /**
   * Parked, the view closes its Drawers (#214, ADR 0049). A Reading left
   * playing keeps this view behind the navigator, and a Drawer still asked for
   * would go on being presented over the Library. Closed through each Drawer's
   * ordinary path, so the one-at-a-time queue is free once it is down;
   * `useLookup` closes the lookup Drawer on the same `shown`.
   */
  useEffect(() => {
    if (shown) return;
    closeHighlights?.();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    closeContents();
    setVoicesOpen(false);
    setIllustration(null);
    setIllustrationError(false);
  }, [shown, closeHighlights, closeContents, setVoicesOpen]);
  /** Down to the Reading Button, or the whole strip and the navigation bar with it (#67). Here rather than in the player because pausing re-opens both, and the pause is this screen's. */
  const [collapsed, setCollapsed] = useState(false);
  /**
   * The size to give `<Reader>`, in points, measured rather than inherited.
   *
   * Its `width`/`height` default to `'100%'` and it puts them on the WebView,
   * several wrappers below — the last of them the gesture library's
   * `TouchableWithoutFeedback`, which has no height of its own. A percentage
   * resolves against that, so the WebView lays out at nothing: epub.js renders
   * the section, the highlighter walks it and reports its Blocks, and the page
   * is blank. It looks like a rendering failure and is a layout one, which is
   * why this is measured and passed as numbers.
   *
   * It is measured on the element the document fills, which the player is *over*
   * rather than beside — so this number does not change when the player does.
   */
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const measure = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    // A zero size is never the page's (#68): it is this view between two places,
    // a slot that has not been laid out yet. Passing it on would resize the
    // WebView, and a resize destroys every epub.js view.
    if (width < 1 || height < 1) return;
    setSize((was) => (was && was.width === width && was.height === height ? was : { width, height }));
  }, []);
  // A library/settings save has no reading width. Only a visible, measured
  // page can convert the old point choice; future resizes keep its percentage.
  const width = size?.width ?? 0;
  useEffect(() => {
    if (!shown || width <= 0 || settings.appearance.marginsUnit !== 'points') return;
    setSettings((was) => {
      const appearance = resolveMargins(was.appearance, width);
      return appearance === was.appearance ? was : { ...was, appearance };
    });
  }, [shown, width, settings.appearance.marginsUnit, setSettings]);

  /**
   * The page, and how many times it has been opened again (#120).
   *
   * iOS can end the web content process that draws the book: memory, or a long
   * idle while the app is suspended (on the owner's phone, 13 minutes after a
   * pause, `JETSAM_REASON_MEMORY_LONGIDLE_EXIT`). The WebView is then empty and
   * nothing fills it again, while the Reading, which lives here and not in the
   * page, is untouched. So only `<Reader>` is mounted again, by its key, and the
   * Reading carries on: a voice that was playing keeps playing. The new page
   * opens at the sentence the bridge last cued (`restart()`), else where the old
   * page was, else where the book opened; the bridge paints the sentence once the
   * new page has reported it.
   */
  const [page, setPage] = useState<{ generation: number; at: string | null; ready: boolean }>({
    generation: 0, at: null, ready: false,
  });
  // Invalidate callbacks and Debug probes immediately, before React mounts the replacement.
  const liveGeneration = useRef(0);
  const receive = reading.bridge.readerProps.onWebViewMessage;
  const onWebViewMessage = useCallback((event: unknown) => {
    if (page.generation === liveGeneration.current) receive(event);
  }, [page.generation, receive]);
  const restarts = useRef<number[]>([]);
  const restartBridge = reading.bridge.restart;
  const shownAt = currentLocation?.start?.cfi || null;
  const onPageGone = useCallback(() => {
    if (page.generation !== liveGeneration.current) return;
    const generation = ++liveGeneration.current;
    const now = Date.now();
    restarts.current = [...restarts.current.filter((at) => now - at < PAGE_RESTART_WINDOW_MS), now];
    if (restarts.current.length > PAGE_RESTARTS) {
      setPage((was) => ({ ...was, ready: false }));
      debugLog('renderer', `the page's web content process ended, ${restarts.current.length} times in a minute: the page is not opened again`);
      return;
    }
    const at = restartBridge() ?? shownAt ?? resumeAt;
    debugLog('renderer', `the page's web content process ended; the page opens again at ${at ? cutText(at) : 'the start of the book'}`);
    setPage({ generation, at, ready: false });
  }, [restartBridge, shownAt, resumeAt, page.generation]);

  /**
   * epub.js has displayed the book, so its metadata is in and the highlighter has
   * been installed — the Blocks of the first section are on their way. The
   * language goes in now because it decides how the text is split, and the
   * document's own is the only one that is ever used (ADR 0006).
   *
   * The metadata's title is not taken: a Document keeps the name of the file it
   * was added from (#226, ADR 0059).
   */
  const onReady = useCallback(() => {
    // The EPUB fling handler can call rendition.prev()/next() before the page
    // script has run (#583). Only this page's first display enables it.
    if (page.generation !== liveGeneration.current) return;
    setPage({ ...page, ready: true });
    setDisplayError(null);
    reading.opened(getMeta().language);
  }, [getMeta, reading, page]);

  /**
   * Where speech got to, written down.
   *
   * The last position is kept in a ref rather than fetched at unmount, because
   * `useReading`'s own cleanup runs first — it is registered first, being a hook
   * of this component — and it clears the Utterance the position would be built
   * from. So the position is taken at each Clip boundary, where everything it
   * needs is certainly still there, and the ref is what the Reading's end
   * writes.
   */
  const status = reading.status;
  const positionRef = useRef<(() => void) | null>(null);
  const onReachedRef = useRef(onReached);
  useEffect(() => {
    onReachedRef.current = onReached;
  }, [onReached]);
  const writtenAtRef = useRef(0);
  const { current } = library;
  const documentId = document.identity.id;
  const rememberPosition = useCallback((place: ReadingPlace) => {
    // Sync can commit before its adoption reaches this view, even in the
    // render that unmounts it. A rename or shelf reorder keeps the position
    // object. A new position retires this particular stop/leave write (#673).
    const latest = () => {
      const entry = current(documentId);
      return entry?.pdfCandidate ?? entry?.position;
    };
    let saved = latest();
    positionRef.current = () => {
      if (saved === undefined || latest() !== saved) return;
      onReachedRef.current(place);
      // A throttled sentence may first reach the Library on stop. If the
      // file refused it, leave can retry that same position (#674).
      saved = latest();
    };
  }, [current, documentId]);

  useEffect(() => {
    pointedRef.current = (place) => {
      // Explicit paused choices bypass the speech throttle, but retain the
      // same writeback snapshot for stops/leave. No new sync moment (#367).
      writtenAtRef.current = Date.now();
      onReachedRef.current(place, 'paused-choice');
      rememberPosition(place);
    };
  }, [rememberPosition]);

  useEffect(() => {
    speechRef.current = (place) => {
      // Speech, not the displayed cursor (#96). A paused tap may show the same
      // Utterance that Play later starts, so an effect on status.utterance would
      // both write the tap and miss that actual start. Null is a remote adoption:
      // its true Stamp already lives in the Library and retires local writeback.
      positionRef.current = null;
      if (!place) return;
      const now = Date.now();
      if (now - writtenAtRef.current >= POSITION_INTERVAL_MS) {
        writtenAtRef.current = now;
        onReachedRef.current(place);
      }
      rememberPosition(place);
    };
  }, [rememberPosition]);

  const syncRef = useRef(sync);
  useEffect(() => {
    syncRef.current = sync;
  }, [sync]);

  /**
   * A stop is a sync moment (issue #20, ADR 0031), whatever made it: the owner's
   * pause, a Word Lookup's, the headphones coming out or the AirPods switching
   * away, a refused Clip, the end of the book (#155). It may also be the moment
   * a locked phone is suspended, so the place is written now rather than at the
   * ten-second mark and the run starts at once. `useReading` calls this from
   * its one stop exit, after it has settled a place kept from another device,
   * so `place` is null when the Library already holds the newer one (#154).
   */
  useEffect(() => {
    stoppedRef.current = (place) => {
      if (place) {
        writtenAtRef.current = Date.now();
        positionRef.current?.();
      }
      syncRef.current.poke('pause');
    };
  }, []);
  useEffect(
    () => () => {
      // The Reading ending is a sync moment (issue #20): the place is written
      // first, so the run that follows carries it. It ends when the Reader goes
      // while it is paused, when another document is opened, and when this one
      // is deleted (#68); going back while it plays does not unmount this view.
      // useReading's earlier cleanup has already retired this writeback if a
      // newer adopted place was still kept (#249), without seeking the dying page.
      positionRef.current?.();
      syncRef.current.poke('leave');
    },
    [],
  );

  /**
   * A place from another device, while this book is open (issue #20). Keyed on
   * when it arrived, so each arrival is offered once. `resumeAt` declines it
   * while playing and settles it itself when the reading stops (#105). An arrival
   * Play has already passed on from its own sync is held or being read by then,
   * and is taken once (#54).
   */
  const takePlace = reading.resumeAt;
  useEffect(() => {
    // Taken, so the place held for the way out is the adopted one — which is
    // already stored and is not written again (`use-reading.ts`, `reachedRef`).
    if (adopted && takePlace(adopted.position)) positionRef.current = null;
  }, [adopted, takePlace]);

  /**
   * The document's contents, flattened once per document.
   *
   * Here rather than inside the sheet because two things read it now: the sheet,
   * and the lock screen's second line (ADR 0016). Measured on the owner's book at
   * 0.772 ms for all 2,076 entries, so the cost is the memo, not the work.
   *
   * The library types its own entries with a `parent` that is an unreliable id and
   * `subitems: any[]`; `NavigationEntry` is the structural subset
   * `core/document/contents.ts` will trust, and nesting comes from `subitems`.
   */
  const contents = useMemo(() => contentsOf(pdfSource ? pdfNavigation(pdfSource) : toc as readonly NavigationEntry[],
    status.spineHrefs), [pdfSource, toc, status.spineHrefs]);

  /**
   * The Sleep Timer (#326, ADR 0088), held here because this view lives as
   * long as the Reading does. `When Current Chapter Ends` only for a Document
   * whose Contents names somewhere to go (owner's Q6). Its pause is like any
   * other: the place is written and a sync starts (`stoppedRef`), and the
   * player opens with the bar, as the owner's own pause opens them (owner's Q9).
   */
  const chapterOffered = contents.rows.some((row) => row.target !== null);
  const sleep = useSleepTimer(status.playing, contents.rows, reading.stopAt);
  const sleepSlept = sleep.slept;
  useEffect(() => {
    sleptRef.current = () => {
      sleepSlept();
      setCollapsed(false);
    };
  }, [sleepSlept]);

  // The last rendered section can be prefetched well below the viewport.
  // In the absence of a speech cursor Download samples the page on open.
  const at = status.section;
  /**
   * The same, with what tells apart the rows of a file that several share
   * (#212): where the page says each Contents fragment there starts, and the
   * Block the reading is in, moved back to the first Block of its chapter
   * (`anchoredStart`), which gives the same answer and changes only when the
   * reading crosses into another chapter.
   */
  const anchors = at === null ? null : status.anchors.get(at) ?? null;
  const settled = anchors && status.block !== null ? anchoredStart(anchors, status.block) : null;
  const readingPlace = useMemo<ReadingSpineItem | null>(
    () => (at === null ? null : { sectionIndex: at, block: settled, anchorsBySection: status.anchors }),
    [at, settled, status.anchors],
  );
  const contentsPlace = useMemo(() => visiblePlace
    ? { ...visiblePlace, anchorsBySection: status.anchors } : null,
  [visiblePlace, status.anchors]);
  const measurePage = reading.bridge.contentsPlace;
  const samplePage = useCallback<SamplePage>(receive => {
    measurePage(place => receive(place && { ...place, anchorsBySection: status.anchors }));
  }, [measurePage, status.anchors]);
  useEffect(() => {
    onSection(readingPlace, shown && !readingPlace ? samplePage : undefined);
  }, [readingPlace, shown, samplePage, onSection]);

  /**
   * The Contents rows that carry the Downloaded check (#134), counted in the
   * Player's Voice, the one Play would read from the phone, and none while no
   * Voice is chosen. The Download drawer counts in the same Voice
   * (`reader-actions.tsx`). Asked for only while Contents is open: while it is
   * asked for, every saved clip of a running Download reads the progress again,
   * which costs nothing a closed drawer would show. Contents opens without
   * waiting for it; the checks are drawn when it arrives, and move as clips are
   * saved or deleted.
   */
  const playerVoice = useMemo<OfflineVoice | null>(
    () => (settings.voice.trim() ? withFishModel({ provider: recording, voice: settings.voice, label: settings.voice }, settings.fish.model) : null),
    [recording, settings.voice, settings.fish.model],
  );
  useEffect(() => {
    if (!contentsOpen || !playerVoice) return;
    requestProgress(document.identity.id, playerVoice);
    return () => releaseProgress(document.identity.id, playerVoice);
  }, [contentsOpen, document.identity.id, playerVoice]);
  const plan = planOf(document.identity.id);
  const progress = playerVoice ? chapterProgress(document.identity.id, playerVoice) : null;
  const downloaded = useMemo(
    // Until a progress has been read, `chapterProgress` answers with a new empty
    // map each time; answering that with the one empty set keeps the drawn rows
    // from being drawn again on every render of the reader.
    () => (contentsOpen && plan && progress?.size ? downloadedRows(contents.rows, plan.chapters, progress) : NONE_DOWNLOADED),
    [contentsOpen, contents.rows, plan, progress],
  );

  /** The Play still waiting for sync. Pause or a newer request retires its ticket (#160, #435). */
  const playRequestRef = useRef<symbol | null>(null);
  /**
   * A press of Play is waiting for its sync: the Player shows it as starting,
   * spinner and Pause, from the moment of the press (#304). Before, nothing
   * changed for up to `WAIT_MS`, and with a server that did not answer the press
   * looked ignored. The Reading's own status is not touched, so nothing else
   * takes the wait for a playing Reading; `reading.play()` takes over the
   * Player's state where the wait ends.
   */
  const [awaitingSync, setAwaitingSync] = useState(false);
  /**
   * Pause, and the one path there is.
   *
   * **Pausing re-opens the player**, and the navigation bar with it (#67) — the assumption is that the owner is about to
   * do something else, go back a sentence or change the Voice, so the controls
   * arriving at that moment is convenient. That line used to live in `player.tsx`,
   * next to the button. It is here now because the lock screen has a pause too
   * (ADR 0016), and a remote press has to leave this screen in a state it agrees
   * with: two pauses written to behave the same is two pauses that will stop
   * behaving the same. A selection and a Pronunciation interrupt temporarily
   * and keep the controls as they were (#590).
   *
   * A Play still waiting for its sync is taken back (#160), as Pause takes
   * back every other wait a press of Play can be in (`use-reading.ts`).
   *
   * Writing the place and starting a sync are not here: every stop does both,
   * this one included, from `stoppedRef` above.
   */
  const pause = useCallback(() => {
    reading.pause();
    setCollapsed(false);
    playRequestRef.current = null;
    setAwaitingSync(false);
    lookup.cancelAudio();
    // `reading` is a fresh object every render; its `pause` is the stable callback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading.pause, lookup.cancelAudio]);

  // The graph handles a sounding Reading. While Play waits for Sync,
  // permission, text or a first Clip, it can be paused or absent (#922).
  const routeChanged = useEffectEvent((reason: string) => {
    if (reason !== 'OldDeviceUnavailable' || reading.isSpeaking()) return;
    if (!playRequestRef.current && !playRequested()) return;
    pause();
    if (!status.playing) restateNowPlaying();
  });
  useEffect(() => watchAudioRoute?.(reason => routeChanged(reason)), [watchAudioRoute]);

  /**
   * Play, after one look at the folder (issue #20): a place from another device
   * that is newer than this one wins while the book is paused, so the run is
   * waited for — up to `WAIT_MS` — and the reading starts from wherever is
   * newest. The outcome is that run's own, so a sync queued meanwhile cannot
   * hide what it adopted; and a place whose section has not rendered yet is
   * waited for by `reading.play()` rather than given up (#54). Past the bound,
   * or with the server down, it starts from here; with a server just found
   * unreachable it starts at once, without waiting (#304, `use-sync.ts`). A place
   * the run takes after that does not move the reading while it plays; the
   * Reading keeps it and takes it when it stops, unless the reading has moved on
   * since (#105). The Player shows the press as starting throughout the wait (#304).
   *
   * Each press has a ticket, and Pause or a later Play retires it, so
   * a press taken back during the wait starts nothing when the wait ends (#160).
   */
  const play = useCallback(() => {
    if (pageUnavailable) {
      restateNowPlaying();
      return;
    }
    lookup.cancelAudio();
    if (reading.isSpeaking()) return;
    const request = Symbol('play');
    playRequestRef.current = request;
    setAwaitingSync(true);
    const release = onPlayWait?.(() => {
      if (playRequestRef.current !== request) return;
      playRequestRef.current = null;
      setAwaitingSync(false);
    });
    void sync.wait('play').then((outcome) => {
      release?.();
      if (request !== playRequestRef.current) return;
      playRequestRef.current = null;
      setAwaitingSync(false);
      if (outcome && outcome !== 'late' && outcome.adopted.includes(document.identity.id)) {
        const entry = library.current(document.identity.id);
        const place = entry?.pdfCandidate ?? entry?.position;
        if (place && reading.resumeAt(place)) positionRef.current = null;
      }
      reading.play();
    });
    // `reading` is a fresh object every render; its Reading callbacks are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading.play, reading.resumeAt, reading.isSpeaking, sync, library, document.identity.id, lookup.cancelAudio, pageUnavailable, onPlayWait]);

  useLayoutEffect(() => {
    pauseRef.current = (carryOn) => {
      if (!playRequestRef.current) return reading.pauseForSelection(carryOn);
      // A late sync reply must not start speech behind the Drawer. Re-enter
      // through Play on close so sync and permission still precede speech.
      playRequestRef.current = null;
      setAwaitingSync(false);
      reading.pause();
      return play;
    };
  }, [play, reading]);

  /**
   * The lock screen, Control Centre and the headphone remote (ADR 0016).
   *
   * Five things it is told, and each one is the value this screen already has:
   * the Document's own title, the part of the book being read, its Cover — the
   * one the Library shows, or none, for which Now Playing shows the app's icon
   * (#119) — whether the reading is running, and the speed, which is also the
   * rate iOS extrapolates the elapsed time at between the once-a-second pushes
   * `use-reading.ts` makes from the clock.
   *
   * `live` is `status.utterance !== null` and not `status.playing`: an app is the
   * system's now-playing app for as long as it holds an active audio session, so
   * the lock screen has to survive a pause — that is the whole point of it — and
   * cannot appear before the first Clip, because until then there is no session
   * and a press could not reach us.
   *
   * `play` is `reading.play` and `pause` is the one above, which is the same
   * handler the button calls. Nothing here is a second transport.
   */
  const cover = useDocumentCover(document.identity);
  useNowPlaying({
    title: document.title,
    // The reading's own place: the page's section is not where the voice is.
    chapter: chapterOf(contents, status.section === null ? null : readingPlace),
    cover,
    playing: status.playing,
    isStarting: () => playRequestRef.current !== null,
    rate: settings.rate,
    live: status.utterance !== null,
    onIntent: (intent) => (intent === 'play' ? play() : pause()),
  });

  const ready = readiness(settings, hasKey);
  // Nothing is claimed about a key while the Keychain is still being asked.
  const sayWhatIsMissing = inventoryReady(document.identity.id) && !savedVoice && !ready.ready && keyPresence.state !== 'unknown';
  const inventoryProblem=inventoryError(document.identity.id);

  /** Only actionable problems occupy the player; routine status stays in diagnostics. */
  const [foreground, setForeground] = useState(AppState.currentState !== 'background');
  useEffect(() => {
    if (!pdf) return;
    const subscription = AppState.addEventListener('change', state => setForeground(state === 'active'));
    return () => subscription.remove();
  }, [pdf]);
  const skipNotice = skipped.length && foreground && shown && !hidePlayer && !collapsed
    ? skippedPages(skipped, pdfLayout?.source.pages) : null;
  useEffect(() => {
    if (!skipNotice) return;
    const timer = setTimeout(() => setSkipped([]), 5000);
    return () => clearTimeout(timer);
  }, [skipNotice]);

  const notes = useMemo(() => {
    const said: { said: string; attention: boolean }[] = [];
    // Each sentence once, whichever of its sources says it: the readiness
    // sentence below and a refused Play's `status.note` are the same words (#72).
    // While the Voice sheet is open with nothing enabled, it says so itself, just
    // below this line: `Enable a provider in Settings to choose a voice.` (#103).
    const hidden = voicesOpen ? NO_PROVIDER_SENTENCE : null;
    const say = (words: string, attention: boolean) => {
      if (words !== hidden && !said.some((note) => note.said === words)) said.push({ said: words, attention });
    };
    const missing = sayWhatIsMissing ? readinessNote(settings.provider, ready) : null;
    if (skipNotice) say(skipNotice, false);
    if (pdfLayout && !status.known) say('This PDF has no text to read aloud.', false);
    else if (missing) say(missing, true);
    if (keyPresence.state === 'refused' && !savedVoice) say(`The Keychain would not say whether a key is saved: ${keyPresence.message}`, true);
    if (displayError) say(`The document would not display: ${displayError}`, true);
    if (status.resumeNeedsAttention && status.resume) say(status.resume, true);
    if (status.note) say(status.note, true);
    if (inventoryProblem) say(`Saved audio could not be checked: ${inventoryProblem}`, true);
    if (status.voiceError && !voicesOpen) say(status.voiceError, true);
    if (illustrationError) said.push({ said: 'This illustration could not be opened.', attention: true });
    return said;
  }, [skipNotice, pdfLayout, illustrationError, sayWhatIsMissing, ready, settings.provider, keyPresence, displayError, status, voicesOpen, savedVoice, inventoryProblem]);

  /**
   * Whether the player is shown in full, and with it the navigation bar (#67).
   *
   * The player's own rule, `collapsed && notes.length === 0`, made the screen's:
   * a note is a thing the owner has not been told, so it opens the player, and
   * the bar comes with it. The bar floats, so what it covers goes to the
   * centring while it is shown and nothing when it is not; the space the page
   * keeps for it stays either way, so the text does not move.
   */
  const chrome = !(collapsed && notes.length === 0);
  useEffect(() => { onChrome(chrome); }, [chrome, onChrome]);
  const setBar = reading.bridge.setBar;
  useEffect(() => { setBar(chrome ? barHeight : 0, barHeight); }, [chrome, barHeight, setBar]);
  /**
   * The **Tap Lock** (CONTEXT.md, #325, ADR 0087): this visit's, not a setting
   * (#336). A view is mounted for each Document and each launch, so the lock
   * starts off with every one of them; leaving the Reader turns it off, also
   * when a playing Reading keeps this view behind the navigator. Locking the
   * screen or going to the background leaves `shown` as it was, and the lock
   * with it. The page is told, and told again by the bridge when it opens again.
   */
  const [tapLock, setTapLock] = useState(false);
  const cancelSentenceTap = settings.doubleTapToChooseSentence ? reading.bridge.cancelSentenceTap : undefined;
  useEffect(() => {
    if (!cancelSentenceTap) return;
    cancelSentenceTap();
    if (!shown) return;
    const subscription = AppState.addEventListener('change', cancelSentenceTap);
    return () => subscription.remove();
  }, [cancelSentenceTap, shown]);
  // A swipe follows the transport. A link follows the existing Tap Lock rule.
  const followOnly = !chrome && (status.playing || awaitingSync);
  const linksAsText = !chrome && !tapLock;
  const browse = reading.bridge.browse;
  // The renderer decides which taps are links (#191, #590). A queued tap
  // or an alert's Open button can outlive that page or that visit.
  useLayoutEffect(() => {
    if (!shown || linksAsText || pdf) return;
    let active = true;
    const current = () => active && page.generation === liveGeneration.current && AppState.currentState === 'active' &&
      (!visit || visit.current()) && !!currentEntry(document.identity.id);
    const confirm = documentLinkPrompt(current);
    linkHandler.current = (href, origin) => {
      if (!current()) return;
      const target = markdownLinks?.get(href);
      if (!target) return confirm(href);
      if (!origin || !status.spineHrefs.includes(origin.split('#')[0]) || currentEntry(target.id)?.format !== 'md') return;
      if (target.id === document.identity.id) {
        const index = status.spineHrefs.indexOf(target.href.split('#')[0]);
        if (index !== -1) browse(index, fragmentOf(target.href));
      } else {
        visit?.open(target, origin);
      }
    };
    return () => {
      active = false;
      linkHandler.current = null;
    };
  }, [shown, linksAsText, pdf, page.generation, visit, currentEntry, document.identity.id, markdownLinks, status.spineHrefs, browse]);
  useEffect(() => {
    reading.bridge.setFollowOnly(followOnly, linksAsText);
  }, [reading.bridge, followOnly, linksAsText]);
  const chooseTapLock = useCallback((on: boolean) => {
    debugLog('reading', `tap lock ${on ? 'on' : 'off'}`);
    setTapLock(on);
  }, []);
  useEffect(() => {
    if (shown || !tapLock) return;
    debugLog('reading', 'tap lock off: left the reader');
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTapLock(false);
  }, [shown, tapLock]);
  /* Leaving with nothing playing, or opening another Document, ends the view
     in the same commit, before the effect above could see `shown` go false:
     the lock goes with the view, and is said to here. */
  const tapLockNow = useRef(false);
  useEffect(() => {
    tapLockNow.current = tapLock;
  }, [tapLock]);
  useEffect(() => () => {
    if (tapLockNow.current) debugLog('reading', 'tap lock off: left the reader');
  }, []);
  useEffect(() => {
    reading.bridge.setTapLock(tapLock);
  }, [reading.bridge, tapLock]);

  /**
   * The Voice in use as its own Provider describes it — the name it publishes and
   * the locale, when there is one — or null until a list holding it has been asked
   * for. See `player.tsx`'s `voiceLine` for why nothing is fetched to fill it.
   */
  const savedSpeaker = settings.provider === 'openrouter' && savedVoice
    ? savedVoices(document.identity.id).find((v) => v.provider === 'openrouter' && v.voice === settings.voice)
    : undefined;
  const voiceInUse = useMemo(() => {
    if (settings.savedCompatible || settings.provider === 'openai-official') return { label: settings.voice, locale: '' };
    const found = voiceInList(voices.voicesOf(settings.provider), settings.voice) ?? knownVoice(settings);
    if (!found && savedSpeaker) return { label: narrationLabel(savedSpeaker), locale: '' };
    return found ? { label: found.label, locale: found.locale === MULTILINGUAL ? '' : found.locale } : null;
  }, [voices, settings, savedSpeaker]);

  const selectReadingVoice = reading.chooseVoice;
  const chooseVoice = useCallback(
    (provider: ProviderId, voice: string, fishModel?: string) => {
      selectReadingVoice(provider, voice, () => onVoice(provider, voice, fishModel), fishModel);
    },
    [onVoice, selectReadingVoice],
  );
  useEffect(() => {
    onVoiceChooser?.(chooseVoice);
    return () => onVoiceChooser?.(null);
  }, [onVoiceChooser, chooseVoice]);

  // WALKTHROUGH-HARNESS
  useHarnessCommands((command: HarnessCommand) => {
    const what = String(command.do);
    if (what === 'play') return reading.play();
    if (what === 'pause') return pause();
    if (what === 'seek') {
      hlog(`seek -> ${Number(command.utterance)} (status.known=${status.known})`);
      reading.seekTo(Number(command.utterance));
      hlog(`seek done, status.utterance=${status.utterance}`);
      return;
    }
    if (what === 'skip') return reading.skip(command.target as never);
    if (what === 'section') return reading.goToSection(Number(command.section), typeof command.fragment === 'string' ? command.fragment : '');
    if (what === 'rate') return onRate(Number(command.rate));
    if (what === 'collapse') return setCollapsed(Boolean(command.on));
    if (what === 'taplock') return chooseTapLock(Boolean(command.on));
    if (what === 'sleep') return sleep.choose(command.choice === 'chapter' ? 'chapter' : command.choice === null || command.choice === undefined ? null : Number(command.choice));
    if (what === 'contents') return command.on ? void openContents() : closeContents();
    if (what === 'voicesheet') {
      setVoicesOpen(Boolean(command.on));
      if (command.on) voices.ask((command.provider ?? settings.provider) as ProviderId);
      return;
    }
    if (what === 'voice') return chooseVoice(command.provider as ProviderId, String(command.voice));
    if (what === 'ask') {
      voices.ask(command.provider as ProviderId);
      return;
    }
    if (what === 'voicelist') {
      const list = voices.voicesOf(command.provider as ProviderId);
      hlog(`voicelist ${String(command.provider)} n=${list === null ? 'null' : list.length} asking=${voices.asking(command.provider as ProviderId)} note=${JSON.stringify(voices.noteOf(command.provider as ProviderId))}`);
      const want = String(command.locale ?? '');
      for (const one of (list ?? []).filter((v) => !want || v.id.startsWith(want)).slice(0, Number(command.n ?? 8)))
        hlog(`  voice ${one.id} | ${one.label} | ${one.locale}`);
      return;
    }
    if (what === 'say') {
      hlog(
        `status playing=${status.playing} utterance=${status.utterance} known=${status.known} section=${status.section} ` +
          `rendered=${status.rendered?.index ?? null}/${status.rendered?.spine ?? null} level=${status.level} ` +
          `reportsWordTimings=${status.reportsWordTimings} seeking=${status.seeking} spine=${status.spineHrefs.length} ` +
          `lang=${JSON.stringify(status.language)} collapsed=${collapsed} at=${at} contents=${contents.rows.length}`,
      );
      // When Contents is open, report its visible row alongside the spoken chapter.
      const markedPlace = contentsOpen ? contentsPlace : readingPlace;
      const mark = markedPlace ? currentRow(contents, markedPlace) : null;
      hlog(
        `place block=${status.block} settled=${readingPlace?.block ?? null} anchors=${anchors ? anchors.size : null} ` +
          `mark=${mark ? `${mark.row}:${mark.precision}:${JSON.stringify(contents.rows[mark.row]?.label ?? '')}` : null} ` +
          `chapter=${JSON.stringify(chapterOf(contents, status.section === null ? null : readingPlace))}`,
      );
      hlog(`line=${JSON.stringify(readingLine(status, settings))} highlight=${JSON.stringify(highlightLine(status))}`);
      hlog(`voiceInUse=${JSON.stringify(voiceInUse)} provider=${settings.provider} voice=${settings.voice} rate=${settings.rate}`);
      hlog(`appearance=${JSON.stringify(settings.appearance)} theme=${settings.theme} ready=${ready.ready}`);
      hlog(`tapLock=${tapLock} sleep=${JSON.stringify({ choice: sleep.choice, left: sleep.left, since: sleep.since, expired: sleep.expired })} chapterOffered=${chapterOffered}`);
      for (const one of notes) hlog(`note attention=${one.attention} ${JSON.stringify(one.said)}`);
      return;
    }
    if (what === 'js') {
      injectJavascript(probeScript(String(command.code)));
      return;
    }
  }, 'reader', command => command.do !== 'js' || (page.ready && page.generation === liveGeneration.current));
  const watched = useRef({ line: '', ticks: 0 });
  // Cues can change status faster than the interval. Read it at the tick without restarting the clock (#320).
  const logStatus = useEffectEvent(() => {
    const line = statusLine(status, AppState.currentState ?? 'unknown');
    watched.current.ticks += 1;
    if (line === watched.current.line && watched.current.ticks % 10 !== 0) return;
    watched.current.line = line;
    hlog(line);
  });
  useEffect(() => {
    const timer = setInterval(() => logStatus(), 500);
    return () => clearInterval(timer);
  }, []);
  /**
   * A Debug Note just written (#305): the Reading's state at Save, beside it
   * in the Debug Log, the status line now rather than up to 5 s later and the
   * page's epub.js snapshot named by the note's time, so a search for the time
   * the author copied finds all three.
   */
  const snapshot = reading.bridge.snapshot;
  useEffect(() => {
    if (!DEBUG_MODE) return undefined;
    return onDebugNote((time) => {
      hlog(statusLine(status, AppState.currentState ?? 'unknown'));
      snapshot(`Debug Note ${time}`);
    });
  }, [status, snapshot]);


  const transportEnabled = !pageUnavailable && (!pdf || (pdfLayout !== null && status.known > 0)) &&
    (savedVoice || ready.ready || status.playing || awaitingSync || (settings.savedCompatible || !settings.enabledProviders.includes(settings.provider)) || !settings.voice.trim());
  const loggedPlay = useRef(false);
  useEffect(() => {
    if (DEBUG_MODE && pdf && !loggedPlay.current && shown && !hidePlayer && !collapsed &&
        !status.playing && !awaitingSync && transportEnabled) {
      loggedPlay.current = true;
      debugLog('probe', `pdf-open ${shortId(document.identity.id)} play-enabled known=${status.known}`);
    }
  }, [pdf, shown, hidePlayer, collapsed, status.playing, awaitingSync, transportEnabled, document.identity.id, status.known]);

  return (
    // Inset the measured viewport, not just the EPUB's text. Its tables, images
    // and percentage Margins then share the actual usable reading width (#346).
    // Apply the edges in native layout. On a turn JS can still have the
    // previous insets when the new bounds first reach the page (#760).
    // The floating Player measures its own safe touch area separately.
    <SafeAreaView style={styles.screen} edges={documentSafeEdges(landscapeEdge)}
      onTouchEnd={reading.bridge.releaseSelection} onTouchCancel={reading.bridge.releaseSelection}>
      <View style={styles.document} onLayout={measure}>
        {pdf && PdfView ? (
          <PdfView uri={document.packageUri} reader={pdf} id={document.identity.id} hasPosition={!!position || !!adopted}
            onSkip={rememberSkip} onPage={setPdfPage} error={setDisplayError} original={setOriginalPdf}
            ready={layout => { setOriginalPdf(null); setDisplayError(null); setPdfLayout(layout); }}
            opened={reading.opened} receive={reading.bridge.readerProps.onWebViewMessage} />
        ) : size && !pdf ? (
          <Reader
            key={page.generation}
            src={document.packageUri}
            fileSystem={() => fileSystem}
            width={size.width}
            height={size.height}
            enableSwipe={page.ready}
            onReady={onReady}
            initialLocation={(page.generation > 0 ? page.at : browseHref ? null : resumeAt) ?? undefined}
            onContentProcessDidTerminate={onPageGone}
            onDisplayError={reason => {
              if (page.generation !== liveGeneration.current) return;
              setDisplayError(reason);
              // A failed startup will never supply the first Blocks. A
              // replacement page can still have a readable queue (#940).
              if (!status.known) pause();
            }}
            renderLoadingFileComponent={() => <Waiting words={`Reading ${document.title}…`} />}
            renderOpeningBookComponent={() => <Waiting words="Laying the document out…" />}
            // Safari's Web Inspector reaches the page in Debug Mode (ADR 0054).
            webviewDebuggingEnabled={DEBUG_MODE}
            /**
             * Last, and it carries more than the highlighter: `manager` and
             * `flow` come through here too, because ADR 0011's continuous scroll
             * and the centring that rides on it are one decision with the
             * highlighter, and `src/renderer/` is where it is made. Setting
             * either of them on this element would split it in half.
             */
            {...reading.bridge.readerProps}
            onWebViewMessage={onWebViewMessage}
          />
        ) : (
          <Waiting words={`Opening ${document.title}…`} />
        )}
      </View>

      {shown && illustration ? <IllustrationView image={illustration} onClose={() => {
        setIllustration(null);
        if (status.playing || status.buffering) reading.returnToReading();
      }} /> : null}
      {!hidePlayer ? <Player
        shown={shown}
        phoneLandscape={!!landscapeEdge}
        settings={settings}
        playing={status.playing || awaitingSync}
        buffering={status.buffering || awaitingSync}
        collapsed={collapsed}
        onCollapsed={setCollapsed}
        enabled={transportEnabled}
        voiceInUse={voiceInUse}
        notes={notes}
        onPlay={() => { if (((settings.savedCompatible || !settings.enabledProviders.includes(settings.provider)) && inventoryReady(document.identity.id) && !savedVoice) || !settings.voice.trim()) setVoicesOpen(true); else play(); }}
        onPause={pause}
        onSkip={reading.skip}
        onRate={onRate}
        onContents={openContents}
        onVoices={() => setVoicesOpen(true)}
        following={status.following}
        onReturn={reading.returnToReading}
        onHeight={reading.bridge.setInset}
        onOpenHeight={reading.bridge.setOpenPlayer}
        barHeight={barHeight}
        onTouchStart={cancelSentenceTap}
        tapLock={tapLock}
        onTapLock={chooseTapLock}
        sleep={sleep}
        chapterOffered={chapterOffered}
        onSleep={sleep.choose}
      /> : null}

      <SavedHighlights key={document.identity.id} document={document.identity.id} bridge={reading.bridge} lookup={lookup} contents={contents}
        pdf={pdfSource ?? undefined} anchors={status.anchors} listOpen={!!highlightList} closeList={closeHighlights}
        renderLookup={(highlight) => <LookupDrawer {...highlight}
          lookup={lookup} service={settings.lookup.service} onScreenChange={setLookupOnScreen}
          onService={(service) => setSettings((was) => ({ ...was, lookup: { ...was.lookup, service } }))} />} />

      <ContentsSheet
        visible={contentsOpen}
        onClose={closeContents}
        contents={contents}
        spineKnown={status.spineHrefs.length > 0}
        place={contentsPlace}
        pdf={pdfSource ? { page: pdfPage, source: pdfSource } : undefined}
        onGo={pdf ? reading.bridge.browse : reading.goToSection}
        downloaded={downloaded}
      />

      <VoiceSheet
        visible={voicesOpen}
        onClose={closeVoices}
        settings={settings}
        lists={voices}
        pending={status.pendingVoice}
        error={status.voiceError}
        onChoose={chooseVoice}
      />
    </SafeAreaView>
  );
}

const NONE_DOWNLOADED: ReadonlySet<number> = new Set();

/** Never a blank screen: a blank screen and a crash look identical. */
function Waiting({ words }: { words: string }) {
  return (
    <View style={styles.waiting}>
      <Text style={styles.waitingWords}>{words}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // #344: Margins is a share of this whole measured viewport. Only controls
  // and lists retain width caps; the reader has no extra outer whitespace.
  document: { backgroundColor: INK.page, flex: 1, width: '100%' },
  screen: { backgroundColor: INK.page, flex: 1 },
  waiting: { alignItems: 'center', flex: 1, justifyContent: 'center', padding: 32 },
  waitingWords: { ...TEXT.subhead, color: INK.quiet },
});
