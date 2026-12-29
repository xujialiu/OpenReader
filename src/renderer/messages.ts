/**
 * The protocol between the two halves of this directory.
 *
 * Nothing in the type system distinguishes React Native code from code that runs
 * in Safari's JavaScript, which is why `README.md` insists the two halves live in
 * separate files. This file is the third thing: the shapes that cross between
 * them, belonging to neither side and imported by both — `reader-bridge.ts`
 * builds them, `highlighter.ts` consumes them, and the tests can read them
 * without a DOM.
 *
 * Two directions, and the asymmetry is the point:
 *
 * - **Out** (React Native → WebView, by `injectJavascript`): the whole Word
 *   Timing array **once** when a Clip starts, then one position correction
 *   **about once a second**. Never one message per word: `postMessage` into a
 *   WebView is a script injection and an `eval` per message, and at three to five
 *   words a second that is the wrong mechanism (ADR 0005).
 * - **In** (WebView → React Native, by `postMessage`): the Blocks of a section
 *   as epub.js renders it, a problem where a highlight could not be drawn, a
 *   tapped place, and whether the page follows the reading. All are rare — one
 *   per rendered section, one only when something is wrong, one per tap, one
 *   when the owner takes the page or it comes back.
 *
 * Every offset here is a **UTF-16 code-unit offset into one Block's own text**.
 * That is the coordinate system `core/segmenter/` already works in, and the
 * conversion out of a Word Timing's own coordinate system (offsets into the
 * Utterance's text) happens in `cursor.ts`, on this side of the bridge, once per
 * Clip. Doing it on the far side is how the two halves start to disagree.
 */

import type { Block, BlockRole } from '../core/segmenter';

import type { PdfSpelling } from '../core/document/pdf';
import type { HighlightGroup, HighlightPaintMark, Passage, SelectionLocation } from '../core/document/saved-highlight';

/** The `type` of the Blocks message. Must not collide with `@epubjs-react-native/core`'s own `internalEvents`, or `View.js` swallows it instead of forwarding it to `onWebViewMessage`. */
export const BLOCKS_MESSAGE = 'openreader:blocks';

/** The `type` of the problem message. Same constraint. */
export const PROBLEM_MESSAGE = 'openreader:problem';

/** A missing section could not be prepared for speech. */
export const TEXT_ERROR_MESSAGE = 'openreader:text-error';
export interface TextErrorMessage {
  type: typeof TEXT_ERROR_MESSAGE;
  sectionIndex: number;
  detail: string;
}

/** The `type` of the document message. Same constraint. */
export const DOCUMENT_MESSAGE = 'openreader:document';
export const DOCUMENT_LINK_MESSAGE = 'openreader:document-link';
export const EXTERNAL_DOCUMENT_LINK = /^(?:https?:\/\/|mailto:)/i;

/** The `type` of the tap message. Same constraint. */
export const TAP_MESSAGE = 'openreader:tap';
export const DOUBLE_TAP_MS = 350;
export const ILLUSTRATION_MESSAGE = 'openreader:illustration';

/** The `type` of the message saying whether the page follows the reading. Same constraint. */
export const FOLLOWING_STATE_MESSAGE = 'openreader:following';

/** The `type` of a `[renderer]` Debug Log line from the page (#113). Same constraint. Posted only by a program built in Debug Mode. */
export const RENDERER_MESSAGE = 'openreader:renderer';

/** The `type` of a walkthrough harness `js` answer (#113). Same constraint. Posted only by the harness, which runs only in Debug Mode. */
export const PROBE_MESSAGE = 'openreader:probe';

/**
 * A **Block** as the WebView found it in the rendered document.
 *
 * `text` is the **verbatim** concatenation of the Block's text nodes — no
 * collapsed whitespace, no normalisation. That is load-bearing rather than lazy:
 * an offset into this text is turned back into a DOM `Range` by walking the same
 * text nodes, so any rewriting here would break the one mapping that must not
 * drift. It also means an Utterance can contain the source file's newlines and
 * indentation, which a Provider speaks without noticing. The one character no
 * node holds is a newline where a `<br>` has no white space on either side
 * (#192); no sentence or word starts or ends on it. Converted Markdown
 * omits silent content and maps a speech alternative to its entire formula.
 */
export interface ReportedBlock extends Block, PdfSpelling {
  pdfLegacy?: PdfSpelling;
  /** Inline image descriptions at UTF-16 offsets in spoken text, for matching desktop quotations. */
  images?: readonly { at: number; text: string }[];
  /**
   * Stable across re-renders of the same section: the spine index and the
   * Block's ordinal within it. epub.js destroys and rebuilds a section's iframe
   * as it scrolls out of reach and back, so a DOM node reference would go stale
   * while an id survives — the Utterances segmented from these Blocks stay valid
   * and the highlight resumes when the section comes back.
   */
  id: string;
  /** What the document presents this Block as. Only `rejoin.ts` reads it, and `other` makes it refuse, which is the safe direction. */
  role: BlockRole;
  /** The spine item's href. `rejoin.ts` never joins two Blocks from different sections. */
  section: string;
  /** The spine index, which is what puts sections in reading order when they render out of it (a jump to chapter 5 renders section 5 first). */
  sectionIndex: number;
  /**
   * The Block's own CFI, in epub.js's dialect (ADR 0011), for a Reading Position.
   *
   * An **element** CFI, deliberately without a text step: ADR 0008 records that
   * Zotero's CFI generator and resolver disagree about text steps, which is why
   * the desktop plugin never generates a CFI of its own. An element step is the
   * part of the dialect both sides agree on, and ADR 0008's text anchor is what
   * finds the Utterance inside the Block.
   */
  cfi: string;
}

/**
 * One rendered section's Blocks, in the order the document presents them. Sent
 * again for the same section when epub.js re-renders it.
 *
 * **An empty `blocks` is a real answer, not a missing one.** A cover page is a
 * `<svg><image/></svg>` and nothing else — which is how most EPUBs begin — so a
 * section that rendered and holds no text is ordinary, and it is a different
 * thing from a document that has not rendered yet. Both look like "no Blocks" to
 * anyone counting them, so this message is sent either way and the count is not
 * what tells them apart.
 */
export interface BlocksMessage {
  type: typeof BLOCKS_MESSAGE;
  sectionIndex: number;
  /** The spine item's href. */
  section: string;
  blocks: ReportedBlock[];
  /**
   * While the Document's body text size is being measured (ADR 0030): this
   * section's eligible prose characters by the size the Document set them in
   * (ADR 0092). Sampling scans until `COUNT_LIMIT`, charging excluded text
   * against that bound too. Null once it has been decided, or when there
   * was nothing to measure for.
   */
  sizes: CharactersBySize | null;
  /**
   * Where each of the Document's Contents fragments found in this section
   * starts, as `[fragment, Block ordinal]` pairs (#212): the fragment spelled
   * as `fragmentOf` spells it, and the ordinal of the first Block whose first
   * text lies inside the fragment's element or after it, the rule a Download's
   * chapters are cut by. A fragment not here is not in this section. Absent
   * when the Contents names no fragment at all.
   *
   * Pairs rather than an object, because a fragment is the Document's own
   * string: `constructor` would read back from a parsed object as a function.
   */
  anchors?: SectionAnchors;
}

/** `BlocksMessage.anchors`. */
export type SectionAnchors = readonly (readonly [fragment: string, block: number])[];

/**
 * Characters of a Document's text, by the size in CSS pixels the Document itself
 * set them in: what the WebView counts and `body-text.ts` decides from.
 */
export type CharactersBySize = readonly (readonly [px: number, characters: number])[];

/**
 * The shape of the document, sent once when the program installs itself.
 *
 * Its own message rather than a field on every `BlocksMessage`, because how long
 * the spine is is a fact about the **document** and would otherwise be repeated
 * once per section — two thousand times, for the book that made this necessary.
 *
 * Only this side can know it: `book.spine` lives in the WebView. The app needs it
 * to tell "the next section" from "there is no next section", which is what lets
 * a Play that walks forward looking for text stop and say it reached the end
 * instead of waiting for a section that will never render.
 */
export interface DocumentMessage {
  type: typeof DOCUMENT_MESSAGE;
  /** The EPUB package declaration, empty when unspecified. PDF reports omit it. */
  language?: string;
  /** How many spine items the document has. */
  spine: number;
  /**
   * Every spine item's href, in spine order, **in the spine's own spelling**:
   * the manifest href relative to the package document, exactly as
   * `book.spine.get(index).href` gives it, unresolved and unmodified.
   *
   * Here because the Contents cannot be reached without it (ADR 0020). A row of
   * the contents list is a navigation entry, a navigation entry is an href, and
   * the only thing a row can be seeked to is a **spine index** — so turning one
   * into the other needs this table, and `core/document/contents.ts` matches the
   * two hrefs as strings. Unmodified is the load-bearing part: epub.js resolves
   * neither spelling against anything, so any tidying here would be a third
   * spelling that matches neither side.
   *
   * It cannot arrive any other way. `RenderedSection.href` delivers one per
   * section as it renders, which is far too late for a list that opens before
   * most sections have rendered — 2,077 of them on the book this was measured
   * against, where the list has to work on the first tap. Measured there: 2,077
   * hrefs, 50,812 UTF-8 bytes as a JSON array, once per document.
   */
  hrefs: string[];
}

/**
 * The owner tapped a word: read from there (ADR 0020).
 *
 * **A tap and deliberately not a long press.** A long press on text is iOS's
 * selection gesture, and suppressing it means `user-select: none`, which silently
 * stops `::highlight()` from painting — bisected on the device under this exact
 * layout (`notes/NOTES_2026-09-19.md`, 20:10: `text` paints, `none` draws nothing
 * with the same Ranges registered, `text` paints again). So the long press belongs
 * to the platform and this is a `click`.
 *
 * It carries a place in the document and **not** an Utterance index, because the
 * WebView does not have the Utterance list: it hit-tests the tapped point to a
 * text node, finds which Block that node belongs to, and reports the Block's own
 * coordinate system — the same UTF-16 code-unit offset every other message in this
 * file is written in. `cursor.ts`'s `utteranceAt` turns it into an index on the
 * React Native side, which is where the Utterances are and where the rest of the
 * coordinate chain already lives.
 *
 * A tap that hit-tests to no text node posts nothing at all: the design file is
 * explicit that tapping blank space does nothing, and in particular that it is not
 * a toggle for the player's visibility.
 */
export interface TapMessage {
  type: typeof TAP_MESSAGE;
  /** `ReportedBlock.id` of the Block the tapped text node belongs to. */
  block: string;
  /** Where the tap landed in that Block's own text, in UTF-16 code units. */
  offset: number;
  /** Direct contact on the page. Mouse, trackpad and accessibility clicks omit it. */
  touch?: { sequence: number; time: number };
}

/**
 * A highlight that could not be drawn, reported rather than guessed at.
 *
 * Philosophy rule 1 forbids estimating; the same rule applies to a `Range` whose
 * text no longer matches what was asked for. A highlight silently landing on the
 * wrong words is the defect this whole module exists to prevent, so the
 * disagreement is reported and the highlight is cleared.
 */
export interface ProblemMessage {
  type: typeof PROBLEM_MESSAGE;
  /** The Utterance being spoken when it happened, or -1 if there was none. */
  utterance: number;
  /** What could not be done, in words fit for a debug view. */
  detail: string;
}

/**
 * Whether the page is following the reading (**A**) or the owner is browsing
 * (**M**), for the player's indicator (#71, ADR 0050).
 *
 * Posted only when it changes: a drag, a Contents row while paused, a revealed
 * highlight, the page taking itself back at a sentence whose first line is on
 * the screen, M, and the player collapsing. Never per word, never per frame —
 * the same asymmetry as the rest of this direction. Only the WebView knows,
 * because only the WebView sees the finger that starts Browsing.
 */
export interface FollowingStateMessage {
  type: typeof FOLLOWING_STATE_MESSAGE;
  /** True while the page follows the reading. */
  following: boolean;
}

/**
 * One `[renderer]` line, finished on the page (`renderer-log.ts`, #113): an
 * epub.js event — a view added, displayed or removed, a display asked for, a
 * resize, `renderAhead`, a queue that stalls or moves again — or a snapshot.
 * Never per word or per frame. The bridge writes it to the Debug Log as it is.
 */
export interface RendererMessage {
  type: typeof RENDERER_MESSAGE;
  line: string;
}

/**
 * A walkthrough harness `js` answer (#113): what the probe's code returned, or
 * `threw …`. Its own message, and not a `ProblemMessage`, so that it goes to
 * the Debug Log as a line of its own and never becomes the player's note, where
 * a second answer a few milliseconds later replaced the first before it was
 * written (#112, 01:59:13).
 */
export interface ProbeMessage {
  type: typeof PROBE_MESSAGE;
  answer: string;
}

export interface VisiblePlace {
  sectionIndex: number;
  block: number | null;
}

export const CONTENTS_PLACE_MESSAGE = 'openreader:contents-place';
interface ContentsPlaceMessage {
  type: typeof CONTENTS_PLACE_MESSAGE;
  request: number;
  place: VisiblePlace | null;
}

export const HIGHLIGHT_GROUPS_MESSAGE = 'openreader:highlight-groups';
interface HighlightGroupsMessage {
  type: typeof HIGHLIGHT_GROUPS_MESSAGE;
  request?: number;
  groups: HighlightGroup[];
}

export type WebViewMessage =
  | HighlightGroupsMessage
  | ContentsPlaceMessage
  | BlocksMessage
  | DocumentMessage
  | { type: typeof DOCUMENT_LINK_MESSAGE; href: string; origin: string }
  | FollowingStateMessage
  | ProblemMessage
  | TextErrorMessage
  | TapMessage
  | { type: typeof ILLUSTRATION_MESSAGE; src: string; background: string }
  | { type: typeof EXPANSION_FAILED_MESSAGE; request: number }
  | SelectionMessage
  | RendererMessage
  | ProbeMessage;

/** A half-open range of one Block's own text, in UTF-16 code units. */
export interface BlockRange {
  /** `ReportedBlock.id`, not an index. An index would be a second numbering to keep in step across a bridge. */
  block: string;
  start: number;
  end: number;
}

/** A `BlockRange` carrying the text it must contain, so the WebView can refuse to highlight a Block whose text has moved under it (ADR 0008: text is the arbiter of whether a locator is correct). */
export interface AnchoredRange extends BlockRange {
  text: string;
}

/**
 * One Word Timing, in the units and the coordinate system the WebView works in.
 *
 * `atMs` is heard milliseconds from the start of the Clip's speech. The timings
 * arrived already scaled for the playback rate — `rate.ts` did it, once per Clip
 * — so there is no rate in this file and nothing here divides by one. Scaling
 * twice is, in ADR 0005's words, the single easiest way to reintroduce drift.
 */
export interface WordCue {
  atMs: number;
  /**
   * The Block ranges this word covers.
   *
   * **Empty means "leave the highlight where it is"**, not "clear it". A word can
   * fall entirely on text that is in the Utterance and in no Block — the space
   * `rejoin.ts` inserts between two Blocks it read as one — and blinking the
   * highlight off for it would be a worse lie than holding it.
   */
  ranges: BlockRange[];
}

/**
 * A Clip has started: the whole Word Timing array, once (ADR 0005).
 *
 * It carries no position, exactly as `ClipCue` carries none — at the moment a
 * Clip starts its offset is zero. Where the engine sends a cue mid-Clip (a rate
 * change, or a boundary event it missed) it sends a correction in the same turn,
 * so the interpolation is anchored before the next frame is painted.
 */
export interface SpeakMessage {
  kind: 'speak';
  /** Which Utterance, as the engine numbers them. Echoed in corrections, so a correction for another Utterance is recognisable as a missed cue. */
  utterance: number;
  /**
   * Every Block range the Utterance covers.
   *
   * This is the **utterance-level Highlight Level** (ADR 0005) and it is always
   * drawn: the word highlight rides on top of it. When `words` is null it is the
   * only highlight there is.
   */
  utteranceRanges: AnchoredRange[];
  /**
   * One entry per Word Timing, in the order the Provider reported them.
   *
   * `null` means the clip came without any, so the Utterance is highlighted
   * whole. Never a partial array, never an estimate (philosophy rule 1). It
   * costs every OpenAI voice (ADR 0005) and Azure's `MAI-Voice-2` voices (ADR
   * 0037).
   */
  words: WordCue[] | null;
  /** How long the speech lasts as it will be heard. The interpolation is clamped to it, because the gap that follows belongs to the pause and not to the words. */
  durationMs: number;
  /**
   * Follow the voice: scroll the document so this Utterance is **centred**
   * (ADR 0011).
   *
   * Once per Utterance and never per word, which is why it rides on this message
   * rather than having one of its own — scrolling is not frame-path work, and a
   * message per word is what ADR 0005 exists to keep off the bridge. The
   * measurement is the WebView's, because the only thing that knows where a
   * sentence is on the screen is the document it is in.
   *
   * True also ends Browsing (#52): it is the owner asking for the reading —
   * Play, a tapped sentence, a skip, a place from another device. False repaints
   * the sentence wherever the page is and leaves the page there — a cue while
   * paused, a new Voice repainting the sentence it will read, and every cue
   * after the first while the reading plays on, which says `recover` instead.
   */
  reveal: boolean;
  /**
   * A Clip the reading has simply moved on to while it plays (#71, ADR 0050).
   * Absent means false.
   *
   * The page follows it as it follows every sentence, and it does **not** end
   * Browsing — the owner who dragged the page away keeps it where they put it
   * across sentences, Zotero-TTS's rule. With one exception, which is the same
   * rule's other half: if this sentence's first line is on the visible page
   * when it begins, the page takes itself back and follows again. Ignored when
   * `reveal` is true, which follows whatever the case.
   */
  recover?: boolean;
}

/**
 * Where the reading is, about once a second — the cadence ADR 0005 chose.
 *
 * This is the only message that carries a position, and it is authoritative: the
 * WebView sets its interpolation epoch from it and takes `word` as the truth,
 * rather than trusting what it had reached on its own.
 */
export interface CorrectMessage {
  kind: 'correct';
  utterance: number;
  /** Heard milliseconds since this Clip's speech began, clamped to `durationMs`. */
  elapsedMs: number;
  /** Which entry of `words` the highlight belongs on, -1 for none yet. See `cursor.ts`'s `wordIndexAt` — it is the same forward scan the WebView runs between corrections, so the two cannot disagree. */
  word: number;
  /** True while the position is inside the gap after the speech (`gap.ts`): the last word stays highlighted and nothing advances. */
  hold: boolean;
}

/**
 * Stop interpolating and stay where you are.
 *
 * Not a third `ReaderClock` message — that interface has two methods and
 * deliberately no third. This one is sent by whoever pauses the engine, because
 * a pause simply stops the position stream, and a WebView still interpolating
 * against `requestAnimationFrame` would run the highlight ahead of silence.
 * Frozen and up to a second late is strictly better than ahead: the reader can
 * see it is waiting, where a highlight ahead of the voice is the drift this
 * project exists to prevent.
 */
export interface HoldMessage {
  kind: 'hold';
  /**
   * The owner paused, so the page stops too, on this frame (#71): a glide under
   * way ends where it is, and Continuous's drift rests. Left out for the hold
   * that follows a Clip cued while paused, which must not cut short the glide a
   * tapped sentence or a skip has just started.
   */
  stop?: boolean;
}

/** Nothing is being read. Both highlights go. */
export interface ClearMessage {
  kind: 'clear';
}

/**
 * The page is about to be moved to a part of the document the owner only wants to
 * look at: **Browsing** (CONTEXT.md, #52), which a Contents row is whenever the
 * reading is on a sentence it keeps, playing or paused (#107).
 *
 * Sent just before the display that moves the page, so that the sections that
 * display renders — the reading's own among them, when it is next door — arrive
 * to a page that has stopped following the reading. Measured on 2026-09-23 at
 * 23:30 without it: a display of the section after the reading's re-rendered the
 * reading's section, and the highlighter centred the paused sentence as it
 * arrived, a scroll of −7,424 px that took the page straight back.
 *
 * Nothing in it but the kind: the WebView stays browsing until a highlight is
 * revealed (`SpeakMessage.reveal`), which is Play, a tapped sentence, a skip or a
 * place from another device — or until M asks for the reading (`ReturnMessage`),
 * or a sentence begins on the visible page while playing (`SpeakMessage.recover`).
 */
export interface BrowseMessage {
  kind: 'browse';
}

/**
 * M, on the player: bring the page back to the reading and follow it again,
 * **without** starting it (#71, #53).
 *
 * To the sentence the WebView is already showing, and within it to the line the
 * spoken word is on, so a reading that is playing keeps its Word Timings. The
 * bridge sends a revealed `show` instead when the WebView is showing some other
 * sentence, or none. A glide within the visible page, a jump beyond it, and a
 * display when the sentence's section is not on the page — every move the page
 * makes is one of those three.
 */
export interface ReturnMessage {
  kind: 'return';
}

/** Collapsed playback blocks vertical swipes. A collapsed Player treats
 * links as sentence taps only with Tap Lock off, even while paused (#590). */
export interface FollowOnlyMessage {
  kind: 'followOnly';
  on: boolean;
  linksAsText: boolean;
}

/**
 * The **Tap Lock** (CONTEXT.md, #325, ADR 0087) is on, or off again.
 *
 * While locked, a tap cannot choose a sentence. Links, Saved Highlights,
 * illustrations and long presses remain available (#423).
 */
export interface TapLockMessage {
  kind: 'tapLock';
  on: boolean;
}

/**
 * How much of the bottom of the scroll container the player is covering.
 *
 * ADR 0011 centres the spoken Utterance against `rendition.manager.container`'s
 * `clientHeight`. ADR 0020's player **floats over** that container rather than
 * pushing it up — so the text never reflows when the player appears, and so the
 * visual centre of the *uncovered* text is not the container's centre. This is the
 * number that difference is made of.
 *
 * **It is an input to the centring and not a constant**, which is the whole reason
 * it is a message. The covered height changes when the player collapses to one
 * button and when it expands again, and the centring runs once per Utterance on
 * the Clip cue — so an offset that went stale is not corrected by the next frame,
 * or by anything else. The player measures itself and sends this whenever its own
 * layout changes.
 *
 * In CSS pixels of the top document, which are React Native points: the library's
 * template sets `width=device-width, initial-scale=1.0`, so the two units are the
 * same and no conversion belongs anywhere.
 */
export interface InsetMessage {
  kind: 'inset';
  /** The covered height at the bottom, in CSS pixels. Zero when nothing covers the text. */
  bottomPx: number;
  /**
   * The player's height when it is **open and has nothing to say**: its own
   * controls, padding and border, without the notes it shows above them. Zero
   * until the open player has been measured, and then `bottomPx` stands in.
   *
   * The Line Position is measured above this and not above `bottomPx` (#71, ADR
   * 0050). `bottomPx` grows with every note the player shows and shrinks to one
   * button when it collapses, and a line position measured against it moved the
   * target with each: measured, a note that came and went while paused left the
   * line 87 px above the middle until Play. This number changes only when the
   * controls themselves do, so a note, and collapsing, move nothing — the owner's
   * choice, the height reckoned as it was before collapsing.
   */
  openPx: number;
}

/**
 * How the page follows the reading (#71, ADR 0050): the owner's **Line
 * Position**, as a share of the visible page's height from its top, and whether
 * the page moves to it a line at a time or continuously.
 *
 * A message of its own, like the theme, rather than a field of `InsetMessage`:
 * that one is the player's geometry, sent by the player as it lays out, and this
 * is a setting, sent when the owner changes it. It changes nothing per word and
 * crosses the bridge only when it changes, and again when the program installs.
 * Both settings travel together, every time, so the program never holds half of
 * an old choice. A page following the reading when it arrives is brought to the
 * new position at once, by a glide within the visible page and a jump beyond it.
 */
export interface FollowingMessage {
  kind: 'following';
  /** 0.2 to 0.8: the Line Position's percent over a hundred. */
  linePosition: number;
  /** A line at a time, or continuously as the words are spoken (`Scrolling` in settings.ts). */
  scrolling: 'line' | 'continuous';
}

/**
 * How the document's text is set: the owner's **Appearance** (ADR 0019), as the
 * stylesheet the WebView installs.
 *
 * It carries finished CSS rather than a font and a size, and that is the
 * decision. What a rule may say is then settled in one place, on the side that
 * can be tested: `appearanceCss` builds it from a fixed list of font stacks and
 * a clamped percentage, so nothing an owner chose can become a declaration of
 * its own — and in particular nothing here can declare `user-select`, which
 * silently stops `::highlight()` from painting (`highlighter.ts`). The WebView
 * half puts the string in a `<style>` element and never reads it.
 *
 * It is a message and not part of the program's own source because the program
 * is installed **once**, at page load: `injectedJavascript` is evaluated when the
 * WebView loads and the program refuses a second installation, so a source string
 * rebuilt for a new font would change nothing at all on a book that is already
 * open (`notes/NOTES_2026-09-20.md`, 01:01). The owner's current choice is baked
 * into that source *as well*, so a book opened with an override set is laid out
 * that way on its first paint.
 */
export interface AppearanceMessage {
  kind: 'appearance';
  /** CSS declarations for every element of the document: the owner's Font Size, and the font when one is chosen. */
  css: string;
}

/**
 * The Document's body text size has been decided (ADR 0030), so the WebView
 * stops counting characters by size in each section it renders. It changes no
 * style and moves nothing; the CSS for the decided size arrives as an ordinary
 * `AppearanceMessage`.
 */
export interface MeasuredMessage {
  kind: 'measured';
}

/**
 * Light or dark: the owner's **theme**, from General (ADR 0022), as the
 * stylesheet the WebView installs.
 *
 * Finished CSS, for the same reason the Appearance message carries it: what a
 * rule may say is settled on the side that can be tested. `themeCss` builds it
 * from a two-word argument and nothing else, so nothing here can declare
 * `user-select` — which silently stops `::highlight()` from painting.
 *
 * Its own message and not a second field on `AppearanceMessage`, because the two
 * differ in the one way that matters to the reader: a font change reflows every
 * line and has to be followed by a re-centre, and a colour change moves not one
 * character. Merging them would mean running the settle loop for a repaint.
 *
 * Empty under a light theme: light does not repaint the page, it leaves the
 * document's own colours alone (`docs/design/0022`).
 */
export interface ThemeMessage {
  kind: 'theme';
  /** CSS declarations for the document, or the empty string under a light theme. */
  css: string;
}

/**
 * The owner's **Highlight Colours** (#118), as the stylesheet the WebView
 * installs: `highlightCss`, which begins with the selectability the highlight
 * needs and then marks the sentence and the word in the owner's colours.
 *
 * Finished CSS, for the reason the Appearance and theme messages carry it, and
 * its own message for the reason the theme has one: the colours are part of
 * Appearance, but a colour change moves not one character, so it is a repaint
 * and not a re-centre.
 */
export interface HighlightColoursMessage {
  kind: 'highlight';
  sentencePaints: boolean;
  wordPaints: boolean;
  /** `highlightCss` of the owner's Highlight Colours: SELECTABLE, then the two `::highlight()` rules. */
  css: string;
}

/**
 * The navigation bar over the top of the scroll container (#67, ADR 0048).
 *
 * The bar floats over the page as the player does, so that hiding it with the
 * player moves no text: the WebView keeps its frame, and a resize would destroy
 * every view (`highlighter.ts`, "the blank open"). So the top has the same two
 * numbers the bottom's `InsetMessage` has one of.
 *
 * `coveredPx` is what the bar covers **now**, zero while it is hidden, and it is
 * the centring's input, exactly as `bottomPx` is: nothing is re-centred when it
 * changes. `reservedPx` is the bar's height whether or not it is shown. Space that
 * tall is kept above the document's first line, and every place epub.js puts at
 * the top of the page lands below it, so a document opened, a chapter chosen or a
 * page put back is never under the bar. It stays put when the bar hides, and a
 * change to it moves the text by the difference, which is why it is a separate
 * number that changes only when the bar's own height does.
 */
export interface BarMessage {
  kind: 'bar';
  coveredPx: number;
  reservedPx: number;
}

/**
 * Write a `[renderer]` snapshot of epub.js now (#113): the views, both queues,
 * the scroll against the manager's offset, the sections asked for and reported,
 * the location and the page's visibility. Sent in Debug Mode only, when the
 * reading runs out of text; a program built without Debug Mode has no branch
 * for it.
 */
export interface SnapshotMessage {
  kind: 'snapshot';
  /** Why, in a few words, written into the line. */
  why: string;
}

export type HighlightMessage =
  | { kind: 'markdownLinks'; hrefs: readonly string[] }
  | { kind: 'doubleTap'; on: boolean }
  | { kind: 'contentsPlace'; request: number }
  | { kind: 'measureHighlight'; request: number; passage: Passage; marks: readonly HighlightPaintMark[] }
  | { kind: 'savedHighlights'; marks: readonly HighlightPaintMark[] }
  | { kind: 'prepare'; section: number }
  | LookupControlMessage
  | SnapshotMessage
  | SpeakMessage
  | CorrectMessage
  | HoldMessage
  | ClearMessage
  | BrowseMessage
  | ReturnMessage
  | FollowOnlyMessage
  | TapLockMessage
  | InsetMessage
  | FollowingMessage
  | BarMessage
  | AppearanceMessage
  | MeasuredMessage
  | ThemeMessage
  | HighlightColoursMessage;


export const EXPANSION_FAILED_MESSAGE = 'openreader:expansion-failed';
export const SELECTION_MESSAGE = 'openreader:selection';
/** A native selection, never a Reading Position. Selecting invalidates an in-flight result. */
export interface SelectionMessage {
  type: typeof SELECTION_MESSAGE;
  /** Echo of the last lookup boundary the page received. Initially zero. */
  generation?: number;
  tappedMark?: 'highlight' | 'note';
  /** Stable while a handle moves, including expansion to a saved passage. */
  session?: number;
  location?: SelectionLocation;
  text: string;
  /** Current word boundaries, not whether this or a previous selection changed. */
  multipleWords: boolean;
  selecting: boolean;
}
export interface LookupControlMessage {
  kind: 'lookup';
  /** Set on close and when enabling the page, independent of selection handles. */
  generation?: number;
  expand?: { from: string; to: string; request: number };
  enabled?: boolean;
  close?: boolean;
  resumeFollow?: boolean;
  releaseBrowsing?: boolean;
  selectionReleased?: boolean;
}

/**
 * A message from the page, or null when it is not one of this app's: a `type`
 * of its own **and** every field that type carries, of the right kind.
 *
 * The type alone is not enough. A message with a known type and none of its
 * fields reached the code that reads them: a Blocks message without `blocks`
 * threw out of `onWebViewMessage`, and a problem without a `detail` became the
 * Player's note. Only the app's own program posts to this bridge (ADR 0077: a
 * Document's script does not run in the page), so a message that fails here is a
 * defect in that program, and it is dropped rather than half-read.
 */
export function readWebViewMessage(event: unknown): WebViewMessage | null {
  if (!isObject(event)) return null;
  switch (event.type) {
    case HIGHLIGHT_GROUPS_MESSAGE:
      return (event.request === undefined || isIndex(event.request)) && Array.isArray(event.groups) &&
        event.groups.every(group => isObject(group) && isPassage(group.passage) && Array.isArray(group.members) &&
          group.members.every(member => isObject(member) && isIndex(member.id) && typeof member.cfi === 'string'))
        ? event as unknown as HighlightGroupsMessage : null;
    case CONTENTS_PLACE_MESSAGE: {
      const place = event.place;
      return isIndex(event.request) && (place === null || (isObject(place) &&
        isIndex(place.sectionIndex) && (place.block === null || isIndex(place.block))))
        ? (event as unknown as ContentsPlaceMessage) : null;
    }
    case BLOCKS_MESSAGE:
      return isIndex(event.sectionIndex) &&
        typeof event.section === 'string' &&
        Array.isArray(event.blocks) &&
        event.blocks.every(isReportedBlock) &&
        (event.sizes === null || isSizes(event.sizes)) &&
        (event.anchors === undefined || isAnchors(event.anchors))
        ? (event as unknown as BlocksMessage)
        : null;
    case DOCUMENT_LINK_MESSAGE:
      return typeof event.href === 'string' && event.href.length > 0 &&
        typeof event.origin === 'string' && event.origin.length > 0
        ? { type: DOCUMENT_LINK_MESSAGE, href: event.href, origin: event.origin } : null;
    case DOCUMENT_MESSAGE:
      return isIndex(event.spine) && Array.isArray(event.hrefs) && event.hrefs.every((href) => typeof href === 'string') &&
        (event.language === undefined || typeof event.language === 'string')
        ? (event as unknown as DocumentMessage)
        : null;
    case FOLLOWING_STATE_MESSAGE:
      return typeof event.following === 'boolean' ? (event as unknown as FollowingStateMessage) : null;
    case TEXT_ERROR_MESSAGE:
      return isIndex(event.sectionIndex) && typeof event.detail === 'string' ? (event as unknown as TextErrorMessage) : null;
    case PROBLEM_MESSAGE:
      return typeof event.utterance === 'number' && typeof event.detail === 'string' ? (event as unknown as ProblemMessage) : null;
    case ILLUSTRATION_MESSAGE:
      return typeof event.src === 'string' && event.src.length > 0 &&
        typeof event.background === 'string' && /^#[0-9a-f]{6}$/i.test(event.background)
        ? { type: ILLUSTRATION_MESSAGE, src: event.src, background: event.background } : null;
    case TAP_MESSAGE: {
      const touch = event.touch;
      if (touch !== undefined && !(isObject(touch) && isIndex(touch.sequence) &&
        typeof touch.time === 'number' && Number.isFinite(touch.time) && touch.time >= 0)) return null;
      return typeof event.block === 'string' && isIndex(event.offset) ? (event as unknown as TapMessage) : null;
    }
    case EXPANSION_FAILED_MESSAGE:
      return isIndex(event.request) ? { type: EXPANSION_FAILED_MESSAGE, request: event.request } : null;
    case SELECTION_MESSAGE: {
      if (event.generation !== undefined && !isIndex(event.generation)) return null;
      if (event.session !== undefined && !isIndex(event.session)) return null;
      const p = event.location;
      if (p !== undefined && (!p || typeof p !== 'object' || !('cfi' in p) || typeof p.cfi !== 'string' ||
        !('text' in p) || typeof p.text !== 'string' || !('section' in p) || !isIndex(p.section) ||
        ('rangeText' in p && p.rangeText != null && typeof p.rangeText !== 'string') ||
        !('block' in p) || !isIndex(p.block) || !('endBlock' in p) || !isIndex(p.endBlock) ||
        !('offset' in p) || !isIndex(p.offset) || !('inside' in p) || (p.inside !== null && !isIndex(p.inside)) ||
        !('top' in p) || typeof p.top !== 'number' || !('bottom' in p) || typeof p.bottom !== 'number')) return null;
      if (event.tappedMark !== undefined && ((event.tappedMark !== 'highlight' && event.tappedMark !== 'note') ||
        !p || !('inside' in p) || !isIndex(p.inside))) return null;
      return typeof event.text === 'string' && typeof event.multipleWords === 'boolean' && typeof event.selecting === 'boolean'
        ? (event as unknown as SelectionMessage)
        : null;
    }
    case RENDERER_MESSAGE:
      return typeof event.line === 'string' ? (event as unknown as RendererMessage) : null;
    case PROBE_MESSAGE:
      return typeof event.answer === 'string' ? (event as unknown as ProbeMessage) : null;
    default:
      return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** A count or an offset: a whole number, zero or more. */
function isIndex(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0;
}

function isPassage(value: unknown): boolean {
  return isObject(value) && isIndex(value.section) && typeof value.cfi === 'string' && typeof value.text === 'string' &&
    (value.rangeText == null || typeof value.rangeText === 'string') && isIndex(value.block) && isIndex(value.offset) &&
    isIndex(value.endBlock);
}

function validLineBreaks(value: unknown, length: number): boolean {
  return Array.isArray(value) && value.every((at, i) =>
    isIndex(at) && at <= length && (i === 0 || value[i - 1] <= at));
}

function validPdfSpelling(text: string, original: unknown, extra: unknown, omitted: unknown): boolean {
  if (original === undefined) return extra === undefined && omitted === undefined;
  if (typeof original !== 'string') return false;
  if (omitted !== undefined && (!Array.isArray(omitted) || !omitted.every((at, i) =>
    isIndex(at) && at < original.length && (!i || omitted[i - 1] < at)))) return false;
  const shared = original.length - (omitted?.length ?? 0);
  if (extra === undefined) return shared === text.length;
  return Array.isArray(extra) && extra.length + shared === text.length &&
    extra.every((at, i) => isIndex(at) && at > 0 && at < text.length && (!i || extra[i - 1] < at));
}

function isReportedBlock(value: unknown): value is ReportedBlock {
  return (
    isObject(value) &&
    typeof value.id === 'string' &&
    typeof value.text === 'string' &&
    (value.role === 'paragraph' || value.role === 'heading' || value.role === 'other') &&
    validPdfSpelling(value.text, value.pdfOriginalText, value.pdfExtraOffsets, value.pdfOmittedOffsets) &&
    (value.pdfLegacy === undefined || (isObject(value.pdfLegacy) &&
      validPdfSpelling(value.text, value.pdfLegacy.pdfOriginalText, value.pdfLegacy.pdfExtraOffsets, value.pdfLegacy.pdfOmittedOffsets))) &&
    (value.item === undefined || isIndex(value.item)) &&
    (value.dropCapEnd === undefined || (isIndex(value.dropCapEnd) && value.dropCapEnd > 0 && value.dropCapEnd <= value.text.length)) &&
    (value.headingNumberEnd === undefined || (isIndex(value.headingNumberEnd) &&
      value.headingNumberEnd > 0 && value.headingNumberEnd <= value.text.length)) &&
    (value.lineBreaks === undefined || validLineBreaks(value.lineBreaks, value.text.length)) &&
    typeof value.section === 'string' &&
    isIndex(value.sectionIndex) &&
    typeof value.cfi === 'string' &&
    (value.images === undefined || isImageDescriptions(value.images, value.text.length))
  );
}

function isImageDescriptions(value: unknown, length: number): boolean {
  return Array.isArray(value) && value.every((image, index) =>
    isObject(image) && isIndex(image.at) && image.at <= length && typeof image.text === 'string' &&
    (index === 0 || image.at >= value[index - 1].at)
  );
}

function isAnchors(value: unknown): value is SectionAnchors {
  return Array.isArray(value) && value.every((pair) => Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && isIndex(pair[1]));
}

function isSizes(value: unknown): value is CharactersBySize {
  return (
    Array.isArray(value) &&
    value.every((pair) => Array.isArray(pair) && pair.length === 2 && Number.isFinite(pair[0]) && Number.isFinite(pair[1]))
  );
}
