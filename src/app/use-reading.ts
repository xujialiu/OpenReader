import { recordingProvider } from '../core/providers/recording';
/**
 * Where the six modules meet: Blocks in, Utterances out, a Provider built from
 * the owner's settings, and **one clock** feeding the highlight.
 *
 * The integration is that last part, and it is two lines: the renderer's bridge
 * implements `ReaderClock`, and that clock is what `createPlaybackEngine` is
 * given. Nothing interpolates a position on the React Native side, nothing reads
 * a wall clock, and nothing estimates a Word Timing — the engine scales the
 * Provider's timings once per Clip and the WebView interpolates against
 * `requestAnimationFrame` between corrections (ADR 0005, ADR 0012). That is the
 * whole of "the highlight does not drift".
 *
 * Almost nothing is decided here. The order things happen in is:
 *
 * 1. the renderer reports **Blocks** (`onBlocks`),
 * 2. `segment.ts` turns them into **Utterances**,
 * 3. `settings.ts` turns the owner's settings and the key into a **Provider**,
 * 4. the engine plays the Utterances and drives the clock the renderer reads.
 *
 * Each of those steps is a call into a module that owns it. What is left here —
 * and the only thing worth reading twice — is *when* the engine is given a new
 * Utterance list, because the list grows while the reading is under way. See
 * `adopt`.
 *
 * ## Two rules this file obeys and could quietly break
 *
 * - **No playback position in React state** (ADR 0005). `onPosition` touches no
 *   state at all; it hands the correction to the bridge and returns. The one
 *   thing the screen learns from the clock is which Utterance a Clip belongs to
 *   and at which Highlight Level it is drawn — once per sentence, which is
 *   seconds apart, not the once-a-second position and certainly not per word.
 * - **The key is a setting** (ADR 0002). It is read from the Keychain here and
 *   passed to `createProvider` through `providerSettings`. No Provider reaches
 *   for it, and it is never held in React state.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PdfReader } from '../renderer/pdf-reader';
import { pdfNarration } from '../core/document/pdf-narration';
import { pdfLocator, pdfOriginalOffset, pdfQuotationPage, pdfReadingPlace } from '../core/document/pdf-position';
import { useColorScheme } from 'react-native';

import { asDocumentId, createLocator, readLocator, readingPlaceAt, type ReadingPlace } from '../core/document';
import { fragmentOf } from '../core/document/contents';
import { hasSavedVoice, inventoryReady, offlineProvider } from '../offline/runtime';
import type { ProviderId } from '../core/providers/types';
import type { Utterance } from '../core/segmenter';
import { debugLog, shortId } from '../debug/debug-log';
import { DEBUG_MODE } from '../debug/mode';
import { consent, isDeclined } from './consent';
import { purchases } from './purchase';
import { lockScreenPosition, restateNowPlaying } from '../now-playing';
import { registerPlayIntent } from '../now-playing/play-intent';
import {
  createPlaybackEngine,
  nextParagraph,
  nextSentence,
  previousParagraph,
  previousSentence,
  startsParagraph,
  type OutOfTextReport,
  type PlaybackEngine,
  type ReaderClock,
} from '../playback';
import {
  awaitedSection,
  canonicalCfi,
  resolveResume,
  resumeSentence,
  spineIndexOf,
  useReaderBridge,
  type ProblemMessage,
  type ReaderBridge,
  type RenderedSection,
  type ReportedBlock,
  type ReportedDocument,
  type Resume,
} from '../renderer';

import { readBodyTextSize, writeBodyTextSize } from './body-text-sizes';
import {
  blockInSection,
  carryUtterance,
  documentLanguage,
  firstUtteranceOfSection,
  outOfTextSentence,
  readingExtent,
  readingFromRow,
  samePrefix,
  segmentDocument,
  type OutOfText,
  type Segmented,
} from './segment';
import {
  DisabledProviderError,
  engineIdentity,
  selectVoice,
  readiness,
  readinessRefusal,
  resolveTheme,
  type AppSettings,
  type Readiness,
} from './settings';
import { samePlace } from './sync-items';
import type { ContentsRow } from '../core/document/contents';
import { chapterBoundary } from './sleep-timer';

/** How much text is marked as it is spoken (CONTEXT.md). Which one is in use is the Provider's answer, never a preference. */
export type HighlightLevel = 'word' | 'utterance';

/**
 * The four skip buttons, by name.
 *
 * Names and not indices because the arithmetic belongs to `playback/navigation.ts`
 * — which is written, tested and has the one divergence from Zotero in it — and a
 * screen that computed its own target would be a second copy of that rule.
 */
export type SkipTarget = 'previous-paragraph' | 'previous-sentence' | 'next-sentence' | 'next-paragraph';

interface SkipChoice {
  target: SkipTarget;
  savingEnabledAtPress: boolean;
}

/**
 * What the Sleep Timer asks of the Reading (#326): to pause by itself once
 * speech has finished the sentence being spoken, or the last sentence of the
 * Contents row it is in. Null asks for nothing.
 */
export type StopRequest = { kind: 'sentence' } | { kind: 'chapter'; rows: readonly ContentsRow[] } | null;

/** Everything the player bar and the status line show. Nothing in here changes more than once per Utterance. */
export interface ReadingStatus {
  playing: boolean;
  buffering: boolean;
  pendingVoice: { provider: ProviderId; voice: string; fishModel?: string } | null;
  voiceError: string | null;
  /** The Utterance the Clip now playing speaks, or null before the first one. */
  utterance: number | null;
  /** How many Utterances the renderer has reported text for so far. It grows as epub.js renders further sections. */
  known: number;
  /**
   * The section the renderer reported last, or null before any has rendered.
   *
   * Here because `known === 0` is two different states and the screen was saying
   * the wrong one of them for ever. Null is a document that has not started; a
   * section with `known === 0` is a section that rendered and holds no text — a
   * cover page, which is how most EPUBs begin.
   */
  rendered: RenderedSection | null;
  /** True while Play is walking the document forward to the first section that has text in it. */
  seeking: boolean;
  /** The Highlight Level of the Clip now playing, taken from whether it carried Word Timings. Null until one is playing. */
  level: HighlightLevel | null;
  /** What the Provider says of itself before any Clip has proved it (`capabilities.wordTimestamps`). Null until one is built. */
  reportsWordTimings: boolean | null;
  /** The language the Utterances were split with, and whether the document declared it. */
  language: { language: string; declared: boolean } | null;
  /**
   * The spine item the **reading** is in, or null before a Clip has played.
   *
   * Not `rendered.index`, which is the last section epub.js happened to render —
   * under a continuous layout that is routinely a section ahead of or behind the
   * one being spoken. This is the section of the Block the current Utterance's
   * first span came from, which is the number `contentsOf`'s `currentRow` takes
   * (ADR 0020). On its own it resolves the contents only to a spine item; with
   * `block` and `anchors` below it resolves a file that several rows share (#212).
   */
  section: number | null;
  /**
   * The ordinal, within `section`, of that same Block, or null before a Clip
   * has played. A position among the reported Blocks of one spine item, counted
   * as the page counts them, never read out of a Block id (ADR 0020).
   */
  block: number | null;
  /**
   * Where each Contents fragment starts in each spine item the page has laid
   * out, as a Block ordinal by fragment (`BlocksMessage.anchors`, #212). Empty
   * for a Document whose Contents names no fragment. Kept for the whole Reading:
   * a section's anchors do not change while its text does not, and a page opened
   * again (#120) reports the same ones.
   */
  anchors: ReadonlyMap<number, ReadonlyMap<string, number>>;
  /**
   * Every spine item's href, in spine order, from the document message.
   *
   * Empty until it arrives. It is here rather than behind a callback of its own
   * because the contents list is built from it and a list cannot read a ref: it
   * crosses once per document, so the one re-render it costs is one.
   */
  spineHrefs: readonly string[];
  /** The last thing that went wrong or was refused, in the words whatever refused it used. Shown, never swallowed (philosophy rule 1). */
  note: string | null;
  /**
   * What became of the Document's stored Reading Position (ADR 0008), in one
   * sentence, or null for a Document that had none.
   *
   * Its own field rather than a second use of `note`, because `note` means
   * something went wrong and a resume that worked is the ordinary case. ADR 0011
   * records what widening a channel like that costs: "widening it to also mean
   * 'the page was rebuilt' is how a protocol starts lying."
   *
   * It changes at most twice in a Document's life — once when the position
   * resolves, once if it is given up on — so it costs the re-renders a Reading
   * Position itself is kept out of state to avoid (ADR 0005).
   */
  resume: string | null;
  /** A lost or changed resume needs attention even when routine status is hidden. */
  resumeNeedsAttention: boolean;
  /**
   * Whether the page follows the reading — the player's **A** — or the owner is
   * browsing — its **M** (#71). The renderer's answer, reported only when it
   * changes: a drag, a Contents row while paused, M, a revealed highlight.
   */
  following: boolean;
}

type PendingReadingStatus = Omit<ReadingStatus, 'note'> & { note: string | Error | null };

const NOTHING_YET: ReadingStatus = {
  playing: false,
  buffering: false,
  pendingVoice: null,
  voiceError: null,
  utterance: null,
  known: 0,
  rendered: null,
  seeking: false,
  level: null,
  reportsWordTimings: null,
  language: null,
  section: null,
  block: null,
  anchors: new Map(),
  spineHrefs: [],
  note: null,
  resume: null,
  resumeNeedsAttention: false,
  following: true,
};

export interface Reading {
  /** Spread `bridge.readerProps` onto `<Reader>`; everything else the screen needs is here. */
  bridge: ReaderBridge;
  status: ReadingStatus;
  /** The document is open and epub.js has displayed it. `language` is the EPUB's own `dc:language`, which is never sniffed (ADR 0006). */
  opened(language: string | null | undefined): void;
  /** A press of Play: asks about the Trial and the Unlock when read-aloud is locked (#148). */
  play(): void;
  /** Whether a Play would reach a running engine with audio queued. */
  isSpeaking(): boolean;
  /**
   * The Reading continuing after a selection or a Pronunciation (#148, #590): not a new
   * press, so never asked about the Trial, and a Reading the end of the Trial
   * found playing is not cut off by a word looked up.
   */
  carryOn(): void;
  /** Pause only a live or starting Reading. Return the continuation for this selection. */
  pauseForSelection(carryOn: () => void): (() => void) | undefined;
  pause(): void;
  chooseVoice(provider: ProviderId, voice: string, selected: () => void, fishModel?: string): void;
  /**
   * Read from this Utterance (ADR 0020).
   *
   * What tapping a word and tapping a contents row both end in, and what the four
   * skips below are: **six controls, one seek**, which is ADR 0020's whole
   * argument. All of it happens at the press: the highlight moves, the sound
   * stops and the sentence is asked for (#86).
   *
   * It does not resume a paused reading and it does not pause a playing one: the
   * engine's own `seek` is `restart(); pump()` with deliberately no `resume()`, so
   * navigating while paused moves the highlight and leaves the silence alone —
   * which is Zotero's behaviour, verified in its source (ADR 0020).
   *
   * A tapped word chooses where Play starts. By default it is not saved until
   * speech starts (#96); Save position while paused opts explicit taps and
   * Skips into immediate saving without speech (#367).
   */
  seekTo(utterance: number): void;
  /** One of the four skips, computed by `playback/navigation.ts` from where the reading is. */
  skip(target: SkipTarget): void;
  /**
   * The Sleep Timer's request (#326), kept until it is reached or replaced.
   *
   * The engine's stop line is stated again from it at every cue, every new or
   * renumbered list and every seek, because the line is an Utterance index and
   * a seek or a renumbering clears it: for a sentence, the one being spoken;
   * for a chapter, the last before the Contents row changes (`chapterEnd`), or
   * none while the text laid out does not reach it. When speech reaches it the
   * engine pauses by itself and `onSlept` is called.
   */
  stopAt(request: StopRequest): void;
  /**
   * M on the player (#71, #53): the page goes back to the reading's sentence and
   * follows it again. It moves nothing else and starts nothing — a paused
   * reading stays paused, a playing one keeps its words.
   */
  returnToReading(): void;
  /**
   * A contents row: move the page to a spine item, and — while playing, or in a
   * book with no Reading Position yet — read from its first Utterance.
   *
   * **Paused, it is Browsing** (CONTEXT.md, #52): the page goes to the chapter,
   * and the reading, its highlight and the stored place stay on the sentence the
   * reading is on, which is where Play continues.
   *
   * Otherwise **two steps** (ADR 0020). The page moves; the Utterance to read
   * from does not exist until that section has rendered and reported its Blocks,
   * so the second step waits for them — unless the section has already rendered,
   * in which case it happens now.
   *
   * `fragment` is the row's own (`ContentsRow.fragment`), empty for a row that
   * names a whole spine item. With one, the page goes to the element it names,
   * and a reading that follows starts at the first Utterance from the Block the
   * page says that fragment starts at (#307): a file that holds several
   * chapters, as each of the Gutenberg Pride and Prejudice's seven does, is
   * otherwise opened and read from its top whichever chapter was chosen.
   */
  goToSection(section: number, fragment?: string): void;
  /**
   * The local **Reading Position** eligible for writeback (ADR 0008), from
   * speech or an opted-in paused choice (#367). Null before either, and while
   * a stored or remote place already supplies the saved position (#54).
   *
   * A function and not a field, and that is the whole of its design. A Reading
   * Position changes once per Utterance, which is often enough that putting it
   * in `ReadingStatus` would make the screen re-render for something it does not
   * draw — and ADR 0005's rule about playback position exists because that
   * re-render is what blows the frame budget. Nothing here touches state; the
   * caller asks when it is about to write the Library.
   */
  readingPosition(): ReadingPlace | null;
  /**
   * A place that arrived from another device while this book is open (issue
   * #20): move the reading there, unless it is playing.
   *
   * Paused or not yet started, the newest place wins — the highlight and the
   * page go to that sentence through the same seek a tapped word takes, and
   * pressing Play reads from it. Playing, nothing moves: being dragged
   * somewhere else mid-sentence is the failure design 0020 keeps out of the
   * player. The place is kept instead and settled when the reading stops
   * (#105): taken then if speech is still on the sentence it was on when the
   * place arrived (#154), and let go only once speech actually reaches another
   * sentence (#96), because the place the phone writes as it reads is the
   * newer one. Returns whether the place was taken; a place whose section
   * has not rendered yet is held and tried on every report, like the one the
   * book opened with, and a Play pressed meanwhile waits for it (#54). The
   * place already held, or already being read, is taken once, however many
   * times it is passed.
   */
  resumeAt(place: ReadingPlace): boolean;
}

/** Whatever refused, in its own words. A `SynthesisError`'s message already names the address it tried and asks the one question there is. */
function describe(problem: unknown): string {
  return problem instanceof Error ? problem.message : String(problem);
}

function stopForReadiness(provider: ProviderId, ready: Readiness): Error | null {
  if (ready.ready || !ready.missing.length || ready.missing.includes('a Voice')) return null;
  return readinessRefusal(provider, ready.missing);
}

/**
 * Where a Contents row's fragment starts in its section, as the Block ordinal the
 * page reported (`BlocksMessage.anchors`, #212, #307); the top of the section for
 * a row with no fragment, or one the page did not find there.
 */
function startOf(anchors: ReadonlyMap<number, ReadonlyMap<string, number>>, section: number, fragment: string): number {
  return fragment ? anchors.get(section)?.get(fragment) ?? 0 : 0;
}

/**
 * What the screen knows about the owner's credentials, which is deliberately not
 * the credentials.
 *
 * `hasKey` decides what `readiness` may claim; the value itself is read from the
 * Keychain in `build` and handed straight on (ADR 0002). `writtenAt` is the
 * shell's count of credential writes and is here for one reason: an engine built
 * around a key or a gateway token that has since been replaced would go on using
 * the old one, so pasting the right token and still being refused would look
 * exactly like pasting the wrong one.
 */
export interface KnownCredentials {
  hasKey: boolean | null;
  writtenAt: number;
}

/**
 * @param resume the Document's stored Reading Position, or null for one that has
 * not been read. Taken once, at mount: this hook is mounted per Document
 * (`reading-view.tsx` keys it by the Document Id) and the position is rewritten
 * every few sentences while the reading runs, so a value that kept arriving
 * would be the reading chasing its own tail.
 * @param onStopped called each time the Reading goes from playing to stopped,
 * whatever stopped it, with the place to write, or null when there is none to
 * write. A stop is a sync moment (ADR 0031); see the stop effect at the end.
 * @param onReached a new sentence starts playing, or null when a remote place
 * supersedes local writeback. A paused cursor change never calls it (#96).
 * @param onSlept the engine has paused by itself at the Sleep Timer's line
 * (`stopAt`, #326). The stop itself also reaches `onStopped`, as every stop does.
 * @param onPointed an explicit paused choice to save immediately when enabled,
 * separate from throttled speech and never called by internal restoration (#367).
 */
export function useReading(
  settings: AppSettings,
  credentials: KnownCredentials,
  resume: ReadingPlace | null,
  document: string,
  onStopped?: (place: ReadingPlace | null) => void,
  onReached?: (place: ReadingPlace | null) => void,
  onSlept?: () => void,
  onPointed?: (place: ReadingPlace) => void,
  onIllustration?: (src: string, background: string) => void,
  pdf?: PdfReader,
  links?: { onDocumentLink(href: string, origin: string): void; markdownLinks?: readonly string[] },
  browseHref?: string,
  pdfSync?: { fallback(place: ReadingPlace): ReadingPlace | null; confirm(place: ReadingPlace): void },
): Reading {
  const dialect = pdf ? 'pdf' : 'epub';
  const { hasKey, writtenAt } = credentials;
  const onStoppedRef = useRef(onStopped);
  const onReachedRef = useRef(onReached);
  const onSleptRef = useRef(onSlept);
  const onPointedRef = useRef(onPointed);
  useEffect(() => {
    onStoppedRef.current = onStopped;
    onReachedRef.current = onReached;
    onSleptRef.current = onSlept;
    onPointedRef.current = onPointed;
  }, [onStopped, onReached, onSlept, onPointed]);
  /**
   * The theme the page is painted in (ADR 0022), resolved the same way the shell
   * resolves the app's own — one function, so the chrome and the document cannot
   * end up in different themes with a white rectangle between them.
   */
  const scheme = resolveTheme(settings.theme, useColorScheme());
  const [storedStatus, setStatus] = useState<PendingReadingStatus>(NOTHING_YET);
  const note = storedStatus.note instanceof DisabledProviderError
    ? storedStatus.note.currentNote(settings.enabledProviders)
    : storedStatus.note instanceof Error ? storedStatus.note.message : storedStatus.note;
  const status: ReadingStatus = useMemo(() => ({ ...storedStatus, note }), [storedStatus, note]);
  // The Reading's notes and errors, as the owner saw them, in the Debug Log (ADR 0054).
  const { voiceError } = status;
  useEffect(() => { if (note) debugLog('reading', `note: ${note}`); }, [note]);
  useEffect(() => { if (voiceError) debugLog('reading', `voice error: ${voiceError}`); }, [voiceError]);

  const engineRef = useRef<PlaybackEngine | null>(null);
  const playIntent = useRef(false);
  const waitingForText = useRef<OutOfText | null>(null);
  const isSpeaking = useCallback(() => {
    const engine = engineRef.current?.snapshot();
    return playIntent.current && engine?.playing === true && engine.queued > 0;
  }, []);
  /**
   * Play has been pressed and its first cue has not yet gone to the renderer
   * (#71). That cue is the owner asking for the reading, and it is revealed: it
   * ends Browsing, wherever the page is. Every cue after it while the reading
   * plays on is the reading moving on, which follows but leaves a page the
   * owner took away where they put it (`RevealOptions.recover`).
   */
  const revealCue = useRef(false);
  const switchRequest = useRef(0);
  const pendingChoice = useRef<{
    provider: ProviderId;
    voice: string;
    fishModel?: string;
    cacheIdentity: string;
    selected(): void;
    prepare(): void;
  } | null>(null);
  const retainedIdentity = useRef<string | null>(null);
  const bridgeRef = useRef<ReaderBridge | null>(null);
  /** The Reading has ended: the view unmounted, and a late `play` or `resumeAt` does nothing (#106, the unmount effect). */
  const endedRef = useRef(false);
  /** Being built: a second press of play must not build a second engine and a second audio session. */
  const buildingRef = useRef<Promise<PlaybackEngine | null> | null>(null);
  /** The Utterances the engine holds. Its indices are what every cue and every correction is about. */
  const loadedRef = useRef<readonly Utterance[]>([]);
  /**
   * The Blocks `loadedRef`'s Utterances were segmented from: the array their
   * `UtteranceSpan.block` indexes into.
   *
   * Not `blocksRef`, which `handleBlocks` replaces before the list it segmented is
   * adopted, and which a report holding nothing to read replaces without one. A
   * renumbering names the sentence the reading is on by its Block (#46), and that
   * takes the Blocks of the list the reading is on.
   */
  const loadedBlocksRef = useRef<readonly ReportedBlock[]>([]);
  /** The section knowledge that limited the engine's previous list. */
  const loadedSectionsRef = useRef<ReadonlySet<number>>(new Set());
  /** The Utterance being read, outside React state, so the callbacks below are never one render behind. */
  const atRef = useRef<number | null>(null);
  // The Sleep Timer and exhaustion both leave the cursor on a finished
  // sentence. Keep that distinction through reloads (#596, #788).
  const completedRef = useRef(false);
  /** The section the renderer reported last, for the same reason: `play` reads it at the moment it is pressed. */
  const renderedRef = useRef<RenderedSection | null>(null);
  /**
   * Every spine item that has reported, including one that held no Block — which
   * `blocksRef` cannot say, and which is what a stored place asks before it looks
   * for its words anywhere (`resolveResume`, #51). Only ever grows: a section's
   * Blocks are kept once reported (`blocks.ts`).
   */
  const reportedSectionsRef = useRef(new Set<number>());
  /**
   * The Blocks the Utterances were segmented from — the very array the renderer
   * sent, because `UtteranceSpan.block` is an index into it.
   *
   * Kept only so that a Reading Position can be built: ADR 0008 needs the
   * Block's CFI, the Block's own verbatim text and the Utterance's span within
   * it, and this is the only place all three are in one hand.
   */
  const blocksRef = useRef<readonly ReportedBlock[]>([]);
  /**
   * Play was pressed with nothing to read.
   *
   * It stays true while the document is walked forward to the first section that
   * has text, and is cleared by the effect that starts the reading there.
   */
  const seekingRef = useRef(false);
  const languageRef = useRef('en');
  /**
   * The spine item a contents tap is waiting on, or null.
   *
   * The second half of that tap: the page has been moved and the reading cannot
   * follow until the section reports its Blocks, because until then it has no
   * Utterance to seek to (`readingFromRow`). `onward` is a row pressed while
   * playing: the engine is silenced for the wait, and a section that reports with
   * no text is read past (#86). `fragment` is the row's, kept for its own section
   * only (#307).
   */
  const pendingSectionRef = useRef<{ section: number; onward: boolean; fragment: string } | null>(null);
  /** The first missing spine item and the Skip to replay when it reports. */
  const pendingSkipRef = useRef<(SkipChoice & { section: number }) | null>(null);
  /**
   * `status.anchors`, as it arrives rather than as the last render had it: a row
   * waiting on its section reads its fragment's start here in the same message
   * that brings the section's Blocks (`onAnchors` comes first, #307).
   */
  const anchorsRef = useRef(new Map<number, ReadonlyMap<string, number>>());
  /**
   * The stored Reading Position, until an Utterance has been found for it.
   *
   * It cannot be resolved at mount: the anchor is matched against **Blocks**, and
   * no section has reported any yet. So it waits here and every `onBlocks` tries
   * again. The first sections to report are **not** the ones around the stored
   * CFI: the highlighter installs, and reports what is on the page, before epub.js
   * runs the display `<Reader initialLocation>` asked for, so they are the start
   * of the book (#51, measured 2026-09-23). The place waits for its own section
   * rather than looking for its words in those (`resolveResume`).
   */
  const resumeRef = useRef<ReadingPlace | null>(resume);
  // A linked heading (or Back to the source anchor) is a Browsing request.
  // Resolve the saved sentence independently, without revealing it (#903).
  const openingLink = useRef(browseHref);
  const browsingLink = useRef(!!browseHref);
  // Leave the old PDF position on its original page until an explicit Play.
  const afterSilentRegion = useRef<number | null>(null);
  /**
   * The last saved place, locally or on another device, independent of the
   * cursor used by taps, skips and Play (#96). A snapshot, not an Utterance
   * index: newly reported sections can renumber the engine's list.
   *
   * Local speech or an opted-in paused choice supplies `toWrite` (#367). Replaying the stored sentence does
   * not give it a new Stamp (ADR 0031): the old resume write put this device
   * +200 ms and +473 ms above the desktop's Stamp without speech moving
   * (measured 2026-09-21). Adopting a remote place clears local writeback even
   * before its chapter has rendered.
   */
  const reachedRef = useRef<{ place: ReadingPlace | null; toWrite: ReadingPlace | null }>({ place: resume, toWrite: null });
  // An incoming quotation and the Utterance containing its start can have
  // different boundaries. Replaying it must keep the original remote Stamp.
  const pdfBaseline = useRef<{ place: ReadingPlace; utterance: Utterance | undefined } | null>(null);
  /**
   * No starting sentence has been chosen: it opened with no stored place, no
   * place has arrived from another device, and nothing has been played, tapped
   * or skipped to. This controls Contents, not persistence (#96).
   *
   * While that holds, a Contents row still chooses where the first Play starts —
   * the most recent choice winning — and the choice is not a Reading Position, so
   * nothing is written for it (#52). A Contents row cannot end this: only the
   * reading being played or pointed at does, and after that a row while paused
   * is Browsing. Without the exception, Play in a book opened for the first time
   * and taken to chapter 5 would read the book's first line and pull the page
   * back there, which is the failure #46 fixed.
   */
  const unreadRef = useRef(resume === null);
  /**
   * A place taken from another device is pending and may name a section that
   * has not rendered. The place a book *opens* with is displayed by
   * `<Reader initialLocation>`; an adopted one arrives after that and nothing
   * displays its section for it — measured 2026-09-21: a fixture handed over
   * while nothing was open opened at chapter 1 and the adopted place, three
   * sections on, sat pending for sixteen minutes until the owner swiped there.
   * So `revealPendingPlace` asks the renderer for that section, from `resumeAt`
   * and again on each report that fails while this is set.
   */
  const adoptedPendingRef = useRef(false);
  /**
   * Play was pressed while the stored place is still on its way (#54): its
   * section has not reported, so there is no Utterance to start from yet.
   *
   * The place is waited for rather than given up. Giving it up — ADR 0019's
   * claim rule, as it stood — started the engine at the cursor, which for a place
   * taken from another device is this device's own older sentence: the owner
   * heard that, and the next Clip boundary stamped it above the newer place and
   * sent it back to the desktop. For the place the book opened with it was the
   * book's first line. Nothing is built or started meanwhile, and the player
   * shows the press as starting. The wait ends when the place lands, when its
   * section reports without it, or when the owner pauses or points the reading
   * somewhere else; the effect after `play` then starts the reading.
   *
   * Not `playIntent`: the engine's own state reports set that, and a paused
   * engine saying it is paused is not the owner taking the press back.
   */
  const awaitingPlaceRef = useRef(false);
  /**
   * A place from another device that arrived while the reading played, kept
   * for the moment it stops (#105).
   *
   * Declining it and keeping nothing assumed the phone would outrank it by
   * writing its own place as it read on (ADR 0031). It does not when the owner
   * pauses before speech reaches another sentence: the sentence a resume landed
   * on is never written again. So the Library held the newer place
   * while the reading stayed on the older one. The next Play's sync had nothing
   * new to adopt, and reading on wrote the older sentence's continuation over
   * the newer place, on every device. Measured on 2026-09-30 with Play's sync
   * held past its two seconds (notes/NOTES_2026-09-30.md, 19:13).
   *
   * Settled by the effect after `readingPosition`, whichever way the reading
   * stops. Let go when speech reaches a place other than `at`, the one
   * it had reached when the remote place arrived (#154, #96), or an opted-in
   * paused choice supersedes it (#367). An unsaved cursor is not that place. `at` is null before any position is known and is then
   * the first playing cue's place. Both are snapshots, immune to renumbering.
   */
  const lateRef = useRef<{ place: ReadingPlace; at: ReadingPlace | null } | null>(null);
  /**
   * The sentence to show if the resume is given up on, from the last attempt
   * that failed.
   *
   * Held rather than shown at once, because a failure is not final while the
   * document is still rendering: saying "that sentence is not in this book" of a
   * book that has rendered its cover and nothing else would be false, and would
   * be replaced a second later by the resume working. It is only true at the
   * moment the owner asks for something else.
   */
  const resumeLostRef = useRef<string | null>(null);

  const report = useCallback((problem: unknown) => {
    // A Provider the owner just refused (#109): the engine has stopped where it
    // was, which is all there is to show.
    if (isDeclined(problem)) return;
    setStatus((was) => ({ ...was, note: problem instanceof Error ? problem : describe(problem) }));
  }, []);

  /**
   * Something else has decided where to read, so the stored Reading Position
   * stops competing for it.
   *
   * A tapped word, a skip, a contents row — and a press of Play once the place's
   * own section has reported without it. Without this, a position that resolved
   * late — the section it names rendering thirty seconds into a 2,077-section
   * book — would take the reading away from wherever the owner had just put it,
   * which is the "silent landing three paragraphs away" ADR 0008 exists to
   * prevent, arriving by the back door.
   *
   * Play no longer gives up a place that is still on its way: it waits for it
   * (`awaitingPlaceRef`, #54). So the sentence for a place that had not rendered
   * yet is about the reading being moved, which is what still gives one up.
   */
  const abandonResume = useCallback(() => {
    if (!resumeRef.current) return;
    pdf?.cancelResume();
    resumeRef.current = null;
    adoptedPendingRef.current = false;
    const lost = resumeLostRef.current;
    setStatus((was) => ({
      ...was,
      resumeNeedsAttention: true,
      resume:
        lost ??
        'The place this book was left at had not rendered yet when the reading was moved, so it starts there instead.',
    }));
  }, [pdf]);

  /**
   * The spine item an Utterance is in, and the ordinal within it of the Block it
   * starts in; both null when it is not known.
   *
   * The Block its first span came from, and that Block's `sectionIndex` — which is
   * the number the renderer already sends beside every Block, so nothing here
   * decodes a CFI or picks a spine index out of a Block id. ADR 0020 records why
   * both of those were refused. The ordinal is the Block's place among its own
   * section's Blocks, which the bridge keeps together in the page's order. The
   * Blocks are the ones the engine's Utterances were segmented from
   * (`loadedBlocksRef`), which `UtteranceSpan.block` indexes into.
   */
  const placeOf = useCallback((utterance: number): { section: number | null; block: number | null } => {
    const span = loadedRef.current[utterance]?.spans[0];
    const at = span ? blockInSection(loadedBlocksRef.current, span.block) : null;
    return at ? { section: at.sectionIndex, block: at.ordinal } : { section: null, block: null };
  }, []);
  /** The spine item alone, for the engine's chapter pause. */
  const sectionOf = useCallback((utterance: number): number | null => placeOf(utterance).section, [placeOf]);

  /** The Sleep Timer's request (`stopAt`, #326), until it is reached or replaced. */
  const stopRef = useRef<StopRequest>(null);
  const chapterStopRef = useRef<(ReturnType<typeof chapterBoundary> & { rows: readonly ContentsRow[] }) | null>(null);
  // Load, extend and seek start read-ahead synchronously. Resolve the line
  // from the engine's new cursor before that happens, even before a first cue.
  const stopLineAt = useCallback((from: number): number | null => {
    const request = stopRef.current;
    if (!request) return null;
    if (request.kind === 'sentence') return from;
    const known = chapterStopRef.current;
    if (known?.rows === request.rows && from >= known.from && from < known.through) return known.line;
    const extent = readingExtent(loadedRef.current, loadedBlocksRef.current, from, reportedSectionsRef.current, renderedRef.current?.spine ?? 0);
    const boundary = chapterBoundary({
      from, through: extent.end, ended: extent.next === null, placeOf, anchors: anchorsRef.current, rows: request.rows,
    });
    chapterStopRef.current = { ...boundary, rows: request.rows };
    return boundary.line;
  }, [placeOf]);
  const restateStop = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    // When Play has passed a completed line the engine can be waiting for
    // the next sentence before its cue moves the Reading's highlight.
    engine.stopAfter(stopRef.current ? stopLineAt(Math.max(atRef.current ?? 0, engine.snapshot().utterance)) : null);
  }, [stopLineAt]);
  const stopAt = useCallback((request: StopRequest) => {
    debugLog('reading', `sleep timer: stop after ${request ? request.kind : 'nothing'}`);
    stopRef.current = request;
    restateStop();
  }, [restateStop]);

  // A new seek ends the engine's silence itself. A cancellation that stays at
  // the old sentence must also release it, so a later Play can read from there.
  const cancelPendingSkip = useCallback(() => {
    if (!pendingSkipRef.current) return;
    pendingSkipRef.current = null;
    const engine = engineRef.current;
    if (!engine) return;
    const at = atRef.current ?? 0;
    const completed = completedRef.current;
    // Only seek releases silence, but it also reopens the finished Clip.
    // Restore completion before restarting playback or read-ahead (#932).
    const resume = completed && engine.snapshot().playing;
    if (resume) engine.pause();
    engine.seek(at);
    if (completed) engine.load(loadedRef.current, at, { completed: true, quiet: true });
    if (resume) engine.play();
    // A Voice chosen during the silence survives the seek back to its origin.
    pendingChoice.current?.prepare();
  }, []);

  /**
   * The sentence at an Utterance, written as a place (ADR 0008): the Block's
   * CFI and the Utterance's own characters quoted out of the Block's text.
   * Used when speech actually reaches it, not when the cursor is pointed at it.
   */
  const placeAt = useCallback((at: number): ReadingPlace | null => {
    const utterance = loadedRef.current[at];
    const span = utterance?.spans[0];
    if (!span) return null;
    const block = loadedBlocksRef.current[span.block];
    if (!block) return null;
    // Assertion-stripped: the one spelling the Positions File allows, and the
    // one the renderer compares by (`canonicalCfi`). The Block keeps epub.js's
    // own spelling for its own `display`.
    // A spaced drop cap uses two spans in this Block. Save the full passage
    // in the Document's spelling, including the space skipped for speech.
    const next = utterance.spans[1];
    const end = next?.block === span.block ? next.end : span.end;
    const place = readingPlaceAt(createLocator(dialect, pdf ? block.cfi : canonicalCfi(block.cfi)), block.text, span.start, end);
    if (!pdf) return place;
    const joined = utterance.spans.at(-1)?.block !== span.block;
    // An older PDF save quoted only the first Block. Resuming that very
    // sentence must not turn a longer quotation into a newer Stamp (#682).
    const held = reachedRef.current.place;
    if (held && pdfBaseline.current?.place === held && pdfBaseline.current.utterance === utterance) return held;
    if (held && readLocator(held.locator, 'pdf') === block.cfi) {
      if (joined && samePlace(held, place, 'pdf')) return held;
      // An older position may also use the original PDFKit blank (#696).
      if (block.pdfOriginalText && samePlace(held,
        readingPlaceAt(place.locator, block.pdfOriginalText, pdfOriginalOffset(block, span.start), pdfOriginalOffset(block, end)), 'pdf')) return held;
      if (joined && utterance.spans.some(span => loadedBlocksRef.current[span.block]?.pdfOriginalText)) {
        const original = pdfReadingPlace(utterance, loadedBlocksRef.current, 'original');
        if (original && samePlace(held, original, 'pdf')) return held;
      }
    }
    const position = joined ? pdfReadingPlace(utterance, loadedBlocksRef.current) : place;
    // SDT can append a later page to an existing Block. Only that case
    // needs a page Locator in place of the more precise native Block.
    const page = pdf.pageSpans?.[span.block]?.find(s => s.start <= span.start && span.start < s.end)?.page;
    if (position && page !== undefined && pdfLocator(block.cfi)?.page !== page) {
      if (held && samePlace(held, position, 'pdf')) return held;
      return { ...position, locator: createLocator('pdf', 'pdf:page:' + page) };
    }
    return position;
  }, [dialect, pdf]);

  /**
   * The clock, and there is one.
   *
   * Stable for the engine's whole life, and it reads `bridgeRef` at call time
   * rather than closing over a bridge: the engine outlives any one render, and a
   * captured bridge would be the one from the render that built it.
   *
   * ADR 0016's lock screen is the second reader of this same clock, which is why
   * the elapsed time and the highlight cannot disagree. It is one line in
   * `onPosition` and not another clock — everything else about it is
   * `src/now-playing/` and `reading-view.tsx`, which knows the Document's title.
   */
  const clock = useMemo<ReaderClock>(
    () => ({
      onClip(cue) {
        // The page goes to a cue only while the owner is listening. A cue while
        // paused is a paused seek's Clip arriving, or a speed change re-cueing the
        // Clip it re-scales, and the owner may be browsing by then (#52). Playing,
        // the first cue after Play is revealed and every later one recovers
        // (#71): the reading moving on does not take back a page the owner took.
        const asked = playIntent.current && revealCue.current;
        if (playIntent.current) revealCue.current = false;
        bridgeRef.current?.clock.onClip(cue, !playIntent.current ? { reveal: false } : asked ? { reveal: true } : { reveal: false, recover: true });
        if (!playIntent.current) bridgeRef.current?.hold();
        atRef.current = cue.utterance;
        completedRef.current = false;
        restateStop();
        // A paused seek, speed change or refusal also cues the page. The engine
        // pauses before cueing a refusal; only a playing cue establishes a place
        // (#96), after the Clip is prepared and the graph resumed, never at Play
        // while synthesis is still pending.
        if (playIntent.current && engineRef.current?.snapshot().playing) {
          // No saved local sentence survived. Playing the fallback page
          // alone is not new progress over the unverified remote item.
          const baseline = pdfBaseline.current;
          if (baseline && !baseline.utterance && baseline.place === reachedRef.current.place) {
            baseline.utterance = loadedRef.current[cue.utterance];
          }
          const place = placeAt(cue.utterance);
          const late = lateRef.current;
          if (place && late) {
            if (late.at === null) {
              // Sync beat the first Clip. This sentence establishes the
              // baseline, but only advancing beyond it can replace Sync (#907).
              late.at = place;
              reachedRef.current = { place, toWrite: null };
            } else if (!samePlace(late.at, place, dialect)) lateRef.current = null;
          }
          const reached = reachedRef.current;
          if (place && (!reached.place || !samePlace(reached.place, place, dialect))) {
            reachedRef.current = { place, toWrite: place };
            onReachedRef.current?.(place);
          }
        }
        // Once per Clip. `cue.words === null` is the Provider reporting no Word
        // Timings, which is the whole of the Highlight Level (ADR 0005): the
        // Utterance is highlighted, nothing is estimated, and the screen says
        // which of the two is on the page rather than leaving the owner to
        // wonder.
        setStatus((was) => ({
          ...was,
          utterance: cue.utterance,
          level: cue.words ? 'word' : 'utterance',
          ...placeOf(cue.utterance),
        }));
      },
      onPosition(correction) {
        if (playIntent.current) bridgeRef.current?.clock.onPosition(correction);
        // The second reader of the one clock (ADR 0016). `contentPosition` is the
        // source node's own value, unchanged — the same number the highlight is
        // corrected against, so the lock screen's elapsed time and the highlight
        // cannot be two answers to "where are we". A wall clock here would be
        // exactly that: the reading advances at 1.4999x against a requested 1.5.
        lockScreenPosition(correction.contentPosition);
      },
    }),
    [placeOf, placeAt, restateStop, dialect],
  );

  /**
   * Give the engine a longer Utterance list.
   *
   * The list grows because epub.js renders one section at a time and the renderer
   * reports every Block it has, in full, each time that changes — so the book is
   * segmented again and the result is longer than what the engine holds.
   *
   * **Handed over the moment it exists, through `extend`.** It used to be held
   * back until the next Clip boundary, because the only way to give the engine a
   * new list was `load`, which clears the queue and re-anchors the clock and so
   * would restart the sentence being spoken. The price of that deferral was the
   * defect of 2026-09-20 04:43: the boundary it waited for is a Clip *starting*,
   * and no Clip starts when the engine has run out of text — so the one moment
   * the longer list was most needed was the one moment it could never arrive.
   * `extend` takes nothing out from under the engine, which is also why calling
   * it from inside the renderer's own message handler is safe where `load` was
   * not: `drain` may be mid-await, and there is nothing here for it to lose.
   *
   * **If the prefix changed, the list was renumbered** (see `samePrefix`): a
   * section reported above the ones already reported, and every index held here,
   * in the engine and in the WebView now means another sentence. It is ordinary,
   * not rare: epub.js's continuous manager renders the section above whatever it
   * displays near the top of its scroll, so a Contents jump and a return to a
   * book both do it (#46, measured 2026-09-23). Dropping the reading there cost
   * the owner their place at exactly those two moments, and the next Play read
   * the book's first line and wrote it over the stored place.
   *
   * So the cursor's index in the old list is carried to the same sentence in
   * the new one (`carryUtterance`: its first
   * Block, where it starts there, and its text, which is an exact match and not
   * an estimate), and the engine is loaded again there. `load` is still the one
   * destructive call here, because the queue and the clock hold old numbers that
   * cannot be renumbered in place; but a playing reading goes on playing, from
   * the start of the same sentence, a paused one keeps its highlight on it, and
   * nothing is said, because for the owner nothing has moved. With no cursor the
   * engine is loaded at the top, which is where such a reading starts anyway.
   *
   * Only a sentence that is no longer in the document at all — its own section
   * reported different text — cannot be carried. There the reading stops and
   * says so: guessing which sentence was meant would be an estimate
   * (philosophy rule 1), and a highlight three paragraphs from the voice is what
   * this project exists to prevent.
   *
   * @param reported the Blocks `next` was segmented from.
   * @param pointed the caller has already pointed `atRef` at an index of `next` —
   * a resume that landed, a Contents row whose section has reported — so the
   * cursor is not carried a second time.
   */
  const adopt = useCallback((next: readonly Utterance[], reported: readonly ReportedBlock[], pointed = false) => {
    const engine = engineRef.current;
    const held: Segmented = { utterances: loadedRef.current, blocks: loadedBlocksRef.current };
    const incoming: Segmented = { utterances: next, blocks: reported };
    const heldEnd = readingExtent(held.utterances, loadedBlocksRef.current, atRef.current ?? 0, loadedSectionsRef.current, renderedRef.current?.spine ?? 0).end;
    loadedRef.current = next;
    loadedBlocksRef.current = reported;
    loadedSectionsRef.current = new Set(reportedSectionsRef.current);

    // Text past the old gap could never be queued or fetched. Filling that gap
    // may renumber that unused tail, but must not restart the audible sentence.
    if (samePrefix(held, incoming, heldEnd)) {
      engine?.extend(next);
      return;
    }

    const carry = (index: number | null) => (index === null ? null : carryUtterance(index, held, incoming));
    const cursor = atRef.current;
    const at = pointed ? cursor : carry(cursor);

    if (cursor !== null && at === null) {
      const lostVoice = pendingChoice.current !== null;
      switchRequest.current++;
      pendingChoice.current = null;
      engine?.pause();
      cancelPendingSkip();
      bridgeRef.current?.clear();
      // Quiet, as every paused reload here is: a cue of the top of the document
      // would move the page there, under a note saying the reading stopped here.
      engine?.load(next, 0, { quiet: true });
      atRef.current = null;
      completedRef.current = false;
      setStatus((was) => ({
        ...was,
        playing: false,
        utterance: null,
        section: null,
        block: null,
        level: null,
        pendingVoice: null,
        voiceError: lostVoice ? 'The voice could not switch because the current sentence changed.' : was.voiceError,
        note:
          'The document rendered its sections out of reading order, so the Utterances were renumbered. ' +
          'The reading stopped here rather than carry on from a number that now means a different sentence.',
      }));
      return;
    }

    atRef.current = at;
    // Playing, the reload's first Clip is the reading's own cue, and the page
    // follows the voice as it always does. Paused, the reload is quiet and nothing
    // is shown: a renumbering while paused is what scrolling up does — epub.js
    // renders a section above that has not reported — and a `show`, or the
    // reload's first cue, would centre the page on the reading while the owner
    // scrolls away from it. The bridge keeps the old number until Play, and
    // nothing reads it before then: its `cued` is matched only by position
    // corrections, which arrive only while the node renders
    // (react-native-audio-api 0.13.5 advances its position dispatcher only while
    // `isPlaying()`), and `play()` cues the front before it corrects.
    engine?.load(next, at ?? 0, { quiet: !playIntent.current, completed: completedRef.current, carryFailure: carry });
    if (at === null) return;
    setStatus((was) => ({ ...was, utterance: at, ...placeOf(at) }));
  }, [placeOf, cancelPendingSkip]);

  /**
   * One spine item on, or the end of the document.
   *
   * Only ever called for a Play that is looking for text (see `play`). Moving the
   * page is something the owner asks for: a document is opened on its cover
   * because that is where it begins, and being taken off it unasked is not a
   * feature.
   */
  const walkForward = useCallback((from: RenderedSection) => {
    let next = from.index + 1;
    // A repeated report is intentionally suppressed by the bridge. Never wait
    // for an already-known empty section to report again (#161).
    while (next < from.spine && reportedSectionsRef.current.has(next)) next++;
    if (next < from.spine) {
      bridgeRef.current?.goToSection(next);
      return;
    }
    seekingRef.current = false;
    playIntent.current = false;
    restateNowPlaying();
    setStatus((was) => ({
      ...was,
      playing: false,
      buffering: false,
      seeking: false,
      note:
        'Play reached the last section of this document without finding one with text in it. ' +
        'There is nothing here that can be read aloud.',
    }));
  }, []);

  const cancelVoiceChoice = useCallback(() => {
    switchRequest.current++;
    pendingChoice.current = null;
    engineRef.current?.cancelVoiceSwitch();
    setStatus((was) => ({ ...was, pendingVoice: null, voiceError: null }));
  }, []);

  /**
   * Read from an Utterance: the one call every control in the player ends in
   * (ADR 0020).
   *
   * Two things happen, both at once (#86). The **highlight moves**, through
   * `bridge.show`, which paints the Utterance whole and scrolls the page to it
   * without knowing anything about a Clip. And the **engine seeks**, which stops
   * the sentence being spoken (`restart` stops the source node and retires its
   * callbacks, so the old queue cannot cue the highlight back) and asks for the new
   * one.
   *
   * There is deliberately no debounce. It used to wait 600 ms, Zotero's
   * `SKIP_DEBOUNCE_DELAY`, so that a burst of presses was one synthesis request;
   * the old sentence played on through the wait, and Zotero itself stops the sound
   * before its wait (notes/NOTES_2026-09-29.md, 19:04). The owner chose no wait at
   * all over gathering a burst: five quick presses are five seeks, and the
   * Utterances skipped past are fetched and cached for nothing (ADR 0020).
   *
   * `atRef` is moved at once as well, and that is not bookkeeping: it is where the
   * engine is told to start when it is built (`build`) and where `adopt` re-anchors
   * a longer list, so tapping a word before ever pressing Play and then pressing it
   * reads from the word rather than from the top of the document.
   *
   * Nothing here resumes or pauses. `engine.seek` is `restart(); pump()` with no
   * `resume()` in it, so a paused reading stays paused with its highlight moved,
   * which is what Zotero does and what ADR 0020 requires.
   */
  const seekTo = useCallback((utterance: number, reveal = true, skipTarget?: SkipTarget) => {
    const list = loadedRef.current;
    // Nothing loaded is not a position to clamp into: `navigation.ts` throws on it
    // rather than fabricate one, and there is nothing here to seek either.
    if (list.length === 0) return;
    if (reveal) browsingLink.current = false;
    // A Skip cancels the previous choice when it starts. A choice made
    // during its wait is newer than the move its report completes (#1051).
    const finishingSkip = skipTarget && pendingSkipRef.current?.target === skipTarget;
    pendingSkipRef.current = null;
    afterSilentRegion.current = null;
    if (!finishingSkip) cancelVoiceChoice();
    // A word tapped, a skip, a contents row: the owner has pointed somewhere, so
    // the bookmark is done asking. The resume's own call clears the ref first, so
    // this is a no-op on that path.
    abandonResume();
    const at = Math.min(list.length - 1, Math.max(0, Math.trunc(utterance)));
    atRef.current = at;
    completedRef.current = false;
    if (reveal) bridgeRef.current?.show(at);
    else bridgeRef.current?.show(at, { reveal: false });
    // The Utterance, but not the Highlight Level: whether the Clip that is about to
    // be fetched carries Word Timings is not known yet, and the last Clip's answer
    // is the honest thing to keep showing until it is.
    setStatus((was) => ({ ...was, utterance: at, ...placeOf(at) }));
    // No engine is not a failure to report: the owner has pointed at a sentence
    // without having pressed Play, `atRef` holds it, and the engine that gets
    // built will be loaded there.
    engineRef.current?.seek(at);
    if (finishingSkip) pendingChoice.current?.prepare();
  }, [placeOf, abandonResume, cancelVoiceChoice]);

  /**
   * A tapped word or a skip: the owner pointing the reading at a sentence.
   *
   * Internal `seekTo` only chooses where Play starts (#96). This explicit
   * wrapper also saves a changed paused choice when enabled (#367). A Contents
   * row after it only browses. A row's own seek in a Document without a starting
   * sentence, and a stored place landing, use `seekTo` alone.
   */
  const pointAt = useCallback(
    (utterance: number, choice?: SkipChoice) => {
      if (endedRef.current || loadedRef.current.length === 0) return;
      // Capture before seekTo gives up a pending resume or an engine publishes
      // a cue: a pending/playing request is not a paused choice (#367).
      const paused = !playIntent.current && !awaitingPlaceRef.current;
      debugLog('reading', `seek to utterance ${utterance}`);
      unreadRef.current = false;
      // A Contents row still waiting for its chapter is given up: the owner has
      // pointed somewhere since, and the chapter reporting later must not take the
      // reading away from it.
      pendingSectionRef.current = null;
      // Settings can recover before a pending Skip lands. Saving must have
      // been enabled at the press and still be enabled now (#1124).
      const saveChoice = !choice || (choice.savingEnabledAtPress && utterance !== (atRef.current ?? 0));
      if (pdfBaseline.current && !pdfBaseline.current.utterance) pdfBaseline.current = null;
      seekTo(utterance, true, choice?.target);
      if (!paused || !saveChoice || !settings.savePositionWhilePaused || atRef.current === null) return;
      const place = placeAt(atRef.current);
      // A kept remote place is already the Library's baseline. An explicit
      // newer choice supersedes it, even before the stop effect settles it.
      const previous = lateRef.current?.place ?? reachedRef.current.place;
      if (!place || (previous && samePlace(previous, place, dialect))) return;
      lateRef.current = null;
      reachedRef.current = { place, toWrite: place };
      onPointedRef.current?.(place);
    },
    [seekTo, placeAt, settings.savePositionWhilePaused, dialect],
  );

  /**
   * One of the four skips.
   *
   * The arithmetic is `playback/navigation.ts`'s and none of it is repeated here —
   * including the one divergence from Zotero, that previous-paragraph restarts the
   * paragraph you are in before stepping back to the one before it.
   *
   * It counts from `atRef`, which the previous press has already moved, so five
   * presses of previous-sentence go back five sentences. Nothing moves it back in
   * between: the seek retired the old queue's callbacks, and the next cue is the
   * new sentence's own.
   */
  const skip = useCallback(
    (target: SkipTarget, savingEnabledAtPress = settings.savePositionWhilePaused) => {
      const list = loadedRef.current;
      if (endedRef.current || list.length === 0) return;
      const from = atRef.current ?? 0;
      debugLog('reading', `skip ${target} from utterance ${from}`);
      const to = target === 'previous-sentence' ? previousSentence(list, from)
        : target === 'next-sentence' ? nextSentence(list, from)
        : target === 'previous-paragraph' ? previousParagraph(list, from)
        : nextParagraph(list, from);
      let missing: number | null = null;
      if (target === 'next-sentence' || target === 'next-paragraph') {
        const extent = readingExtent(list, loadedBlocksRef.current, from, reportedSectionsRef.current, renderedRef.current?.spine ?? 0);
        // nextParagraph clamps to the last sentence if it finds no paragraph.
        // That fallback is valid only once we know the rest of the book.
        const found = to > from && to < extent.end && (target === 'next-sentence' || startsParagraph(list, to));
        if (!found) missing = extent.next;
      } else {
        // The previous reported Utterance can be chapters away. Even a clamp
        // at index zero needs every preceding section to be known empty.
        const destination = to < from ? sectionOf(to) ?? -1 : -1;
        let previous = (sectionOf(from) ?? 0) - 1;
        while (previous > destination && reportedSectionsRef.current.has(previous)) previous--;
        if (previous > destination) missing = previous;
      }
      if (missing !== null) {
        const waiting = pendingSkipRef.current;
        pendingSkipRef.current = { section: missing, target, savingEnabledAtPress };
        if (waiting?.section === missing) return;
        if (!waiting) {
          abandonResume();
          pendingSectionRef.current = null;
          unreadRef.current = false;
          atRef.current = from; // Carry the origin if an earlier section reports during the wait.
          cancelVoiceChoice();
          engineRef.current?.silence();
          bridgeRef.current?.hold({ stop: true });
          setStatus((was) => ({ ...was, note: null }));
        }
        bridgeRef.current?.prepareSection(missing);
        return;
      }
      // Keep the existing seek behaviour, but an inert boundary Skip must not
      // save a cursor chosen before the option was enabled (#367).
      pointAt(to, { target, savingEnabledAtPress });
    },
    [pointAt, abandonResume, cancelVoiceChoice, sectionOf, settings.savePositionWhilePaused],
  );

  /**
   * Take the reading where a Contents row points, as far as the sections reported
   * so far can say (`readingFromRow`), and remember the section still to wait for.
   *
   * `onward` applies on Play or when choosing a row while playing (#86, #623).
   * The voice stops at the tap
   * rather than read on in the chapter being left: the engine is silenced while
   * the section is waited for, and the player shows the wait. A page with no text,
   * which is a volume's title page, is read past to the first section after it
   * that has some, as the owner chose; the section waited for is then asked for,
   * because nothing else displays a section no sentence has reached. When nothing
   * after the row has text, the reading stops where it was, since nothing has
   * moved it, and says why. A row's `fragment` moves where its own section is
   * read from (#307).
   */
  const followRow = useCallback((section: number, onward: boolean, fragment = '') => {
    const target = readingFromRow(
      loadedRef.current,
      blocksRef.current,
      { spine: renderedRef.current?.spine ?? 0, reported: reportedSectionsRef.current },
      section,
      onward,
      startOf(anchorsRef.current, section, fragment),
    );
    debugLog('reading', `contents row ${section}${fragment ? `#${fragment}` : ''}${onward ? ' while playing' : ''}: ${target.kind === 'utterance' ? `utterance ${target.utterance}` : target.kind === 'wait' ? `wait for section ${target.section}` : target.kind}`);
    if (target.kind === 'utterance') {
      pendingSectionRef.current = null;
      seekTo(target.utterance);
      return;
    }
    if (target.kind === 'wait') {
      pendingSectionRef.current = { section: target.section, onward, fragment: target.section === section ? fragment : '' };
      if (target.section !== section) bridgeRef.current?.goToSection(target.section);
      if (onward) engineRef.current?.silence();
      return;
    }
    // Keep a row without text as the starting point for Play. Its section
    // may already have reported, so waiting for another report cannot work.
    pendingSectionRef.current = { section, onward: false, fragment };
    if (target.kind === 'nothing') return;
    seekingRef.current = false;
    playIntent.current = false;
    const engine = engineRef.current;
    engine?.pause();
    // End the silence while paused. Keep the row until another choice.
    if (atRef.current !== null) engine?.seek(atRef.current);
    bridgeRef.current?.hold({ stop: true });
    setStatus((was) => ({
      ...was,
      playing: false,
      buffering: false,
      seeking: false,
      note: 'Nothing after this point of the document can be read aloud.',
    }));
  }, [seekTo]);

  /**
   * A contents row: **Browsing** wherever the reading is on a sentence it keeps
   * (#52, #107), and otherwise **two steps** (ADR 0020).
   *
   * The page moves first and always, because that is what a contents tap most
   * obviously means and it works for a row whose spine item has no text on it at
   * all — a volume's title page, which the owner's book has thirteen of.
   *
   * The reading follows if it can. When the section has already rendered, its
   * Utterances are in hand and the seek happens now. When it has not, there is no
   * index to seek to yet — the section contributes no Utterance until it reports its
   * Blocks — so the target is remembered and `handleBlocks` finishes the job. That
   * second case is the common one and is why this is two steps rather than one.
   * Playing with no sentence yet, the voice stops at the tap and a row with no
   * text reads on past it (`followRow`, #86).
   */
  const goToSection = useCallback(
    (section: number, fragment = '') => {
      cancelPendingSkip();
      /**
       * Browsing (#52, #107): with the reading on a sentence that is its Reading
       * Position, the row moves the page and nothing else, playing or paused. No
       * seek, so the highlight stays, a playing voice goes on with its sentence,
       * and nothing is synthesized for a chapter the owner only looked at; no
       * status, so the marked Contents row is still the reading's; no stored place
       * given up; and nothing written. Measured on the owner's book on 2026-09-23
       * at 23:19 before #52: a row to section 14 moved a reading paused on
       * Utterance 176 to 423, that chapter's heading, and wrote the heading over
       * the stored place.
       *
       * Playing, the page stays on the chapter as it does after a finger drag
       * (#71): each later cue recovers, and gives the page back only at a sentence
       * that begins on the visible page. Play reveals through its first cue, so a
       * row pressed before that cue arrives takes the reveal back, or the cue would
       * take the page straight back from the chapter the owner chose.
       *
       * Not in a book with no place yet, where the row chooses where to start —
       * the cursor is not a Reading Position until speech starts. While playing,
       * there is no sentence until the first cue, or while Play walks past a cover. And not
       * while a stored place is still waiting for its section, with no highlighted
       * sentence to keep: there the row gives the place up, as it did before (#51).
       */
      if (atRef.current !== null && !unreadRef.current) {
        // A row pressed while playing may still be waiting, with the engine
        // silenced for it; that wait is given up, and the engine goes back to the
        // sentence the reading is on.
        const waited = pendingSectionRef.current;
        pendingSectionRef.current = null;
        if (waited?.onward) engineRef.current?.seek(atRef.current);
        revealCue.current = false;
        bridgeRef.current?.browse(section, fragment);
        return;
      }
      // The row chooses the start now, even when it is empty or still
      // loading. Play must not wait for the superseded place first (#915).
      abandonResume();
      bridgeRef.current?.goToSection(section, fragment);
      followRow(section, playIntent.current, fragment);
    },
    [followRow, cancelPendingSkip, abandonResume],
  );

  /**
   * One attempt at the stored place against the Blocks reported so far.
   *
   * Landed: the place is done asking, the cursor moves, `before` runs (the
   * engine takes the new list, when there is one), the seek moves the highlight
   * and the page, and the screen learns how sure the landing was. Not landed:
   * the sentence that would explain it is kept for `abandonResume`, and the
   * place stays pending for the next report. Still waiting for its own section:
   * pending as well, with no sentence kept — `abandonResume`'s own, that the place
   * had not rendered yet, is then the true one (#51).
   */
  const tryResume = useCallback(
    (next: readonly Utterance[], reported: readonly ReportedBlock[], before?: () => void): boolean => {
      const stored = resumeRef.current;
      if (!stored) return false;
      const sharedPage = pdfQuotationPage(stored) !== null;
      const rendered = {
        spine: renderedRef.current?.spine ?? 0, reported: reportedSectionsRef.current,
        pdfPageSpans: pdf?.pageSpans, pdfOmittedText: pdf?.omittedText,
        pdfFallback: sharedPage ? pdfSync?.fallback(stored) : null,
      };
      const signal = pdf?.beginResume();
      const silent = pdf?.restoreSilentPosition(stored, next) ?? null;
      if (silent !== null) {
        resumeRef.current = null;
        resumeLostRef.current = null;
        adoptedPendingRef.current = false;
        afterSilentRegion.current = silent;
        atRef.current = null;
        bridgeRef.current?.clear();
        before?.();
        setStatus(was => ({ ...was, utterance: null, resume: null, resumeNeedsAttention: false }));
        pdf?.finishResume();
        return true;
      }
      const searchStart = signal && DEBUG_MODE ? performance.now() : 0;
      const result = resolveResume(stored, next, reported, rendered, signal);
      const apply = (found: Resume, delayed: boolean) => {
        if (found.outcome === 'waiting' || (found.outcome === 'lost' && !sharedPage)) {
          resumeLostRef.current = found.outcome === 'waiting' ? null : resumeSentence(found);
          return false;
        }
        resumeRef.current = null;
        resumeLostRef.current = null;
        adoptedPendingRef.current = false;
        const sentence = resumeSentence(found);
        if (found.outcome === 'resumed') atRef.current = found.utterance;
        if (sharedPage) {
          const at = atRef.current;
          pdfBaseline.current = { place: stored, utterance: at === null ? undefined : next[at] };
          if (found.outcome === 'resumed' && !found.remoteFailure) pdfSync?.confirm(stored);
        }
        if (!delayed) before?.();
        if (found.outcome === 'lost') {
          unreadRef.current = atRef.current === null;
          setStatus(was => ({ ...was, resume: sentence, resumeNeedsAttention: true }));
          return true;
        }
        seekTo(found.utterance, !browsingLink.current && (!delayed || !pdf?.browsing));
        setStatus((was) => ({ ...was, resume: sentence, resumeNeedsAttention: !!found.remoteFailure || found.moved !== null || found.agreement === 'aligned' }));
        return true;
      };
      if (!(result instanceof Promise)) {
        const landed = apply(result, false);
        pdf?.finishResume();
        return landed;
      }
      // The PDF is interactive while verification runs. A new tap needs the
      // actual Utterances immediately and takes precedence over this search.
      before?.();
      void result.then(found => {
        const cancelled = signal?.aborted || endedRef.current || resumeRef.current !== stored;
        if (DEBUG_MODE) {
          const outcome = cancelled || !found ? 'cancelled' : found.outcome === 'resumed'
            ? `resumed agreement=${found.agreement} utterance=${found.utterance}` : found.outcome;
          debugLog('probe', `pdf-resume ${shortId(document)} ${outcome} elapsedMs=${Math.round(performance.now() - searchStart)}`);
        }
        if (!found || cancelled) return;
        const landed = apply(found, true);
        pdf?.finishResume();
        if (!landed && awaitingPlaceRef.current) abandonResume();
      }, error => {
        if (signal?.aborted || endedRef.current) return;
        if (awaitingPlaceRef.current) {
          awaitingPlaceRef.current = false;
          setStatus(was => ({ ...was, playing: false, buffering: false }));
          restateNowPlaying();
        }
        pdf?.finishResume();
        resumeLostRef.current = resumeSentence({ outcome: 'lost', because: null, why: 'uncertain' });
        report(error);
      });
      return true;
    },
    [pdf, seekTo, abandonResume, report, document, pdfSync],
  );

  /**
   * Ask the renderer to display the section a pending place names, when that
   * section has reported no Block yet — the one thing `<Reader initialLocation>`
   * does for the place a book opens with and nothing did for an adopted one.
   *
   * The spine index is read off the locator (`/6/N` → N/2 − 1, the rule both
   * readers share, spec 6.4) only to know whether the section has reported —
   * the same question `resolveResume` asks before it looks anywhere else;
   * what is handed to the renderer is the whole CFI, through the same `goTo`
   * a contents row goes through. A section that has reported and does not
   * hold the anchor is not a case a display can fix, and is left pending as
   * before. Returns whether a display was asked for.
   *
   * **Not for the place the book opened with**, whose section `<Reader
   * initialLocation>` has already asked for. A second display of it is not free:
   * while the first is loading it clears the half-built view and starts again
   * (epub.js's `Views.find` sees only displayed views), and once the section is
   * there it scrolls the Block back to the top, under the resume's own centring.
   */
  const revealPendingPlace = useCallback((place: ReadingPlace): boolean => {
    const cfi = readLocator(place.locator, dialect);
    if (!cfi) return false;
    const section = spineIndexOf(cfi);
    if (section !== null && reportedSectionsRef.current.has(section)) return false;
    if (browsingLink.current) {
      if (section !== null) bridgeRef.current?.prepareSection(section);
      return false;
    }
    bridgeRef.current?.goTo(cfi);
    return true;
  }, [dialect]);

  /**
   * A Play waiting for a place (#54), after something that did not land it.
   *
   * Once the place's own section has reported, the place is not on its way any
   * more, and waiting on would be waiting for ever: it is given up with the
   * sentence the last attempt kept, which says why, and the reading starts from
   * this device's own place — design 0031's rule for a place the phone cannot
   * find — through the effect after `play`.
   */
  const stopWaitingIfArrived = useCallback(() => {
    const pending = resumeRef.current;
    if (!awaitingPlaceRef.current || !pending) return;
    if (awaitedSection(pending, { spine: renderedRef.current?.spine ?? 0, reported: reportedSectionsRef.current }) !== null) return;
    abandonResume();
  }, [abandonResume]);

  const resumeAt = useCallback(
    (place: ReadingPlace): boolean => {
      // An ended Reading has no page to take a place on, and keeps none (#106,
      // `endedRef`).
      if (endedRef.current) return false;
      // Already being read: Play took the place from its own sync and started,
      // and the arrival effect passes the same adoption on the render after
      // (#105). Taken, and nothing moves. Landing it again would seek the
      // sentence back to its start, and keeping it would do that at the pause.
      const migrated = reachedRef.current.place;
      if (afterSilentRegion.current !== null && migrated && samePlace(migrated, place, dialect)) return true;
      // A paused adoption establishes the Reading Position even if it
      // matches the current cursor. An older unread Contents start must
      // neither redirect Play nor claim a later section report (#892).
      if (!playIntent.current) {
        pendingSectionRef.current = null;
        unreadRef.current = false;
      }
      const at = atRef.current;
      const here = resumeRef.current === null && at !== null ? placeAt(at) : null;
      if (here && samePlace(here, place, dialect) &&
          (place === reachedRef.current.place || pdfQuotationPage(place) === null)) {
        // A pending Skip holds its origin in atRef even before the first
        // highlight. Confirm that sentence and release the silenced engine
        // before the older section can move a paused Reading away (#910).
        if (!playIntent.current && pendingSkipRef.current && at !== null) {
          // Cancelling at a completed origin must not reopen it (#932).
          if (completedRef.current) cancelPendingSkip();
          else seekTo(at);
        }
        reachedRef.current = { place, toWrite: null };
        onReachedRef.current?.(null);
        lateRef.current = null;
        return true;
      }
      if (playIntent.current) {
        lateRef.current = { place, at: reachedRef.current.place };
        return false;
      }
      cancelPendingSkip();
      lateRef.current = null;
      reachedRef.current = { place, toWrite: null };
      onReachedRef.current?.(null);
      // Already held: one arrival is passed twice — Play passes on what its own
      // sync adopted, and the adopted-place effect passes the same arrival on the
      // next render (#54). Its section has been asked for already, or is being
      // displayed for the place the book opened with (#55), and a second display
      // of a section still loading starts it over.
      const held = resumeRef.current;
      // A newer PDF candidate can have the same words but a different
      // Stamp. Fallback and confirmation need that candidate's identity.
      if (held === place || (held && pdfQuotationPage(place) === null && samePlace(held, place, dialect))) return true;
      afterSilentRegion.current = null;
      resumeRef.current = place;
      resumeLostRef.current = null;
      adoptedPendingRef.current = true;
      setStatus((was) => ({ ...was, resume: null, resumeNeedsAttention: false }));
      if (loadedRef.current.length > 0 && tryResume(loadedRef.current, blocksRef.current)) return true;
      // Pending, the way the place a book opens with is — and, unlike that one,
      // with its section asked for, since nothing else will ask.
      revealPendingPlace(place);
      // Arriving while Play waits, in a section that has already reported without it.
      stopWaitingIfArrived();
      return true;
    },
    [tryResume, revealPendingPlace, stopWaitingIfArrived, placeAt, cancelPendingSkip, dialect, seekTo],
  );

  /** The Blocks of every section rendered so far, as Utterances — for the renderer, which draws them, and for the engine, which speaks them. */
  const handleBlocks = useCallback(
    (reported: readonly ReportedBlock[], section: RenderedSection) => {
      chapterStopRef.current = null;
      const next = pdf ? pdfNarration(reported, languageRef.current) : segmentDocument(reported, languageRef.current);
      // Both, and the very array `onBlocks` gave us: `UtteranceSpan.block` is an
      // index into it, and passing a copy is how the two get out of step.
      bridgeRef.current?.setUtterances(next, reported);
      blocksRef.current = reported;
      renderedRef.current = section;
      reportedSectionsRef.current.add(section.index);
      setStatus((was) => ({ ...was, known: next.length, rendered: section }));

      /**
       * A section that rendered and holds nothing to read. A cover page is a
       * `<svg><image/></svg>` and no text at all, which is how most EPUBs begin,
       * so this is ordinary rather than a failure — there is nothing to segment
       * and nothing to hand the engine. The screen says which of the two "no
       * Utterances" states this is (`ReadingStatus.rendered`), and the page moves
       * on only if Play asked it to.
       */
      if (next.length === 0) {
        if (pdf && resumeRef.current && tryResume(next, reported)) return;
        // A replacement report can also remove the last readable section.
        // Retire its cursor, queue and outstanding Clips just as for a rewrite.
        if (loadedRef.current.length || pendingSkipRef.current) adopt(next, reported);
        if (seekingRef.current && !pendingSectionRef.current) walkForward(section);
        const waited = pendingSectionRef.current;
        if (waited?.section === section.index && waited.onward) followRow(section.index, true, waited.fragment);
        // Play is waiting for a place, and this may be its section, holding nothing
        // to read: the attempt keeps the sentence that says so, and the wait ends.
        if (awaitingPlaceRef.current && resumeRef.current) {
          tryResume(next, reported);
          stopWaitingIfArrived();
        }
        return;
      }

      /**
       * **Coming back to a book.** The stored Reading Position is a CFI and a
       * quotation (ADR 0008); the Utterance it names cannot exist until the
       * Blocks it quotes have been reported, which is now.
       *
       * Tried on every report until it lands, because the first sections to
       * report are the start of the book, and the section `initialLocation`
       * asked for arrives when epub.js has displayed it. Until then the place
       * waits for it rather than looking for its words in what came first — a
       * contents page lists the heading a chapter starts with (#51). A report
       * that fails leaves the position pending and keeps its sentence for
       * `abandonResume`.
       *
       * The same order as the contents tap below and for the same reason: the
       * Utterance being seeked to exists only in the new list, so the engine has
       * to be holding it before anything asks to be taken there.
       */
      if (resumeRef.current && tryResume(next, reported, () => adopt(next, reported, true))) return;
      // An adopted place still pending after this report: the section it names
      // may be one nobody has asked for yet, or the ask went out before the page
      // could hear it. Asked once per report, never for a section that reported.
      if (resumeRef.current && adoptedPendingRef.current) revealPendingPlace(resumeRef.current);
      // Play is waiting for the place, and its section may just have reported without it.
      stopWaitingIfArrived();

      /**
       * The second step of a contents tap: the section the owner asked for has
       * rendered, so the reading can follow the page to it.
       */
      const wanted = pendingSectionRef.current;
      if (wanted?.section === section.index) {
        const first = firstUtteranceOfSection(next, reported, wanted.section, startOf(anchorsRef.current, wanted.section, wanted.fragment));
        if (first !== null) {
          pendingSectionRef.current = null;
          atRef.current = first;
          adopt(next, reported, true);
          seekTo(first);
          return;
        }
        // Read past the empty section now or retain it until Play (#623).
        adopt(next, reported);
        if (wanted.onward) followRow(wanted.section, true, wanted.fragment);
        return;
      }

      adopt(next, reported);
      const pending = pendingSkipRef.current;
      if (pending?.section === section.index) skip(pending.target, pending.savingEnabledAtPress);
    },
    [adopt, walkForward, tryResume, seekTo, followRow, revealPendingPlace, stopWaitingIfArrived, skip, pdf],
  );

  const handleTextError = useCallback((section: number, detail: string) => {
    const extent = readingExtent(loadedRef.current, loadedBlocksRef.current, atRef.current ?? 0, reportedSectionsRef.current, renderedRef.current?.spine ?? 0);
    // A late failure of a section the owner has left is not this Reading's fault.
    const pending = pendingSkipRef.current;
    if (pending ? pending.section !== section : !playIntent.current || extent.next !== section) return;
    playIntent.current = false;
    engineRef.current?.pause();
    cancelPendingSkip();
    bridgeRef.current?.hold({ stop: true });
    // The renderer's timeout detail assumes a forward request and tells the
    // reader to press Play. Only another Previous retries a backward Skip.
    const note = pending?.target.startsWith('previous-')
      ? 'The previous section could not be prepared. Try Previous again.'
      : `The next section could not be prepared: ${detail}`;
    setStatus((was) => ({ ...was, playing: false, buffering: false, note }));
  }, [cancelPendingSkip]);

  const handleProblem = useCallback((problem: ProblemMessage) => {
    setStatus((was) => ({ ...was, note: `The highlight could not be drawn: ${problem.detail}` }));
  }, []);

  /** A or M (#71). Rare — a drag, a Contents row, M — so it can be state. */
  const handleFollowing = useCallback((following: boolean) => {
    // PDF page entry, outline taps and drags all bypass goToSection.
    // A later first Clip must respect that newer Browsing gesture.
    if (pdf && !following) revealCue.current = false;
    setStatus((was) => (was.following === following ? was : { ...was, following }));
  }, [pdf]);

  /**
   * Where a section's Contents fragments start (#212): what tells apart the
   * Contents rows that share its file. Kept only when it differs from what is
   * held, so a section scrolled back into view costs no render.
   */
  const handleAnchors = useCallback((section: number, anchors: ReadonlyMap<string, number>) => {
    const held = anchorsRef.current.get(section);
    if (held && held.size === anchors.size && [...anchors].every(([fragment, at]) => held.get(fragment) === at)) return;
    const next = new Map(anchorsRef.current);
    next.set(section, anchors);
    anchorsRef.current = next;
    setStatus((was) => ({ ...was, anchors: next }));
    chapterStopRef.current = null;
    // onBlocks may follow in this same bridge message. Use its new indices
    // if it does, and update the queued line even for an anchor-only report.
    if (stopRef.current?.kind === 'chapter') queueMicrotask(restateStop);
  }, [restateStop]);

  const leaveLinkedPage = useCallback(() => {
    if (!browsingLink.current) return;
    browsingLink.current = false;
    // An immediate Play or Return can beat offscreen preparation, or retry
    // after it failed. Before installation, handleDocument owns the display.
    if (!openingLink.current && resumeRef.current) revealPendingPlace(resumeRef.current);
  }, [revealPendingPlace]);

  /**
   * M (#71, #53): the page back to the reading, and nothing else. `atRef` is the
   * sentence the reading is on — moved at once by a skip or a tap, so a return
   * straight after one goes where the highlight already is.
   */
  const returnToReading = useCallback(() => {
    leaveLinkedPage();
    bridgeRef.current?.returnToReading(atRef.current);
  }, [leaveLinkedPage]);

  /**
   * The shape of the document, once. The hrefs are what the contents list is built
   * from and without them every row of it is unreachable (ADR 0020).
   */
  const handleDocument = useCallback((document: ReportedDocument) => {
    // onReady can precede the library's Cover-dependent metadata. The next
    // message can already contain Blocks, so set the splitter's ref now (#875).
    const language = document.language === undefined ? null : documentLanguage(document.language);
    if (language) languageRef.current = language.language;
    setStatus((was) => ({ ...was, spineHrefs: document.hrefs, language: language ?? was.language }));
    const href = openingLink.current;
    if (!href) return;
    openingLink.current = undefined;
    const section = document.hrefs.indexOf(href.split('#')[0]);
    if (section === -1) browsingLink.current = false;
    if (browsingLink.current) bridgeRef.current?.browse(section, fragmentOf(href));
    if (resumeRef.current) revealPendingPlace(resumeRef.current);
  }, [revealPendingPlace]);

  /**
   * The Document's own body text size from an earlier open, which the owner's
   * Font Size is measured against (ADR 0030). Read once, at mount, because the
   * bridge bakes it into the program; null makes the program measure it, and
   * `handleBodyTextSize` keeps the answer for next time.
   */
  const [bodyTextSize] = useState(() => {
    const id = asDocumentId(document);
    return id ? readBodyTextSize(id) : null;
  });
  const handleBodyTextSize = useCallback((px: number) => {
    const id = asDocumentId(document);
    if (id) writeBodyTextSize(id, px);
  }, [document]);

  const bridge = useReaderBridge({
    pdf,
    ...links,
    // Fixed at mount, because the program is installed once: the owner's current
    // choice is what a book opens laid out in, and every change after that is a
    // message (`setAppearance`).
    appearance: settings.appearance,
    bodyTextSize,
    onBodyTextSize: handleBodyTextSize,
    // Fixed at mount for the same reason, and it buys the same thing: a book
    // opened under a dark theme is dark on the frame it appears rather than
    // flashing white until the first message lands.
    scheme,
    onBlocks: handleBlocks,
    onAnchors: handleAnchors,
    onTextError: handleTextError,
    onDocument: handleDocument,
    // A tap on a word is a seek and nothing else. The bridge has already turned the
    // tapped place into an Utterance (`cursor.ts`'s `utteranceAt`) and calls this
    // only when there was one, so a tap on blank space arrives as no call at all.
    doubleTapToChooseSentence: settings.doubleTapToChooseSentence,
    onTap: pointAt,
    onIllustration,
    onProblem: handleProblem,
    // A or M (#71): the renderer's answer, only when it changes.
    onFollowing: handleFollowing,
  });

  useEffect(() => {
    bridgeRef.current = bridge;
  }, [bridge]);

  /**
   * The engine has spoken every Utterance it holds and its queue is empty.
   *
   * It is the silent state of footgun 3 made audible: the node goes on rendering
   * silence in the playing state, and before this the owner was shown nothing at
   * all for as long as it lasted — six minutes, on the reading that found it
   * (notes/NOTES_2026-09-20.md, 04:43).
   *
   * **Three states, and they are not the same thing to say.** At the last spine
   * item the book is simply finished, and the reading stops: nothing more is
   * coming, and a Play that sat silent would be the same defect wearing the
   * honest sentence. Anywhere else the document has more in it than the reading
   * was given, which after `renderAhead` should not happen — so this is the guard
   * rather than the mechanism, and it says so without stopping, because the
   * engine resumes by itself the moment a section reports (footgun 3, and
   * `extend`). And an exhaustion with Utterances the Provider refused is neither:
   * `outOfTextSentence` says the reading stopped because synthesis failed, and
   * names the refusal, because none of the four conditions could see a Clip that
   * was skipped (ADR 0023, and notes/NOTES_2026-09-20.md, 07:48). Since ADR 0027 a
   * refused Clip stops the reading instead of being skipped, so that third state is
   * kept as a guard.
   */
  const ranOutOfText = useCallback((report: OutOfTextReport) => {
    // Debug Mode: what epub.js held at this moment, beside the note below (#113).
    bridgeRef.current?.snapshot('the reading ran out of text');
    const spine = renderedRef.current?.spine ?? 0;
    const extent = readingExtent(loadedRef.current, loadedBlocksRef.current, atRef.current ?? 0, reportedSectionsRef.current, spine);
    const exhaustion = outOfTextSentence(extent.next === null ? spine - 1 : extent.next - 1, spine, {
      count: report.unspoken,
      // The engine hands the problem over unconverted, so that the one place a
      // problem becomes a sentence is the one place it is done anywhere here.
      reason: report.refusal === null ? null : describe(report.refusal),
    });
    const { ended, sentence } = exhaustion;
    if (report.unspoken === 0 && atRef.current !== null) completedRef.current = true;
    waitingForText.current = ended ? null : exhaustion;
    if (!ended && extent.next !== null) bridgeRef.current?.prepareSection(extent.next);
    if (ended) {
      playIntent.current = false;
      const choice = pendingChoice.current;
      switchRequest.current++;
      pendingChoice.current = null;
      engineRef.current?.cancelVoiceSwitch();
      engineRef.current?.pause();
      bridgeRef.current?.hold({ stop: true });
      if (choice && report.unspoken === 0) choice.selected();
      else if (choice) setStatus((was) => ({ ...was, voiceError: 'The reading stopped before the voice could switch.' }));
    }
    setStatus((was) => ({ ...was, playing: ended ? false : was.playing,
      buffering: ended ? false : was.buffering, pendingVoice: ended ? null : was.pendingVoice, note: sentence }));
  }, []);

  /**
   * Build the Provider and the engine, reading the key at the moment it is
   * needed.
   *
   * Returns null having said why. `readiness` covers everything the owner can
   * see; the Keychain refusing is the one thing it cannot, and that is reported
   * as a refusal rather than flattened into "no key" (`src/keys/refusal.ts`
   * exists for exactly that distinction).
   */
  const engineGeneration = useRef(0);
  const build = useCallback(async (): Promise<PlaybackEngine | null> => {
    const generation = engineGeneration.current;
    // Register buildingRef before engine.load can publish its initial paused
    // state. Offline construction no longer awaits a credential lookup.
    await Promise.resolve();
    const ready = readiness(settings, hasKey);
    if (!ready.ready && inventoryReady(document) && !hasSavedVoice(document, recordingProvider(settings, settings.provider), settings.voice, settings.fish.model)) {
      const note = stopForReadiness(settings.provider, ready);
      setStatus((was) => ({ ...was, note }));
      return null;
    }

    if (generation !== engineGeneration.current) return null;
    const provider = offlineProvider(document, settings);
    const engine = createPlaybackEngine({
      provider: { ...provider, cacheIdentity: engineIdentity(settings) },
      // Initial voice; successful live handovers retain this engine (ADR 0026).
      voice: settings.voice,
      clock,
      onSourceReset() {
        // A seek can stay paused indefinitely without a position callback.
        if (!endedRef.current) lockScreenPosition(0);
      },
      onError: report,
      onRefusalsCleared(errors) {
        if (endedRef.current) return;
        // A later page or audio-session diagnostic has its own lifetime.
        const notes = errors.map(problem => problem instanceof Error ? problem : describe(problem));
        setStatus(was => was.note !== null && notes.includes(was.note) ? { ...was, note: null } : was);
      },
      onState: (state) => {
        if (generation !== engineGeneration.current) return;
        if (!buildingRef.current) {
          // Output loss pauses inside the engine, without passing through the
          // owner's pause(). Stop the page's independent word clock too (#152).
          if (playIntent.current && !state.playing) {
            bridgeRef.current?.hold({ stop: true });
            cancelPendingSkip();
          }
          playIntent.current = state.playing;
        }
        // A playable clip ends a section wait. Another diagnostic may have replaced its note.
        const resumed = state.playing && !state.buffering ? waitingForText.current : null;
        if (resumed) waitingForText.current = null;
        // Loading a paused engine during a pending Play must keep the spinner (#54).
        const starting = (awaitingPlaceRef.current || (buildingRef.current && playIntent.current)) && !state.playing;
        setStatus((was) => ({
          ...was,
          ...(starting ? { playing: true, buffering: true } : state),
          note: resumed && was.note === resumed.sentence ? resumed.afterResume ?? null : was.note,
        }));
      },
      onOutOfText: ranOutOfText,
      stopLineAt,
      onStopLine: (utterance) => {
        if (generation !== engineGeneration.current) return;
        debugLog('reading', `the Sleep Timer paused the reading after utterance ${utterance}`);
        stopRef.current = null;
        completedRef.current = true;
        // A late section can confirm the stop while the queue is empty.
        // No playable Clip will arrive to retire the waiting note (#271).
        const wait = waitingForText.current;
        waitingForText.current = null;
        if (wait) setStatus((was) => was.note === wait.sentence ? { ...was, note: wait.afterResume ?? null } : was);
        onSleptRef.current?.();
      },
      sectionOf,
      availableThrough: (from) => readingExtent(loadedRef.current, loadedBlocksRef.current, from, reportedSectionsRef.current, renderedRef.current?.spine ?? 0).end,
      rate: settings.rate,
      // The pauses it starts with; the effect beside the speed's hands it every
      // later choice, because General is reachable over a held Reading (#159).
      gap: settings.pauses,
      brackets: { strip: settings.stripBrackets, pairs: settings.bracketPairs },
    });
    engineRef.current = engine;
    // Where the reading has been pointed, not the top of the document: a word tapped
    // or a chapter chosen before Play was ever pressed has already moved `atRef`, and
    // loading at 0 would silently read the book from its beginning instead (ADR 0020).
    // `?? 0` is reachable only for a cursor that has never existed — a document opened
    // with no stored place and not yet pointed anywhere, where the top *is* where the
    // reading starts. It survives an engine rebuild (ADR 0025), so it is no longer the
    // fallback a Voice change fell through.
    // A Pause before construction finished had no engine to pause. Apply it
    // before load starts read-ahead, even if play() will be skipped (#610).
    if (!playIntent.current) engine.pause();
    if (pendingSkipRef.current || pendingSectionRef.current) engine.silence();
    engine.load(loadedRef.current, atRef.current ?? 0, { completed: completedRef.current });
    setStatus((was) => ({ ...was, reportsWordTimings: provider.capabilities.wordTimestamps, note: null }));
    return engine;
  }, [settings, hasKey, clock, report, ranOutOfText, document, sectionOf, stopLineAt, cancelPendingSkip]);

  /**
   * What a press of Play starts, once `play` below has let it through, and what
   * carries a Reading on after something paused it for a moment (#148): the
   * cover-page walk and the wait for a place, both after a press already let
   * through, and the end of a Pronunciation. None of those is asked about the
   * Trial again, because none is a new press.
   */
  const start = useCallback((mode?: 'continue') => {
    if (endedRef.current) {
      debugLog('reading', 'play after the reading ended: ignored');
      return;
    }
    debugLog('reading', `play at utterance ${atRef.current ?? 'none'}, ${settings.provider} ${settings.voice}`);
    // A press of Play is the owner asking again: a Provider refused earlier is
    // asked about again rather than refused in silence (#109).
    if (mode !== 'continue') consent.again();
    bridgeRef.current?.resumeFollowing();
    if ((settings.savedCompatible || !settings.enabledProviders.includes(settings.provider)) && inventoryReady(document) && !hasSavedVoice(document, recordingProvider(settings, settings.provider), settings.voice, settings.fish.model)) {
      playIntent.current = false;
      engineRef.current?.pause();
      // What `readiness` says, not `enabling` alone: with nothing enabled that
      // would name a Provider the owner never chose (#103).
      const note = stopForReadiness(settings.provider, readiness(settings, hasKey));
      setStatus((was) => ({ ...was, playing: false, buffering: false, note }));
      restateNowPlaying();
      return;
    }
    /**
     * A place still on its way is waited for (#54). Its section has not reported,
     * so it names no Utterance yet, and the cursor names an older one: this
     * device's own sentence under a place taken from another device, nothing at
     * all under the place the book opened with. Starting there read that aloud
     * and then wrote it over the newer place, on every device. So nothing starts
     * yet: the player shows the press as starting, and an effect below starts the
     * reading when the wait ends. Asked before the cover-page walk, which would
     * take the page away from the section being displayed for the place.
     */
    const pending = resumeRef.current;
    leaveLinkedPage();
    if (pending && (pdf?.resolving || awaitedSection(pending, { spine: renderedRef.current?.spine ?? 0, reported: reportedSectionsRef.current }) !== null)) {
      awaitingPlaceRef.current = true;
      setStatus((was) => ({ ...was, playing: true, buffering: true, note: null }));
      return;
    }
    // A completed but unresolved PDF resume has no starting sentence.
    // Keep an existing local cursor if a later Sync adoption failed.
    if (pdf && (afterSilentRegion.current !== null || (!pending && unreadRef.current) || (resumeLostRef.current && atRef.current === null))) {
      const first = afterSilentRegion.current ?? pdf.firstOnPage(loadedRef.current);
      if (first < 0) {
        playIntent.current = false;
        setStatus(was => ({ ...was, playing: false, buffering: false, note: 'No readable text from this page onward.' }));
        restateNowPlaying();
        return;
      }
      seekTo(first);
    }
    // Play is the owner saying "read from here", and here is wherever the reading
    // is now. A bookmark whose own section has reported without it has lost its claim.
    abandonResume();
    playIntent.current = true;
    revealCue.current = true;
    setStatus((was) => ({ ...was, playing: true, buffering: true, note: mode === 'continue' ? was.note : null }));
    /**
     * Play, pressed with nothing to read.
     *
     * A cover page carries no Utterance, so there is nothing to build an engine
     * for and nothing to speak — and a Play that does nothing at all is the dead
     * end this exists to remove. What the owner meant by pressing it is "read
     * this book", so the document is walked forward, a spine item at a time, to
     * the first section that has text, and the reading starts there (the effect
     * below). Nothing moves the page before this press: the cover may be exactly
     * what the owner wanted to look at.
     */
    // An unread Document can have text from other sections while the
    // starting point chosen in Contents is still on its way (#623).
    const row = pendingSectionRef.current;
    if (row) {
      followRow(row.section, true, row.fragment);
      if (!playIntent.current) {
        restateNowPlaying();
        return;
      }
      if (pendingSectionRef.current) {
        seekingRef.current = true;
        setStatus((was) => ({ ...was, seeking: true }));
        return;
      }
    }
    // The start has been chosen, a Contents row's choice included (#52). Only
    // the playing Clip will make it a Reading Position (#96).
    unreadRef.current = false;
    if (loadedRef.current.length === 0) {
      seekingRef.current = true;
      setStatus((was) => ({ ...was, seeking: true, note: null }));
      const rendered = renderedRef.current;
      // Nothing has rendered yet, so there is nothing to move on from. The first
      // section to report finds the flag set and carries on from there.
      if (rendered) walkForward(rendered);
      return;
    }

    // No seek here: every one has already reached the engine at its press (#86),
    // so the queue it paused on is the sentence the highlight is on — a place just
    // landed from another device included (#54).
    if (engineRef.current) {
      // The engine publishes its state, and may synchronously report exhaustion
      // and be paused by ranOutOfText. Do not overwrite that answer (#156).
      engineRef.current.play(mode);
      // iOS optimistically turns remote Play into Pause before JS answers.
      // A synchronous end refusal must restore that card, as an Unlock refusal
      // already does, without starting an empty audio graph (#156).
      if (!playIntent.current) restateNowPlaying();
      return;
    }
    if (!buildingRef.current) {
      const job = build();
      buildingRef.current = job;
      const settled = () => { if (buildingRef.current === job) buildingRef.current = null; };
      void job.then(settled, settled);
    }
    const generation = engineGeneration.current;
    void buildingRef.current.then((engine) => {
      if (generation !== engineGeneration.current) return;
      if (!engine) {
        if (!playIntent.current) return;
        playIntent.current = false;
        restateNowPlaying();
        setStatus((was) => ({ ...was, playing: false, buffering: false }));
        return;
      }
      if (engine !== engineRef.current || !playIntent.current) return;
      engine.play(mode);
      // A rebuilt engine can also answer Play with immediate exhaustion.
      if (!playIntent.current) restateNowPlaying();
    }, (error: unknown) => {
      if (generation !== engineGeneration.current) return;
      playIntent.current = false;
      setStatus((was) => ({ ...was, playing: false, buffering: false }));
      report(error);
      restateNowPlaying();
    });
  }, [settings, build, report, walkForward, abandonResume, document, hasKey, pdf, seekTo, followRow, leaveLinkedPage]);
  // A Play held by Sync or the purchase gate starts with the latest committed settings.
  const startRef = useRef(start);
  useLayoutEffect(() => {
    startRef.current = start;
  }, [start]);

  // Verification can outlive the press that asked for it. Retire only this
  // Reading's start, leaving the shared purchase check running (#537).
  const waitingForPermission = useRef<symbol | null>(null);
  const retirePlay = useCallback(() => {
    waitingForPermission.current = null;
  }, []);
  useEffect(() => registerPlayIntent(() =>
    playIntent.current || awaitingPlaceRef.current || waitingForPermission.current !== null,
  ), []);

  /**
   * A press of Play: the Player's button, the Lock Screen, the headphones.
   *
   * The Trial and the Unlock first (#148, ADR 0075), before Consent, which
   * `start` asks: there is no point asking a Provider's Consent for speech that
   * cannot play. When the app may speak, the press goes straight on. When it may
   * not, the person is asked, and the press goes on once they have started the
   * Trial, bought the Unlock or restored it; otherwise nothing plays. Away from
   * the screen nobody is asked, so a Lock Screen Play while locked plays nothing.
   *
   * A Reading already playing never comes here, so the end of the Trial never
   * cuts one off: it meets the gate at the next press after a pause.
   */
  const play = useCallback(() => {
    if (isSpeaking()) return;
    retirePlay();
    if (settings.doubleTapToChooseSentence) bridgeRef.current?.cancelSentenceTap();
    if (endedRef.current || purchases.canStartSpeech()) {
      startRef.current();
      return;
    }
    debugLog('reading', 'play while read-aloud is locked: asking (#148)');
    const request = Symbol('play');
    waitingForPermission.current = request;
    void purchases.askForSpeech().then((yes) => {
      if (waitingForPermission.current !== request) return;
      retirePlay();
      debugLog('reading', yes ? 'read-aloud allowed: the press goes on' : 'read-aloud still locked: nothing plays');
      if (yes) startRef.current();
      // The system turned the Lock Screen's button to Pause at the tap; the
      // refusal changed nothing it shows, so it is told again (#148).
      else restateNowPlaying();
    });
  }, [isSpeaking, retirePlay, settings.doubleTapToChooseSentence]);

  /**
   * The section Play was looking for has arrived with text in it, so the reading
   * starts there.
   *
   * From an effect for the same reason as the Clip-boundary one above: the
   * Utterances arrive inside the renderer's own message handler, and building a
   * Provider and an audio session is not work to do from inside it.
   */
  useEffect(() => {
    // The chosen section can lead to an already known sentence without
    // changing the number of Utterances. Other reports can arrive first.
    if (!seekingRef.current || pendingSectionRef.current || loadedRef.current.length === 0) return;
    seekingRef.current = false;
    setStatus((was) => ({ ...was, seeking: false }));
    start();
  }, [status, start]);

  /**
   * The place Play was waiting for has landed, or its section reported without
   * it, or the owner pointed the reading somewhere else (#54): the reading starts
   * from wherever the cursor now is.
   *
   * From an effect for the reason the one above gives: a place lands inside the
   * renderer's own message handler. On every change of status, because each way
   * the wait ends changes it — a landing, a place given up, a tapped word — and
   * the check is two refs.
   */
  useEffect(() => {
    if (!awaitingPlaceRef.current || resumeRef.current) return;
    awaitingPlaceRef.current = false;
    start();
  }, [status, start]);

  const pause = useCallback(() => {
    debugLog('reading', `pause at utterance ${atRef.current ?? 'none'}`);
    retirePlay();
    playIntent.current = false;
    revealCue.current = false;
    seekingRef.current = false;
    // A wait for a place ends here and the place stays pending, so it lands on
    // the paused book when its section reports, as any place taken while paused does.
    awaitingPlaceRef.current = false;
    engineRef.current?.pause();
    cancelPendingSkip();
    // Not a third clock message: a pause stops the position stream, and a WebView
    // still interpolating against `requestAnimationFrame` would run the highlight
    // ahead of silence (`reader-bridge.ts`). And the page stops with the voice (#71).
    bridgeRef.current?.hold({ stop: true });
    setStatus((was) => ({ ...was, playing: false, buffering: false, seeking: false }));
  }, [cancelPendingSkip, retirePlay]);

  // Read the intent synchronously. A remote command or a stop may have landed
  // since the last render. A Play awaiting permission must still pass that gate.
  const pauseForSelection = useCallback((carryOn: () => void) => {
    const pending = waitingForPermission.current;
    if (!pending && !playIntent.current && !awaitingPlaceRef.current) return;
    pause();
    return pending ? play : carryOn;
  }, [pause, play]);

  const chooseVoice = useCallback((provider: ProviderId, voice: string, selected: () => void, fishModel?: string) => {
    const pending = pendingChoice.current;
    if (playIntent.current && pending?.provider === provider && pending.voice === voice && pending.fishModel === fishModel) return;
    // Choosing a Voice is asking for it: a Provider refused earlier is asked about again (#109).
    consent.again();
    switchRequest.current++;
    pendingChoice.current = null;
    engineRef.current?.cancelVoiceSwitch();
    setStatus((was) => ({ ...was, pendingVoice: null, voiceError: null }));
    if (!settings.enabledProviders.includes(provider)) return;
    // Prepare with the target Model before publishing it. A failed switch must leave
    // both the current Reading and the old Model's Downloads alone (#587).
    const next = selectVoice(settings, provider, voice, fishModel);
    const cacheIdentity = engineIdentity(next);
    if (cacheIdentity === engineIdentity(settings)) {
      // Choosing the active pair again can make its Model the drawer default.
      // When cancelling a pending switch, keep the existing default too.
      if (!pending && provider === 'openrouter' && next.openrouter.model !== settings.openrouter.model) selected();
      return;
    }
    if (!playIntent.current) {
      // A paused selection is a preference, not a request to start synthesizing.
      selected();
      return;
    }
    async function prepare() {
      const request = ++switchRequest.current;
      const failed = (error: unknown) => {
        if (request !== switchRequest.current) return;
        pendingChoice.current = null;
        setStatus((was) => ({ ...was, pendingVoice: null, voiceError: isDeclined(error) ? null : describe(error) }));
      };
      try {
        const engine = engineRef.current ?? await buildingRef.current;
        if (request !== switchRequest.current) return;
        if (!engine) {
          pendingChoice.current = null;
          setStatus((was) => ({ ...was, pendingVoice: null }));
          selected();
          return;
        }
        if (engine !== engineRef.current) return;
        const target = offlineProvider(document, next);
        // A live handover retains the engine, including Clips prepared for
        // an earlier choice before this Provider's settings changed (#526).
        engine.switchVoice({ ...target, cacheIdentity }, voice, () => {
          if (request !== switchRequest.current || engine !== engineRef.current) return;
          pendingChoice.current = null;
          retainedIdentity.current = cacheIdentity;
          setStatus((was) => ({ ...was, pendingVoice: null, voiceError: null,
            reportsWordTimings: target.capabilities.wordTimestamps }));
          selected();
        }, failed);
      } catch (error) {
        failed(error);
      }
    }
    pendingChoice.current = { provider, voice, fishModel, cacheIdentity, selected, prepare };
    setStatus((was) => ({ ...was, pendingVoice: { provider, voice, fishModel } }));
    prepare();
  }, [settings, document]);

  const opened = useCallback((declared: string | null | undefined) => {
    const language = documentLanguage(declared);
    languageRef.current = language.language;
    setStatus((was) => ({ ...was, language }));
  }, []);

  /**
   * The speed, live. This is the whole of the 1.5–3×: one parameter on the source
   * node, applied at playback and never asked of a Provider (ADR 0009). The
   * engine re-sends the Word Timing array scaled by the new rate, which is the
   * step ADR 0005 calls the single easiest way to reintroduce drift.
   */
  useEffect(() => {
    engineRef.current?.setRate(settings.rate);
  }, [settings.rate]);

  /**
   * The pauses, live (#159, ADR 0047's amendment). A Reading left playing keeps
   * this engine behind the Library (#68), where Settings opens General, so a
   * pair read once when the engine was built was the old one until the Reading
   * ended. Like the speed, not in `engineIdentity`: a rebuild would stop the
   * Reading and fetch its queued sentences again. From the next Clip queued.
   */
  useEffect(() => {
    engineRef.current?.setGap(settings.pauses);
  }, [settings.pauses]);

  /**
   * How the text is set, live (ADR 0019).
   *
   * Beside the rate and shaped like it, and they are the two settings that reach
   * the open document without rebuilding anything. The difference is where they
   * land: the rate is a parameter of the audio graph, this is a stylesheet in the
   * WebView. Neither is in `engineIdentity`, so neither costs a Clip.
   *
   * It fires on mount as well, into a WebView whose program is very likely not
   * installed yet. That message is lost and nothing is wrong: the same value is
   * baked into the program's own source, and `reader-bridge.ts` re-sends only an
   * Appearance that has since been changed.
   */
  useEffect(() => {
    bridgeRef.current?.setAppearance(settings.appearance);
  }, [settings.appearance]);

  /**
   * The theme, live (ADR 0022). The third of the settings that reach an open
   * document without rebuilding anything, beside the rate and the Appearance.
   *
   * Shaped like the Appearance effect and different in one way that the WebView
   * half acts on: a colour change moves not one character, so nothing is
   * re-centred afterwards. It fires on mount as well, into a program that is very
   * likely not installed yet; that message is lost and nothing is wrong, because
   * the same value was baked into the program's own source above and
   * `reader-bridge.ts` re-sends only a theme that has since been changed.
   */
  useEffect(() => {
    bridgeRef.current?.setTheme(scheme);
  }, [scheme]);

  /**
   * The Line Position, live (#71, ADR 0050): the fourth setting that reaches an
   * open document without rebuilding anything. A page following the reading is
   * brought to the new position when it arrives. It fires on mount as well, into
   * a program that is very likely not installed yet, and `reader-bridge.ts`
   * re-sends it at install when it is not the middle the program is built with.
   */
  useEffect(() => {
    bridgeRef.current?.setLinePosition(settings.following.linePosition);
  }, [settings.following.linePosition]);

  /** And how the page moves to it, the same way (#71): re-sent at install when it is not By line. */
  useEffect(() => {
    bridgeRef.current?.setScrolling(settings.following.scrolling);
  }, [settings.following.scrolling]);

  /**
   * A different Provider, Voice or address is a different engine — and so is the
   * same one with a credential that has since been written.
   *
   * The credential is not in `engineIdentity`, and cannot be: it is not in
   * `AppSettings`, because it is in the Keychain (ADR 0002, ADR 0019). So the
   * count of writes stands in for it. It is coarser than comparing the values —
   * a save that changes nothing still rebuilds — and that is the right way
   * round, because the cost is one rebuild of an engine whose Clips are already
   * in the memory cache, and the alternative is a 403 the owner has just fixed
   * and cannot clear.
   *
   * The work is all in the cleanup, which is the point: it runs when the identity
   * changes and when the Reading ends (#68: not when the Reader goes while it
   * plays, since the view is then held behind the navigator), and it is the only
   * place the audio session is given back.
   *
   * **`atRef` is not the engine's, so it is not cleared here** (ADR 0025). The
   * cursor is where the *reading* is pointed, and an engine rebuild changes who
   * is speaking rather than where. Clearing it left `play()` looking at a loaded
   * list with no cursor, which means "this document has never been pointed
   * anywhere" and reads from the top — so changing the Voice at chapter 100 of a
   * 2,000-chapter novel started it again at chapter one and dragged the page back
   * with it (notes/NOTES_2026-09-20.md, 07:45). The same cleanup runs for a
   * Provider change and for saving a credential, so it did that to an owner who
   * pasted a key while reading. docs/design/0020 keeps "anything that rewrites
   * your place without you asking" out of the player; this was it, arriving from
   * underneath.
   */
  // A saved OpenRouter Reading can be playing while its disabled Provider
  // is set up. Its engine has no credential and must stay local until Pause.
  const savedIdentity = useMemo(() => settings.provider === 'openrouter'
    ? engineIdentity({ ...settings, enabledProviders: [] }) : null, [settings]);
  const identity = savedIdentity && !settings.enabledProviders.includes('openrouter')
    ? savedIdentity : `${engineIdentity(settings)}@${writtenAt}`;
  const disposeEngine = useCallback(() => {
      engineGeneration.current += 1;
      switchRequest.current += 1;
      pendingChoice.current = null;
      playIntent.current = false;
      const engine = engineRef.current;
      engineRef.current = null;
      buildingRef.current = null;
      seekingRef.current = false;
      awaitingPlaceRef.current = false;
      // The page can still supply a requested destination after a Voice
      // or credential change replaces this engine (#618).
      void engine?.dispose();
      /**
       * The highlight follows the cursor rather than the engine, for the same
       * reason. `show` paints the Utterance whole, which is the Highlight Level of
       * a Clip nobody has fetched yet (ADR 0005) — and it replaces the words the
       * *previous* Voice was cued with, which is the one thing here that would have
       * been a lie left on the page. `clear` is right only where there is no
       * cursor: a document nothing has pointed at has no sentence to leave lit.
       *
       * Repainted where the page is, not revealed: the reading has not moved, and
       * a Voice chosen while paused may be chosen while the owner is looking at
       * another chapter (#52).
       */
      const at = atRef.current;
      if (at === null) bridgeRef.current?.clear();
      else bridgeRef.current?.show(at, { reveal: false });
      setStatus((was) => ({
        ...was,
        playing: false,
        buffering: false,
        pendingVoice: null,
        voiceError: null,
        // `utterance` and `section` stay, because the cursor stays. `level` and
        // `reportsWordTimings` go, because both are claims about a Provider that
        // is no longer the one that will speak (`reading-view.tsx`'s
        // `highlightLine` is the sentence they produce).
        level: null,
        reportsWordTimings: null,
        seeking: false,
      }));
    }, []);
  const previousIdentity = useRef(identity);
  // The pending Provider can be disabled or edited independently of the
  // active one. Retract even a queued replacement before it lands (#785).
  useLayoutEffect(() => {
    const choice = pendingChoice.current;
    if (!choice || (previousIdentity.current !== identity && previousIdentity.current !== savedIdentity)) return;
    const next = selectVoice(settings, choice.provider, choice.voice, choice.fishModel);
    if (engineIdentity(next) !== choice.cacheIdentity) cancelVoiceChoice();
  }, [identity, savedIdentity, settings, cancelVoiceChoice]);

  useEffect(() => {
    if (previousIdentity.current === identity) return;
    // Enable takes effect for the next Play. A different pair or Speech
    // Text still replaces the engine through the normal path.
    if (status.playing && previousIdentity.current === savedIdentity) return;
    previousIdentity.current = identity;
    if (retainedIdentity.current === engineIdentity(settings)) {
      retainedIdentity.current = null;
      return;
    }
    retainedIdentity.current = null;
    disposeEngine();
  }, [identity, savedIdentity, status.playing, settings, disposeEngine]);
  /**
   * Take a late adoption before either stop or unmount writes back (#249).
   * It is already in the Library. Retire the old phone writeback synchronously;
   * only a mounted, paused Reading then needs to move its cursor to this place.
   * New speech releases it in onClip; an opted-in paused choice does so in pointAt.
   */
  const takeLatePlace = useCallback((): ReadingPlace | null => {
    const late = lateRef.current;
    lateRef.current = null;
    if (!late) return null;
    reachedRef.current = { place: late.place, toWrite: null };
    onReachedRef.current?.(null);
    return late.place;
  }, []);

  /**
   * The Reading ends here, when the view unmounts (ADR 0049), and nothing
   * starts it again (#106). A callback can outlive the view: `reading-view.tsx`'s
   * `play` waits for its sync before it calls `play`, and the owner can leave
   * while it is still paused, open another Document or delete this one
   * meanwhile. The generation above cannot stop that call, because it takes the
   * generation the disposal has already moved on to, and it built a new engine,
   * loaded and played it, with nothing left to pause or dispose it (measured
   * 2026-09-30). So `play`, the one path that builds an engine, and `resumeAt`
   * do nothing once this is set. Not `disposeEngine` itself: that also runs for
   * a Voice, a Provider or a credential changed while the Reading lasts.
   */
  useEffect(() => {
    endedRef.current = false;
    return () => {
      endedRef.current = true;
      pendingSectionRef.current = null;
      pendingSkipRef.current = null;
      pdf?.cancelResume();
      retirePlay();
      takeLatePlace();
      disposeEngine();
    };
  }, [disposeEngine, takeLatePlace, retirePlay, pdf]);

  /**
   * The Utterance being spoken, written down as a place in the document.
   *
   * The locator is the **Block's** CFI, which is an element CFI with no text
   * step — `messages.ts` says why, and ADR 0008 says why that is the half of the
   * dialect both readers agree on. The anchor is the Utterance's own characters
   * quoted out of the Block's verbatim text, with context, which is what finds
   * it again when the CFI does not resolve where it claims.
   *
   * The first span, when an Utterance has more than one: the repair layer joins
   * a sentence the document's markup cut in two (`rejoin.ts`), and where speech
   * *starts* is the place to come back to.
   *
   * The bridge's renderer determines the Locator dialect. PDF places stay
   * on the original page when the reader changes magnification.
   */
  const readingPosition = useCallback((): ReadingPlace | null => reachedRef.current.toWrite, []);

  /**
   * The reading has stopped: the one exit every stop passes through. It stops
   * by a pause, from the player, the lock screen or a Word Lookup, by the
   * headphones coming out or the AirPods switching away, at a refused Clip, at
   * the end of the book, or when the Provider or Voice changes under it.
   *
   * First a place from another device kept while it played (#105) is settled.
   * Still kept, it is taken: speech is still on the sentence it was on when
   * the place arrived and no new sentence has started, so the phone
   * has nothing newer, the Library already holds the kept place, and while
   * paused the newest place wins (ADR 0031). Had speech reached another
   * sentence, it was let go then (`lateRef`); only an opted-in paused choice
   * can supersede it without speech (#367).
   *
   * Then the place to write goes to `onStopped`, which writes it and starts a
   * sync (`reading-view.tsx`). After the settling, so a place just taken is not
   * written over with the older sentence it replaced (#154): `readingPosition`
   * answers null on it. Here and not in the owner's pause, because only that
   * pause wrote and synced, and a Reading the AirPods stopped left the Sync
   * Folder on the sentence the phone was locked on (#155). Only on the change
   * from playing, so a pause of a Reading already paused writes nothing again.
   *
   * From an effect, after the render that shows the stop, so nothing is sought
   * from inside the engine's own state callback.
   */
  const stopped = !status.playing;
  const wasPlayingRef = useRef(false);
  useEffect(() => {
    if (!stopped) {
      wasPlayingRef.current = true;
      return;
    }
    const late = takeLatePlace();
    if (late) resumeAt(late);
    if (!wasPlayingRef.current) return;
    wasPlayingRef.current = false;
    onStoppedRef.current?.(readingPosition());
  }, [stopped, readingPosition, resumeAt, takeLatePlace]);

  return { bridge, status, opened, play, isSpeaking, carryOn: () => start('continue'), pauseForSelection, pause, chooseVoice, seekTo: pointAt, skip, stopAt, returnToReading, goToSection, readingPosition, resumeAt };
}
