/**
 * The WebView half: the highlighter, and the `requestAnimationFrame` loop.
 *
 * **Everything in the template literal below runs in Safari's JavaScript, not in
 * Hermes.** It is not type-checked, it cannot import anything, and nothing in the
 * type system says so — which is why `README.md` puts it in a file of its own and
 * why this file contains nothing else. Read it as a small program, not as part of
 * the app: `var`, no arrow functions, no template literals of its own, and every
 * name it touches is either its own or one the library's template already put on
 * `window` (`book`, `rendition`, `ReactNativeWebView`).
 *
 * It is installed **once**, through `injectJavascript`, and after that it is
 * called with one argument. ADR 0011: highlighting must not go through the
 * library's annotation API, whose `updateAnnotation` re-renders every view's
 * annotation pane and is a fresh string evaluation per call.
 *
 * ## What it owns
 *
 * - **The Blocks.** epub.js hands us a DOM (ADR 0011) and `core/` cannot see one,
 *   so the walk that turns a rendered section into Blocks lives here, along with
 *   the last step of `cursor.ts`'s coordinate chain: a code-unit offset into a
 *   Block's text is a text node and an offset into it.
 *
 *   **What is remembered across renders is text and a CFI, and nothing else.**
 *   epub.js replaces a section's document as the reader moves through the book —
 *   under `scrolled-continuous` several are alive at once and the manager destroys
 *   the ones that scroll out of reach — so a remembered node, element or
 *   `Contents` is a reference into a document that may already have lost its
 *   browsing context, and `isConnected` does not say so, because a detached
 *   document still owns its nodes and they still report themselves connected to
 *   it. The text nodes are therefore resolved against the live document at paint
 *   time, cached per document rather than per Block, so the walk happens once when
 *   a section renders and never per word. A device run found the other way round:
 *   a correct `Range` built in a dead document, painting nothing, and every step
 *   looking right from the inside.
 * - **The page following the voice.** The reader is mounted with
 *   `flow: 'scrolled-continuous'` (ADR 0011), and the page holds the **line the
 *   spoken word is on** at the Line Position, the middle of what can be seen
 *   (ADR 0050). By line, the default: when the word moves onto another line the
 *   page glides that line there, in 250 ms, easing out; a sentence that begins
 *   on the line being read moves nothing. Continuous, the owner's other choice:
 *   the page moves all the while, carrying the line past the Line Position by how
 *   far along it the word is, so the next line arrives as the voice does. A Clip
 *   without Word Timings holds its whole Utterance there instead, in either, as
 *   every Utterance was held before. It is measured from the
 *   `Range`s that were just painted and the scroll container's own box, and it
 *   runs in here, on the Clip cue and on the words the loop already draws — no
 *   message of its own, and nothing across the bridge per word (ADR 0005).
 *   What can be *seen*: ADR 0020's player floats over the bottom of that
 *   container and tells this file how much it covers.
 * - **Whether the page is following, and the way back** (#71, ADR 0050). A
 *   finger that drags the page, or a Contents row (#52, #107), is Browsing,
 *   and the page stays where it was put across sentences. It comes back when
 *   the owner asks — a revealed highlight, or M (the 'return' message) — when
 *   the player collapses during speech ('followOnly', which also stops a finger scrolling the
 *   page), or by itself at a sentence that begins, while playing, with its first
 *   line on the visible page. Whether it is following crosses to the app only
 *   when it changes, for the player's A or M.
 * - **Where a tap landed.** The only thing here that starts on the page rather
 *   than arriving from the app: a tap hit-tests to a text node, the enclosing
 *   Block's id and the offset within it cross the bridge, and the app turns that
 *   into an Utterance to read from (ADR 0020). Single-tap mode uses a `click`.
 *   Double-tap mode reports each short touch at release (#555). Under the Tap Lock
 *   ('tapLock', #325, #423) tapping text cannot select the sentence for speech.
 * - **The clock between corrections.** One position correction arrives about once
 *   a second; `requestAnimationFrame` interpolates against a start time in
 *   between. Nothing crosses the bridge per word (ADR 0005).
 * - **The highlight.** `CSS.highlights` and `::highlight()` over `Range` objects:
 *   no markup change, no reflow. `::highlight()` arrived in Safari 17.2 and
 *   `app.config.ts` sets the deployment target to 17.2 for this reason (ADR 0001),
 *   so it is used unconditionally. **There is no capability check here and none is
 *   to be added.** A fallback would be a second implementation of the hardest part
 *   of the app, written to be worse — raising the floor deleted it rather than
 *   deferring it (ADR 0005).
 *
 * - **How the text is set.** The owner's **Appearance** (ADR 0019, ADR 0021)
 *   arrives as finished CSS and goes into the same stylesheet as the highlight
 *   rules, because one `<style>` element is enough and a second would be a second
 *   thing to keep installed. A change reflows every line in the book, so the
 *   line being spoken is brought back to the Line Position afterwards — which is
 *   the opposite of what the `inset` message does, and the difference is that the
 *   player collapsing moves not one character while a font change moves all of
 *   them.
 *
 * The DOM mutations it makes are a `<style>` element per rendered document,
 * because a `::highlight()` rule has to live in the document it styles, and one
 * attribute on each element the Document itself centres or sets to the right,
 * so that the owner's Text Alignment can pass over it (ADR 0034). Line Spacing
 * also preserves book leading on the roots of excluded content. Affected
 * WebKit versions get a measured font-size attribute per element (#589). Remove book
 * indents fills short gaps between prose paragraphs. None changes any text — an
 * Appearance change rewrites the element's contents and renumbers nothing, so
 * no Block's text, offset, span or CFI moves.
 *
 * One more is not its own but epub.js's, asked for: while the player is
 * collapsed the page only follows (#71), and `lockPage` has epub.js's Stage set
 * the scroll container's inline `overflow` to `hidden`, then put back the value
 * it had. That stops a finger scrolling the page and leaves script scrolling it.
 * It happens when the player collapses or opens, never per word, and touches no
 * section document.
 */

import { MARKDOWN_TABLE_CSS } from '../core/document/markdown-table';
import { HIGHLIGHT_CFI_ASSERTION, HIGHLIGHT_PALETTE, NOTE_FOLD } from '../core/document/saved-highlight';
import { isPixelSize, PLAIN_BODY_TEXT_SIZE } from './body-text';
import { BROWSING_SOURCE } from './browsing';
import { EPUB_GUARDS_SOURCE } from './epub-guards';
import { FONT_INHERITANCE_SOURCE } from './font-inheritance';
import { BAKED_LINE_POSITION, BAKED_SCROLLING, GLIDE_SOURCE } from './glide';
import { DEFAULT_HIGHLIGHT_COLOURS, type HighlightColours, readHighlightColours, rgba } from './highlight-colours';
import { PARAGRAPH_SPACING_SOURCE, REMOVE_BOOK_INDENTS_CSS } from './book-indents';
import { DEFAULT_MARGIN, type MarginSetting, marginCssValue } from './margins';
import type { HighlightMessage } from './messages';
import { BLOCKS_MESSAGE, DOCUMENT_LINK_MESSAGE, DOCUMENT_MESSAGE, DOUBLE_TAP_MS, EXPANSION_FAILED_MESSAGE, EXTERNAL_DOCUMENT_LINK, FOLLOWING_STATE_MESSAGE, PROBLEM_MESSAGE, RENDERER_MESSAGE, SELECTION_MESSAGE, TAP_MESSAGE } from './messages';
import { RENDERER_LOG_SOURCE } from './renderer-log';

export { MARGINS, type Margin, stepMargins } from './margins';

/** The two Highlight Levels of ADR 0005, as CSS custom highlight names. The word rides on top of the Utterance. */
export const UTTERANCE_HIGHLIGHT = 'openreader-utterance';
export const WORD_HIGHLIGHT = 'openreader-word';

/** The name the program installs itself under. Both halves have to agree on it, so it is written once. */
export const HIGHLIGHTER = '__openReaderHighlighter';

/** epub.js splits a CFI at these characters even inside a literal element ID (#607). */
export const CFI_DELIMITER = /[!,:/]/;

/**
 * Which walk the program's `walk()` is: what turns a rendered section into
 * Blocks, and so into the sentences a Reading speaks and a Download saves.
 *
 * **Raise it with any change that can make the walk report other Blocks for the
 * same section.** A Download keeps the sentences it prepared, and a Reading asks
 * for a saved Clip by the sentence it cuts itself; the catalogue records this
 * number, and a chapter another walk prepared is prepared again (ADR 0027).
 *
 * 1 is every walk before #184: unrecorded in any catalogue. 2 keeps list items
 * and cells apart (#184), a drop cap in its word (#189) and the two lines of a
 * `<br>` apart (#192). 3 reports explicit paragraph break offsets (#380).
 * 4 keeps a wrapped drop cap inside its word (#263).
 * 5 recognizes Blocks and Contents anchors inside headings (#262, #275).
 * 6 omits hidden line breaks from the text (#473).
 * 7 reports the end of a floated paragraph initial (#484).
 * 8 preserves text that shares the Reader stylesheet ID (#870).
 * 9 reads the speech alternatives in converted Markdown and skips its silent content (#902).
 */
export const BLOCK_WALK = 9;

/**
 * The fonts **Appearance** offers, as the owner reads them and as CSS names
 * them.
 *
 * A fixed list and not a field the owner types, which is what makes
 * `appearanceCss` unable to inject anything: a stack here is written by this
 * file, and an id that is not in this list produces no rule at all rather than a
 * rule built out of whatever the id said.
 *
 * **Every stack ends in a generic family.** That is the rule, and it is load
 * bearing rather than tidy: WebKit falls through a stack *per script*, so the
 * generic at the end is what a Chinese book gets when the named face has no
 * glyphs for it. `Georgia, serif` lays Latin out in Georgia and Chinese out in
 * the system's own serif CJK face, in the same paragraph.
 *
 * This list used to hold three categories — System, Serif, Sans-serif. ADR 0029
 * names faces instead, so that an owner choosing one is told which face they
 * got.
 *
 * **It names no CJK face, and that is a measurement rather than a rule.** The
 * list briefly held 苹方, 宋体, 楷体 and 圆体, because naming a CJK face is safe
 * as long as a generic is behind it — `"Songti SC", serif` wins where it has
 * glyphs and falls through everywhere else. That reasoning still holds. What
 * does not is the assumption that those faces exist: on the iOS 27.0 simulator
 * runtime `UIFont.familyNames` contains **only PingFang** of the four, so three
 * of the rows rendered identically to the system font and changed nothing.
 * A row that does nothing is worse than no row, so they came out. See ADR 0029
 * for what would have to be true to put them back.
 *
 * A Chinese book still gets both kinds through the generics: Georgia, Times and
 * Palatino give it a serif CJK face, Avenir and Helvetica a modern one. That is
 * what the three categories gave it, unchanged.
 *
 * `serif` and `sans` are gone as ids. `settings-storage.ts` migrates them to
 * `georgia` and `helvetica`, which are the faces those stacks already named
 * first, so an owner's existing choice keeps rendering exactly as it did.
 *
 * `preview` is the same face named for React Native rather than for CSS, so the
 * Appearance list can set each row in the font it offers. It is a **sample and
 * not a promise**: what a document gets for any other script is decided by the
 * fall-through, so Georgia and Palatino preview differently and still lay a
 * Chinese book out identically. `null` is the interface font, which is what
 * `system` means on this platform.
 */
export const READING_FONTS = [
  { id: 'system', label: 'System', stack: '-apple-system, system-ui, sans-serif', preview: null },
  { id: 'georgia', label: 'Georgia', stack: 'Georgia, serif', preview: 'Georgia' },
  { id: 'times', label: 'Times New Roman', stack: '"Times New Roman", serif', preview: 'Times New Roman' },
  { id: 'palatino', label: 'Palatino', stack: 'Palatino, serif', preview: 'Palatino' },
  { id: 'avenir', label: 'Avenir Next', stack: '"Avenir Next", sans-serif', preview: 'Avenir Next' },
  { id: 'helvetica', label: 'Helvetica', stack: 'Helvetica, sans-serif', preview: 'Helvetica' },
] as const;

/** One of `READING_FONTS`. Not a free string: see that list. */
export type ReadingFont = (typeof READING_FONTS)[number]['id'];

/**
 * The sizes the Font Size row steps through, in CSS pixels of body text: one
 * pixel at a time from 12 to 24, where people read and a pixel is visible, then
 * two at a time up to 32, where one pixel is not.
 */
export const FONT_SIZES = [12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 26, 28, 30, 32] as const;

/** One of `FONT_SIZES`. */
export type FontSize = (typeof FONT_SIZES)[number];

/** The size one tap away, or null where the ladder ends in that direction. */
export function stepFontSize(size: FontSize, direction: 1 | -1): FontSize | null {
  return FONT_SIZES[FONT_SIZES.indexOf(size) + direction] ?? null;
}

/**
 * The two **Text Alignments** (CONTEXT.md), in the order the Appearance menu
 * offers them: lines flush with the left margin only, or with both (ADR 0034).
 *
 * `left` is written as `start` in the stylesheet, the margin a line begins
 * from, so the word names what the owner sees in the books they read and a
 * right-to-left Document would still be ragged on the side it ends on.
 */
export const TEXT_ALIGNMENTS = ['left', 'justify'] as const;

/** One of `TEXT_ALIGNMENTS`. */
export type TextAlignment = (typeof TEXT_ALIGNMENTS)[number];

export const LINE_SPACINGS = ['original', 1, 1.25, 1.5, 1.75, 2] as const;
export type LineSpacing = (typeof LINE_SPACINGS)[number];

export function readLineSpacing(value: unknown): LineSpacing {
  return LINE_SPACINGS.find((spacing) => spacing === value) ?? DEFAULT_APPEARANCE.lineSpacing;
}

/**
 * Marks elements the Document centers or sets to the end. On a nested heading,
 * its value can also preserve alignment inherited from a wrapper (ADR 0034).
 */
export const OWN_ALIGNMENT = 'data-openreader-own-alignment';

/**
 * The computed `text-align` values that mean the Document placed a line itself
 * rather than left it to the margin. Everything else — `start`, `left`,
 * `justify` — is body text, and takes the owner's choice. `end` and `right`
 * are the same side in a left-to-right Document; `-webkit-center` and
 * `-webkit-right` are what WebKit computes for the legacy `<center>` and
 * `align` attributes.
 */
export const OWN_ALIGNMENTS = ['center', 'right', 'end', '-webkit-center', '-webkit-right'] as const;

/**
 * How the document's text is set: **Appearance** (ADR 0019), which is the sheet
 * over the reader.
 *
 * **The size is the owner's and never the document's** (ADR 0030, which revises
 * ADR 0021 here). `size` is how big the body text of *every* Document is shown,
 * in CSS pixels, so two books typeset differently read at the same size and a
 * tap on + is always one step of what is on the screen.
 *
 * **The font still starts on the document's own.** `null` is "follow the
 * document", which a book's face keeps until the owner picks one.
 *
 * **The Text Alignment never does** (ADR 0034): it is the owner's from the
 * first page, and it reaches body text only — a heading, or a line the
 * Document centres or sets to the right, keeps the place the Document gave it.
 *
 * **Nor do the Margins** (ADR 0056): the space at each side of the page is the
 * owner's from the first page, and a Document's own indents come on top of it.
 *
 * **Nor do the Highlight Colours** (#118, ADR 0068): the colour and opacity
 * the sentence being read and the word being spoken are marked in, the same
 * under either theme (`highlight-colours.ts`).
 */
export interface Appearance extends MarginSetting {
  font: ReadingFont | null;
  size: FontSize;
  lineSpacing: LineSpacing;
  removeBookIndents: boolean;
  textAlignment: TextAlignment;
  highlight: HighlightColours;
}

/** New installations: original font, 24-point text at 1.25×, book indents removed, 5% per-side Margins,
 * justified body text and Blue highlights. Saved point margins migrate only
 * after the first visible reader supplies its actual width (#344). */
export const DEFAULT_APPEARANCE: Appearance = { font: null, size: 24, lineSpacing: 1.25, removeBookIndents: true, margins: DEFAULT_MARGIN, marginsUnit: 'percent', textAlignment: 'justify', highlight: DEFAULT_HIGHLIGHT_COLOURS };

/** A quarter to four times, whatever the two numbers were: a measurement gone wrong must not make a book unreadable. */
const MIN_PERCENT = 25;
const MAX_PERCENT = 400;

/**
 * Every element the owner's Text Alignment reaches: all of them inside the body
 * but a heading, what is inside a heading, and what the Document aligned itself.
 *
 * **Not the two roots**, unlike the font. `text-align` inherits, so a heading
 * that declares nothing takes whatever `body` says; with the owner's value on
 * `body`, every such heading computed `justify` (measured on the Alignment
 * Fixture, notes 2026-09-22). Left alone, the roots keep the Document's own
 * answer for whatever inherits from them, and every element that holds body
 * text is reached directly anyway.
 */
const OWN = '[' + OWN_ALIGNMENT + ']';
const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
const SPECIAL_BLOCKS = [...HEADINGS, '[role~="heading"]', 'table', 'pre', 'code', 'nav', 'header', 'footer'];
const GRAPHICS = ['svg', 'math', 'ruby'];
const BOOK_SPACED = ':is(' + [...SPECIAL_BLOCKS, 'figure', ...GRAPHICS].join(', ') + ')';
const CAPTION = ':is(figcaption, [role~="caption"])';
const SPECIAL_IN_CAPTIONS = ':is(' + [...SPECIAL_BLOCKS, ...GRAPHICS].join(', ') + ')';
const PROSE_SPACING = `:is(body, body *):not(${BOOK_SPACED} *), :is(${CAPTION}, ${CAPTION} *):not(${SPECIAL_IN_CAPTIONS} *)`;
const BOOK_LEADING_ROOTS = `${BOOK_SPACED}:not(${BOOK_SPACED} *), ${CAPTION} ${SPECIAL_IN_CAPTIONS}:not(${SPECIAL_IN_CAPTIONS} *)`;
const BODY_TEXT = 'body *:not(' + [...HEADINGS, ...HEADINGS.map((heading) => heading + ' *'), OWN].join(', ') + ')';

// A heading can inherit any of these from a wrapper that subsequently takes
// the owner's alignment. Centered and end-aligned ancestors already keep
// their original alignment through OWN_ALIGNMENT.
const HEADING_ALIGNMENT_CSS = ['start', 'left', '-webkit-left', 'justify']
  .map(value => `:where([${OWN_ALIGNMENT}="${value}"]) { text-align: ${value} !important; }\n`)
  .join('');

/**
 * Appearance as CSS, for a Document whose own body text is `bodyTextSize`
 * pixels, or `PLAIN_BODY_TEXT_SIZE` while that is not known.
 *
 * **The size is one percentage over everything the Document set**, through
 * `text-size-adjust` rather than `font-size`. Measured on the iOS 27.0 simulator
 * inside the reader's own section documents (ADR 0030): it multiplies em, rem,
 * px and keyword sizes alike, so the body text lands on the owner's size and a
 * heading, a note or a chapter badge keeps its proportion to it. A root
 * `font-size` reaches only what is sized relative to the root, and a keyword such
 * as `x-small` is not.
 *
 * **On every element, not only the root.** A Document's own
 * `body { -webkit-text-size-adjust: 100% }` beat a root-only rule and left its
 * text at its own size. WebKit 330675 can reapply the factor to inherited
 * sizes. On affected engines pinBookFontSizes gives each element its own
 * measured input before the first paint and after Appearance changes.
 *
 * **The Text Alignment is one rule, over body text only** (ADR 0034). It is set
 * on every element inside the body, for the reason the font is, except a
 * heading and what is inside one, and an element carrying `OWN_ALIGNMENT` —
 * which the program puts on whatever the Document itself centres or sets to the
 * right, before this stylesheet reaches that document. Justifying everything
 * instead would be wrong in the most visible place: a one-line centred title
 * *is* the last line of its block, which justification sets flush left, so
 * every chapter title would move to the margin.
 *
 * **The Margins are one rule, on the body alone** (ADR 0056). epub.js's
 * scrolled `Contents.size()` writes `padding: 0 <width / 12>px` and `margin: 0`
 * on each section's `body` as inline styles, and an inline style without
 * `!important` loses to this one, so the owner's padding replaces the twelfth.
 * The body's side margins go to 0 as well, so a Document that declares its own
 * with `!important` still does not add to the owner's. Remove book indents
 * separately controls the indents and paragraph gaps inside the body.
 *
 * Line Spacing adds a unitless line-height on prose. Original omits the rule.
 * The font is looked up in
 * `READING_FONTS` rather than interpolated, the size is arithmetic on two
 * numbers, the margins are a number found in `MARGINS`, and the alignment is
 * one of two words written here — so nothing an
 * owner could type reaches a stylesheet, and in particular **nothing here can
 * declare `user-select`**, which silently stops `::highlight()` from painting
 * (see `SELECTABLE`). That is asserted in `test/renderer/appearance.test.ts`
 * rather than left to care.
 *
 * `!important` because an EPUB's own stylesheet is loaded into the same document
 * and is as entitled to these properties as this is; the owner's choice is the
 * later word and has to win.
 */
export function appearanceCss(appearance: Appearance, bodyTextSize?: number | null): string {
  const size = isPixelSize(appearance.size) ? appearance.size : PLAIN_BODY_TEXT_SIZE;
  const body = isPixelSize(bodyTextSize) ? bodyTextSize : PLAIN_BODY_TEXT_SIZE;
  const scaled = Math.min(MAX_PERCENT, Math.max(MIN_PERCENT, (size / body) * 100));
  const percent = String(Math.round(scaled * 10_000) / 10_000) + '%';
  let css =
    'html, body, body * { -webkit-text-size-adjust: ' + percent + ' !important; }\n' +
    'html, body, body * { text-size-adjust: ' + percent + ' !important; }\n';
  const font = READING_FONTS.find((one) => one.id === appearance.font);
  // The descendants too, and not only the two roots: `font-family` inherits, so a
  // Document that names a face on an element holding its text — a `p`, a `div`, a
  // `span` — would keep that face wherever it named one.
  if (font) css += 'html, body, body * { font-family: ' + font.stack + ' !important; }\n';
  const spacing = readLineSpacing(appearance.lineSpacing);
  if (spacing !== 'original') {
    // The figure keeps its own leading. Its text caption starts a fresh run of
    // prose, including an independently sized figure number or credit (#425).
    css += `${CAPTION} { --openreader-book-leading: initial; }\n` +
      `${PROSE_SPACING} { line-height: var(--openreader-book-leading, ${spacing}) !important; }\n`;
  }
  // Anything that is not `left` is the default, so a value from a settings file
  // this build does not know still lays the book out the way a new one would.
  const align = appearance.textAlignment === 'left' ? 'start' : 'justify';
  css += BODY_TEXT + ' { text-align: ' + align + ' !important; }\n' + HEADING_ALIGNMENT_CSS;
  // A number from the ladder or the default, so a settings file cannot put
  // anything else into the rule.
  const margins = marginCssValue(appearance);
  css +=
    'body { margin-left: 0 !important; margin-right: 0 !important; ' +
    'padding-left: ' + margins + ' !important; padding-right: ' + margins + ' !important; }\n';
  return appearance.removeBookIndents ? css + REMOVE_BOOK_INDENTS_CSS : css;
}

/** Light or dark, once the owner's setting and the system's have been resolved into one (`settings.ts`'s `resolveTheme`). */
export type ReadingScheme = 'light' | 'dark';

/** The page under a dark theme. Near-black rather than black, and a text that is not pure white: an unrelieved #000/#fff pair is what makes a long reading tiring. */
const DARK_PAGE = '#111114';
const DARK_TEXT = '#e6e6ea';

/**
 * The theme as CSS for the document, or the empty string under a light theme.
 *
 * **Dark repaints the page; light leaves it alone, and the asymmetry is the
 * decision** (`docs/design/0022`). Dark is a demand the room makes — a white page
 * at two in the morning — and it has to win over whatever the publisher chose.
 * Light is the absence of that demand, so a book that ships cream, or ships its
 * own dark design, keeps it, exactly as the Appearance sheet's "follow the
 * document" does.
 *
 * Two rules, and it cannot produce a third: there is
 * no value here that comes from anything the owner typed — the argument is one of
 * two words — so, as with `appearanceCss`, **nothing here can declare
 * `user-select`**, which silently stops `::highlight()` from painting. That is
 * asserted in `test/renderer/rules.test.ts` rather than left to care.
 *
 * `background-color: transparent` on the descendants and not only a page colour:
 * a book that sets a white background on its own paragraphs would otherwise show
 * white blocks on a dark page. `color` on the descendants for the same reason
 * `appearanceCss` sets the font there — it inherits, so a rule on the two roots
 * alone is beaten by any book with `p { color: … }` of its own.
 *
 * **What it cannot do, stated rather than discovered:** an image carries its own
 * colours and is not touched, so a diagram on a white background still glares;
 * and a book that uses colour to *mean* something loses that meaning, because
 * every colour it set becomes one colour. Both are in `docs/design/0022`.
 *
 * **No `::highlight()` rule, and that is #118.** The sentence and the word are
 * marked in the owner's Highlight Colours under either theme (`highlightCss`),
 * the same colours on both pages, so the dark page no longer overrides them with
 * its own blue (#69's `#434665` and `#4456de` are now the Blue preset, at
 * amber's opacities). The word's letters still keep the page's own `DARK_TEXT`:
 * `highlightCss` declares no `color`, so the spoken word is marked rather than
 * recoloured.
 */
export function themeCss(scheme: ReadingScheme): string {
  if (scheme !== 'dark') return '';
  return (
    'html, body { background-color: ' + DARK_PAGE + ' !important; color: ' + DARK_TEXT + ' !important; }\n' +
    'body * { color: ' + DARK_TEXT + ' !important; background-color: transparent !important; }\n'
  );
}

/**
 * The theme `<Reader>` is handed: `@epubjs-react-native/core`'s own default, rule
 * for rule, with the page transparent instead of `#fff` (#27, ADR 0043).
 *
 * **The library colours the WebView itself with `body.background`**, and
 * react-native-webview makes a WKWebView whose colour is not opaque draw no
 * background of its own. So wherever no section is drawn — the page before the
 * first one is displayed, below a short document, the gap a fast fling outruns —
 * what shows is the reader's own view behind the WebView, `INK.page`, which is the
 * dark page under the dark theme and `#ffffff` under the light one, and follows a
 * live change of theme. With the library's `#fff` it was a white flash on every
 * open and in every long fling, measured on the owner's own book.
 *
 * The library also registers this theme into every section, and it does so before
 * the program is installed — it injects the program only once the first section
 * has been displayed. So the first section's page is transparent too until
 * `themeCss` reaches it, rather than white.
 *
 * **Every other rule is the library's, unchanged**, including its black text: the
 * light theme looks exactly as it did, since the page behind is the same white.
 * `test/renderer/rules.test.ts` compares this against the installed package.
 */
export const READER_THEME: Record<string, Record<string, string>> = {
  body: { background: 'transparent' },
  span: { color: '#000 !important' },
  p: { color: '#000 !important' },
  li: { color: '#000 !important' },
  h1: { color: '#000 !important' },
  a: { color: '#000 !important', 'pointer-events': 'auto', cursor: 'pointer' },
  '::selection': { background: 'lightskyblue' },
};

/**
 * **`user-select: none` stops `::highlight()` painting, silently.** Measured on a
 * device, 2026-09-19, and written down nowhere else.
 *
 * `@epubjs-react-native/core`'s template calls `rendition.themes.default({ body:
 * { 'user-select': 'none', '-webkit-user-select': 'none', '-webkit-touch-callout':
 * 'none', … } })` whenever `enableSelection` is false — which is its default, and
 * the app's. WebKit paints a custom highlight through the same machinery it paints
 * a selection with, so text the document has declared unselectable gets no
 * highlight geometry and nothing is drawn.
 *
 * Nothing about it looks like a failure. `CSS.highlights` accepts the `Highlight`,
 * `::highlight()` parses into `cssRules`, the `Range` is over exactly the right
 * word, the registry reports the right size, and the page stays blank. The same
 * `Highlight` in a sibling iframe without the rule paints immediately; that pair of
 * screenshots is how this was found, after the DOM, the CFIs, the coordinate chain,
 * the multi-column layout and the iframe's sandbox had each been eliminated.
 *
 * So the highlighter declares the selectability its own highlight requires, with
 * `!important` because the library's declarations carry no weight of their own and
 * because this stylesheet is appended after them. `-webkit-touch-callout: none`
 * stays: it is the property that actually suppresses the iOS long-press menu, which
 * is what `enableSelection: false` was buying. What it does not restore is the
 * whole of that setting — text becomes selectable by long-press again — and that
 * is the right trade, because the highlight is why the app exists (ADR 0005) and
 * ADR 0001 raised the deployment floor to 17.2 to have it.
 */
const SELECTABLE =
  'html, body, body * {\n' +
  '  -webkit-user-select: text !important;\n' +
  '  user-select: text !important;\n' +
  '  -webkit-touch-callout: none !important;\n' +
  '}\n';

/**
 * The stylesheet the program installs in each rendered section: `SELECTABLE`,
 * then the owner's **Highlight Colours** (#118), the same under either theme.
 *
 * Each level is one `background-color`, its colour at its opacity through
 * `rgba()` (`highlight-colours.ts`). The colours are read through
 * `readHighlightColours` first and `rgba` writes only numbers, so nothing a
 * settings file holds can become a declaration of its own, and in particular
 * nothing here can declare `user-select`. No `color` is declared, so the spoken
 * word keeps the page's own letters under either theme (#69).
 *
 * The word paints over the sentence because it is registered second
 * (`registryFor`), not because of the order of these rules; at 0 it is a
 * reading marked by the sentence alone.
 */
export function highlightCss(colours: HighlightColours): string {
  const { sentence, word } = readHighlightColours(colours);
  return (
    SELECTABLE +
    '::highlight(' + UTTERANCE_HIGHLIGHT + ') { background-color: ' + rgba(sentence) + '; }\n' +
    '::highlight(' + WORD_HIGHLIGHT + ') { background-color: ' + rgba(word) + '; }\n' +
    '[data-or-mixed-text]::highlight(' + UTTERANCE_HIGHLIGHT + '), [data-or-mixed-text]::highlight(' + WORD_HIGHLIGHT + ') { background-color: transparent; }\n'
  );
}

/**
 * U+2028 LINE SEPARATOR and U+2029 PARAGRAPH SEPARATOR.
 *
 * Written by code point rather than as characters or as escapes, so that this
 * file cannot contain one of the things it exists to remove.
 */
const JS_LINE_TERMINATORS = new RegExp('[' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');

/**
 * One message, as JavaScript to evaluate.
 *
 * `U+2028` and `U+2029` are legal in a JSON string and are line terminators in
 * JavaScript, so a book containing either would end the statement halfway
 * through. `JSON.stringify` leaves them alone; this does not.
 */
export function highlightCall(message: HighlightMessage): string {
  const payload = JSON.stringify(message).replace(
    JS_LINE_TERMINATORS,
    (found) => '\\u' + found.charCodeAt(0).toString(16),
  );
  return 'window.' + HIGHLIGHTER + ' && window.' + HIGHLIGHTER + '(' + payload + '); true;';
}

/**
 * The program, ready for `injectJavascript`.
 *
 * Idempotent: injected twice, the second call does nothing, because
 * `@epubjs-react-native/core` injects `injectedJavascript` from its `onReady`
 * handler and a book that reports ready twice would otherwise get two loops.
 */
export function highlighterSource(
  appearance: Appearance = DEFAULT_APPEARANCE,
  scheme: ReadingScheme = 'light',
  /**
   * The Document's own body text size, when it has been measured before; null
   * when it has not, which makes the program measure it (ADR 0030). The default
   * is for a program that lays nothing out for the owner to read — the download
   * indexer's — and so has nothing to measure for.
   */
  bodyTextSize: number | null = PLAIN_BODY_TEXT_SIZE,
  /**
   * Debug Mode (ADR 0054, #113): splice in `renderer-log.ts`, whose lines
   * about epub.js reach the Debug Log. False leaves the program exactly as it
   * is without it, so a build without Debug Mode cannot post one of them.
   */
  debugMode: boolean = false,
): string {
  const constants =
    'var WORD = ' + JSON.stringify(WORD_HIGHLIGHT) + ';\n' +
    'var UTTERANCE = ' + JSON.stringify(UTTERANCE_HIGHLIGHT) + ';\n' +
    'var BLOCKS = ' + JSON.stringify(BLOCKS_MESSAGE) + ';\n' +
    'var DOCUMENT = ' + JSON.stringify(DOCUMENT_MESSAGE) + ';\n' +
    'var DOCUMENT_LINK = ' + JSON.stringify(DOCUMENT_LINK_MESSAGE) + ';\n' +
    'var TAP = ' + JSON.stringify(TAP_MESSAGE) + ';\n' +
    'var EXPANSION_FAILED = ' + JSON.stringify(EXPANSION_FAILED_MESSAGE) + ';\n' +
    'var SELECTION = ' + JSON.stringify(SELECTION_MESSAGE) + ';\n' +
    'var FOLLOWING = ' + JSON.stringify(FOLLOWING_STATE_MESSAGE) + ';\n' +
    'var PROBLEM = ' + JSON.stringify(PROBLEM_MESSAGE) + ';\n' +
    /* SELECTABLE and the Highlight Colours (#118). A `var` the 'highlight'
       message reassigns, as APPEARANCE below is, and baked in so a book opens
       marked in the owner's colours. */
    'var wordPaints = ' + (appearance.highlight.word.opacity > 0) + ';\n' +
    'var sentencePaints = ' + (appearance.highlight.sentence.opacity > 0) + ';\n' +
    'var CSS_TEXT = ' + JSON.stringify(highlightCss(appearance.highlight)) + ';\n' +
    /* The one that changes while the document is open, which is why it is a `var`
       the Appearance message reassigns rather than another constant. The owner's
       choice is baked in here as well as sent, so a book opened with an override
       already set is laid out that way on its first paint instead of reflowing
       once the message arrives. */
    'var APPEARANCE = ' + JSON.stringify(appearanceCss(appearance, bodyTextSize)) + ';\n' +
    /* Whether each section's characters are still being counted by size, which
       they are until the bridge has decided the Document's body text size and
       says so ('measured'). A Document measured on an earlier open starts with
       the answer baked into APPEARANCE above and is never counted again. */
    'var MEASURE = ' + String(bodyTextSize === null) + ';\n' +
    /* Where a section's count stops: at the text node that reaches this many
       characters. Enough for a page of prose to outvote its headings, and a bound
       on what a very long section can cost the frame it renders on. */
    'var COUNT_LIMIT = 5000;\n' +
    /* The other one that changes while the document is open, and baked in for the
       same reason: a book opened under a dark theme is painted dark on its first
       paint rather than flashing white until the message lands. */
    'var THEME = ' + JSON.stringify(themeCss(scheme)) + ';\n' +
    'var SETTLE_FRAMES = 60;\n' +
    /* Where the line being spoken is held while the page follows, as a share of
       the visible page's height from its top: the Line Position (CONTEXT.md,
       ADR 0050). The middle until the 'following' message says otherwise. */
    'var LINE_POSITION = ' + BAKED_LINE_POSITION + ';\n' +
    /* And how the page moves to keep it there: 'line', a line at a time, or
       'continuous' (#71). By line until the 'following' message says otherwise. */
    'var SCROLLING = ' + JSON.stringify(BAKED_SCROLLING) + ';\n' +
    /* How the page moves to it: glideLeft, sameLine, glides, lineLead and
       driftVelocity, from glide.ts, where the tests run the same text. */
    GLIDE_SOURCE +
    'var STYLE_ID = "openreader-highlight";\n' +
    /* The mark a Document's own centred and right-aligned lines get, and the
       computed values that earn it (ADR 0034). APPEARANCE excludes by the same
       name, so both halves are written from one constant. */
    'var OWN_ALIGNMENT = ' + JSON.stringify(OWN_ALIGNMENT) + ';\n' +
    'var OWN_ALIGNMENTS = ' + JSON.stringify(Object.fromEntries(OWN_ALIGNMENTS.map((value) => [value, 1]))) + ';\n';

  return `(function () {
  if (window.${HIGHLIGHTER}) return true;

${constants}
  function post(message) {
    var bridge = window.ReactNativeWebView;
    if (bridge && bridge.postMessage) bridge.postMessage(JSON.stringify(message));
  }

  /* Reported once per Utterance: a highlight that could not be drawn is worth
     saying out loud, and saying it sixty times a second is not. */
  function report(detail) {
    var utterance = state ? state.utterance : -1;
    if (state) {
      if (state.reported) return;
      state.reported = true;
    }
    post({ type: PROBLEM, utterance: utterance, detail: detail });
  }

  if (typeof rendition === 'undefined' || !rendition) {
    post({ type: PROBLEM, utterance: -1, detail: 'the highlighter was installed before epub.js had a rendition' });
    return true;
  }

  // The package is ready even when the library is still loading the Cover
  // before it sends metadata. Use the same declaration in both Readers (#875).
  var declaredLanguage = String(book.package && book.package.metadata && book.package.metadata.language || '').trim();

  /* Block id -> { text, cfi, section }. **What survives a render, and nothing
     else.**

     epub.js replaces a section's document as the reader moves through the book —
     under 'scrolled-continuous' several are alive at once and the manager
     destroys the ones that scroll out of reach — so a remembered text node,
     element or Contents is a reference into a document that may already have lost
     its browsing context. \`isConnected\` does not say so: a detached document still
     owns its nodes and they still report themselves connected to it. The question
     it cannot answer is \`ownerDocument.defaultView\`, and the answer to *that*
     was how this file once built a correct Range in a dead document and painted
     nothing while looking right from the inside.

     So the durable record is text and a CFI — which is what ADR 0008 already
     committed this project to as the thing that identifies a place — and the DOM
     is resolved against the live document at paint time. */
  var blocks = new Map();
  /* The other half: document -> (Block id -> the walked Block, with the text nodes
     its offsets index into). Keyed by the document, so a document epub.js has
     replaced is simply not in here and the next paint walks the live one instead
     of trusting a dead one. Walked once per document, not once per word. */
  var maps = new WeakMap();
  var sectionAnchors = new WeakMap();
  /* Spine index -> the ids it contributed, so re-rendering a section replaces
     its Blocks instead of accumulating them. */
  var bySection = new Map();
  /* Spine items epub.js has been asked for by renderAhead. \`bySection\` is the
     durable half of the same question and cannot answer it alone: it is written
     when the Blocks are reported, which is after the render, so a second Clip cue
     arriving in between would ask for the same section again. */
  var asked = new Set();
  /* The document the two highlights are registered in, so they can be taken out
     of it when the reading moves to another section. */
  var installed = null;
  var registries = new WeakMap();
  /* Each DOM Range a highlight holds -> the element of the Block it was built
     from, so that put() can repaint that Block when the Range is taken out again
     (#35). Keyed weakly by the Range, so it lives exactly as long as the Range
     does, and the element is in the Range's own document; put() still asks that
     document for its defaultView before it repaints anything. */
  var owners = new WeakMap();
  var mixedOwners = new WeakSet();
  var bareRanges = new WeakMap();
  var state = null;
  var frame = 0;
  /* How much of the bottom of the scroll container the player is covering, in CSS
     pixels, from the 'inset' message. Zero until it says otherwise, which is the
     geometry that was true before ADR 0020's player existed. See visibleOf(). */
  var covered = 0;
  /* The open player's own height, without the notes it shows (the 'inset'
     message's openPx, #71): what the line position is measured above, so that a
     note and the player collapsing move nothing. Zero until the open player has
     been measured, and \`covered\` stands in. See lineAt(). */
  var openPlayer = 0;

  /* The navigation bar over the top of the scroll container, from the 'bar'
     message (#67, ADR 0048): what it covers now, zero while it is hidden, and its
     height whether or not it is shown. The first is the centring's, the way
     \`covered\` is; the second is the space kept above the document and at the
     top of every place epub.js lands on. See reserve(). */
  var barCovered = 0;
  var barReserved = 0;
  /* The lowest spine item on the page, from the last sweep. The only thing the
     resize recovery has to aim at; see the resize handler. */
  var onScreen = null;
  /* The owner has moved the page away from the reading, and it stays where they
     put it: Browsing (CONTEXT.md, #52), the player's M (#71). Set by a Contents
     row, playing or paused (the 'browse' message, #107), by a link in the
     Document that epub.js follows (#191, see linkFollowed), and by a finger
     dragging the page. Cleared by a highlight that is revealed — Play's first
     cue, a tapped sentence, a skip or a place from another device — by M (the
     'return' message), by collapsing during speech ('followOnly'), and by itself
     at a sentence that begins, while the reading plays, with its first line on
     the visible page ('speak' with \`recover\`): Zotero-TTS's rule, ADR 0050.

     Otherwise nothing brings the reading back: not the next sentence, not the
     reading's own section arriving, and not an Appearance change. Measured on
     2026-09-23 at 23:30 before it existed: a display of the section after the
     reading's re-rendered the reading's section as its neighbour, attach()
     centred the paused sentence as it arrived (a scroll of -7,424 px, from
     centreOnce), and epub.js then trimmed away the section the owner had asked
     for.

     Written only through setBrowsing(), which tells the player when it changes. */
  var browsing = false;
  var savedMarks = [];
  var savedRanges = new WeakMap();
  var savedLayers = new WeakMap();
  var palette = ${JSON.stringify(HIGHLIGHT_PALETTE)};
  var svgNamespace = 'http://www.w3.org/2000/svg';

  // Measure just the selected text. A Range across elements also returns boxes
  // for whole paragraphs and inline elements, including their unselected space.
  function savedTextParts(range) {
    var parts = [];
    function visit(node) {
      if (node.nodeType === 3) {
        var start = node === range.startContainer ? range.startOffset : 0;
        var end = node === range.endContainer ? range.endOffset : node.length;
        if (end > start && !range.comparePoint(node, start) && !range.comparePoint(node, end)) {
          parts.push({ node: node, start: start, end: end });
        }
      } else {
        for (var child = node.firstChild; child; child = child.nextSibling) visit(child);
      }
    }
    visit(range.commonAncestorContainer);
    return parts;
  }

  function paintSurface(doc, attribute, blend) {
    var svg = doc.createElementNS(svgNamespace, 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    // Append after the EPUB body. Existing CFI child indexes, text nodes,
    // selection handles and the section's flow all continue to belong to it.
    svg.setAttribute(attribute, '');
    doc.documentElement.appendChild(svg);
    applyPaintStyle(svg, blend);
    return svg;
  }

  function applyPaintStyle(svg, blend) {
    var z = blend ? 2147483646 : 2147483647;
    svg.setAttribute('style', 'position:absolute!important;top:0!important;left:0!important;width:1px!important;height:1px!important;overflow:visible!important;pointer-events:none!important;z-index:' + z + '!important;mix-blend-mode:' + (blend ? (THEME ? 'lighten' : 'darken') : 'normal') + '!important;');
  }

  function createPaintLayer(doc, attribute, refresh) {
    var svg = paintSurface(doc, attribute, true);
    function reflow() {
      if (!layer.frame) layer.frame = window.requestAnimationFrame(function () {
        layer.frame = 0;
        if (doc.defaultView && svg.parentNode) refresh();
      });
    }
    var observer = new doc.defaultView.ResizeObserver(reflow);
    observer.observe(doc.body);
    doc.fonts.addEventListener('loadingdone', reflow);
    doc.addEventListener('load', reflow, true);
    // The overlay is outside the table's scroll container. Scroll events
    // on an element do not bubble, so track its movement in capture.
    var tables = markdownPage(doc) && attribute === 'data-or-saved';
    function tableScrolled(event) {
      if (tableOf(event.target)) reflow();
    }
    if (tables) doc.addEventListener('scroll', tableScrolled, true);
    var layer = { svg: svg, frame: 0, dispose: function () {
      observer.disconnect();
      doc.fonts.removeEventListener('loadingdone', reflow);
      doc.removeEventListener('load', reflow, true);
      if (tables) doc.removeEventListener('scroll', tableScrolled, true);
      if (layer.frame) window.cancelAnimationFrame(layer.frame);
      svg.parentNode.removeChild(svg);
    } };
    return layer;
  }

  // Sweep in Document order. Touching endpoints share no characters.
  function joinedRanges(entries) {
    var groups = [];
    entries.sort(function (a, b) { return a.range.compareBoundaryPoints(0, b.range); });
    entries.forEach(function (entry) {
      var group = groups[groups.length - 1];
      var r = entry.range;
      if (group) {
        var shared = r.cloneRange();
        if (group.range.comparePoint(r.endContainer, r.endOffset) > 0) {
          shared.setEnd(group.range.endContainer, group.range.endOffset);
        }
        if (shared.toString().length) {
          if (group.range.comparePoint(r.endContainer, r.endOffset) > 0) group.range.setEnd(r.endContainer, r.endOffset);
          group.entries.push(entry);
          return;
        }
      }
      groups.push({ range: r.cloneRange(), entries: [entry] });
    });
    return groups;
  }

  // WebKit inserts rendered line and paragraph breaks in Selection.toString().
  // Restore both ends, including the direction of a backwards selection.
  function renderedExcerpt(contents, range) {
    var doc = contents.document;
    var selection = doc.getSelection();
    var anchor = selection.anchorNode, focus = selection.focusNode;
    var a = selection.anchorOffset, f = selection.focusOffset;
    if (selection.rangeCount && contents.cfiFromRange(selection.getRangeAt(0)) === contents.cfiFromRange(range)) {
      return selection.toString();
    }
    try {
      selection.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
      return selection.toString();
    } finally {
      if (anchor && focus) {
        selection.setBaseAndExtent(anchor, a, focus, f);
        if (lookupSelection && selectionDoc === doc && selection.rangeCount &&
            contents.cfiFromRange(selection.getRangeAt(0)) === lookupSelection.cfi) {
          restoredSelection = { document: doc, cfi: lookupSelection.cfi };
        }
      } else selection.removeAllRanges();
    }
  }

  function measuredGroup(contents, group) {
    var r = group.range, doc = contents.document;
    var first = selectionOffsetOf(doc, r.startContainer, r.startOffset);
    var last = selectionOffsetOf(doc, r.endContainer, r.endOffset);
    if (!first || !last) throw new Error('highlight endpoints are unavailable');
    var raw = r.toString().trim(), text = renderedExcerpt(contents, r);
    var cfi = contents.cfiFromRange(r);
    var recovered = selectionRange(contents, cfi);
    if (!recovered || r.compareBoundaryPoints(0, recovered) || r.compareBoundaryPoints(2, recovered)) {
      throw new Error('combined highlight did not resolve to its endpoints');
    }
    return { passage: { section: contents.sectionIndex, cfi: cfi, text: text, rangeText: raw === text ? undefined : raw,
      block: Number(first.block.split('.')[1]), offset: first.offset, endBlock: Number(last.block.split('.')[1]) },
      members: group.entries.filter(function (entry) { return entry.mark; }).map(function (entry) {
        return { id: entry.mark.id, cfi: entry.mark.cfi };
      }) };
  }

  // Resolve the numeric path, then require the same ID at the recovered
  // endpoints before accepting the text, which may occur twice (#607).
  function selectionPath(cfi) {
    return cfi.replace(${HIGHLIGHT_CFI_ASSERTION}, function (assertion) {
      return ${CFI_DELIMITER}.test(assertion) ? '' : assertion;
    });
  }
  function selectionRange(contents, cfi) {
    var path = selectionPath(cfi);
    var range = contents.range(path);
    if (path !== cfi && range && contents.cfiFromRange(range) !== cfi) return null;
    return range;
  }

  function verifiedSavedRange(contents, cfi, text) {
    var r = selectionRange(contents, cfi);
    return r && !r.collapsed && r.toString().trim() === text ? r : null;
  }

  function measureHighlight(message) {
    var groups = [];
    try {
      var p = message.passage, contents = liveContents(p.section);
      var r = verifiedSavedRange(contents, p.cfi, p.rangeText == null ? p.text.trim() : p.rangeText);
      if (!r) throw new Error('selected passage is unavailable');
      var entries = message.marks.map(function (mark) {
        var range = verifiedSavedRange(contents, mark.cfi, mark.text);
        if (!range) throw new Error('an existing highlight could not be located');
        return { mark: mark, range: range };
      });
      var selection = { range: r };
      var group = joinedRanges(entries.concat(selection)).find(function (g) { return g.entries.includes(selection); });
      groups.push(group.entries.length === 1 ? { passage: p, members: [] } : measuredGroup(contents, group));
    } catch (error) { report('could not measure the saved passage: ' + error); }
    post({ type: 'openreader:highlight-groups', request: message.request, groups: groups });
  }

  function drawSaved(contents) {
    var doc = contents.document;
    if (!doc || !doc.defaultView) return;
    var live = [];
    savedMarks.forEach(function (mark) {
      if (mark.section !== contents.sectionIndex || !palette[mark.colour]) return;
      try {
        var range = verifiedSavedRange(contents, mark.cfi, mark.text);
        if (!range) return;
        live.push({ mark: mark, range: range, parts: savedTextParts(range) });
      } catch (_) { /* An unresolved excerpt remains in the saved list. */ }
    });
    if (live.length > 1) {
      var groups = [];
      joinedRanges(live.slice()).forEach(function (group) {
        if (group.entries.length < 2) return;
        try { groups.push(measuredGroup(contents, group)); }
        catch (error) { report('could not join old highlights: ' + error); }
      });
      if (groups.length) post({ type: 'openreader:highlight-groups', groups: groups });
    }
    savedRanges.set(doc, live);
    var layer = savedLayers.get(doc);
    if (!live.length) {
      if (layer) {
        layer.lines.parentNode.removeChild(layer.lines);
        layer.dispose();
      }
      savedLayers.delete(doc);
      return;
    }
    if (!layer) {
      layer = createPaintLayer(doc, 'data-or-saved', function () { updateSavedSpeech(doc, true); });
      // The translucent fills blend with the page to keep the letters legible.
      // Draw the thin lines above both paint layers in the swatches' exact colours.
      layer.lines = paintSurface(doc, 'data-or-saved-lines', false);
      savedLayers.set(doc, layer);
    }
    var svg = layer.svg;
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    while (layer.lines.firstChild) layer.lines.removeChild(layer.lines.firstChild);
    live.forEach(function (one) {
      one.group = doc.createElementNS(svgNamespace, 'g');
      one.group.setAttribute('data-mark', String(one.mark.id));
      svg.appendChild(one.group);
      one.lines = doc.createElementNS(svgNamespace, 'g');
      layer.lines.appendChild(one.lines);
    });
    updateSavedSpeech(doc, true);
  }

  // The Reading retains its two CSS Highlights. Saved marks use ordinary
  // rectangles, including the underline for the part covered by speech (#377).
  function updateSavedSpeech(doc, layoutChanged) {
    var layer = savedLayers.get(doc);
    if (!layer) return;
    var registry = registries.get(doc);
    var spoken = registry && (sentencePaints ? registry.utterance : wordPaints ? registry.word : null);
    var svg = layer.svg;
    if (layoutChanged) applyPaintStyle(svg, true);
    var origin;
    savedRanges.get(doc).forEach(function (one) {
      var pieces = [];
      one.parts.forEach(function (part) {
        var cursor = part.start;
        if (spoken) spoken.forEach(function (speech) {
          if (cursor >= part.end || speech.comparePoint(part.node, cursor) > 0 || speech.comparePoint(part.node, part.end) < 0) return;
          var from = speech.startContainer === part.node ? Math.max(cursor, speech.startOffset) : cursor;
          var to = speech.endContainer === part.node ? Math.min(part.end, speech.endOffset) : part.end;
          if (to <= from) return;
          if (from > cursor) pieces.push([part.node, cursor, from, false]);
          pieces.push([part.node, from, to, true]);
          cursor = to;
        });
        if (cursor < part.end) pieces.push([part.node, cursor, part.end, false]);
      });
      // A cue outside this mark needs no layout read or DOM write.
      var previous = one.pieces;
      if (!layoutChanged && previous && pieces.length === previous.length && pieces.every(function (p, i) {
        return p[0] === previous[i][0] && p[1] === previous[i][1] && p[2] === previous[i][2] && p[3] === previous[i][3];
      })) return;
      one.pieces = pieces;
      if (!origin) origin = svg.getBoundingClientRect();
      var group = one.group;
      while (group.firstChild) group.removeChild(group.firstChild);
      while (one.lines.firstChild) one.lines.removeChild(one.lines.firstChild);
      var range = doc.createRange();
      var colour = 'color-mix(in srgb,' + palette[one.mark.colour] + ' 40%,' + (THEME ? '${DARK_PAGE}' : '#fff') + ')';
      var lastBox, visibleWidth;
      pieces.forEach(function (piece) {
        range.setStart(piece[0], piece[1]);
        range.setEnd(piece[0], piece[2]);
        var table = tableOf(piece[0]);
        var clip = table && table.getBoundingClientRect();
        Array.from(range.getClientRects()).forEach(function (box) {
          if (!box.width || !box.height) return;
          var left = clip ? Math.max(box.left, clip.left) : box.left;
          var right = clip ? Math.min(box.right, clip.right) : box.left + box.width;
          // The Note fold belongs to the end of the selection, never to
          // the edge where a column disappeared from view.
          lastBox = clip && (right < box.right || right <= left) ? null : box;
          visibleWidth = clip ? right - left : Infinity;
          if (right <= left) return;
          var rect = doc.createElementNS(svgNamespace, 'rect');
          rect.setAttribute('x', String(left - origin.left));
          rect.setAttribute('y', String((piece[3] ? box.bottom - 1 : box.top) - origin.top));
          rect.setAttribute('width', String(clip ? visibleWidth : box.width));
          rect.setAttribute('height', String(piece[3] ? 1 : box.height));
          rect.setAttribute('style', 'pointer-events:none!important;stroke:none!important;fill:' +
            (piece[3] ? palette[one.mark.colour] : colour) + '!important');
          (piece[3] ? one.lines : group).appendChild(rect);
        });
      });
      if (one.mark.hasNote && lastBox) {
        var right = lastBox.left + lastBox.width - origin.left;
        var top = lastBox.top - origin.top;
        var flap = Math.min(visibleWidth, ${NOTE_FOLD.maxSize}, lastBox.height * ${NOTE_FOLD.lineHeightFraction});
        var cutout = doc.createElementNS(svgNamespace, 'path');
        cutout.setAttribute('d', 'M' + (right - flap) + ' ' + top + 'h' + flap + 'v' + flap + 'Z');
        cutout.setAttribute('style', 'pointer-events:none!important;stroke:none!important;fill:' + (THEME ? '${DARK_PAGE}' : '#fff') + '!important');
        group.appendChild(cutout);
        var fold = doc.createElementNS(svgNamespace, 'path');
        fold.setAttribute('data-note-fold', '');
        fold.setAttribute('d', 'M' + (right - flap) + ' ' + top + 'l' + flap + ' ' + flap + 'h-' + flap + 'Z');
        fold.setAttribute('style', 'pointer-events:none!important;stroke:none!important;fill:' + palette[one.mark.colour] + '!important');
        group.appendChild(fold);
      }
    });
  }
  var lookupEnabled = false;
  var lookupGeneration = 0;
  var lookupHeld = false;
  var lookupKeepBrowsing = false;
  var beforeLookupBrowsing = false;
  var lookupTop = null;
  var browsedDuringLookup = false;
  var selectionDoc = null;
  // The lookup's range belongs to its task, not an iframe resize destroys.
  // Ephemeral only: this is not a Reading Position and never crosses the bridge.
  var lookupSelection = null;
  var selectionSession = 0;
  var selectionEnds = null;
  var pressedAwayFromHandles = null;
  function rememberEnds(range) {
    selectionEnds = { start: range.startContainer, startOffset: range.startOffset,
      end: range.endContainer, endOffset: range.endOffset };
  }
  var lookupResize = null;
  // Only genuine selection can grant ownership. BODY after iframe destruction
  // is an OS/resize blur, never permission to acquire a new focus owner.
  var lookupFocus = null;
  var restoredSelection = null;
  var selectionTimer = null;
  var selectionTouching = false;
  var selectionPending = false;
  var suppressTapUntil = 0;
  var lookupWords = null;

  /* Native word boundaries in Safari, where the selection lives, not Hermes.
     Count only until a second word: no character/drag-history heuristic for CJK.
     Segmenter separates hyphenated compounds; an adjacent single hyphen or
     apostrophe joins those parts, but spaces, em dashes and punctuation do not. */
  function multipleLookupWords(text) {
    if (!lookupWords) lookupWords = new Intl.Segmenter(undefined, { granularity: 'word' });
    var parts = lookupWords.segment(text)[Symbol.iterator]();
    var next;
    var end = -1;
    while (!(next = parts.next()).done) {
      var part = next.value;
      if (!part.isWordLike) continue;
      if (end >= 0 && !/^[-'’‐‑]$/.test(text.slice(end, part.index))) return true;
      end = part.index + part.segment.length;
    }
    return false;
  }

  function selected(doc) {
    var selection = doc && doc.getSelection ? doc.getSelection() : null;
    return selection && !selection.isCollapsed ? selection.toString() : '';
  }
  function holdForLookup() {
    if (lookupHeld) return;
    beforeLookupBrowsing = browsing;
    browsedDuringLookup = false;
    var stage = scroller();
    lookupTop = stage ? stage.scrollTop : null;
    lookupHeld = true;
    setBrowsing(true);
    halt();
  }
  function lookupReadingFocus(doc) {
    var active = doc.activeElement;
    return !active || ((active === doc.body || active === doc.documentElement) && !active.isContentEditable);
  }
  function cancelLookupRestore() {
    lookupResize = null;
    lookupFocus = null;
  }
  function lookupFocusChanged(event) {
    if (!lookupFocus) return;
    var doc = event.currentTarget;
    var target = event.target;
    if (doc === document && (target === lookupFocus.frame || target === doc.body || target === doc.documentElement)) return;
    if (doc === lookupFocus.document && (target === doc.body || target === doc.documentElement) && lookupReadingFocus(doc)) return;
    cancelLookupRestore();
  }
  /* Count every contact, including one that scrolls, selects text or misses a
     Block. Only consecutive contacts can be a pair. Keep the page's event
     time so a busy app receiving two queued messages cannot shorten the gap. */
  var doubleTap = false;
  var directInput = false;
  var contactSequence = 0;
  var sentenceTouch = null;
  function contactStarted(event) {
    cancelLookupRestore();
    if (event.type === 'pointerdown' && event.pointerType !== 'mouse') return;
    contactSequence++;
    directInput = event.type === 'touchstart';
    var point = directInput && event.touches && event.touches.length === 1 && event.touches[0];
    var table = point && tableOf(event.target);
    tableGesture = table && table.scrollWidth > table.clientWidth
      ? { x: point.screenX, y: point.screenY, horizontal: false } : null;
    sentenceTouch = doubleTap && point && event.isTrusted !== false
      ? { time: event.timeStamp, id: point.identifier, x: point.screenX, y: point.screenY }
      : null;
  }
  function listenForPageInput(doc) {
    doc.addEventListener('focusin', lookupFocusChanged, true);
    doc.addEventListener('pointerdown', contactStarted, { capture: true, passive: true });
    doc.addEventListener('touchstart', contactStarted, { capture: true, passive: true });
    doc.addEventListener('wheel', contactStarted, { capture: true, passive: true });
    doc.addEventListener('keydown', contactStarted, true);
    doc.addEventListener('beforeinput', cancelLookupRestore, true);
  }
  function rememberLookupSelection(doc, text, multipleWords, expanding) {
    lookupSelection = null;
    cancelLookupRestore();
    var selection = doc.getSelection();
    if (!selection || !selection.rangeCount) return;
    var contents = rendition.getContents().find(function (item) { return item.document === doc; });
    if (!contents) return;
    try {
      var range = selection.getRangeAt(0);
      var cfi = contents.cfiFromRange(range);
      var newPress = pressedAwayFromHandles !== null && pressedAwayFromHandles !== cfi;
      if (newPress || expanding) pressedAwayFromHandles = null;
      // A handle keeps one endpoint anchored. Pressing the text can share that
      // endpoint too, e.g. selecting all of a word with a saved prefix.
      var anchored = selectionEnds &&
        ((range.startContainer === selectionEnds.start && range.startOffset === selectionEnds.startOffset) ||
         (range.endContainer === selectionEnds.end && range.endOffset === selectionEnds.endOffset));
      if (!expanding && (newPress || !anchored)) selectionSession++;
      rememberEnds(range);
      lookupSelection = {
        section: contents.sectionIndex, cfi: cfi,
        text: text, multipleWords: multipleWords,
        backward: selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset
      };
      var first = selectionOffsetOf(doc, range.startContainer, range.startOffset);
      var last = selectionOffsetOf(doc, range.endContainer, range.endOffset);
      if (first && last) {
        var inside = null;
        (savedRanges.get(doc) || []).forEach(function (one) {
          if (one.range.comparePoint(range.startContainer, range.startOffset) === 0 &&
              one.range.comparePoint(range.endContainer, range.endOffset) === 0) inside = one.mark.id;
        });
        var bounds = range.getBoundingClientRect();
        var frameTop = doc.defaultView.frameElement.getBoundingClientRect().top;
        var rangeText = range.toString().trim();
        lookupSelection.location = { section: contents.sectionIndex, cfi: lookupSelection.cfi,
          text: text, rangeText: rangeText === text ? undefined : rangeText,
          block: Number(first.block.split('.')[1]), endBlock: Number(last.block.split('.')[1]),
          offset: first.offset, inside: inside, top: frameTop + bounds.top, bottom: frameTop + bounds.bottom };
      }
      // Capture while the selecting iframe still exists, not at manager.resize:
      // the OS can already have blurred it by the time that observer runs.
      var frame = doc.defaultView && doc.defaultView.frameElement;
      if (frame && frame.isConnected && frame.ownerDocument === document && frame.contentDocument === doc &&
          document.activeElement === frame && doc.hasFocus() && lookupReadingFocus(doc)) {
        lookupFocus = { document: doc, frame: frame };
        lookupSelection.visible = visibleLookupRange(doc, frame, range);
      }
    } catch (error) {
      report('could not capture the lookup selection: ' + error);
    }
  }
  function postSelection(text, multipleWords, selecting, tappedMark) {
    selectionPending = selecting;
    suppressTapUntil = Date.now() + 700;
    post({ type: SELECTION, generation: lookupGeneration, text: text, multipleWords: multipleWords, selecting: selecting,
      session: selectionSession, tappedMark: tappedMark, location: lookupSelection ? lookupSelection.location : undefined });
  }
  function emitSelection(doc, selecting) {
    if (!lookupEnabled) return;
    var text = selected(doc);
    if (!text) return;
    holdForLookup();
    selectionDoc = doc;
    var multipleWords = multipleLookupWords(text);
    rememberLookupSelection(doc, text, multipleWords);
    postSelection(text, multipleWords, selecting);
  }
  // The original finger release can settle while its document is gone. Finish
  // that same selection, not a new request caused by restoring its geometry.
  function finishSelection() {
    selectionTimer = null;
    pressedAwayFromHandles = null;
    if (!lookupEnabled || !lookupHeld) return;
    if (lookupSelection) postSelection(lookupSelection.text, lookupSelection.multipleWords, false);
    else if (selectionDoc) emitSelection(selectionDoc, false);
  }
  function isRestoredSelection(doc) {
    if (!restoredSelection || restoredSelection.document !== doc) return false;
    var selection = doc.getSelection();
    if (!selection || !selection.rangeCount) return false;
    var contents = rendition.getContents().find(function (item) { return item.document === doc; });
    try {
      return contents && contents.cfiFromRange(selection.getRangeAt(0)) === restoredSelection.cfi;
    } catch (_) {
      // A guard must never swallow a genuine new selection it cannot identify.
      return false;
    }
  }
  function lookupFocusAvailable(doc, owner) {
    var frame = doc.defaultView && doc.defaultView.frameElement;
    var active = document.activeElement;
    return lookupReadingFocus(doc) && (!active || active === document.body || active === document.documentElement ||
      active === frame || (owner && lookupFocus === owner && active === owner.frame));
  }
  function visibleLookupRange(doc, frame, range) {
    if (!frame || !frame.isConnected || frame.ownerDocument !== document || frame.contentDocument !== doc ||
        !frame.getClientRects().length || doc.visibilityState !== 'visible') return false;
    var style = window.getComputedStyle(frame);
    if (style.visibility !== 'visible' || style.display === 'none') return false;
    var stage = scroller();
    if (!stage) return false;
    var viewport = stage.getBoundingClientRect();
    var bounds = frame.getBoundingClientRect();
    var top = Math.max(bounds.top, viewport.top + barCovered);
    var bottom = Math.min(bounds.bottom, viewport.bottom - covered);
    var left = Math.max(bounds.left, viewport.left);
    var right = Math.min(bounds.right, viewport.right);
    if (right <= left || bottom <= top) return false;
    return Array.from(range.getClientRects()).some(function (rect) {
      return rect.width > 0 && rect.height > 0 && bounds.top + rect.top < bottom && bounds.top + rect.bottom > top &&
        bounds.left + rect.left < right && bounds.left + rect.right > left;
    });
  }
  function restoreLookupFocus(resize, doc, range) {
    var owner = resize.focus;
    if (!owner || lookupFocus !== owner || !lookupEnabled || !lookupHeld || lookupSelection !== resize.selection ||
        document.visibilityState !== 'visible' || !lookupFocusAvailable(doc, owner)) return;
    var frame = doc.defaultView && doc.defaultView.frameElement;
    if (!visibleLookupRange(doc, frame, range)) {
      lookupFocus = null;
      return;
    }
    // Transfer only this lookup's original ownership to its replacement. The
    // focus event must recognise the new frame; no range or scroll is changed.
    lookupFocus = { document: doc, frame: frame };
    if (!doc.hasFocus() || document.activeElement !== frame) frame.focus({ preventScroll: true });
    if (!doc.hasFocus() || !lookupReadingFocus(doc)) lookupFocus = null;
  }
  // Preserve the upper Browsing line whenever the selection still fits.
  // If the shorter window would cut off a previously visible selection,
  // settle on that range in the already displayed section instead (#757).
  function keepLookupInView(anchor, contents, range) {
    var stage = scroller();
    var frame = contents.document.defaultView.frameElement;
    if (!stage || !frame || !frame.isConnected || frame.contentDocument !== contents.document ||
        !frame.getClientRects().length || window.getComputedStyle(frame).visibility !== 'visible') return;
    var bounds = frame.getBoundingClientRect();
    var viewport = stage.getBoundingClientRect();
    var height = viewport.bottom - covered - viewport.top - barCovered;
    var rect = range.getBoundingClientRect();
    if (height <= 0 || bounds.top >= viewport.bottom || bounds.bottom <= viewport.top ||
        rect.top < 0 || rect.bottom > bounds.height || !rect.height) return;
    var start = contents.locationOf(anchor.cfi).top;
    if (rect.top < start - 1 || rect.bottom > start + height + 1) {
      anchor.cfi = selectionPath(lookupSelection.cfi);
      // Leave a line above the first handle where the selected passage fits.
      anchor.gap = Math.max(0, Math.min(height - rect.height, range.getClientRects()[0].height));
    }
  }
  function restoreLookupSelection(resize, anchor) {
    if (!resize || lookupResize !== resize || !lookupEnabled || !lookupHeld || lookupSelection !== resize.selection) return;
    lookupResize = null;
    var saved = resize.selection;
    var contents = rendition.getContents().find(function (item) { return item.sectionIndex === saved.section; });
    // Never display the selected section instead of the owner's Browsing
    // passage. An offscreen section can legitimately have been trimmed (#193).
    if (!contents) return;
    // Selection itself can affect editing focus. Refuse a new owner BEFORE
    // mutating the range as well as before the conditional focus repair.
    if (document.visibilityState !== 'visible' || !lookupFocusAvailable(contents.document, resize.focus)) {
      lookupFocus = null;
      return;
    }
    try {
      var range = selectionRange(contents, saved.cfi);
      if (!range || range.collapsed || contents.cfiFromRange(range) !== saved.cfi) throw new Error('lookup range did not round-trip');
      var selection = contents.document.getSelection();
      if (!selection) return;
      selectionDoc = contents.document;
      // Set the guard BEFORE changing Selection: an event can be queued or
      // delivered immediately. Match the CFI, not merely repeated word text.
      restoredSelection = { document: selectionDoc, cfi: saved.cfi };
      selection.setBaseAndExtent(
        saved.backward ? range.endContainer : range.startContainer, saved.backward ? range.endOffset : range.startOffset,
        saved.backward ? range.startContainer : range.endContainer, saved.backward ? range.startOffset : range.endOffset
      );
      rememberEnds(range);
      if (anchor && resizeAnchor === anchor && saved.visible && resize.focus && lookupFocus === resize.focus &&
          anchor.section === saved.section) keepLookupInView(anchor, contents, range);
      return function () { restoreLookupFocus(resize, contents.document, range); };
    } catch (error) {
      report('could not restore the lookup selection: ' + error);
    }
  }
  function expandLookupSelection(from, to, request) {
    if (!lookupHeld || !lookupSelection || lookupSelection.cfi !== from) {
      post({ type: EXPANSION_FAILED, request: request });
      return;
    }
    try {
      var contents = rendition.getContents().find(function (item) { return item.document === selectionDoc; });
      if (!contents) throw new Error('the selected chapter is no longer visible');
      var range = selectionRange(contents, to);
      var selection = selectionDoc.getSelection();
      if (!range || range.collapsed || !selection || !selection.rangeCount ||
          contents.cfiFromRange(selection.getRangeAt(0)) !== from || contents.cfiFromRange(range) !== to) {
        throw new Error('the selected passage has changed');
      }
      clearTimeout(selectionTimer);
      restoredSelection = { document: selectionDoc, cfi: to };
      selection.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
      var text = selected(selectionDoc);
      var multiple = multipleLookupWords(text);
      rememberLookupSelection(selectionDoc, text, multiple, true);
      postSelection(text, multiple, false);
    } catch {
      // The chapter can be gone. Retire these handles without announcing
      // the word again as a fresh lookup or another automatic expansion.
      clearTimeout(selectionTimer);
      selectionPending = false;
      selectionSession++;
      post({ type: EXPANSION_FAILED, request: request });
    }
  }
  function selectionChanged(event) {
    if (!lookupEnabled) return;
    var doc = event.currentTarget;
    var text = selected(doc);
    if (!text && selectionTouching) selectionEnds = null;
    if (!text || isRestoredSelection(doc)) return;
    restoredSelection = null;
    clearTimeout(selectionTimer);
    emitSelection(doc, true);
    if (!selectionTouching) selectionTimer = setTimeout(finishSelection, 180);
  }
  function noteLookupPress(doc, point) {
    pressedAwayFromHandles = null;
    if (!point || !lookupSelection || doc !== selectionDoc) return;
    var selection = doc.getSelection();
    if (!selection || !selection.rangeCount) return;
    var range = selection.getRangeAt(0);
    // Collapsed carets locate the logical ends even for wrapped or bidi text.
    var start = range.cloneRange();
    var end = range.cloneRange();
    start.setEnd(range.startContainer, range.startOffset);
    end.setStart(range.endContainer, range.endOffset);
    var a = start.getBoundingClientRect(), b = end.getBoundingClientRect();
    if (!a.height || !b.height) return;
    // Allow a fingertip around either outward-facing dot and along its caret.
    // Text beside a caret, halfway down the line, still starts a word lookup.
    var x = point.clientX, y = point.clientY;
    var atStart = Math.abs(x - a.left) <= 22 && y >= a.top - 22 && y <= a.bottom &&
      (y <= a.top + 4 || Math.abs(x - a.left) <= 3);
    var atEnd = Math.abs(x - b.right) <= 22 && y >= b.top && y <= b.bottom + 22 &&
      (y >= b.bottom - 4 || Math.abs(x - b.right) <= 3);
    if (!atStart && !atEnd) pressedAwayFromHandles = lookupSelection.cfi;
  }
  function selectionStarted(event) {
    selectionTouching = true;
    clearTimeout(selectionTimer);
    noteLookupPress(event.currentTarget, event.touches && event.touches[0]);
  }
  function selectionEnded(event) {
    if (sentenceTouch) finishSentenceTouch(event);
    releaseSelection();
  }
  // The DOM and the native wrapper can both report the release. Later touches
  // on the page or Drawer do not start another lookup for a settled range.
  function releaseSelection() {
    selectionTouching = false;
    if (!lookupEnabled || !selectionPending) return;
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(finishSelection, 180);
  }
  function lookupScrolled(stage) {
    return stage && lookupTop !== null && Math.abs(stage.scrollTop - lookupTop) > DRAG_PX;
  }
  function closeLookup(resumeFollow) {
    clearTimeout(selectionTimer);
    selectionPending = false;
    selectionTouching = false;
    lookupSelection = null;
    selectionEnds = null;
    pressedAwayFromHandles = null;
    cancelLookupRestore();
    restoredSelection = null;
    if (!lookupHeld) return;
    lookupHeld = false;
    // A previously paused reader can browse above the Drawer. Keep M available
    // on close. A resumed Reading releases Browsing with its first cue (#590).
    if (!resumeFollow && (browsedDuringLookup || lookupScrolled(scroller()))) beforeLookupBrowsing = true;
    lookupTop = null;
    setBrowsing(beforeLookupBrowsing);
    lookupKeepBrowsing = beforeLookupBrowsing;
    /* A section epub.js has destroyed since the word was selected answers
       getSelection() with null (measured in WebKit, #193): there is then
       nothing to clear, and the rest of the close must still run. */
    var selection = selectionDoc && selectionDoc.getSelection ? selectionDoc.getSelection() : null;
    if (selection) selection.removeAllRanges();
    selectionDoc = null;
    suppressTapUntil = Date.now() + 400;
    if (resumeFollow && !browsing && state) {
      state.placed = new WeakSet();
      follow(showUtterance());
    }
  }
  /* Whether the player has last been told the page follows the reading: what
     setBrowsing() compares against, so that the message crosses only on a
     change. The program starts following, and so does the player. */
  var announced = true;
  /* The player is collapsed during speech and the page only follows (#71): no finger moves it
     and none starts Browsing. See the 'followOnly' message. */
  var followOnly = false;
  var linksAsText = false;
  /* Tap Lock protects the sentence selected for speech (#423). */
  var tapLock = false;
  /* What a tap the lock kept from acting leaves behind, given what it would
     have done: nothing here, and a \`[renderer]\` line where Debug Mode's
     splice replaces it (rendererLogSplice(), #336). */
  var lockedTap = function () {};
  /* The scroll container's overflow as epub.js had set it before the page was
     locked, to be given back when it is unlocked, or null while it is not
     locked; see lockPage(). */
  var unlockedOverflow = null;
  /* The line the page last brought to the line position (ADR 0050), as lineOf()
     describes it, or null. A word on another line is what moves the page. */
  var followed = null;
  /* The glide under way, or null: what it aims at, how far it had to go and
     when it began. See bring(). */
  var glide = null;
  var glideFrame = 0;
  /* Continuous (#71): what the page is drifting towards — a line, and how far
     past the line position the spoken word's place along it carries that line
     — with the page's speed, the fraction of a pixel it has yet to move, and the
     last frame. Null in By line, and before the first word. See drift(). */
  var drifting = null;
  var driftFrame = 0;
  /* One frame at 60 Hz, which is what a glide's first frame counts as. */
  var FRAME_MS = 1000 / 60;
  /* The touch that may be dragging the page, where it first moved, and where
     the page was scrolled to then. */
  var touchId = null;
  var touchY = null;
  var touchTop = null;
  /* Whether the gesture on the page has had two fingers on it: a pinch, which
     does nothing here (#79). Set by the second finger, and cleared only by the
     first finger of the next gesture. See landed. */
  var pinched = false;
  /* Further than a tap's jitter: a finger that moves this far is not tapping. */
  var DRAG_PX = 10;

  /* ---- the walk: a rendered section as Blocks ---- */

  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, HEAD: 1, LINK: 1, META: 1, TITLE: 1, RT: 1, RP: 1 };
  var HEADING = { H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1 };
  var PARAGRAPH = { P: 1, LI: 1, DD: 1, DT: 1, BLOCKQUOTE: 1, DIV: 1, TD: 1, TH: 1, PRE: 1, FIGCAPTION: 1 };
  /* A <br> is a line inside a Block, not a Block boundary: verse marked up with
     <br> is one unit, verse marked up a line to a <p> is not, and rejoin.ts is
     what puts the second kind back together. What the walk does with the line
     it draws is in visit(). */
  var INLINE = { BR: 1, WBR: 1 };
  /* What a reader takes one at a time: a list item, a definition-list entry, a
     table cell (#184). Each Block reports the one it sits in, and rejoin.ts
     never reads two of them as one sentence. The tag is not enough on its own:
     in <li><p>lower cost</p></li> the Block is the <p>. */
  var ITEM = { LI: 1, DD: 1, DT: 1, TD: 1, TH: 1 };

  /* Whether an element is taken out of the line it sits in: floated, or
     positioned absolutely. WebKit then computes \`display: block\` for it,
     whatever it was declared (CSS 2.1 section 9.7, measured on a floated span in
     #189), so its \`display\` cannot say whether it was ever a Block. */
  function outOfFlow(style) {
    var floated = String(style.cssFloat || style.getPropertyValue('float') || 'none');
    var position = String(style.position || '');
    return floated !== 'none' || position === 'absolute' || position === 'fixed';
  }

  /* The heading can own several CSS Blocks and its fragment can be in any of them. */
  function headingOf(element) {
    while (element && element.nodeType === 1) {
      if (HEADING[element.tagName.toUpperCase()]) return element;
      element = element.parentNode;
    }
    return null;
  }

  function roleOf(element) {
    if (headingOf(element)) return 'heading';
    var tag = element && element.tagName ? element.tagName.toUpperCase() : '';
    if (PARAGRAPH[tag]) return 'paragraph';
    return 'other';
  }

  function markdownPage(doc) {
    return doc.body?.getAttribute?.('data-or-markdown') === '2' ||
      doc.documentElement?.getAttribute?.('data-or-markdown') === '2';
  }

  function tableOf(node) {
    if (!node || !node.ownerDocument || !markdownPage(node.ownerDocument)) return null;
    for (var at = node; at; at = at.parentNode) {
      if (at.nodeType === 1 && /(^|\\s)or-table-scroll(\\s|$)/.test(at.getAttribute('class') || '')) return at;
    }
    return null;
  }

  // A silent passage still has a CFI. Retain its place among the spoken
  // Blocks for Saved Highlight ordering and chapter membership only.
  var silentPlaces = new WeakMap();

  function walk(contents) {
    var win = contents.window;
    var markdown = markdownPage(contents.document);
    // Several silent passages can share a Block. Keep their width in selection
    // coordinates only, including before the first spoken text (#981).
    var silentLengths = [];
    var found = [];
    var open = null;
    /* The items of this section, numbered as the walk enters them. */
    var items = 0;

    /* A floated or positioned box belongs to its line when another part of
       that line carries in-flow text. Look through inline wrappers on both
       sides of a drop cap, but never use the letters inside positioned boxes
       themselves as evidence. A group of positioned lines stays separate.
       Results live for this walk so another rendering can use different CSS. */
    var runningText = new WeakMap();
    function hasRunningText(container) {
      if (runningText.has(container)) return runningText.get(container);
      var children = container.childNodes;
      var foundText = false;
      for (var i = 0; i < children.length && !foundText; i++) {
        var child = children[i];
        if (child.nodeType === 3) {
          foundText = /\\S/.test(child.data);
        } else if (child.nodeType === 1 && !SKIP[String(child.tagName).toUpperCase()]) {
          var style = win.getComputedStyle(child);
          var display = String(style.display || '');
          if (inlineDisplay(display) && !outOfFlow(style)) foundText = hasRunningText(child);
        }
      }
      runningText.set(container, foundText);
      return foundText;
    }

    function inlineDisplay(display) {
      return display.lastIndexOf('inline', 0) === 0 || display === 'contents' || display.lastIndexOf('ruby', 0) === 0;
    }

    function close() {
      if (open && /\\S/.test(open.text)) found.push(open);
      open = null;
    }

    function appendText(node, text, owner, item) {
      if (!text.length) return;
      if (!open) open = { element: owner, text: '', parts: [], item: item, broken: false };
      // Keep words on either side of a <br> apart (#192). No text node
      // holds the newline and trimmed ranges never start or end on it.
      if (open.broken) {
        open.broken = false;
        if (/\\S$/.test(open.text) && /^\\S/.test(text)) open.text += '\\n';
      }
      // Text nodes keep their verbatim offsets. An element represents a
      // whole formula, even when its spoken form has a different length.
      var part = { node: node, at: open.text.length, len: text.length };
      if (markdown && silentLengths[found.length]) part.silentBefore = silentLengths[found.length];
      open.parts.push(part);
      open.text += text;
    }

    /* \`item\` is the number of the list item or cell the node is in, or null. */
    function visit(node, owner, item, line) {
      if (node.nodeType === 3) {
        appendText(node, node.data, owner, item);
        return;
      }
      if (node.nodeType !== 1) return;
      var tag = node.tagName ? node.tagName.toUpperCase() : '';
      if (SKIP[tag]) return;
      if (tag === 'BR') {
        if (!open || win.getComputedStyle(node).display === 'none') return;
        open.broken = true;
        if (roleOf(owner) === 'paragraph') {
          if (!open.lineBreaks) open.lineBreaks = [];
          open.lineBreaks.push(open.text.length);
        }
        return;
      }
      var style = INLINE[tag] ? null : win.getComputedStyle(node);
      var display = style ? String(style.display || '') : 'inline';
      if (display === 'none') return;
      /* What a Block is, the document decides — CONTEXT.md says "a run of text the
         document itself presents as one unit", and that is \`display\`, not a tag
         allowlist: an EPUB is as likely to lay its paragraphs out in <div>s as in
         <p>s and only its own stylesheet knows. Anything that computes to nothing
         is treated as a Block, because welding two Blocks the document presents
         apart is a lie about the document (rejoin.ts) while splitting one is only
         a pause in the wrong place. */
      var positioned = !!style && outOfFlow(style);
      var inline = inlineDisplay(display) || (positioned && hasRunningText(line));
      if (markdown && node.getAttribute('data-or-silent') === 'true') {
        if (!inline) close();
        var previous = open || found[found.length - 1];
        var ordinal = open ? found.length : Math.max(0, found.length - 1);
        var skipped = silentLengths[ordinal] || 0;
        silentPlaces.set(node, { block: contents.sectionIndex + '.' + ordinal, offset: skipped + (previous ? previous.text.length : 0) });
        silentLengths[ordinal] = skipped + node.textContent.length;
        return;
      }
      if (markdown && tag === 'SPAN' && node.hasAttribute('data-or-speech')) {
        appendText(node, node.getAttribute('data-or-speech'), owner, item);
        return;
      }
      var children = node.childNodes;
      var i;
      if (inline) {
        if (tag === 'IMG') {
          var label = (node.getAttribute('aria-label') || '').trim();
          var alt = (node.getAttribute('alt') || '').trim();
          // Zotero omits filename-like alt text but always uses an explicit accessible label.
          var path = !/\\s/.test(alt) && (/^(?:https?|file|data):/i.test(alt) ||
            /[\\\\/]/.test(alt) || /\\.(?:png|jpe?g|gif|svg|webp|bmp|tiff?|avif)$/i.test(alt));
          var description = label || (path ? '' : alt);
          if (description) {
            if (!open) open = { element: owner, text: '', parts: [], item: item, broken: false };
            if (!open.images) open.images = [];
            open.images.push({ at: open.text.length, text: description });
          }
        }
        /* A float or an atomic inline box lays out its own contents. */
        var innerLine = positioned || display.indexOf('inline-') === 0 ? node : line;
        // A floated capital can be followed by source indentation inside its
        // word (#484). Report the boundary without changing any DOM offsets.
        var initial = positioned && style.cssFloat && style.cssFloat !== 'none' &&
          (!open || /^\\s*["'“‘(]?$/.test(open.text)) &&
          /^(P|DIV|BLOCKQUOTE)$/.test(owner.tagName.toUpperCase()) && !headingOf(owner);
        for (i = 0; i < children.length; i++) visit(children[i], owner, item, innerLine);
        if (initial && open && open.element === owner && /^\\s*["'“‘(]?[A-Z]$/.test(open.text)) {
          open.dropCapEnd = open.text.length;
        }
        return;
      }
      close();
      if (node.parentNode === owner && !outOfFlow(style)) mixedOwners.add(owner);
      var within = ITEM[tag] || display === 'list-item' || display === 'table-cell' ? items++ : item;
      for (i = 0; i < children.length; i++) visit(children[i], node, within, node);
      close();
    }

    var body = contents.document.body;
    if (body) visit(body, body, null, body);
    close();
    return found;
  }

  /* A Block's item as it is reported: absent outside any list item or cell. */
  function itemOf(block) {
    return block.item === null ? undefined : block.item;
  }

  /* ---- where a Contents entry starts (#212, #190, #167) ---- */

  /* The one rule, for the Reading's Contents, the Lock Screen and a Download's
     chapters alike: an entry starts at the first Block whose first text lies
     inside its containing heading (or the anchor itself) or after it. That places an id on the heading, an
     empty <a id> or a <span id> inside the heading (#190), an anchor before the
     heading and an id on a <div> around the chapter. A heading that holds its
     anchor is the chapter's first Block; a paragraph whose text begins before an
     anchor in its middle is not, and the entry starts at the Block after it.
     compareDocumentPosition answers FOLLOWING (4) for a node after the anchor
     and for one inside it (CONTAINED_BY is given with FOLLOWING). Past every
     Block, the entry starts at the end: found.length.

     A binary search: the Blocks are in document order, so their first texts
     are too, and once one lies inside the anchor or after it every later one
     does. A section of thousands of Blocks with every chapter's anchor in it
     asks a dozen comparisons per anchor rather than thousands. */
  function anchorBlock(found, anchor) {
    var start = headingOf(anchor) || anchor;
    var low = 0;
    var high = found.length;
    while (low < high) {
      var middle = (low + high) >> 1;
      var first = firstText(found[middle]);
      if (first && (start.compareDocumentPosition(first) & 4)) high = middle;
      else low = middle + 1;
    }
    return low;
  }

  /* A Block's first text node with something in it: the white space a source
     file puts before a heading's anchor is not where the heading starts. */
  function firstText(block) {
    for (var i = 0; i < block.parts.length; i++) {
      var node = block.parts[i].node;
      if (node.nodeType === 1 || /\\S/.test(node.data)) return node;
    }
    return block.parts.length ? block.parts[0].node : null;
  }

  /* A fragment as the app spells it (fragmentOf in core/document/contents.ts):
     decoded, and as written when it does not decode. */
  function decodedFragment(written) {
    try {
      return decodeURIComponent(written);
    } catch (error) {
      return written;
    }
  }

  /* Every fragment the Document's Contents names, once per program: the page
     reports where each starts in every section it lays out, and the app finds a
     row's own among them by its spine item. Null until epub.js has the
     navigation, which book.ready waits for before anything is displayed. */
  var contentsFragments = null;
  function fragmentsOfContents() {
    if (contentsFragments) return contentsFragments;
    var toc = book && book.navigation && book.navigation.toc;
    if (!toc) return null;
    var seen = new Set();
    var list = [];
    (function visit(items) {
      for (var i = 0; items && i < items.length; i++) {
        var item = items[i];
        if (!item) continue;
        var href = String(item.href || '');
        var hash = href.indexOf('#');
        var fragment = hash < 0 ? '' : decodedFragment(href.slice(hash + 1));
        if (fragment && !seen.has(fragment)) {
          seen.add(fragment);
          list.push(fragment);
        }
        visit(item.subitems);
      }
    })(toc);
    contentsFragments = list;
    return list;
  }

  /* Where each Contents fragment found in this section starts, as [fragment,
     Block ordinal] pairs; undefined when the Contents names no fragment at all,
     which is every book whose chapters each have a file of their own, so their
     Blocks messages carry nothing new. A fragment not found here is left out:
     it is another file's, or the Document lacks it (#167). */
  function anchorsOf(doc, found) {
    var fragments = fragmentsOfContents();
    if (!fragments || !fragments.length) return undefined;
    var anchors = [];
    for (var i = 0; i < fragments.length; i++) {
      var anchor = doc.getElementById(fragments[i]);
      if (anchor) anchors.push([fragments[i], anchorBlock(found, anchor)]);
    }
    return anchors;
  }

  /* Whether this text is ordinary prose rather than navigation, a heading or
     explicitly identified front matter/notes (#363). Cache the ancestor result:
     a Contents with thousands of nested links must not walk its whole ancestry
     again for each text node. Empty anchors are not links, and neither paragraph
     length nor language decides eligibility. The original alignment is checked
     separately on the text's own element, not an ancestor: a left-aligned
     paragraph inside a centred container is still prose. */
  function bodyTextElement(element, known) {
    var path = [];
    var eligible = true;
    for (var at = element; at && at.nodeType === 1; at = at.parentNode) {
      var cached = known.get(at);
      if (cached !== undefined) {
        eligible = cached;
        break;
      }
      path.push(at);
      var tag = String(at.tagName || '').toUpperCase();
      var type = String(at.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || at.getAttribute('epub:type') || '').toLowerCase();
      var role = String(at.getAttribute('role') || '').toLowerCase();
      if (HEADING[tag] || tag === 'NAV' || tag === 'ASIDE' || tag === 'HEADER' || tag === 'FOOTER' || tag === 'FIGCAPTION' ||
          (tag === 'A' && at.hasAttribute('href')) ||
          /(^|\\s)(toc|landmarks|page-list|loi|lot|titlepage|halftitlepage|copyright-page|cover|dedication|epigraph|footnote|footnotes|endnote|endnotes|rearnote|rearnotes|bibliography|index|colophon)(\\s|$)/.test(type) ||
          /(^|\\s)(heading|navigation|doc-toc|doc-pagelist|doc-cover|doc-dedication|doc-epigraph|doc-footnote|doc-endnote|doc-endnotes|doc-bibliography|doc-index|doc-colophon|doc-credits|doc-pagebreak)(\\s|$)/.test(role)) {
        eligible = false;
        break;
      }
    }
    for (var i = 0; i < path.length; i++) known.set(path[i], eligible);
    return eligible;
  }

  /* This section's eligible prose characters by the size the **Document** set
     them in, for the bridge to decide its body text size from (ADR 0030, #363).
     Navigation and small print must not decide before the first prose arrives.
     Reads only: the walk has
     already found the text nodes, and each costs one computed style of its
     element, cached per element.

     A computed font size already carries the owner's text-size-adjust — measured:
     at 150% a paragraph the Document set at 16px reports 24px — so the percentage
     in effect is divided back out. It is the same on every element, because
     APPEARANCE declares it on every element. What that division leaves is exact
     only up to floating point, and body-text.ts, which is tested, rounds it.

     It stops at the text node that reaches COUNT_LIMIT scanned characters,
     including excluded text: rejecting a long Contents must not turn this into
     a search through the entire section (#17). */
  function sizesOf(contents, found) {
    var win = contents.window;
    var adjust = String(win.getComputedStyle(contents.document.documentElement).getPropertyValue('-webkit-text-size-adjust') || '');
    var factor = /%$/.test(adjust) ? parseFloat(adjust) / 100 : 1;
    if (!(factor > 0)) factor = 1;
    var bySize = new Map();
    var seen = new Map();
    var eligible = new Map();
    var counted = 0;
    for (var i = 0; i < found.length && counted < COUNT_LIMIT; i++) {
      var parts = found[i].parts;
      for (var j = 0; j < parts.length && counted < COUNT_LIMIT; j++) {
        if (parts[j].node.nodeType !== 3) continue;
        var element = parts[j].node.parentElement;
        if (!element) continue;
        var characters = parts[j].node.data.replace(/\\s+/g, '').length;
        if (!characters) continue;
        counted += characters;
        if (!bodyTextElement(element, eligible)) continue;
        var px = seen.get(element);
        if (px === undefined) {
          var style = win.getComputedStyle(element);
          px = element.hasAttribute(OWN_ALIGNMENT) || OWN_ALIGNMENTS[String(style.textAlign || '')] ? 0 : parseFloat(style.fontSize) / factor;
          seen.set(element, px);
        }
        if (!(px > 0)) continue;
        bySize.set(px, (bySize.get(px) || 0) + characters);
      }
    }
    var sizes = [];
    bySize.forEach(function (count, size) { sizes.push([size, count]); });
    return sizes;
  }

  /* The download indexer runs in its own rendition. It uses this exact walk,
     including the publication's computed CSS, rather than a second text parser. */
  window.openreaderOfflineSection = async function(index, navigationPoints, token) {
    try {
      var section = book.spine.get(index);
      await rendition.display(index);
      var contents = rendition.getContents().filter(function(c) { return c.sectionIndex === index; })[0];
      for (var tries = 0; !contents && tries < 100; tries++) {
        await new Promise(function(resolve) { window.setTimeout(resolve, 50); });
        contents = rendition.getContents().filter(function(c) { return c.sectionIndex === index; })[0];
      }
      if (!contents) throw new Error('Chapter ' + (index + 1) + ' did not render.');
      var found = walk(contents);
      var points = [];
      (navigationPoints || []).forEach(function(entry) {
            var fragment = entry.fragment || '';
            var anchor = fragment ? contents.document.getElementById(fragment) : null;
            /* An anchor the Document lacks places nothing (#167): the entry's
               text stays with the entry before it, and the rest of the file is
               still prepared, where throwing here stopped the Download at this
               file at every try. */
            var at = !fragment ? 0 : anchor ? anchorBlock(found, anchor) : null;
            points.push({id:entry.id, title:entry.title, depth:entry.depth, parent:entry.parent, block:at});
      });
      post({type:'openreader:offline-section', token:token, index:index, total:book.spine.length,
        language:declaredLanguage || 'en', points:points,
        blocks:found.map(function(b) { return {text:b.text, role:roleOf(b.element), section:section.href, item:itemOf(b), lineBreaks:b.lineBreaks, dropCapEnd:b.dropCapEnd}; })});
    } catch (error) { post({type:'openreader:offline-error', token:token, detail:String(error)}); }
  };

  /* Which lines the Document placed itself (ADR 0034): every element it centres
     or sets to the right is marked with OWN_ALIGNMENT, and the owner's Text
     Alignment in APPEARANCE passes over what is marked.

     **Read before this program's stylesheet is in the document, and only then.**
     That rule sets text-align on every other element with !important, so once it
     is installed a computed value is the owner's answer and no longer the
     Document's. ensureStyle() calls this on the one branch that creates the
     stylesheet, so it runs exactly once per document, whichever of adopt(),
     restyle() and registryFor() reaches the document first.

     All the reading first, then all the marking: an attribute is a change the
     style engine has to answer before the next computed value, so interleaving
     the two would restyle the section once per element marked.

     Every element inside the body, not only Blocks, because inheritance is
     what carries a centred line down: a paragraph inside a centred division
     computes center without declaring it, and left unmarked it would take the
     owner's rule and leave its division's alignment behind. Not the body
     itself, which the owner's rule never reaches. A nested heading also
     records its alignment before its parent can change it (#257). */
  function markOwnAlignment(doc) {
    var win = doc.defaultView;
    if (!win || !doc.body) return;
    var elements = doc.body.getElementsByTagName('*');
    var own = [];
    for (var i = 0; i < elements.length; i++) {
      var element = elements[i];
      var align = win.getComputedStyle(element).textAlign;
      if (OWN_ALIGNMENTS[align]) own.push([element, '']);
      else if (HEADING[element.tagName.toUpperCase()] && element.parentNode !== doc.body) own.push([element, align]);
    }
    for (var k = 0; k < own.length; k++) own[k][0].setAttribute(OWN_ALIGNMENT, own[k][1]);
  }

  /* A chapter wrapper can hold prose and a heading, and a paragraph can hold
     inline code. The wrapper needs the chosen spacing even when the heading
     or code inherits its leading from that same wrapper. Read the book's
     values with the chosen font, at 100% text adjustment. iOS WebKit includes
     text inflation in a computed pixel length and applies it again to a length
     written back as CSS. At 150%, a 27px heading became 60.75px instead of 40.5px.
     Typed OM preserves a unitless inherited multiple for nested text of a
     different size. Original simply leaves out the rule that uses the values. */
  function preserveBookLeading(doc, sheet) {
    if (!sheet) return;
    var rule = Array.from(sheet.cssRules).find(function (r) { return r.style && r.style.getPropertyValue('line-height'); });
    if (!rule) return;
    var roots = Array.from(doc.querySelectorAll('${BOOK_LEADING_ROOTS}'));
    if (!roots.length) return;
    var override = rule.style.removeProperty('line-height');
    var neutralSize = sheet.insertRule('html, body, body * { -webkit-text-size-adjust: 100% !important; text-size-adjust: 100% !important; }', sheet.cssRules.length);
    try {
      var heights = roots.map(function (el) {
        var typed = el.computedStyleMap && el.computedStyleMap().get('line-height');
        return typed ? String(typed) : doc.defaultView.getComputedStyle(el).lineHeight;
      });
      roots.forEach(function (el, i) { el.style.setProperty('--openreader-book-leading', heights[i]); });
    } finally {
      sheet.deleteRule(neutralSize);
      rule.style.setProperty('line-height', override, 'important');
    }
  }

${FONT_INHERITANCE_SOURCE}
${PARAGRAPH_SPACING_SOURCE}
  // The Document can already own STYLE_ID, even on a paragraph (#870).
  // Only write CSS to a stylesheet created by this program.
  var readerStyles = new WeakMap();
  function ensureStyle(doc) {
    /* One element per document: the ::highlight() rules and the owner's
       Appearance are the same stylesheet because they have to live in the
       document they style and there is no reason for two. Its text is not a
       constant any more — Appearance changes while the book is open — so this
       both creates and updates. Measure original alignment before creating it
       and original leading before applying the chosen spacing. */
    var style = readerStyles.get(doc);
    if (!style) {
      markOwnAlignment(doc);
      style = doc.createElement('style');
      if (!doc.getElementById(STYLE_ID)) style.id = STYLE_ID;
      (doc.head || doc.documentElement).appendChild(style);
      readerStyles.set(doc, style);
    }
    /* Three strings and still one element: SELECTABLE and the owner's Highlight
       Colours, the theme's page, and the owner's Appearance, which declares
       neither a colour nor a highlight and stays the last word on the font and
       the size. No highlight rule is in THEME any more (#118): the owner's
       colours are the same under either theme. */
    var wanted = CSS_TEXT + THEME + APPEARANCE;
    // Also correct the table widths of previously imported Markdown copies.
    if (markdownPage(doc)) wanted += ${JSON.stringify(MARKDOWN_TABLE_CSS)} +
      'span[data-or-link][role="link"] { cursor: pointer; text-decoration: underline; }' +
      '.or-table-scroll { overscroll-behavior-x: contain; }';
    if (style.textContent !== wanted) {
      style.textContent = wanted;
      preserveBookLeading(doc, style.sheet);
      pinBookFontSizes(doc, style.sheet);
      spaceParagraphs(doc, maps.get(doc));
    }
  }

  /* Every section on the page, restyled. Called when Appearance changes; a
     section that renders afterwards gets it from adopt() like any other. */
  function restyle() {
    var list = rendition.getContents();
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].document && list[i].document.defaultView) {
        ensureStyle(list[i].document);
        var registry = registries.get(list[i].document);
        if (registry && registry.mixedLayer) refreshMixedText(registry);
        if (savedLayers.has(list[i].document)) updateSavedSpeech(list[i].document, true);
      }
    }
  }

  /* ---- tapping a word (ADR 0020) ---- */

  /* The tapped point as a text node and an offset into it.

     Two spellings of one operation: caretPositionFromPoint is the standard and
     WebKit ships it, caretRangeFromPoint is WebKit's original name and is what an
     older one has. They answer with the same node and the same offset, so this is
     not a capability check with a second behaviour behind it — it is one behaviour
     with two names, and neither being there is reported rather than swallowed. */
  function caretAt(doc, x, y) {
    if (doc.caretPositionFromPoint) {
      var position = doc.caretPositionFromPoint(x, y);
      return position ? { node: position.offsetNode, offset: position.offset } : null;
    }
    if (doc.caretRangeFromPoint) {
      var range = doc.caretRangeFromPoint(x, y);
      return range ? { node: range.startContainer, offset: range.startOffset } : null;
    }
    report('this WebKit has neither caretPositionFromPoint nor caretRangeFromPoint, so a tap cannot be located');
    return null;
  }

  /* Which walked Block a live text node belongs to, and where in that Block's own
     text the offset lands.

     A linear walk of the document's Blocks rather than a node -> Block index:
     \`parts\` already holds the very nodes the Block's text was built from, a
     reverse map would be a second structure keyed by nodes in a document epub.js
     will replace, and this runs once per tap rather than once per frame. */
  function blockOffsetOf(doc, node, within, selection) {
    var map = maps.get(doc);
    if (!map) return null;
    var answer = null;
    map.forEach(function (found, id) {
      if (answer) return;
      for (var i = 0; i < found.parts.length; i++) {
        var part = found.parts[i];
        if (part.node.nodeType === 1 && part.node.contains(node)) {
          answer = { block: id, offset: part.at + (selection ? part.silentBefore || 0 : 0), element: found.element };
          return;
        }
        if (found.parts[i].node !== node) continue;
        /* Clamped to the part's own length: a caret at the very end of a text node
           reports its length as the offset, which is one past the last character
           and belongs to the next part if there is one. */
        var at = within < found.parts[i].len ? within : found.parts[i].len;
        if (selection) at += part.silentBefore || 0;
        answer = { block: id, offset: found.parts[i].at + at, element: found.element };
        return;
      }
    });
    return answer;
  }

  function selectionOffsetOf(doc, node, within) {
    for (var at = node; at; at = at.parentNode) {
      var place = silentPlaces.get(at);
      if (!place) continue;
      var before = doc.createRange();
      before.setStart(at, 0);
      before.setEnd(node, within);
      return { block: place.block, offset: place.offset + before.toString().length };
    }
    return blockOffsetOf(doc, node, within, true);
  }

  /* Whether the tap actually landed **on** the Block it resolved to.

     This is what makes tapping blank space do nothing, and it is needed because
     the caret hit-test alone does not say so: **caretPositionFromPoint snaps to
     the nearest text** rather than answering null off the text. Measured on the
     device — a click at (2.0, 23.4), in the body's left padding beside the first
     heading, returned a text node in that heading and moved the reading to its
     first Utterance. The design file's whole objection to a gesture in the blank
     is that missing it would move your place in the book, so the blank has to be
     blank.

     The **Block's own box**, and not the character's: a tap between two lines of a
     paragraph, or past the end of a short last line, is inside the paragraph and is
     an ordinary "read from about here". A tap in the margin, or on the empty page
     below the last paragraph, is inside nothing. */
  function inside(element, x, y) {
    if (!element || !element.getBoundingClientRect) return false;
    var box = element.getBoundingClientRect();
    return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  }

  /* WebKit delivered two touches 66 ms apart followed by just one click on
     iOS 27 (#555). In double-tap mode locate each short contact at release.
     Leave the click for links, pictures and Saved Highlights. */
  function movedFromTap(start, point) {
    return !point || point.identifier !== start.id ||
      Math.hypot(point.screenX - start.x, point.screenY - start.y) > DRAG_PX;
  }
  function finishSentenceTouch(event) {
    var start = sentenceTouch;
    sentenceTouch = null;
    if (event.isTrusted === false || event.type !== 'touchend' || event.touches.length || event.timeStamp - start.time > ${DOUBLE_TAP_MS}) return;
    var point = event.changedTouches && event.changedTouches[0];
    if (movedFromTap(start, point)) return;
    var target = point.target;
    if (!target || (target.closest && target.closest('img, svg')) || (!linksAsText && linkOf(target))) return;
    if (lookupEnabled && (selected(event.currentTarget) || tappedHighlight(event.currentTarget, point))) return;
    tapped(point, { sequence: contactSequence, time: start.time });
  }

  /* A tap on the page: report where it landed and let the app decide, because the
     Utterances are on the other side of the bridge (see TapMessage).

     A tap that hit-tests to anything but a text node posts **nothing** — tapping
     blank space does nothing, and in particular it is not a toggle for the
     player's visibility (docs/design/0020). A tap in the gap between two
     paragraphs hit-tests to the element that owns the gap and not to text, which
     is what makes that the ordinary case rather than a special one.

     Native text selection stays enabled for long presses and for painting
     ::highlight() (see this file's header). */
  function tapped(event, touch) {
    if (linkFollowed(event)) return;
    if (doubleTap && directInput && !touch) return;
    if (lookupEnabled && (lookupHeld || Date.now() < suppressTapUntil)) return;
    var node = event.target;
    var doc = node && node.ownerDocument ? node.ownerDocument : null;
    if (!doc || !doc.defaultView) return;
    var caret = caretAt(doc, event.clientX, event.clientY);
    /* nodeType 3 is a text node. An element means the point is over layout that
       holds no text of its own. */
    if (!caret || !caret.node || caret.node.nodeType !== 3) return;
    var place = blockOffsetOf(doc, caret.node, caret.offset);
    if (!place) return;
    if (!inside(place.element, event.clientX, event.clientY)) return;
    /* Under the Tap Lock a tap on the words is nothing (#325). Asked only
       here, once the tap has found the Block it would read, so that what the
       lock kept from reading is said and a tap on blank space, which reads
       nothing anyway, is not (#336). */
    if (tapLock) {
      lockedTap('block ' + place.block);
      return;
    }
    /* The app releases Browsing when it actually chooses a sentence. A first
       tap by itself must leave the page where it is (#555). */
    post({ type: TAP, block: place.block, offset: place.offset, touch: touch });
  }

  // Keep unbound labels as plain text. Destinations never enter CSS.
  var markdownLinks = new Set();
  var sectionHrefs = new WeakMap();
  function bindMarkdownLinks(doc) {
    if (!markdownPage(doc)) return;
    var spans = doc.body.getElementsByTagName('span');
    for (var i = 0; i < spans.length; i++) {
      var span = spans[i];
      var href = span.getAttribute('data-or-link');
      if (!href) continue;
      if (markdownLinks.has(href)) span.setAttribute('role', 'link');
      else span.removeAttribute('role');
    }
  }

  function linkOf(node) {
    for (var at = node; at && at.nodeType === 1; at = at.parentNode) {
      var name = String(at.localName || at.tagName || '').toLowerCase();
      if (name === 'a' && at.hasAttribute('href')) return at;
      if (name === 'span' && markdownLinks.has(at.getAttribute('data-or-link')) && markdownPage(at.ownerDocument)) return at;
    }
    return null;
  }

  // An element's ordinal distinguishes repeated links on a rebuilt page.
  // Adding a new ID would change CFIs used to export Saved Highlights.
  function linkOrigin(link) {
    var doc = link.ownerDocument;
    var id = link.getAttribute('id');
    if (!id || doc.getElementById(id) !== link) {
      var index = Array.prototype.indexOf.call(doc.body.getElementsByTagName('*'), link);
      id = 'or-source-' + index;
      while (doc.getElementById(id)) id += '-';
    }
    return sectionHrefs.get(doc) + '#' + encodeURIComponent(id);
  }

  /* A tap on a link in the Document moves the page and nothing else (#191).

     epub.js's \`onclick\` on the link has run by the time the click reaches
     the document, and has asked epub.js to display the link's target; it
     cancels the click's default but does not stop it, so tapped() hears the
     same click. Taken as a tap as well, it moved the reading to the link's
     sentence, and the page came straight back from the target. The owner's
     rule is a Contents row's (ADR 0044, ADR 0063): Browsing, the reading and
     its position where they were, and the page left at the target until M,
     Play or a tapped sentence brings it back. So what the 'browse' message
     does, and no tap. Without Browsing the next sentence of a playing Reading
     takes the page back from the target, because epub.js's own display leaves
     it following.

     Before tapped()'s lookup guard, because epub.js follows the link whatever
     that guard says. During a lookup the page is already Browsing; the link
     sets the Browsing the lookup's close gives back, so the page stays at
     the link after the Drawer closes.

     With the Player collapsed and Tap Lock off, linkHeld() has kept epub.js from
     following the link, and the click is an ordinary tap. */
  function linkFollowed(event) {
    if (linksAsText || !event.defaultPrevented || !linkOf(event.target)) return false;
    if (lookupHeld) {
      beforeLookupBrowsing = true;
      return true;
    }
    setBrowsing(true);
    halt();
    return true;
  }

  // Composite only solid colours, never an image or a CSS resource from the
  // chapter. The reader's own page shows through transparent sections (ADR 0043).
  function illustrationBackground(picture) {
    var page = THEME ? '${DARK_PAGE}' : '#ffffff';
    if (!window.OffscreenCanvas) return page;
    try {
      var pixel = new window.OffscreenCanvas(1, 1).getContext('2d');
      if (!pixel) return page;
      pixel.globalCompositeOperation = 'destination-over';
      for (var at = picture; at; at = at.parentElement) {
        var style = at.ownerDocument.defaultView.getComputedStyle(at);
        pixel.fillStyle = style.backgroundColor;
        pixel.fillRect(0, 0, 1, 1);
        // An ancestor's opacity applies to the entire group inside it.
        if (Number(style.opacity) < 1) {
          pixel.globalCompositeOperation = 'destination-in';
          pixel.fillStyle = 'rgba(0,0,0,' + style.opacity + ')';
          pixel.fillRect(0, 0, 1, 1);
          pixel.globalCompositeOperation = 'destination-over';
        }
      }
      pixel.fillStyle = page;
      pixel.fillRect(0, 0, 1, 1);
      var rgb = pixel.getImageData(0, 0, 1, 1).data.subarray(0, 3);
      return '#' + Array.from(rgb, function (value) { return value.toString(16).padStart(2, '0'); }).join('');
    } catch {
      return page;
    }
  }

  function embeddedPicture(href) {
    return /^data:[\\t\\n\\f\\r ]*image\\//i.test(href.trim());
  }

  // A single raster can hold several panels. Keep the SVG if its viewport
  // cuts out part of the image, even when there is no explicit clip-path.
  function croppedPicture(svg, image) {
    if (/\\bslice\\b/.test(image.getAttribute('preserveAspectRatio') || '')) return true;
    var box = (svg.getAttribute('viewBox') || '').trim().split(/[\\s,]+/).map(Number);
    if (box.length !== 4 || !(box[2] > 0 && box[3] > 0)) return false;
    function length(name) {
      var raw = image.getAttribute(name) || '0';
      // SVG animated lengths resolve percentages and physical units.
      return isFinite(raw) ? Number(raw) : image[name].baseVal.value;
    }
    var x = length('x'), y = length('y');
    return x < box[0] || y < box[1] || x + length('width') > box[0] + box[2] || y + length('height') > box[1] + box[3];
  }

  function openIllustration(event) {
    var node = event.target;
    if (!node || !node.closest || lookupHeld || Date.now() < suppressTapUntil) return;
    var picture = node.closest('img, svg');
    if (!picture) return;
    var src;
    if (picture.localName === 'img') {
      src = picture.currentSrc || picture.src;
    } else {
      // EPUB covers often wrap a single raster inside an SVG viewport.
      while (picture.ownerSVGElement) picture = picture.ownerSVGElement;
      var images = picture.querySelectorAll('image');
      if (images.length === 1 && !picture.querySelector('path, text, rect, circle, ellipse, polygon, polyline, line, use')) {
        var raster = images[0].href.baseVal;
        // Keep rotation, colour and transparency with the embedded raster
        // even when the SVG draws no other shape (#562, #620, #979).
        var keepWrapper = embeddedPicture(raster) &&
          (croppedPicture(picture, images[0]) || picture.hasAttribute('transform') || picture.hasAttribute('filter') ||
           picture.hasAttribute('opacity') || picture.hasAttribute('clip-path') || picture.hasAttribute('mask') ||
           /transform|filter|opacity|clip-path|mask/i.test(picture.getAttribute('style') || '') ||
           picture.querySelector('style, [transform], [filter], [opacity], [clip-path], [mask], ' +
             '[style*="transform" i], [style*="filter" i], [style*="opacity" i], [style*="clip-path" i], [style*="mask" i]'));
        if (!keepWrapper) src = new URL(raster, picture.baseURI).href;
      }
      if (!src) {
        // A serialized SVG has no access to other files in the publication.
        var selfContained = Array.from(picture.querySelectorAll('image, use, feImage')).every(function (part) {
          var href = part.href.baseVal;
          return href.startsWith('#') || embeddedPicture(href);
        });
        if (selfContained) {
          src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(picture));
          // An inline SVG background is already painted by the serialized image.
          var inline = picture.style;
          if (inline && inline.backgroundColor) picture = picture.parentElement;
        }
      }
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (src) post({ type: 'openreader:illustration', src: src, background: illustrationBackground(picture) });
  }
  // Capture a tap on a painted text fragment before the book's link handler.
  // A caret alone snaps to nearby words, even across the edge of a short line.
  function tappedHighlight(doc, event) {
    var marks = savedRanges.get(doc);
    if (!marks || !marks.length) return;
    var caret = caretAt(doc, event.clientX, event.clientY);
    if (!caret) return;
    var hitBox = doc.createRange();
    return marks.slice().reverse().find(function (one) {
      return one.parts.some(function (part) {
        if (part.node !== caret.node || caret.offset < part.start || caret.offset > part.end) return false;
        var table = tableOf(part.node);
        if (table && !inside(table, event.clientX, event.clientY)) return false;
        hitBox.setStart(part.node, part.start);
        hitBox.setEnd(part.node, part.end);
        return Array.from(hitBox.getClientRects()).some(function (box) {
          return event.clientX >= box.left && event.clientX < box.right &&
            event.clientY >= box.top && event.clientY < box.bottom;
        });
      });
    });
  }
  function openTappedHighlight(event) {
    if (!lookupEnabled || lookupHeld || Date.now() < suppressTapUntil) return;
    var doc = event.currentTarget;
    var hit = tappedHighlight(doc, event);
    if (!hit) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    clearTimeout(selectionTimer);
    var range = hit.range;
    selectionDoc = doc;
    restoredSelection = { document: doc, cfi: hit.mark.cfi };
    doc.getSelection().setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
    var text = selected(doc);
    if (!text) return;
    var multiple = multipleLookupWords(text);
    selectionSession++;
    rememberLookupSelection(doc, text, multiple, true);
    if (!lookupSelection || !lookupSelection.location) return;
    holdForLookup();
    lookupSelection.location.inside = hit.mark.id;
    postSelection(text, multiple, false, hit.mark.hasNote ? 'note' : 'highlight');
  }
  // Capture before epub.js's onclick or WebKit's default action, including
  // target=_blank. Only an internal link with its own handler goes through.
  function linkHeld(event) {
    var link = linkOf(event.target);
    if (!link || event.defaultPrevented) return;
    var anchor = link.hasAttribute('href');
    var href = anchor ? link.getAttribute('href').trim() : link.getAttribute('data-or-link');
    var userTap = event.isTrusted && event.type === 'click';
    var internal = anchor && !/^(?:[a-z][a-z0-9+.-]*:|[\\/\\\\]{2})/i.test(href) &&
      !/[\\x00-\\x1f]/.test(href) && href.indexOf('://') < 0 && typeof link.onclick === 'function';
    if (userTap && !linksAsText && internal) return;
    event.preventDefault();
    event.stopPropagation();
    if (!userTap) return;
    if (linksAsText) {
      tapped(event);
      return;
    }
    if (anchor && !${EXTERNAL_DOCUMENT_LINK}.test(href)) return;
    if (lookupHeld || Date.now() < suppressTapUntil) return;
    post({ type: DOCUMENT_LINK, href: href, origin: linkOrigin(link) });
  }

  // The native Reader's horizontal fling injects rendition.prev()/next()
  // even when WebKit has taken the gesture for a nested scroll. Keep that
  // contact in the wide table, including a delayed injection after release.
  // The next contact clears the gate, even in another section or the margins.
  var tableGesture = null;
  function keepTableSwipes() {
    ['prev', 'next'].forEach(function (name) {
      var turn = rendition[name];
      if (!turn) return;
      rendition[name] = function () {
        if (tableGesture) return Promise.resolve();
        return turn.apply(this, arguments);
      };
    });
  }

  function slidingTable(event) {
    var point = event.touches && event.touches[0];
    if (!point || event.touches.length !== 1) return false;
    var dx = Math.abs(point.screenX - tableGesture.x);
    var dy = Math.abs(point.screenY - tableGesture.y);
    if (dx > dy && dx > DRAG_PX) {
      tableGesture.horizontal = true;
      sentenceTouch = null;
    }
    return tableGesture.horizontal || dx > dy;
  }

  function suppressTableClick(event) {
    if (!tableGesture || !tableGesture.horizontal || !tableOf(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  /* A finger dragging the page is Browsing too (#52): the page goes where the
     owner takes it, and the reading stays. Passive, so the scroll is the
     platform's own and nothing here can slow it down.

     Browsing listens to touchmove only. Lookup observes passive touch and
     selection events separately without replacing the platform's long press. A
     touch is recognised by its identifier, which is new for every finger that
     comes down, and measured from where it first moved. A tap cannot set it by
     accident: a finger that moves further than a tap's jitter is not a click,
     and a tap that does reach tapped() moves the reading, whose highlight is
     revealed, which clears it again. Heard in each section document, where
     almost every touch lands, and in the scroll container for the margins
     between them; a touch stays in the document it came down in, so its
     coordinates never change hands.

     **Any** move of a finger on the page also stops a glide where the page is,
     as a finger stops a scroll on the phone (ADR 0050), whether or not it goes
     on to be a drag. That alone does not browse: a finger that lifts without
     dragging leaves the page following, and the next line brings it back to the
     line position. It is heard here, on the first move, and not on
     \`touchstart\`, for the rule above; what that costs is a finger held
     perfectly still, under which the rest of one glide — at most 250 ms — still
     plays out. */
  function dragged(event) {
    // A finger can return to its starting point even when the page
    // cannot scroll. Once it leaves the tap radius it stays a drag.
    if (sentenceTouch && (event.touches.length !== 1 || movedFromTap(sentenceTouch, event.touches[0]))) sentenceTouch = null;
    if (tableGesture && slidingTable(event)) return;
    if (lookupHeld) return;
    /* A page that only follows (the player collapsed, #71) cannot be taken by a
       finger at all, so a finger moving on it neither stops a glide nor browses:
       lockPage() has already made its scroll the program's alone. */
    if (followOnly) return;
    /* A pinch neither browses nor stops a glide: the page does not answer two
       fingers at all (#79, design 0052). The page cannot be magnified either;
       its viewport says so. For the whole gesture, so the finger left after the
       other lifts is not taken for a drag of its own. */
    if (event.touches && event.touches.length > 1) pinched = true;
    if (pinched) return;
    var touch = event.touches && event.touches.length ? event.touches[0] : null;
    if (!touch) return;
    halt();
    var stage = scroller();
    var top = stage ? stage.scrollTop : 0;
    if (touch.identifier !== touchId) {
      touchId = touch.identifier;
      touchY = touch.clientY;
      touchTop = top;
      return;
    }
    /* How far the finger has travelled on the screen. In a section document
       \`clientY\` is the document's own, and the document scrolls with the finger:
       once the phone takes the drag for a scroll, the finger and the text under
       it move together and \`clientY\` stands still. Measured on 2026-09-26,
       ten real drags of 175 pt: in six, \`clientY\` ended 8 to 11 px from where
       it first moved while the page scrolled 160 to 163 px under it, so whether
       a drag was Browsing turned on a pixel of the phone's scroll slop (#71).
       The page's own scroll is added back. In the scroll container, the margins, \`clientY\` is the
       screen's and has none in it. */
    var scrolled = event.currentTarget === stage ? 0 : top - touchTop;
    if (Math.abs(touch.clientY - touchY - scrolled) > DRAG_PX) setBrowsing(true);
  }

  /* A finger comes down on the page. The first finger of a gesture begins it
     unpinched; a second one, while the first is still down, makes it a pinch
     until every finger has lifted and a new gesture begins (#79). \`touches\` is
     every finger down, the one landing included. Passive, like every touch
     listener here. */
  function forgetResizeAnchor() {
    if (lookupHeld && lookupTop === null && scroller()) lookupTop = scroller().scrollTop;
    resizeAnchor = null;
  }

  function landed(event) {
    forgetResizeAnchor();
    var count = event.touches ? event.touches.length : 0;
    pinched = count > 1;
  }

  /* Browsing starts or ends, and the player's A or M is told — once, when it
     changes, never per word (#71). The only place \`browsing\` is written. */
  function setBrowsing(value) {
    if (value) sentenceTouch = null;
    // A new browse/Return/seek supersedes an in-flight resize restoration.
    resizeAnchor = null;
    browsing = !!value;
    var following = !browsing;
    if (following === announced) return;
    announced = following;
    post({ type: FOLLOWING, following: following });
  }

  /* Whether the page can be scrolled by a finger: not while it only follows.

     By epub.js's own switch, its Stage's \`overflow()\`, which is how the
     library itself sets this container's overflow — \`overflow-y: scroll\` when
     it builds a scrolled Stage, and again whenever its flow changes (read out of
     the bundled epub.js). \`hidden\` makes the container one a finger cannot
     scroll and the program still can: \`scrollBy\` and \`scrollTop\` move it and
     fire its scroll events, which is what epub.js appends and trims on, so the
     glides, the displays and the sections the reading walks into all go on.
     Taps are clicks, and a click does not care. The Stage remembers what it was
     given, so anything of epub.js's that set it again would set it to the same.

     Not a non-passive \`touchmove\` calling preventDefault: that puts this
     program in the way of every scroll the phone makes, and this file listens
     passively for exactly that reason. Not a style or a class of this
     program's own: the only DOM this program writes is the stylesheet a
     highlight needs and the alignment mark (ADR 0005, ADR 0034). */
  function lockPage(on) {
    var stage = rendition.manager ? rendition.manager.stage : null;
    if (!stage || typeof stage.overflow !== 'function') return;
    if (on) {
      if (unlockedOverflow === null) unlockedOverflow = (stage.settings && stage.settings.overflow) || 'scroll';
      stage.overflow('hidden');
      return;
    }
    if (unlockedOverflow === null) return;
    stage.overflow(unlockedOverflow);
    unlockedOverflow = null;
  }

  /* ---- what a document holds, resolved once per document ---- */

  /* Walk a live document, record what survives of each Block and tell the React
     Native side about them. Idempotent per document: a document already in \`maps\`
     has nothing new in it, and a re-render is a *different* document. */
  function adopt(contents) {
    if (maps.has(contents.document)) return;
    var index = contents.sectionIndex;
    var section = null;
    try {
      section = book.spine.get(index);
    } catch (error) {
      section = null;
    }
    if (section && section.reconcileLayoutSettings && rendition.settings && rendition.settings.globalLayoutProperties) {
      if (section.reconcileLayoutSettings(rendition.settings.globalLayoutProperties).layout === 'pre-paginated') {
        contents.document.documentElement.setAttribute('data-openreader-fixed-layout', '');
      }
    }
    ensureStyle(contents.document);
    /* Once per document, beside the stylesheet and for the same reason: a
       ::highlight() rule and a tap listener both have to live in the document they
       act on, and this function is already the one place that runs once per
       document. A document epub.js destroys takes its listener with it. */
    contents.document.addEventListener('click', tapped, false);
    if (markdownPage(contents.document)) contents.document.addEventListener('click', suppressTableClick, true);
    contents.document.addEventListener('click', openIllustration, true);
    contents.document.addEventListener('click', openTappedHighlight, true);
    contents.document.addEventListener('click', linkHeld, true);
    contents.document.addEventListener('auxclick', linkHeld, true);
    contents.document.addEventListener('selectionchange', selectionChanged);
    listenForPageInput(contents.document);
    contents.document.addEventListener('touchstart', selectionStarted, { passive: true });
    contents.document.addEventListener('touchend', selectionEnded, { passive: true });
    contents.document.addEventListener('touchcancel', selectionEnded, { passive: true });
    /* And a finger dragging this document's text is Browsing, and a finger
       moving on it at all stops a glide: see dragged. */
    contents.document.addEventListener('touchmove', dragged, { passive: true });
    /* And a second finger landing makes the gesture a pinch: see landed. */
    contents.document.addEventListener('touchstart', landed, { passive: true });
    contents.document.addEventListener('wheel', forgetResizeAnchor, { passive: true });
    contents.document.addEventListener('mousedown', forgetResizeAnchor, { passive: true });
    contents.document.addEventListener('keydown', forgetResizeAnchor);

    var href = section && section.href ? section.href : String(index);
    sectionHrefs.set(contents.document, href);
    bindMarkdownLinks(contents.document);

    var previous = bySection.get(index);
    var i;
    if (previous) for (i = 0; i < previous.length; i++) blocks.delete(previous[i]);

    var found = walk(contents);
    var map = new Map();
    var ids = [];
    var reported = [];
    for (i = 0; i < found.length; i++) {
      var id = index + '.' + i;
      var cfi = '';
      try {
        /* The element, never a text node: ADR 0008 records that Zotero's CFI
           generator and resolver disagree about text steps, which is why the
           desktop plugin never generates a CFI of its own. An element step is the
           part of the dialect both sides agree on. */
        cfi = contents.cfiFromNode(found[i].element);
      } catch (error) {
        cfi = '';
      }
      /* The durable half: text, CFI, section. No node, no element, no Contents. */
      // A return to a trimmed section uses this CFI for display (#974).
      // The Block reported to the Reading keeps the original assertions.
      blocks.set(id, { text: found[i].text, cfi: selectionPath(cfi), section: index });
      /* The perishable half, under this document's own key. */
      map.set(id, found[i]);
      ids.push(id);
      reported.push({
        id: id,
        text: found[i].text,
        role: roleOf(found[i].element),
        item: itemOf(found[i]),
        images: found[i].images,
        lineBreaks: found[i].lineBreaks,
        dropCapEnd: found[i].dropCapEnd,
        section: href,
        sectionIndex: index,
        cfi: cfi
      });
    }
    maps.set(contents.document, map);
    spaceParagraphs(contents.document, map);
    if (savedMarks.length) drawSaved(contents);
    bySection.set(index, ids);
    var anchors = anchorsOf(contents.document, found);
    if (anchors && anchors.length) sectionAnchors.set(contents.document, anchors);
    post({ type: BLOCKS, sectionIndex: index, section: href, blocks: reported, sizes: MEASURE ? sizesOf(contents, found) : null, anchors: anchors });
  }

  /* The rendered Contents for a section, or null — which is the ordinary "the
     reading ran ahead of the page" case. */
  function liveContents(section) {
    var list = rendition.getContents();
    for (var i = 0; i < list.length; i++) {
      var contents = list[i];
      if (!contents || contents.sectionIndex !== section) continue;
      /* The question \`isConnected\` cannot answer. A document epub.js has replaced
         still owns its nodes and they still report themselves connected to it;
         what it has lost is its browsing context. */
      if (!contents.document || !contents.document.defaultView) continue;
      adopt(contents);
      return contents;
    }
    return null;
  }

  /* A Block as it exists **now**: the live document's own text nodes for it, and
     the live text they hold. Resolved on every paint rather than remembered, which
     is what makes the question "is this document still alive" stop existing. */
  function liveBlock(id) {
    var record = blocks.get(id);
    if (!record) return null;
    var contents = liveContents(record.section);
    if (!contents) return null;
    var map = maps.get(contents.document);
    var found = map ? map.get(id) : null;
    if (!found) return null;
    return { document: contents.document, parts: found.parts, text: found.text, element: found.element };
  }

  /* ---- the highlights ---- */

  function registryFor(win) {
    var found = registries.get(win.document);
    if (found) return found;
    /* Belt and braces, and cheap: a highlight registered in a document with no
       ::highlight() rule in it paints nothing and reports nothing. */
    ensureStyle(win.document);
    /* Registration order is paint order for overlapping custom highlights, so the
       Utterance goes in first and the word paints over it. Both objects are made
       once and then mutated: a delete followed by a set would move the word to the
       back of the registry and the sentence would paint over the word. */
    var utterance = new win.Highlight();
    var word = new win.Highlight();
    win.CSS.highlights.set(UTTERANCE, utterance);
    win.CSS.highlights.set(WORD, word);
    word.priority = 1;
    /* The third is never registered and no rule names it, so it cannot paint.
       It exists to be handed a Range and have it taken back: see repaintBlocks. */
    var repaint = new win.Highlight();
    found = { doc: win.document, utterance: utterance, word: word, repaint: repaint };
    registries.set(win.document, found);
    return found;
  }

  function paintMixedText(registry, highlight) {
    var layer = registry.mixedLayer;
    var pieces = [];
    highlight.forEach(function (range) {
      var bare = bareRanges.get(range);
      if (bare) bare.forEach(function (part) { pieces.push(part); });
    });
    if (!layer && !pieces.length) return;
    var doc = registry.doc;
    if (!doc.defaultView) return;
    if (!layer) {
      layer = createPaintLayer(doc, 'data-or-reading', function () { refreshMixedText(registry); });
      registry.mixedLayer = layer;
      layer.sentence = doc.createElementNS(svgNamespace, 'g');
      layer.word = doc.createElementNS(svgNamespace, 'g');
      layer.svg.appendChild(layer.sentence);
      layer.svg.appendChild(layer.word);
    }
    var isWord = highlight === registry.word;
    var group = isWord ? layer.word : layer.sentence;
    while (group.firstChild) group.removeChild(group.firstChild);
    if (pieces.length) {
      applyPaintStyle(layer.svg, true);
      var level = isWord ? WORD : UTTERANCE;
      var colour = doc.defaultView.getComputedStyle(doc.documentElement, '::highlight(' + level + ')').backgroundColor;
      var origin = layer.svg.getBoundingClientRect();
      pieces.forEach(function (part) {
        Array.from(part.getClientRects()).forEach(function (box) {
          if (!box.width || !box.height) return;
          var rect = doc.createElementNS(svgNamespace, 'rect');
          rect.setAttribute('x', String(box.left - origin.left));
          rect.setAttribute('y', String(box.top - origin.top));
          rect.setAttribute('width', String(box.width));
          rect.setAttribute('height', String(box.height));
          rect.setAttribute('style', 'pointer-events:none!important;stroke:none!important;fill:' + colour + '!important;');
          group.appendChild(rect);
        });
      });
    }
    if (!layer.sentence.firstChild && !layer.word.firstChild) {
      layer.dispose();
      registry.mixedLayer = null;
    }
  }

  function refreshMixedText(registry) {
    paintMixedText(registry, registry.utterance);
    paintMixedText(registry, registry.word);
  }

  /* Every change to a highlight goes through here, and so does the repaint the
     change needs and WebKit does not do (#35, ADR 0038).

     WebKit paints a ::highlight() background over the line's selection
     rectangle, and on a line with another line above it in the same block that
     rectangle starts at the bottom of the upper line's text: 2 CSS px above the
     text's own box for WebKit's serif at 28px with a normal line height, 12.8 px
     at line-height 1.6. It is the leading. When a Highlight's ranges change,
     WebKit repaints only the renderers of the nodes they cover, and a text node's
     repaint rectangle is its own box, which on the first line of a text node does
     not reach up into that strip. So a word added there is drawn short by the
     strip, and a word taken out never has the strip erased. The strip is painted
     whenever something repaints that area whole with the word highlighted, and
     the tiles the centring scroll brings on screen are painted in the frame the
     first word is. Measured on the iOS 27.0 simulator: a strip 6 device pixels
     tall above the Utterance's first word after a <br />, left there until the
     page was repainted for some other reason.

     WebKit repaints the containing blocks itself from 319154@main (2026-08-13),
     which iOS 27.0 does not have. This does the same from here: the Block of
     every Range taken out or put in is repainted whole, once per change. */
  function put(highlight, ranges) {
    var touched = [];
    highlight.forEach(function (range) {
      touched.push(owners.get(range));
    });
    highlight.clear();
    for (var i = 0; i < ranges.length; i++) {
      highlight.add(ranges[i]);
      touched.push(owners.get(ranges[i]));
    }
    repaintBlocks(touched);
    paintMixedText(installed, highlight);
  }

  /* A Block repainted whole without touching the DOM or a style. Adding a Range
     to a Highlight, and deleting one, makes WebKit repaint the renderer of every
     node the Range covers, whether or not the Highlight is registered; its source
     has done so since at least 2023. A Range made by selectNode() covers the
     element itself, and an element's repaint rectangle is its whole block. */
  function repaintBlocks(elements) {
    var done = [];
    for (var i = 0; i < elements.length; i++) {
      var element = elements[i];
      if (!element || done.indexOf(element) >= 0) continue;
      done.push(element);
      var doc = element.ownerDocument;
      /* A document epub.js has replaced paints nothing, so nothing of it needs repainting. */
      var registry = doc && doc.defaultView ? registries.get(doc) : null;
      if (!registry || !element.parentNode) continue;
      var whole = doc.createRange();
      whole.selectNode(element);
      registry.repaint.add(whole);
      registry.repaint.delete(whole);
    }
  }

  function moveTo(registry) {
    if (installed && installed !== registry) {
      put(installed.utterance, []);
      put(installed.word, []);
      if (savedMarks.length && installed.doc.defaultView) updateSavedSpeech(installed.doc);
    }
    installed = registry;
  }

  function clearHighlights() {
    if (!installed) return;
    put(installed.utterance, []);
    put(installed.word, []);
    if (savedMarks.length && installed.doc.defaultView) updateSavedSpeech(installed.doc);
  }

  /* The Blocks the sentence and the word cover now, repainted whole without
     changing either: what a change of their colours needs, since a stylesheet
     alone does not make WebKit repaint a custom highlight (#118). */
  function repaintHighlighted() {
    if (!installed) return;
    if (savedMarks.length && installed.doc.defaultView) updateSavedSpeech(installed.doc);
    var touched = [];
    installed.utterance.forEach(function (range) { touched.push(owners.get(range)); });
    installed.word.forEach(function (range) { touched.push(owners.get(range)); });
    repaintBlocks(touched);
  }

  function partAt(live, offset, atEnd) {
    var parts = live.parts;
    for (var i = 0; i < parts.length; i++) {
      var from = parts[i].at;
      var to = from + parts[i].len;
      if (atEnd ? offset > from && offset <= to : offset >= from && offset < to) return parts[i];
    }
    return null;
  }

  function domRange(range) {
    /* Resolved against the live document, every time. There is no stale-node check
       here because there is nothing stale to check: these nodes were found in a
       document that had a browsing context a moment ago. */
    var live = liveBlock(range.block);
    if (!live) return null;
    var from = partAt(live, range.start, false);
    var to = partAt(live, range.end, true);
    if (!from || !to) return null;
    var dom = live.document.createRange();
    dom.setStart(from.node, from.node.nodeType === 1 ? 0 : range.start - from.at);
    dom.setEnd(to.node, to.node.nodeType === 1 ? to.node.childNodes.length : range.end - to.at);
    owners.set(dom, live.element);
    if (mixedOwners.has(live.element)) {
      // WebKit leaves direct text in anonymous line boxes beside block children
      // unpainted (#194). Inline descendants of the same owner paint normally.
      var bare = [];
      for (var i = 0; i < live.parts.length; i++) {
        var part = live.parts[i];
        var start = Math.max(0, range.start - part.at);
        var end = Math.min(part.len, range.end - part.at);
        if (end <= start || part.node.nodeType !== 3 || part.node.parentNode !== live.element) continue;
        var piece = live.document.createRange();
        piece.setStart(part.node, start);
        piece.setEnd(part.node, end);
        bare.push(piece);
      }
      if (bare.length) {
        live.element.setAttribute('data-or-mixed-text', '');
        bareRanges.set(dom, bare);
      }
    }
    return dom;
  }

  function build(ranges) {
    var built = [];
    var blocks = [];
    var doc = null;
    for (var i = 0; i < ranges.length; i++) {
      var dom = domRange(ranges[i]);
      if (!dom) return null;
      var owner = dom.startContainer.ownerDocument;
      /* An Utterance never crosses a section — rejoin.ts refuses to join two
         Blocks from different ones — so one Utterance is one document. */
      if (doc && owner !== doc) return null;
      doc = owner;
      built.push(dom);
      blocks.push(ranges[i].block);
    }
    if (!built.length || !doc || !doc.defaultView) return null;
    return { ranges: built, blocks: blocks, window: doc.defaultView };
  }

  /* ADR 0008: text is the arbiter of whether a locator is correct. The text
     compared here is the **live** document's, walked a moment ago; the text in the
     message came out of the Utterance that was segmented from it. They disagree
     only when the two sides are looking at different documents, and then a
     highlight would land somewhere plausible and wrong. */
  function mismatch(ranges) {
    for (var i = 0; i < ranges.length; i++) {
      var live = liveBlock(ranges[i].block);
      if (!live) continue;
      if (live.text.slice(ranges[i].start, ranges[i].end) !== ranges[i].text) {
        return 'Block ' + ranges[i].block + ' does not hold the text that was sent for it';
      }
    }
    return null;
  }

  /* Why a highlight could not be drawn, in words fit for a status bar.
     Silence here is what let a Range built in a dead document look correct from
     the inside while painting nothing — it took a device run to find, because the
     one step in the chain that failed was the one that said nothing. */
  function why(ranges) {
    for (var i = 0; i < ranges.length; i++) {
      var id = ranges[i].block;
      var record = blocks.get(id);
      if (!record) return 'Block ' + id + ' has not been reported: no rendered section holds it';
      if (!liveContents(record.section)) {
        return 'Block ' + id + ' is in section ' + record.section + ', which is not on the page';
      }
      if (!liveBlock(id)) return 'Block ' + id + ' was not found in the rendered section';
    }
    return 'the Utterance covers no Block';
  }

  /* Whether every Block of this Utterance is one we know and its section is
     simply not rendered.

     That is the ordinary "the reading has crossed into text the page has not
     reached", and follow() answers it by displaying the section — after which
     attach() paints the highlight, a fraction of a second later. Since
     renderAhead() it is what happens at **every section boundary** of a document
     whose sections are taller than their text, so calling it a highlight that
     could not be drawn would leave that sentence standing on the screen while
     the highlight was, in fact, drawn. Every other way build() can fail — a Block
     nobody reported, a Block the rendered section no longer holds — is a real
     failure and is still reported. */
  function offPage(ranges) {
    if (!ranges.length) return false;
    for (var i = 0; i < ranges.length; i++) {
      var record = blocks.get(ranges[i].block);
      if (!record || liveContents(record.section)) return false;
    }
    return true;
  }

  /* Ranges that could not be built only because their section is not on the
     page, while the page is following the reading — which is what brings that
     section back: follow() has asked for it, or will at the next Utterance's cue,
     and attach() paints the highlight when it arrives. Waiting, not failing.

     One predicate for the Utterance and the word (#50). The word used to report
     unconditionally, so Play with the page scrolled away said "Block 6.13 is in
     section 6, which is not on the page" through the correction play() sends
     straight after its cue, while the section was on its way and the highlight
     was, a moment later, drawn. */
  function awaited(ranges) {
    return !!(state && (state.follow || browsing) && offPage(ranges));
  }

  /* Returns the built ranges rather than a boolean, so that the caller which has
     just painted them measures *those* rather than building a second set to
     measure — follow() below needs the very Ranges that are on the page.
     Null where nothing could be drawn. */
  function showUtterance() {
    var built = build(state.utteranceRanges);
    if (!built) {
      clearHighlights();
      /* Reported, not swallowed. Philosophy rule 1, and the reason the problem
         message exists: once per Utterance, so a reading that is ahead of the page
         says so once rather than sixty times a second. */
      if (!awaited(state.utteranceRanges)) report(why(state.utteranceRanges));
      return null;
    }
    var registry = registryFor(built.window);
    moveTo(registry);
    put(registry.utterance, built.ranges);
    put(registry.word, []);
    if (savedMarks.length) updateSavedSpeech(built.window.document);
    return built;
  }

  /* \`quiet\` paints the word and leaves the page where it is: attach() repaints
     a section that has only just arrived, and places the page itself once it has
     (see there). Everything else lets the page follow the word. */
  function showWord(ranges, quiet) {
    var built = build(ranges);
    if (!built) {
      if (!awaited(ranges)) report(why(ranges));
      return;
    }
    var registry = registryFor(built.window);
    moveTo(registry);
    put(registry.word, built.ranges);
    if (!sentencePaints && savedMarks.length) updateSavedSpeech(built.window.document);
    if (!quiet) followWord(built, ranges);
  }

  /* The word the highlight belongs on, walking back over any whose range list is
     empty — a word can fall entirely on the space rejoin.ts inserted between two
     Blocks, which is in the Utterance and in no Block. */
  function showAt(index, quiet) {
    if (!state || !state.words) return;
    var at = index < state.words.length ? index : state.words.length - 1;
    for (; at >= 0; at--) {
      if (state.words[at].ranges.length) {
        showWord(state.words[at].ranges, quiet);
        return;
      }
    }
    if (index < 0 && installed) {
      put(installed.word, []);
      if (!sentencePaints && savedMarks.length && installed.doc.defaultView) updateSavedSpeech(installed.doc);
    }
  }

  /* ---- the loop ---- */

  function start() {
    if (frame || !state || state.held || !state.words) return;
    if (state.next >= state.words.length) return;
    frame = window.requestAnimationFrame(tick);
  }

  function stop() {
    if (!frame) return;
    window.cancelAnimationFrame(frame);
    frame = 0;
  }

  function tick(now) {
    frame = 0;
    if (!state || state.held || !state.words) return;
    var words = state.words;
    /* Clamped to the speech's own length: the gap that follows belongs to the
       pause, and the highlight belongs on the words. */
    var elapsed = Math.min(Math.max(0, now - state.epoch), state.durationMs);
    /* The same forward scan as cursor.ts's wordIndexAt, which is what the
       once-a-second correction is computed with, so a frame and a correction
       cannot disagree about which word is current. */
    while (state.next < words.length && words[state.next].atMs <= elapsed) {
      var word = words[state.next];
      state.next++;
      if (word.ranges.length) showWord(word.ranges);
    }
    /* The loop exists to schedule the next word, so it stops when there is none.
       Nothing here re-renders anything and no frame is spent on a Clip that has
       finished speaking. */
    if (state.next < words.length) frame = window.requestAnimationFrame(tick);
  }

  /* ---- following the line being spoken (ADR 0005, ADR 0011, ADR 0050) ---- */

  /* The one element that scrolls. Read off the manager rather than looked up by
     id, because epub.js builds it itself: it is the \`epub-container\` div the
     manager's own Stage creates *inside* the element the library's template
     rendered to, and the template gives that outer element
     \`overflow: hidden !important\`. Looking up '#viewer' would find the element
     that cannot scroll. Measured on the device: className 'epub-container',
     computed overflow-y 'scroll', identical to manager.stage.getContainer(). */
  function scroller() {
    var manager = rendition.manager;
    return manager && manager.container ? manager.container : null;
  }

  /* Where an Utterance sits, measured in the top document's own coordinates.
     A Range's client rects are relative to the section's iframe, so the iframe's
     own rect is added: in a scrolled layout each section's iframe is as tall as
     its text and sits at a fixed offset down the scroll, so the two together are
     where the sentence is. Rects, not the CFI — a CFI names a Block and the
     screen is measured in pixels. */
  function boxOf(built) {
    var frame = built.window.frameElement;
    if (!frame) return null;
    var origin = frame.getBoundingClientRect().top;
    var top = 0;
    var bottom = 0;
    var found = false;
    for (var i = 0; i < built.ranges.length; i++) {
      var rect = built.ranges[i].getBoundingClientRect();
      /* A Range over text that wraps to nothing — a collapsed line, or one of the
         newlines a Block's text keeps verbatim — has no geometry to aim at. */
      if (!rect.height) continue;
      if (!found || origin + rect.top < top) top = origin + rect.top;
      if (!found || origin + rect.bottom > bottom) bottom = origin + rect.bottom;
      found = true;
    }
    return found ? { top: top, bottom: bottom } : null;
  }

  /* The first line a built Range list is drawn on, with what it takes to find
     that line again: its section document, the iframe that places that document
     on the page, the Range, and the line's top and height in the document's own
     coordinates, which scrolling the page does not change. For a word it is the
     line the word begins on, so a word the line breaks is followed where it
     starts; for an Utterance, the line it begins on.

     A rect with no width is not a line: WebKit gives a Range that starts where
     a line wraps an empty rect at the end of the line before, and aiming at it
     would hold the wrong line until the next word moved the page again.

     The index identifies the Block range whose logical start supplies the
     word's place along the line in Continuous (leadOf). */
  function lineOf(built) {
    var frame = built.window.frameElement;
    if (!frame) return null;
    for (var i = 0; i < built.ranges.length; i++) {
      var rects = built.ranges[i].getClientRects();
      for (var j = 0; j < rects.length; j++) {
        if (rects[j].height && rects[j].width) {
          return { doc: built.window.document, frame: frame, range: built.ranges[i], index: i, block: built.blocks[i], top: rects[j].top, height: rects[j].height };
        }
      }
    }
    return null;
  }

  /* Continuous (#71): how far past the line position the line being spoken is
     carried, in px — the word's share of the way along its line times the
     distance to the next line (lineLead, glide.ts). \`ranges\` are the Block
     ranges \`line\` was measured from.

     The line's extent is the text drawn on it, not the Block's box: the last
     line of a paragraph stops short, and a Document's own centred line starts
     late, and against the box neither would ever be read to its end, so the page
     would still owe part of a line when the voice left it. The distance to the
     next line is the next line's own top; on a paragraph's last line, where
     there is none, the distance from the line before; on a Block of one line,
     its own height. The gap to the next paragraph is not in it: that is a move
     of its own, made by a glide (steer).

     Measured over the text around the word rather than the whole Block, so that
     a Block the length of a chapter — a Document that is one <div> with <br>s —
     costs the same as a paragraph: NEAR characters either side is more than a
     line of the longest line there is. */
  var NEAR = 400;
  function leadOf(ranges, line) {
    var at = ranges[line.index];
    var live = at ? liveBlock(at.block) : null;
    if (!live) return 0;
    var from = at.start - NEAR;
    var to = at.start + NEAR;
    var readWidth = 0;
    var lineWidth = 0;
    var below = Infinity;
    var above = -Infinity;
    var dom = live.document.createRange();

    // Measure text nodes individually: a Range crossing inline markup can
    // return both an element's box and the boxes of the text inside it.
    function measure(part, start, end, read) {
      if (end <= start) return;
      if (part.node.nodeType === 1) {
        // Count the formula's width once if a word starts inside it.
        if (read && end !== part.at + part.len) return;
        dom.selectNode(part.node);
      } else {
        dom.setStart(part.node, start - part.at);
        dom.setEnd(part.node, end - part.at);
      }
      var rects = dom.getClientRects();
      for (var j = 0; j < rects.length; j++) {
        var rect = rects[j];
        if (!rect.height || !rect.width) continue;
        var overlap = Math.min(rect.bottom, line.top + line.height) - Math.max(rect.top, line.top);
        if (overlap > Math.min(rect.height, line.height) / 2) {
          lineWidth += rect.width;
          if (read) readWidth += rect.width;
        } else if (rect.top > line.top) {
          below = Math.min(below, rect.top);
        } else {
          above = Math.max(above, rect.top);
        }
      }
    }

    for (var i = 0; i < live.parts.length; i++) {
      var part = live.parts[i];
      if (part.at >= to) break;
      if (part.at + part.len <= from) continue;
      var start = Math.max(part.at, from);
      var end = Math.min(part.at + part.len, to);
      // DOM order is the Reading's order even when adjacent words on the
      // screen change direction, as in English text inside a Hebrew sentence.
      measure(part, start, Math.min(end, at.start), true);
      measure(part, Math.max(start, at.start), end, false);
    }
    var pitch = below < Infinity ? below - line.top : above > -Infinity ? line.top - above : line.height;
    if (!(pitch > 0) || pitch > 3 * line.height) pitch = line.height;
    return lineLead(readWidth, lineWidth, pitch);
  }

  /* Where that line's middle is now, in the top document's coordinates, or null
     once its document has gone. Measured afresh every time and never
     remembered: epub.js moves the scroll position itself when it adds or trims a
     section above (ADR 0045), and a remembered position would aim at where the
     line used to be. */
  function middleOf(line) {
    if (!line.doc.defaultView) return null;
    var rects = line.range.getClientRects();
    for (var j = 0; j < rects.length; j++) {
      if (rects[j].height && rects[j].width) return line.frame.getBoundingClientRect().top + (rects[j].top + rects[j].bottom) / 2;
    }
    return null;
  }

  /* The ranges of the word being spoken, walking back over any that are empty as
     showAt() does, or null before the Clip's first word. */
  function spokenRanges() {
    for (var at = Math.min(state.next, state.words.length) - 1; at >= 0; at--) {
      if (state.words[at].ranges.length) return state.words[at].ranges;
    }
    return null;
  }

  /* What the page holds at the line position now (ADR 0050).

     With Word Timings, the line the word being spoken begins on — and before the
     Clip's first word, the line the Utterance begins on, so that a sentence
     beginning on the line being read moves nothing. A Clip that came without
     them has no word to follow, and none is estimated (ADR 0005): the Utterance
     is the unit, and the whole of it is held there, as every Utterance was
     before. A sentence shown with no Clip at all — a tap or a skip while
     paused, which the bridge sends with no words and a zero duration — is held
     by its first line, where the first word will be when Play starts it, so that
     Play does not move the page a second time.

     Continuous carries that line past the line position by the \`lead\` of the
     word it is measured from (leadOf): before the first word, the Utterance's
     own start, which is where the sentence before it left off. */
  function aim() {
    if (!state) return null;
    if (state.words || !state.durationMs) {
      var ranges = (state.words && spokenRanges()) || state.utteranceRanges;
      var built = build(ranges);
      var line = built ? lineOf(built) : null;
      if (!line) return null;
      return SCROLLING === 'continuous' ? { line: line, lead: leadOf(ranges, line) } : { line: line };
    }
    var whole = build(state.utteranceRanges);
    return whole ? { whole: whole } : null;
  }

  /* How much of the scroll container can be seen now. ADR 0020's player floats
     over its bottom so that the text never reflows when it appears, and
     \`covered\` is the player's own measured height; it changes when the player
     collapses and expands, which is why it is an input here rather than a
     constant subtracted once. The navigation bar floats over the top the same
     way (#67, ADR 0048), so what can be seen starts \`barCovered\` down, and that
     is zero while the bar is hidden. An inset at least as tall as the container
     leaves nothing to aim in, and then moveFor() is the tall-Utterance rule: the
     top goes to the top of what can be seen. */
  function visibleOf(view) {
    var visible = view.clientHeight - covered - barCovered;
    return visible < 0 ? 0 : visible;
  }

  /* Where the line position is, in the top document's coordinates: that share
     of the visible page with the player **open and without notes** (#71). Not
     visibleOf(), which is what can be seen now: a note on the player makes it
     taller, and the player collapses to one button, and a line position
     measured against either moved the target with it — measured, a note that
     came and went while paused left the line 87 px above the middle until Play.
     The owner's choice is the height as it was before collapsing, so that
     collapsing leaves the line where it is. Before the open player has been
     measured, what can be seen now stands in.

     The top is the room kept for the navigation bar (\`barReserved\`, #67, ADR
     0048), not what the bar covers now: collapsing the player hides the bar
     too, and measured from \`barCovered\` the line position would rise by the
     bar's height at every collapse. Before the room is known, what the bar
     covers now stands in, as the player's does. */
  function lineAt(view, bounds) {
    var over = barReserved > 0 ? barReserved : barCovered;
    var under = openPlayer > 0 ? openPlayer : covered;
    var visible = view.clientHeight - over - under;
    if (visible < 0) visible = 0;
    return bounds.top + over + visible * LINE_POSITION;
  }

  /* How far the page has to move for what is aimed at to sit at the line
     position, or null when it cannot be measured. The line position is a share
     of what can be **seen**, not of the container: against \`clientHeight\` it
     would aim at a point the player is standing on and hold the words being
     spoken behind it. A \`lead\` (Continuous) carries the line that much further
     up past it, so the page has that much further to go. */
  function moveFor(aimed) {
    var view = scroller();
    if (!view) return null;
    var bounds = view.getBoundingClientRect();
    var at = lineAt(view, bounds);
    if (aimed.line) {
      var middle = middleOf(aimed.line);
      return middle === null ? null : middle - at + (aimed.lead || 0);
    }
    var box = boxOf(aimed.whole);
    if (!box) return null;
    var move = (box.top + box.bottom) / 2 - at;
    /* Unless its end would then be behind the Player, which a Line Position
       below the middle does to a long sentence: no word follows to move the page
       again, so its last lines would be spoken out of sight (#197). Then it ends
       at the top of the Player, what can be seen now. */
    var seenTo = bounds.top + barCovered + visibleOf(view);
    if (box.bottom - move > seenTo) move = box.bottom - seenTo;
    /* Unless the Utterance is taller than the screen, where holding its middle
       would push its opening words off the top — and those are the words about to
       be spoken. Then its start goes to the top of what can be seen instead,
       just below the bar while it is shown (#67), and the highlight walks down
       from there. */
    if (move > box.top - bounds.top - barCovered) move = box.top - bounds.top - barCovered;
    return move;
  }

  /* The one place the page is scrolled. Through the manager's own scroll, and
     deliberately **without** its \`ignore\` flag: this has to reach epub.js exactly
     as a finger scroll does, because that is what makes the continuous manager
     append the section the reading is about to walk into. A scroll it was told to
     ignore renders nothing new.

     And the position it leaves the page at is remembered as the program's own
     (\`ownTop\`), so that the wait for the page to rest before anything above it
     changes (#58, holdStill) does not count it as the page moving. That wait is
     for iOS moving the page, which drops epub.js's own corrections; this is a
     scroll the page has already taken, synchronously, before anything else can
     run. Only when nothing else has moved the page since the last scroll event:
     otherwise the page may be under a finger or in a fling, and the position
     that says so is left to say it. */
  function nudge(by) {
    var stage = scroller();
    var before = stage ? stage.scrollTop : null;
    rendition.manager.scrollBy(0, by, false);
    if (!stage) return;
    ownTop = stage.scrollTop;
    if (scrolledTop === null || scrolledTop === before) scrolledTop = ownTop;
  }

  /* Stop the page where it is now: a finger landing on the page, a drag, and
     anything that puts the page somewhere at once. A glide ends, and a drift
     keeps what it is drifting towards but stops moving, until the next word. */
  function halt() {
    glide = null;
    if (glideFrame) {
      window.cancelAnimationFrame(glideFrame);
      glideFrame = 0;
    }
    rest();
    if (driftFrame) {
      window.cancelAnimationFrame(driftFrame);
      driftFrame = 0;
    }
  }

  /* Move the page so that what is aimed at sits at the line position (ADR 0050).
     Returns whether there was anything to measure.

     Nothing under a pixel: there is nothing to see, and every scroll costs
     epub.js a pass over its views. At once when \`instant\`, and when the move is
     further than the visible page: a glide would only pull a page of text the
     owner has not read past their eye. Otherwise a glide of GLIDE_MS, easing out,
     whatever the distance. A glide already on its way to the same line is left
     to arrive; one on its way anywhere else is taken over from where the page is
     now. */
  function bring(aimed, instant) {
    if (!aimed) return false;
    var move = moveFor(aimed);
    if (move === null) return false;
    if (aimed.line) followed = aimed.line;
    if (!instant && glide && aimed.line && glide.aimed.line && sameLine(glide.aimed.line, aimed.line)) return true;
    if (Math.abs(move) < 1) {
      halt();
      return true;
    }
    if (instant || !glides(move, visibleOf(scroller()))) {
      halt();
      nudge(move);
      return true;
    }
    glide = { aimed: aimed, from: move, elapsed: 0, last: null };
    if (!glideFrame) glideFrame = window.requestAnimationFrame(glideStep);
    return true;
  }

  /* One frame of a glide. What it aims at is measured again every frame, and the
     page moved by the difference between where that is and where the curve says
     it should be by now. So a section epub.js trims or adds above mid-glide,
     which moves the scroll position under it, costs nothing: the next frame aims
     at where the line actually is. It stops, where the page is, when the page
     stops following. */
  function glideStep(now) {
    glideFrame = 0;
    if (!glide) return;
    if (!state || !state.follow || browsing) {
      glide = null;
      return;
    }
    var move = moveFor(glide.aimed);
    if (move === null) {
      glide = null;
      return;
    }
    /* The curve is timed in frames that were drawn, not by the clock: each frame
       advances it by the time since the last one, but never by more than two
       frames' worth, and the first frame by one. A glide is asked for in the same
       task that starts a Clip, lays out a section or answers a tap, and the frames
       after that work can be held up for most of a second. Timed by the clock,
       measured on the owner's book, a glide asked for at a tap drew its first
       frame 800 ms late, past the whole curve, and moved 252 px in two frames. A
       stall now pauses a glide instead of spending it. */
    glide.elapsed += glide.last === null ? FRAME_MS : Math.min(now - glide.last, 2 * FRAME_MS);
    glide.last = now;
    var left = glideLeft(glide.from, glide.elapsed);
    var by = move - left;
    if (Math.abs(by) >= 0.5) nudge(by);
    if (left === 0) {
      glide = null;
      /* Continuous: the words went on while it glided, and the drift takes the
         page on from here. */
      kick();
      return;
    }
    glideFrame = window.requestAnimationFrame(glideStep);
  }

  /* ---- Continuous (#71, ADR 0050) ---- */

  /* The page drifting towards what the words say, for the word just drawn or
     the Utterance just cued: a line carried \`lead\` px past the line position.

     Crossing into another Block is not a drift: the next paragraph's first line
     past its gap, a heading. Nor is a move of more than a line: a sentence
     somewhere else. Those are moved as every other move is, by bring() — a glide
     within the visible page, a jump beyond it — and the drift takes over from
     where that leaves the page. The Block and not the size of the move, because
     a Document whose paragraphs have little or no margin between them puts the
     next paragraph's first line barely further than the next line, and the gap
     it does have would drift across instead of taking the 250 ms every other
     paragraph takes (#71). Anything else is the words going on along a line, or
     onto the next one in the same Block, which the lead has already carried the
     page nearly all the way to: that is the drift. */
  function steer(aimed) {
    if (!aimed) return false;
    if (!aimed.line) return bring(aimed, false);
    var move = moveFor(aimed);
    if (move === null) return false;
    var was = followed;
    followed = aimed.line;
    if (drifting) drifting.aimed = aimed;
    else drifting = { aimed: aimed, speed: 0, owed: 0, last: null };
    var crossed = !!was && was.block !== aimed.line.block;
    if (crossed || Math.abs(move) > aimed.line.height) {
      rest();
      return bring(aimed, false);
    }
    /* A glide under way hands over to the drift when it ends. */
    if (!glide) kick();
    return true;
  }

  function kick() {
    if (SCROLLING !== 'continuous' || !drifting || driftFrame) return;
    driftFrame = window.requestAnimationFrame(drift);
  }

  /* Where the page is is where it stays: no speed, nothing owed, and the next
     frame's clock starts again. What it drifts towards is kept. */
  function rest() {
    if (!drifting) return;
    drifting.speed = 0;
    drifting.owed = 0;
    drifting.last = null;
  }

  /* One frame of a drift: the critically damped follower of glide.ts's
     driftVelocity, run on the move still to make, measured again every frame
     like a glide's, so that epub.js moving the scroll position under it is
     absorbed rather than chased.

     **Whole pixels.** WebKit keeps an element's scroll position in whole CSS
     pixels (measured, notes/NOTES_2026-09-26.md, 01:33), and a reading moves the
     page some 5 to 10 px a second, a fraction of a pixel a frame. So the drift
     owes the page the fractions and pays them a pixel at a time; and it steers
     by the move less what it owes, or the pixel it has not yet paid would read as
     one still to make, and it would push on past the line and back. Timed in
     drawn frames, at most two frames' worth each, as a glide is, so a stall
     slows it rather than throwing it forward.

     It rests when it is there and has all but stopped, which is soon after the
     last word of a sentence, and a new word sets it going again (kick). */
  function drift(now) {
    driftFrame = 0;
    if (!drifting || glide) return;
    if (!state || !state.follow || browsing || SCROLLING !== 'continuous') {
      rest();
      return;
    }
    var move = moveFor(drifting.aimed);
    if (move === null) {
      rest();
      return;
    }
    var dt = drifting.last === null ? FRAME_MS : Math.min(now - drifting.last, 2 * FRAME_MS);
    drifting.last = now;
    var error = move - drifting.owed;
    drifting.speed = driftVelocity(error, drifting.speed, dt);
    drifting.owed += drifting.speed * dt;
    var whole = drifting.owed > 0 ? Math.floor(drifting.owed) : Math.ceil(drifting.owed);
    if (whole) {
      var stage = scroller();
      var before = stage ? stage.scrollTop : null;
      nudge(whole);
      drifting.owed -= whole;
      /* An unreachable line at the Document's start/end cannot converge (#196).
         Rest only after a whole-pixel request actually failed to move an edge:
         subpixel accumulation is not a stall, and the manager still receives
         the scroll that can append a section. Read the bounds AFTER that call,
         since an appended section may have made the target reachable. */
      if (stage && stage.scrollTop === before &&
          ((whole < 0 && stage.scrollTop <= 0) ||
           (whole > 0 && stage.scrollTop >= stage.scrollHeight - stage.clientHeight))) {
        rest();
        return;
      }
    }
    if (Math.abs(error) < 0.5 && Math.abs(drifting.speed) < DRIFT_RESTS) {
      rest();
      return;
    }
    driftFrame = window.requestAnimationFrame(drift);
  }

  /* Below this speed, in px per ms — 2 px a second — a drift that has arrived
     has stopped: its last fraction of a pixel is not worth a frame loop. */
  var DRIFT_RESTS = 0.002;

  /* The one way a page that follows is sent after the reading when the reading
     moves: by bring() a line at a time, and in Continuous by steer(), which
     drifts what it can and brings the rest. */
  function approach(aimed) {
    return SCROLLING === 'continuous' ? steer(aimed) : bring(aimed, false);
  }

  /* A word has just been drawn. By line, the page follows only when it has
     moved onto another line: the words of one line are read with the page
     still, and the page moves up a line as the voice moves down one. This runs
     in the WebView, on the word the loop already draws, so nothing is added to
     the bridge (ADR 0005), and the loop scrolls at most once a line, never once
     a frame.

     Continuous, every word moves where the page is going — by how far along its
     line it is (leadOf) — and the drift, not the loop, moves the page there, a
     pixel at a time on its own frames. */
  function followWord(built, ranges) {
    if (!state || !state.follow || browsing || !state.words) return;
    var line = lineOf(built);
    if (!line) return;
    if (SCROLLING === 'continuous') {
      steer({ line: line, lead: leadOf(ranges, line) });
      return;
    }
    if (sameLine(followed, line)) return;
    bring({ line: line }, false);
  }

  /* Whether a sentence that is beginning can be seen: the middle of the line it
     begins on lies within the visible page as it is now — below whatever the
     navigation bar covers at this moment (#67) and above whatever the player
     covers, not the room and the open player the line position is measured
     against, because what counts is what the owner can see.

     The other half of Zotero-TTS's rule (ADR 0050): a page the owner took away
     while the reading plays is taken back at a sentence they can see beginning,
     and left alone at one they cannot. Never while the page is still moving —
     a fling coasting on after the finger lifts, which a glide would fight; the
     next sentence asks again. */
  function onVisiblePage(built) {
    if (moving()) return false;
    var view = scroller();
    var line = built ? lineOf(built) : null;
    if (!view || !line) return false;
    var middle = middleOf(line);
    if (middle === null) return false;
    var top = view.getBoundingClientRect().top + barCovered;
    return middle >= top && middle <= top + visibleOf(view);
  }

  /* At once, for what is being read now: a section that arrived wherever epub.js
     put it, and the text reflowing under an Appearance change. Nothing that was
     gliding should go on by then. */
  function place() {
    return bring(aim(), true);
  }

  /* Once per document per Utterance, and \`placed\` is what makes it once: a
     placing that causes epub.js to render a section would otherwise be answered
     by attach(), which would place again, which would render again. It is a
     WeakSet, so a document epub.js destroys is not held alive by having been
     placed in — the thing the Block records exist not to hold. */
  function placeOnce(built) {
    if (!state || !state.follow || browsing) return;
    var doc = built.window.document;
    if (state.placed.has(doc)) return;
    if (place()) state.placed.add(doc);
  }

  /* The text has reflowed under an Appearance change, so the line being spoken
     is no longer where it was put — a font change moves every line in the book,
     and the one the owner is listening to with it.

     **Not on this frame.** epub.js resizes each section's iframe from the
     section's own ResizeObserver, whose callback is
     \`requestAnimationFrame(this.resizeCheck.bind(this))\` — read out of the
     bundled epub.js — so the geometry this needs is a frame or more away, and
     placing against a box that is about to move aims at where the line was. So
     it is measured every frame until nothing needs moving, and placed each time.

     **And on every frame of the window, not once at the end.** The first version
     waited for two frames with the same geometry and then centred once; it held
     the Utterance to 0.758 px when the text grew and left it **4,285 px** out when
     the text shrank, because a page can look settled for a frame while epub.js is
     still resizing iframes and the continuous manager has yet to re-lay the views
     out. Placing every frame converges on whatever the layout ends up doing
     instead of guessing when to look, and it is nearly free: bring() scrolls only
     when the move is at least a pixel, so a settled page costs one measurement a
     frame and no scroll at all. At once, never a glide: the text has jumped by
     itself, and a glide would chase it.

     \`SETTLE_FRAMES\` is a cap and not a duration: it exists so that a document
     whose layout never settles cannot hold a frame loop open. The loop leaves
     early — three frames in which nothing needed moving — so its value is what
     a pathological document costs and not what an ordinary one does. Nothing is
     placed at all when nothing is being read: there is no line to hold, and
     scrolling a page the owner is reading with their eyes is the thing ADR 0020's
     floating player exists not to do. */
  function settle(left, still) {
    if (!state || !state.follow || browsing) return;
    var aimed = aim();
    var move = aimed ? moveFor(aimed) : null;
    if (move === null) {
      if (left > 0) window.requestAnimationFrame(function () { settle(left - 1, 0); });
      return;
    }
    var steady = Math.abs(move) < 1 ? still + 1 : 0;
    bring(aimed, true);
    if (steady >= 3 || left <= 0) return;
    window.requestAnimationFrame(function () {
      settle(left - 1, steady);
    });
  }

  /* The page following the voice, for the Utterance now starting. \`built\` is
     what showUtterance() just painted, or null.

     Two cases, and only the second moves the reading position: the section is on
     the page, and the page brings the Utterance's first line to the line
     position — a glide when it is within the visible page, which is the next
     line at every sentence that begins on a new one, a tapped sentence and a
     skip; or it is not rendered at all — the reading has run ahead of the
     document — and only a display() can get there. The page is then placed in
     attach(), when the section arrives. Continuous drifts to a sentence that
     goes on from where the last one ended rather than gliding to it (approach). */
  function follow(built) {
    if (!state || lookupHeld || lookupKeepBrowsing) return;
    if (built) {
      if (!state.follow || browsing) return;
      if (approach(aim())) state.placed.add(built.window.document);
      return;
    }
    var record = blocks.get(state.utteranceRanges[0].block);
    if (!record) return;
    /* attach() places this section on the frame after it arrives rather than
       at once, because this display is not finished when it arrives: see there.
       Not on the display's promise, which says nothing about arriving: it is
       resolved as the section's iframe starts to load, when the library's
       onShouldStartLoadWithRequest answers the iframe's about:srcdoc with a
       display of that, and epub.js resolves the display in flight whenever
       another is asked for (measured 2026-09-23, #50). */
    state.awaiting = record.section;
    try {
      /* epub.js's own dialect, and its own resolver (ADR 0011). Under the
         continuous manager this clears every view and rebuilds from the target,
         which is why it is the second case and not the first: it is what to do
         when there is no other way to reach the text, and nothing to do when the
         text is already on the page. */
      // A malformed spine ID can prevent epub.js from creating a CFI.
      // The returning section still has the sentence's Block ID (#985).
      if (record.cfi) rendition.display(record.cfi);
      else rendition.display(record.section);
    } catch (error) {
      report('could not bring the Block into view: ' + error);
    }
  }

  /* ---- keeping the document ahead of the voice ---- */

  /* The spine item the Utterance being spoken starts in, or null. Its first
     range's Block, which is unambiguous rather than a choice: rejoin.ts refuses
     to weld two Blocks from different sections, so an Utterance lies entirely
     inside one. */
  function sectionSpoken(ranges) {
    var record = ranges && ranges.length ? blocks.get(ranges[0].block) : null;
    return record ? record.section : null;
  }

  /* Render the section the reading is walking into, **because the reading needs
     it** and not because the page was scrolled to it.

     This is the chain that closed on itself (notes/NOTES_2026-09-20.md, 04:43).
     More text needs epub.js to render the next spine item. The continuous
     manager appends near the end of its laid-out text. Its original 500 px
     threshold now extends to two screens for short sections (#482).
     The only thing that scrolls while a book is being read aloud is the page
     following the voice, and it stops at the line being spoken. So a section whose text
     ends far above its own bottom runs the reading out of Utterances with the
     rest of the book still unrendered, and nothing is left that would make more:
     measured on the fixture at 05:03, one view, scrollTop 0, clientHeight 758,
     scrollHeight 3,072 — 758 + 500 is 1,258, and 1,258 < 3,072 for ever.

     The trigger is the Clip cue, once per Utterance. Exhaustion also requests
     missing text through the bridge, with a native-side deadline, so a stopped
     page or a failed prefetch cannot leave speech waiting without an exit.

     Three guards, and each is what keeps this from becoming a second, slower
     renderer racing the first:

     - **One section, the one after the voice.** The reading needs the text it is
       walking into and never a chapter beyond that.
     - **Only when that section is the manager's last view**, and then through the
       manager's own \`section.next()\` rather than a spine index of our own — the
       same call its check() makes. The view list is a contiguous run of spine
       items, because append and prepend are the only things that extend it, so
       appending out of order would put the wrong text under the reader's thumb.
       If the voice is elsewhere, prepare in a temporary offscreen view instead.
       A later last view may belong to Browsing and says nothing about the text
       the Reading needs (#153).
     - **Once per section, ever.** \`bySection\` is what the Blocks were reported
       under, so a section already reported is never rendered for this again.
       That guard is load-bearing rather than tidy: the manager trims the view
       again once it leaves the nearby text, and without it
       the same chapter would be fetched and parsed once per Utterance.

     Nothing here keeps the section alive, and that is deliberate. The Block
     records survive the view being destroyed — that is what blocks.ts is for —
     and when the voice arrives there, follow() displays it exactly as it already
     does for text that is not on the page. Offscreen preparation adds at most
     one temporary view to the nearby sections. */
  function renderAhead(section) {
    if (section === null) return;
    var manager = rendition.manager;
    if (!manager || !manager.views || !manager.q) return;
    var current = book.spine.get(section);
    var adjacent = current && current.next();
    var next = adjacent;
    while (next && bySection.has(next.index) && bySection.get(next.index).length === 0) next = next.next();
    if (!next || bySection.has(next.index) || asked.has(next.index)) return;
    var last = manager.views.last();
    if (next !== adjacent || !last || !last.section || last.section.index !== section) {
      prepareSection(next.index);
      return;
    }
    asked.add(next.index);
    /* **Through the manager's own queue**, which is the whole difference between
       this working and not. Measured at 05:09 on the fixture: appended and
       displayed straight away, the view was taken apart by the update() a scroll
       had already scheduled before its iframe had finished loading — left with
       \`displayed\` false, no \`iframe\`, a display() that never settled and no
       Blocks ever reported. epub.js's own check() does not race that, because it
       appends, displays and updates inside one queued task and the queue holds
       the next task until the promise a task returns resolves. This is the same
       task, asked for by the reading instead of by the scroll.

       **And it sweeps itself**, which the content hook below has since made a
       second look rather than the only one. Watched for five seconds at 05:13:
       the view reached \`displayed\`, held a live document and a paragraph, and
       this program had not adopted it. The cause was not this way of displaying
       it — no 'rendered' event has ever reached this program, because the
       library's own listener throws first (ADR 0036). Sweeping is idempotent
       per document. */
    manager.q.enqueue(function () {
      if (bySection.has(next.index)) return;
      // Browsing can replace the tail while this task waits in epub.js's queue.
      if (manager.views.last() !== last) {
        asked.delete(next.index);
        prepareSection(next.index);
        return;
      }
      return manager.append(next).display(manager.request);
    }).then(function () {
      sweep();
      if (bySection.has(next.index) && bySection.get(next.index).length === 0) renderAhead(next.index);
    }, function (error) {
      /* Forgotten rather than remembered as asked, so the next Clip cue tries
         again. "Once per section, ever" is right for a section that rendered;
         applied to one that failed it would be this defect again, one section
         further on — the reading stopped for good, with a sentence to show for
         it this time and nothing that would ever produce another. */
      asked.delete(next.index);
      /* Taken off the page before it finished (settleRemovedViews, #112): a
         display() cleared the views, which is a race and not a failure, and
         the next cue asks again. */
      if (error && error.openreaderRemoved) return;
      post({ type: 'openreader:text-error', sectionIndex: next.index, detail: String(error) });
    });
  }

  /* A single temporary iframe, outside the manager's visible view list. It
     uses epub.js's own View, CSS, walk and CFI generator; only its lifetime and
     placement differ. Browsing must neither starve speech nor be scrolled away
     by preparation (#153). Requests are serialized and always bounded. */
  var preparation = Promise.resolve();
  var preparingSections = new Set();
  function prepareSection(index) {
    if (bySection.has(index) || asked.has(index) || preparingSections.has(index)) return;
    asked.add(index);
    preparingSections.add(index);
    preparation = preparation.then(function () {
      if (bySection.has(index)) return;
      return new Promise(function (resolve, reject) {
        var manager = rendition.manager;
        var section = book.spine.get(index);
        var host = null;
        var view = null;
        var finished = false;
        var timer = window.setTimeout(function () { finish(new Error('Preparing the next section timed out. Press Play to try again.')); }, 15000);
        function finish(error) {
          if (finished) return;
          finished = true;
          window.clearTimeout(timer);
          try {
            if (view) {
              // This View belongs to our host, not manager.views. Its destroy
              // removes from the visible container and throws NotFoundError.
              // Settle our #112 display guard directly before removing the host.
              var pending = view.openreaderDisplays ? view.openreaderDisplays.splice(0) : [];
              for (var i = 0; i < pending.length; i++) pending[i](error || new Error('Preparation view released.'));
              view.destroy();
            }
          } catch (cleanupError) {
            error = error || cleanupError;
          }
          try { if (host) host.remove(); }
          catch (hostError) { error = error || hostError; }
          // A cleanup failure must not strand every later preparation behind
          // this promise. The owner can retry even when disposal itself failed.
          if (error) reject(error); else resolve();
        }
        try {
          if (!section || !manager || !manager.View) throw new Error('The next section is unavailable.');
          var settings = Object.assign({}, manager.viewSettings);
          if (settings.layout) settings.layout = Object.assign(Object.create(Object.getPrototypeOf(settings.layout)), settings.layout);
          view = new manager.View(section, settings);
          host = document.createElement('div');
          host.setAttribute('aria-hidden', 'true');
          host.style.cssText = 'position:absolute;left:-200vw;top:0;width:100vw;height:100vh;visibility:hidden;pointer-events:none;overflow:hidden';
          host.appendChild(view.element);
          document.body.appendChild(host);
          view.display(manager.request).then(function () {
            if (finished) { view.destroy(); return; }
            try {
              // A visible copy may have reported while this iframe loaded.
              if (!bySection.has(index)) adopt(view.contents);
              finish();
            } catch (error) { finish(error); }
          }, finish);
        } catch (error) { finish(error); }
      });
    }).then(function () {
      asked.delete(index);
      preparingSections.delete(index);
      if (bySection.has(index) && bySection.get(index).length === 0) renderAhead(index);
    }, function (error) {
      asked.delete(index);
      preparingSections.delete(index);
      if (!bySection.has(index)) post({ type: 'openreader:text-error', sectionIndex: index, detail: String(error) });
    });
  }

  /* ---- a section arriving, or arriving again ---- */

  /* Whether the Utterance being read lives in this section. Asked so that a
     section rendering while the reading is elsewhere neither re-installs nor
     reports: that is the reader turning a page, not a problem. */
  function covers(section, ranges) {
    for (var i = 0; i < ranges.length; i++) {
      var record = blocks.get(ranges[i].block);
      if (record && record.section === section) return true;
    }
    return false;
  }

  function attach(contents) {
    if (!contents || !contents.document || !contents.document.defaultView) return;
    var known = maps.has(contents.document);
    adopt(contents);
    if (known) return;

    /* The section that just rendered may be the one being read: its document is
       new, so the highlight has to be built against it. */
    if (!state || !covers(contents.sectionIndex, state.utteranceRanges)) return;
    var built = showUtterance();
    if (!built) return;
    /* Quietly: the word is painted here and the page is placed below, at once,
       rather than by a glide from a word that has only just been laid out. */
    showAt(state.next - 1, true);
    /* And it arrived wherever epub.js put it, which is not the line position.
       Two ways in: the reading ran ahead of the document and follow() displayed
       the section, or the manager destroyed this section's view and rebuilt it
       while the same Utterance was being spoken. Both want placing now that
       there is something to measure — and the first wants it a frame from now.

       **A section follow() asked for arrives before its display has finished**
       (#50). This runs in epub.js's content hook, and the same display goes on,
       in the same task, to its own moveTo(): a scroll to the top of the Block the
       CFI names, added to whatever this scrolled. Measured on the owner's book at
       19:28 on 2026-09-23, Play with the page scrolled away from Block 6.13: the
       centring scrolled 725 px, the moveTo 958 px more, and the sentence — painted
       — ended 724 px above the top of the screen. So the Utterance is painted now
       and placed on the next frame, after that moveTo and after the views are
       shown, through settle(), which also follows the page while fill() lays the
       neighbouring sections out around it. A section that arrives any other way
       has no scroll of epub.js's behind it, and is placed at once. */
    if (state.awaiting === contents.sectionIndex) {
      state.awaiting = null;
      var mine = state;
      window.requestAnimationFrame(function () {
        if (state === mine) settle(SETTLE_FRAMES, 0);
      });
    } else {
      placeOnce(built);
    }
    start();
  }

  function sweep() {
    var list = rendition.getContents();
    var lowest = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && (lowest === null || list[i].sectionIndex < lowest)) lowest = list[i].sectionIndex;
      /* A throw here would come out inside epub.js's own event emitter and take
         the rest of its listeners with it. Reported instead — which is not a
         capability check and not a fallback: there is no second way to draw a
         highlight, only a way to say that this one could not be drawn. */
      try {
        attach(list[i]);
      } catch (error) {
        report('could not read the rendered section: ' + error);
      }
    }
    /* The top of what is on the page, kept for the one case that has to put it
       back — see the resize handler. Only when something is on the page: an empty
       sweep is the blank we are recovering from, and forgetting where we were is
       how the recovery would lose its target. */
    if (lowest !== null) onScreen = lowest;
  }

  /* ---- nothing above the page moves while the page does (#58, ADR 0045) ---- */

  /* epub.js keeps the text still, whenever it changes what lies above the
     viewport, by scrolling the page itself: trim() erases the sections that have
     left the top of the screen and scrolls back by their height, and a section
     prepended above scrolls the page on by its own height once it has laid out
     (counter()). iOS drops that scroll while it is moving the page itself —
     under the finger, in a fling's momentum, in the bounce at either end — and
     the text jumps by the whole section. Measured on the owner's book (#58): a
     5,362 px section erased above left the page 5,362 px further on, past the
     laid-out text and empty for six frames; four sections prepended during the
     bounce at the top left it four sections back, empty for half a second. An
     \`Element.scrollBy()\` in place of the assignment was dropped the same way,
     and a scroll set while iOS was not moving the page was kept every time.

     So nothing above the viewport changes while the page moves. A trim, and a
     check() that would prepend, are parked, and run through the manager's own
     queue once the page has come to rest. Below the viewport nothing needs
     adjusting, so appending goes on as before and a fling forward is not held
     up at all: the sections it leaves behind keep their height, empty, until
     the first rest. A fling back stops at the top of the text laid out so far,
     as it does at the top of a document, and the chapter before is laid out
     once the page is still (docs/design/0045).

     **The program's own scroll is not the page moving** (#71, ADR 0050). What
     drops epub.js's correction is iOS moving the page; the page following the
     reading is this program setting the position, synchronously, through the
     same assignment epub.js's correction makes, and a correction between two of
     them is kept — measured, an erase above between per-frame program scrolls
     left the text where it was (notes/NOTES_2026-09-24.md, 02:35;
     notes/NOTES_2026-09-26.md, 01:42). Continuous moves the page all the while a
     sentence is read, and counted as moving it would park every trim until the
     reading paused, and the sections behind it would pile up for as long as the
     owner listened. So a scroll event that finds the page where the program
     last put it (\`ownTop\`, set in nudge()) is not movement, and neither is a
     frame that does. Any other position is, exactly as before: a finger, a
     fling, a bounce, epub.js's own correction. */
  var REST_MS = 200;
  var REST_FRAMES = 4;
  var parked = { trim: false, check: false };
  var scrolledAt = -Infinity;
  var scrolledTop = null;
  var ownTop = null;
  var resting = { top: null, since: 0, frames: 0 };
  var watching = false;

  /* The program's own position is the program's only until something else
     moves the page: from the first scroll event anywhere else, it is forgotten
     (\`ownTop = null\`), and a finger or a fling that later passes through it or
     comes to rest against it counts as moving like any other position. Kept, it
     would open the gate in the middle of a fling that bounced against the place
     the program last left the page — #58's jump, which the gate exists for. */
  function noteScroll() {
    var stage = scroller();
    var top = stage ? stage.scrollTop : null;
    if (top !== null && top === ownTop) {
      scrolledTop = top;
      return;
    }
    ownTop = null;
    scrolledAt = performance.now();
    scrolledTop = top;
  }

  /* Whether the page may be moving now: a scroll event within REST_MS, or a
     position that has changed since the last one, which is iOS's newer position
     arrived ahead of its event. Neither a quiet spell nor touches can say the
     opposite. The WebView's scroll events stop for 100 to 280 ms at a time while
     a fling goes on, whenever its main thread is laying a section out, and a
     finger that lands on a moving page reached the page's touch listeners in 1
     to 4 of 10 flicks: iOS takes that touch for itself, to stop the scroll. */
  function moving() {
    var stage = scroller();
    if (!stage) return false;
    return performance.now() - scrolledAt < REST_MS || (scrolledTop !== null && stage.scrollTop !== scrolledTop);
  }

  /* At rest is the position unchanged for REST_MS, over at least REST_FRAMES
     successive animation frames. A frame reads the position iOS last sent even
     straight after a long task, when a timer's reading could still be the one
     from before it. The loop runs only while something is parked. A frame that
     finds the page where the program put it counts as still (see above). */
  function watchForRest(now) {
    var stage = scroller();
    var top = stage ? stage.scrollTop : null;
    if (top !== resting.top && !(resting.top !== null && top !== null && top === ownTop)) {
      /* Somewhere the program did not put it: forgotten here too (noteScroll). */
      if (top !== ownTop) ownTop = null;
      resting.top = top;
      resting.since = now;
      resting.frames = 0;
    } else {
      resting.top = top;
      resting.frames += 1;
    }
    if (moving() || now - resting.since < REST_MS || resting.frames < REST_FRAMES) {
      window.requestAnimationFrame(watchForRest);
      return;
    }
    watching = false;
    var manager = rendition.manager;
    /* Through the queue, as epub.js schedules its own trim, and through the
       wrappers below, which look again when the task runs: a fling that starts
       in between parks it again. */
    if (parked.trim) {
      parked.trim = false;
      manager.q.enqueue(manager.trim.bind(manager));
    }
    if (parked.check) {
      parked.check = false;
      manager.q.enqueue(manager.check.bind(manager));
    }
  }

  function watch() {
    if (watching) return;
    watching = true;
    resting.top = null;
    window.requestAnimationFrame(watchForRest);
  }

  /* epub.js's two corrections that keep the text still are not a finger
     dragging it (#198). \`erase()\`, from trim(), scrolls back by the height of
     a section it erases above the page, and \`counter()\` scrolls on by what a
     section prepended above has grown (both read out of the bundled epub.js).
     The text, and a finger resting on it, stay where they were, and so does
     the finger's \`clientY\` in its section document; dragged() would read the
     scroll alone as a drag of the whole section's height, and the next
     tremble of the finger turned the player's A to M. So each correction moves
     the finger's starting scroll by what it actually scrolled, read before and
     after, which leaves the finger's travel what it was: a resting finger
     stays a tap's jitter, a drag under way keeps the distance it has covered,
     and a correction iOS dropped (see holdStill) moves nothing. */
  function keepFingerOnText(manager) {
    if (!manager) return;
    ['erase', 'counter'].forEach(function (name) {
      var correct = manager[name];
      if (typeof correct !== 'function') return;
      manager[name] = function () {
        var stage = scroller();
        var before = stage ? stage.scrollTop : null;
        var result = correct.apply(this, arguments);
        if (stage && before !== null && touchTop !== null) touchTop += stage.scrollTop - before;
        return result;
      };
    });
  }

  function holdStill(manager) {
    if (!manager || !manager.q) return;
    var trim = manager.trim;
    manager.trim = function () {
      if (!moving()) return trim.apply(this, arguments);
      parked.trim = true;
      watch();
      return Promise.resolve();
    };
    var check = manager.check;
    manager.check = function (left, top) {
      /* check() prepends when the scroll it last heard, the manager's own
         \`scrollTop\`, is within its offset of the top of the laid-out text. For
         this one call it hears the offset instead, which prepends nothing:
         everything else check() does, appending below and showing and destroying
         views, goes ahead. */
      var offset = top || this.settings.offset || 0;
      if (this.scrollTop - offset >= 0 || !moving()) return check.apply(this, arguments);
      parked.check = true;
      watch();
      var real = this.scrollTop;
      this.scrollTop = offset;
      try {
        return check.apply(this, arguments);
      } finally {
        this.scrollTop = real;
      }
    };
  }

${BROWSING_SOURCE}
  /* ---- the bar over the top (#67, ADR 0048) ---- */

  /* Space as tall as the navigation bar above the document's first line.

     The bar floats over the top of the page so that hiding it moves no text,
     and the price is the same one the player pays at the bottom: what is under
     it cannot be read while it is shown. At the bottom that is the last lines of
     a screen, and the reading scrolls past them; at the top it would be the first
     line of the book and the first line of every chapter chosen from the
     contents, which is where epub.js puts what it displays.

     A pseudo-element and not padding, and the difference is the whole choice:
     padding on the container changes the size the stage measures, and a stage
     that changes size destroys every view (the blank open, below). A ::before is
     laid out before the first view and moves nothing else; epub.js prepends its
     views as children, which never go in front of it. */
  function reserve(previousPlayerHeight) {
    var style = document.getElementById('openreader-bar');
    if (!style) {
      style = document.createElement('style');
      style.id = 'openreader-bar';
      document.head.appendChild(style);
    }
    var rules = barReserved > 0
      ? '.epub-container::before { content: ""; display: block; height: ' + barReserved + 'px; }'
      : '';
    /* The final linear spine view can precede non-linear appendices. epub.js
       puts its spine index in the wrapper's ref. Keeping the space outside
       that wrapper leaves the iframe, text positions and stage size intact. */
    var playerHeight = Math.max(openPlayer, covered);
    if (playerHeight > 0) {
      var last = book.spine.last();
      if (last) rules += '.epub-container:has(> .epub-view[ref="' + last.index + '"]:last-child)::after'
        + ' { content: ""; display: block; height: ' + (playerHeight + 8) + 'px; }';
    }
    if (style.textContent === rules) return;
    /* Keep a reader already at the end there when the end-of-book note
       arrives after the final cue. An earlier passage keeps its position. */
    var view = previousPlayerHeight > 0 && playerHeight > previousPlayerHeight ? scroller() : null;
    var atEnd = view && Math.abs(view.scrollHeight - view.clientHeight - view.scrollTop) <= 1;
    style.textContent = rules;
    if (atEnd) {
      var remaining = view.scrollHeight - view.clientHeight - view.scrollTop;
      if (remaining > 1) nudge(remaining);
    }
  }

  /* ---- epub.js's queues, away from the screen and after a clear (#112) ---- */
${EPUB_GUARDS_SOURCE}
  /* Where epub.js puts a section it already has on the page: at the top of the
     container, by scrolling to the view's offsetTop — which the space above
     counts in, so that section's first line would go under the bar. A section it
     has to lay out first lands below the space on its own, because the scroll
     starts at zero. offset() is read in exactly one place in the bundled epub.js,
     that display, so this moves nothing else. */
  function landBelowBar(manager) {
    var View = manager && manager.View;
    if (!View || !View.prototype || View.prototype.openreaderBelowBar) return;
    var offset = View.prototype.offset;
    View.prototype.offset = function () {
      var at = offset.apply(this, arguments);
      return { top: Math.max(0, at.top - barReserved), left: at.left };
    };
    View.prototype.openreaderBelowBar = true;
  }

  /* Where epub.js puts a place inside a section, a Contents row's fragment
     (#307): display() asks the view for locationOf() that element and scrolls by
     it. The scroll can go no further than the view's frame is tall, and the frame
     can still be shorter than its document then. Measured on the Gutenberg
     Pride and Prejudice, a row to CHAPTER XXX. in a file laid out for the first
     time: at the move the frame was 74,711 px and its document 119,833, so the
     scroll stopped at its end, 73,953, with the heading 23,430 px further down
     (notes/NOTES_2026-10-20.md). epub.js grew the frame 16 ms later and left the
     scroll where it was. So the view is fitted to its document first, which is
     the expand() epub.js would have run next. locationOf() is read in exactly
     those two places in the bundled epub.js, both in that display, so this
     changes nothing else. */
  function locateInWholeView(manager) {
    var View = manager && manager.View;
    if (!View || !View.prototype || View.prototype.openreaderLocatesWhole) return;
    var locationOf = View.prototype.locationOf;
    View.prototype.locationOf = function () {
      try {
        if (typeof this.expand === 'function') this.expand();
      } catch (error) {
        report('could not fit a view to its document before placing a fragment: ' + error);
      }
      var source = typeof arguments[0] === 'string' && /#(or-source-(\\d+)-*)$/.exec(arguments[0]);
      var doc = source && this.contents && this.contents.document;
      if (doc && doc.body && !doc.getElementById(source[1])) {
        var link = doc.body.getElementsByTagName('*')[Number(source[2])];
        if (link && (link.hasAttribute('href') || link.hasAttribute('data-or-link'))) {
          var box = link.getBoundingClientRect();
          return { top: box.top, left: box.left };
        }
      }
      return locationOf.apply(this, arguments);
    };
    View.prototype.openreaderLocatesWhole = true;
  }

  /* #319: record the upper visible passage BEFORE resize clears the views.
     rendition.location is only the last reported location: during a scroll it
     can still name an earlier passage. scrolledLocation maps the live viewport
     without changing layout. Do NOT call rendition.currentLocation here: its
     manager.currentLocation calls updateLayout, which overwrites _stageSize
     with the NEW container size before resize compares it, suppressing clear
     and leaving old-width iframes. Our flow is always scrolled-continuous.
     Passing the mapped CFI through resize lets epub.js do its own one redisplay.
     This is only the rendition's visual location, never a Reading Position.

     An explicit target wins. During rapid resizing there can already be no
     views; keep the last captured location then instead of replacing it with
     an empty one. The existing blank-open recovery remains the final fallback. */
  var resizeAnchor = null;

  /* The native redisplay can clamp at a section's end BEFORE fill() appends
     its neighbour. A correct CFI alone then ends at the viewport's bottom.
     After display/fill, put that text below the visible header, remeasuring
     while the section frames settle. No new display and no speech/position
     message. A finger, another browse or Return cancels this short settle. */
  function restoreResizeAnchor(anchor, left, still) {
    if (resizeAnchor !== anchor || (!browsing && state && state.follow)) return;
    var list = rendition.getContents();
    var stage = scroller();
    var move = null;
    if (stage) {
      for (var i = 0; i < list.length; i++) {
        var contents = list[i];
        if (contents.sectionIndex !== anchor.section) continue;
        var frame = contents.document.defaultView.frameElement;
        if (!frame) continue;
        var at = contents.locationOf(anchor.cfi);
        move = frame.getBoundingClientRect().top + at.top - stage.getBoundingClientRect().top - barCovered - (anchor.gap || 0);
        break;
      }
    }
    var steady = move !== null && Math.abs(move) < 1 ? still + 1 : 0;
    if (move !== null && Math.abs(move) >= 1) nudge(move);
    // Reflow changes the pixel offset of the same passage. A drag cancels
    // the anchor, so only layout corrections update this baseline (#762).
    if (anchor.lookup && lookupHeld && stage) lookupTop = stage.scrollTop;
    // Keep the target after settling. One native drag can resize again after
    // several quiet frames; raw viewport start now includes text UNDER the bar.
    // Recapturing it walks backwards. Only a new owner action releases it.
    if (steady >= 3 || left <= 0) return;
    window.requestAnimationFrame(function () { restoreResizeAnchor(anchor, left - 1, steady); });
  }

  function keepPlaceOnResize(manager) {
    if (!manager || manager.openreaderKeepsResizePlace) return;
    // The window can grow before epub.js receives its debounced resize.
    // Keep the old scroll range until we have mapped the upper line. Otherwise
    // the browser clamps scrollTop near the end and we capture earlier text.
    // Let the bar spacer move the text with it, without a second adjustment
    // from the browser's own scroll anchoring (#753).
    var style = manager.container && manager.container.style;
    function keepHeight() {
      if (style && manager._stageSize && manager._stageSize.height > 0)
        style.maxHeight = manager._stageSize.height + 'px';
    }
    if (style) style.overflowAnchor = 'none';
    keepHeight();
    var resize = manager.resize;
    manager.resize = function (width, height, target) {
      lookupResize = lookupHeld && lookupSelection ? { selection: lookupSelection, focus: lookupFocus } : null;
      if (target) resizeAnchor = null;
      else if (resizeAnchor && (browsing || !state || !state.follow)) {
        target = resizeAnchor.cfi;
      } else {
        try {
          var visible = this.scrolledLocation();
          // The raw mapping begins BEHIND the floating navigation bar. Capture
          // the first visible line instead, using epub.js's same mapping API
          // without currentLocation's layout side effect. A section ending
          // entirely under the bar is passed over for the next visible one.
          if (this.container) {
            var edge = this.container.getBoundingClientRect().top + barCovered;
            var contents = rendition.getContents();
            for (var i = 0; i < visible.length; i++) {
              var entry = visible[i];
              var content = contents.find(function (item) { return item.sectionIndex === entry.index; });
              var frame = content && content.document.defaultView.frameElement;
              if (!frame) continue;
              var bounds = frame.getBoundingClientRect();
              if (bounds.bottom <= edge) continue;
              var from = Math.max(0, edge - bounds.top);
              // Text mapping skips an illustration and returns the paragraph
              // after it. Keep the picture under the visible edge instead (#763).
              var doc = content.document;
              var hit = doc.elementFromPoint && doc.elementFromPoint(bounds.width / 2, from + 1);
              var picture = hit && hit.closest && hit.closest('img, svg');
              var start = picture && content.cfiFromNode(picture);
              if (!start && !barCovered) break;
              if (!start) start = this.mapping.page(content, content.cfiBase, from, from + 1).start;
              if (!start) continue;
              visible = visible.slice(i);
              visible[0] = Object.assign({}, entry, { mapping: { start: start, end: entry.mapping.end } });
              break;
            }
          }
          var location = rendition.located(visible);
          if (location && location.start && location.start.cfi) {
            rendition.location = location;
            target = selectionPath(location.start.cfi);
            if (browsing || !state || !state.follow) resizeAnchor = { cfi: target, section: location.start.index };
          }
        } catch (error) {
          report('could not capture the page before a resize: ' + error);
        }
      }
      if (lookupHeld && resizeAnchor && lookupScrolled(this.container)) browsedDuringLookup = true;
      if (style) style.maxHeight = '';
      try {
        return resize.call(this, width, height, target);
      } finally {
        keepHeight();
      }
    };
    manager.openreaderKeepsResizePlace = true;
  }

  /* ---- the blank open (notes/NOTES_2026-09-20.md, 01:51) ---- */

  /* A resize destroys every view, and epub.js only puts them back if it has
     somewhere to put them.

     Read out of the bundled epub.js and then measured on the device. The stage's
     resize observer calls the manager's \`resize\`, which — whenever the size really
     changed — calls \`this.clear()\` and destroys every view. The rendition's own
     handler then re-displays:

         onResized(size, cfi) {
           this.emit(RENDITION.RESIZED, ...);
           this.location && this.location.start && this.display(cfi || this.location.start.cfi);
         }

     **\`this.location\` is set by \`reportLocation\`, which first runs when the
     opening \`display()\` resolves.** A resize that lands in the window before that
     — the reader's own layout settling, a navigation transition finishing — finds
     no location, re-displays nothing, and leaves a blank page with zero views, an
     empty container and \`currentLocation()\` answering \`{}\`. Which is exactly the
     state recorded on 2026-09-19 at 20:44 and 22:55, on two different books, with
     the app already holding the Blocks of sections that had rendered and gone.

     Measured both ways on the device: a forced resize with a location recovers to
     two views in 700 ms; the same resize with the location cleared leaves zero
     views and zero children for good.

     So this is the case epub.js drops, and nothing else: when it has a location it
     recovers and this stays out of the way. Not a capability check and not a second
     way to render — it is the only way, run when the library has declined to run
     it. */
  var displaying = false;
  var resizedPage = false;
  rendition.on('resized', function () {
    // Invalidate an older frame loop while retaining its text across the drag.
    if (resizeAnchor) {
      resizeAnchor = { cfi: resizeAnchor.cfi, section: resizeAnchor.section, lookup: lookupHeld };
      if (lookupHeld) lookupTop = null;
    }
    resizedPage = true;
    if (rendition.location && rendition.location.start) return;
    if (onScreen === null || displaying) return;
    /* The section that was at the top of the page, not the start of the book: on a
       resumed reading, spine item 0 would be the cover. Under a scrolled layout the
       reader may have been partway into it, so they land slightly early rather than
       somewhere unpredictable — the same trade the contents list makes, and better
       than the nothing this replaces. */
    displaying = true;
    try {
      rendition.display(onScreen);
    } catch (error) {
      report('could not restore the page after a resize: ' + error);
    }
    /* Cleared on the next paint rather than on the promise: a display that rejects
       would otherwise wedge this shut for the life of the document. */
    window.setTimeout(function () {
      displaying = false;
    }, 0);
  });

  // A resize's redisplay moves to its CFI AFTER attach has painted the new
  // document. Restore Following after that move, not before it. settle itself
  // refuses to move a Browsing page, including one browsed during the resize.
  rendition.on('displayed', function () {
    if (!resizedPage) return;
    resizedPage = false;
    var anchor = resizeAnchor;
    var selection = lookupResize;
    window.requestAnimationFrame(function () {
      var focus = restoreLookupSelection(selection, anchor);
      if (anchor) restoreResizeAnchor(anchor, SETTLE_FRAMES, 0);
      else settle(SETTLE_FRAMES, 0);
      if (focus) focus();
    });
  });

  /* Every section document epub.js displays, as it displays it: the first one,
     one the continuous manager appends or prepends, one it rebuilds after
     destroying it, one renderAhead asked for.

     **Through epub.js's content hook, not its 'rendered' event, which has never
     reached this program** (ADR 0036, #34). The library's template registers
     its own 'rendered' listener first, that listener JSON.stringifies the whole
     Section, a Section is cyclic, and epub.js's emitter has no try — so the
     dispatch ends at the library's listener, every time. The hook chain runs
     each hook in its own try, for every display, before the view is shown; it
     is the chain the library's own theme arrives through. The defect it closes
     was a chapter carrying that theme and not this program's stylesheet:
     reached by a fast fling, displayed after the last 'relocated', and left
     white on a dark page, at the book's own size, deaf to taps. */
  rendition.hooks.content.register(sweep);
  /* A drag in the margins between the section documents is heard here; see
     dragged. The container is built with the manager and lives as long as it. */
  var stage = scroller();
  listenForPageInput(document);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') cancelLookupRestore();
  });
  window.addEventListener('pagehide', cancelLookupRestore);
  if (stage) stage.addEventListener('touchmove', dragged, { passive: true });
  if (stage) stage.addEventListener('touchstart', landed, { passive: true });
  if (stage) stage.addEventListener('wheel', forgetResizeAnchor, { passive: true });
  if (stage) stage.addEventListener('mousedown', forgetResizeAnchor, { passive: true });
  if (stage) stage.addEventListener('keydown', forgetResizeAnchor);
  /* The page's own scroll, which is how the program knows it moves; and the
     manager whose trims and prepends wait for it to stop (#58). */
  if (stage) stage.addEventListener('scroll', noteScroll, { passive: true });
  holdStill(rendition.manager);
  keepTableSwipes();
  keepNearbySections(rendition.manager);
  keepFingerOnText(rendition.manager);
  landBelowBar(rendition.manager);
  locateInWholeView(rendition.manager);
  keepPlaceOnResize(rendition.manager);
  readLocationWithoutReflow(rendition.manager);
  settleRemovedViews(rendition.manager);
  tickWithoutFrames(rendition.manager && rendition.manager.q);
  tickWithoutFrames(rendition.q);
  refillShortOpening(rendition.manager);
  /* And again whenever the reading position moves, which is what keeps
     \`onScreen\` current after the manager trims a view — a trim displays
     nothing, so the hook does not hear it. Idempotent per document: one lookup
     per rendered view. */
  rendition.on('relocated', sweep);
  /* Every spine item's href, in spine order and in the spine's own spelling.

     The contents list cannot exist without it (ADR 0020): a row is a navigation
     entry, a navigation entry is an href, and the only thing a row can be seeked
     to is a spine index. \`adopt\` already reads one of these per section, so this
     is the same accessor in a loop rather than a new mechanism.

     Unmodified — not resolved, not decoded, not trimmed. These are package-relative
     manifest hrefs. \`core/document/contents.ts\` also registers the package-rooted
     aliases that the bundled renderer produces for EPUB 3 navigation (#125);
     NCX navigation still arrives as raw hrefs. A spine item that will not resolve contributes the
     empty string, which that lookup ignores, rather than shortening the array and
     shifting every index after it. */
  var missingFiles = [];
  function spineHrefs() {
    var hrefs = [];
    for (var i = 0; i < book.spine.length; i++) {
      var item = null;
      try {
        item = book.spine.get(i);
      } catch (error) {
        item = null;
      }
      hrefs.push(item && item.href ? item.href : '');
      if (item && !item.href && item.linear === false) missingFiles.push(i);
    }
    return hrefs;
  }

  /* The shape of the document, once and before any section reports, so the app
     never has to act on a section without knowing whether another follows it.
     The spine's length is set by the unpack that a rendition cannot exist
     without, so by here it is a number. */
  post({ type: DOCUMENT, spine: book.spine.length, hrefs: spineHrefs(), language: declaredLanguage });
  // epub.js skips slots without files (#234). Reading and Skip need their
  // empty reports to cross them without requesting an impossible load (#858).
  missingFiles.forEach(function (index) {
    bySection.set(index, []);
    post({ type: BLOCKS, sectionIndex: index, section: '', blocks: [], sizes: null });
  });
  /* Installed from the library's onReady, which fires after rendition.display()
     resolved — so the first section has already been through epub.js's hook
     chain, before the hook above was registered. */
  sweep();

  /* ---- the one entry point ---- */

  /* Read the first block below the floating header on demand. Only shared-file
     chapters need a block ordinal. A Range around the actual text handles split
     blocks whose parent element extends across several chapter headings. */
  function contentsPlace() {
    var stage = scroller();
    if (!stage) return null;
    var top = stage.getBoundingClientRect().top + barCovered;
    var bottom = top + visibleOf(stage);
    var list = rendition.getContents();
    var trailingPlace = null;
    for (var i = 0; i < list.length; i++) {
      var content = list[i];
      var doc = content && content.document;
      var frame = doc && doc.defaultView && doc.defaultView.frameElement;
      if (!frame) continue;
      var bounds = frame.getBoundingClientRect();
      if (bounds.bottom <= top || bounds.top >= bottom || bounds.height <= 0) continue;
      var section = content.sectionIndex;
      var place = { sectionIndex: section, block: null };
      var ids = bySection.get(section);
      var map = maps.get(doc);
      if (!ids || !ids.length || !map) return place;
      var edge = top - bounds.top;
      var range = doc.createRange();
      var endsAbove = function (ordinal) {
        var parts = map.get(ids[ordinal]).parts;
        range.setStart(parts[0].node, 0);
        var last = parts[parts.length - 1].node;
        range.setEnd(last, last.nodeType === 1 ? last.childNodes.length : last.length);
        return range.getBoundingClientRect().bottom <= edge;
      };
      // A previous frame's bottom margin can overlap the next chapter landing.
      if (bounds.bottom < bottom && endsAbove(ids.length - 1)) {
        trailingPlace = { sectionIndex: section, block: ids.length - 1 };
        continue;
      }
      // A chapter is the first visible passage once the preceding block ends
      // above the header. Measure only chapter boundaries, even in long files.
      var anchors = sectionAnchors.get(doc) || [];
      place.block = 0;
      for (var j = 0; j < anchors.length; j++) {
        var start = anchors[j][1];
        if (start > place.block && start < ids.length && endsAbove(start - 1)) place.block = start;
      }
      return place;
    }
    return trailingPlace;
  }

  function dispatch(message) {
    if (message.kind === 'markdownLinks') {
      markdownLinks = new Set(message.hrefs);
      rendition.getContents().forEach(function (item) { bindMarkdownLinks(item.document); });
      return;
    }
    if (message.kind === 'contentsPlace') {
      post({ type: 'openreader:contents-place', request: message.request, place: contentsPlace() });
      return;
    }
    if (message.kind === 'measureHighlight') { measureHighlight(message); return; }
    if (message.kind === 'savedHighlights') {
      savedMarks = message.marks.slice().sort(function (a, b) { return a.id - b.id; });
      rendition.getContents().forEach(drawSaved);
      return;
    }
    if (message.kind === 'prepare') {
      // Exhaustion is an explicit request, including a retry after a timeout.
      // It must not wait behind a stuck visible manager queue (#153).
      asked.delete(message.section);
      prepareSection(message.section);
      return;
    }
    if (message.kind === 'lookup') {
      if (message.generation !== undefined) {
        if (message.generation < lookupGeneration) return;
        // An activation can be the first delivery after a suspended close.
        if (message.enabled && message.generation > lookupGeneration) closeLookup(false);
        lookupGeneration = message.generation;
      }
      if (message.expand && lookupEnabled) expandLookupSelection(message.expand.from, message.expand.to, message.expand.request);
      /* UIKit's selection handles can consume the DOM touchend. The enclosing
         native reader observes the release even when the iframe does not. */
      if (message.selectionReleased) releaseSelection();
      if (message.releaseBrowsing && !lookupHeld) lookupKeepBrowsing = false;
      if (typeof message.enabled === 'boolean') lookupEnabled = message.enabled;
      if (message.close || !lookupEnabled) closeLookup(message.resumeFollow === true);
      return;
    }
    if (message.kind === 'inset') {
      /* Apply the measured geometry without re-aiming the Reading. reserve()
         handles the extra scroll at the end when a taller Player needs it. */
      var previousPlayerHeight = Math.max(openPlayer, covered);
      covered = typeof message.bottomPx === 'number' && isFinite(message.bottomPx) && message.bottomPx > 0 ? message.bottomPx : 0;
      openPlayer = typeof message.openPx === 'number' && isFinite(message.openPx) && message.openPx > 0 ? message.openPx : 0;
      reserve(previousPlayerHeight);
      return;
    }
    if (message.kind === 'following') {
      /* The owner's Line Position and way of scrolling (#71). Unlike the inset
         above, this is the owner asking for the line somewhere else, so a page
         that is following the reading goes there now — a glide within the
         visible page, a jump beyond it, as every move of the page is made. A
         page the owner has browsed away stays where they put it.

         Leaving Continuous forgets what it drifted towards, so By line starts
         from the line the words are on and not from one carried past its place. */
      var share = message.linePosition;
      if (typeof share !== 'number' || !isFinite(share) || share < 0 || share > 1) return;
      LINE_POSITION = share;
      if (message.scrolling === 'line' || message.scrolling === 'continuous') SCROLLING = message.scrolling;
      if (SCROLLING !== 'continuous') {
        halt();
        drifting = null;
      }
      if (state && state.follow && !browsing) approach(aim());
      return;
    }
    if (message.kind === 'bar') {
      /* The navigation bar, which comes and goes with the player (#67). Nothing
         is re-centred, for the reason the 'inset' branch gives: hiding the bar
         moves no text, and scrolling to the new middle would. The space kept
         above the document changes only with the bar's own height. */
      barCovered = typeof message.coveredPx === 'number' && isFinite(message.coveredPx) && message.coveredPx > 0 ? message.coveredPx : 0;
      var reserved = typeof message.reservedPx === 'number' && isFinite(message.reservedPx) && message.reservedPx > 0 ? message.reservedPx : 0;
      if (reserved !== barReserved) {
        barReserved = reserved;
        reserve();
      }
      return;
    }
    if (message.kind === 'appearance') {
      /* How the text is set, from the Appearance sheet (ADR 0019). It arrives as
         finished CSS rather than as a font and a size, so that what a rule may
         say is decided once, on the side that can be tested — \`appearanceCss\`
         builds it out of a fixed list and a clamped number, and in particular
         cannot declare \`user-select\`, which would silently stop the highlight
         painting.

         The page is restyled and then placed again, because a change that
         reflows the text moves the line being spoken away from the line
         position. That is
         the opposite of what the 'inset' message does above, and the difference
         is the whole of it: the player collapsing does not move a single
         character, and a font change moves every one of them. */
      APPEARANCE = typeof message.css === 'string' ? message.css : '';
      restyle();
      settle(SETTLE_FRAMES, 0);
      return;
    }
    if (message.kind === 'measured') {
      /* The bridge has decided the Document's body text size (ADR 0030), so the
         sections still to render are not counted. Nothing is restyled or
         re-centred here: the CSS for the decided size, if it differs from what
         is installed, arrives as an ordinary 'appearance' message. */
      MEASURE = false;
      return;
    }
    if (message.kind === 'theme') {
      /* Light or dark, from General (ADR 0022). Finished CSS again, and built from
         a two-word argument rather than from anything the owner typed, so it
         cannot declare \`user-select\` either.

         **Nothing is re-centred here**, and that is the difference from the
         'appearance' message above: a colour change moves not one character, so
         the sentence being spoken is exactly where it was. This is the 'inset'
         case, not the font case. */
      THEME = typeof message.css === 'string' ? message.css : '';
      restyle();
      return;
    }
    if (message.kind === 'highlight') {
      /* The owner's Highlight Colours, from the Appearance drawer (#118). Finished
         CSS again: \`highlightCss\` builds it, SELECTABLE first, from colours
         read through the model, so it cannot declare \`user-select: none\`. A
         message that is not a string is dropped rather than read as empty,
         which would take SELECTABLE with it and stop the highlight painting.

         Nothing is re-centred, as for the theme: a colour moves no character.
         The two Highlight objects stay registered, so the word stays painted
         over the sentence. */
      if (typeof message.css !== 'string') return;
      CSS_TEXT = message.css;
      sentencePaints = message.sentencePaints !== false;
      wordPaints = message.wordPaints !== false;
      restyle();
      /* A new ::highlight() rule restyles nothing WebKit repaints: the marks kept
         the old colours on the iOS 27.0 simulator until something else repainted
         them (#118, notes 2026-10-02). So the Blocks they cover are repainted
         whole, as put() does for a mark that moves (ADR 0038). */
      repaintHighlighted();
      return;
    }
    if (message.kind === 'clear') {
      stop();
      halt();
      state = null;
      followed = null;
      clearHighlights();
      return;
    }
    if (message.kind === 'hold') {
      stop();
      if (state) state.held = true;
      /* The owner paused (#71): the page stops with the voice, on this frame —
         a glide ends where it is, and Continuous's drift rests rather than
         easing on for the second its follower would take. Not the hold after a
         Clip cued while paused, which would cut short the glide a tapped
         sentence or a skip has just begun. */
      if (message.stop) halt();
      return;
    }
    if (message.kind === 'browse') {
      /* A Contents row, playing or paused (#52, #107). The display that moves
         the page comes right after this, so the sections it renders, the
         reading's own among them, arrive to a page that is not following. */
      setBrowsing(true);
      halt();
      return;
    }
    if (message.kind === 'return') {
      if (lookupHeld) return;
      lookupKeepBrowsing = false;
      /* M (#71, #53): the page goes back to the reading and follows it again,
         and nothing starts. To the sentence being shown, and within it to the
         line the spoken word is on (aim()), so a reading that is playing keeps
         its words; by a glide, a jump or a display, as follow() decides. With no
         sentence shown there is nowhere to go, and the page only stops browsing:
         the bridge sends a revealed 'speak' instead whenever the reading has a
         sentence this program is not showing. */
      halt();
      setBrowsing(false);
      if (!state) return;
      state.follow = true;
      follow(build(state.utteranceRanges));
      return;
    }
    if (message.kind === 'doubleTap') {
      sentenceTouch = null;
      doubleTap = !!message.on;
      return;
    }
    if (message.kind === 'tapLock') {
      sentenceTouch = null;
      /* The Tap Lock, on or off (#325). Only taps read it: a drag still
         browses, and the long press still selects a word to look up. */
      tapLock = !!message.on;
      return;
    }
    if (message.kind === 'followOnly') {
      // Tap Lock can change link behaviour without changing the swipe rule.
      linksAsText = message.linksAsText;
      var only = !!message.on;
      if (only === followOnly) return;
      followOnly = only;
      lockPage(only);
      if (only && browsing) dispatch({ kind: 'return' });
      return;
    }
    if (message.kind === 'speak') {
      stop();
      /* Revealed is the owner asking for the reading — Play, a tapped sentence,
         a skip, a place from another device: the page goes to it and follows it
         again. \`recover\` is the reading moving on while it plays: followed, as
         every sentence is, but a page the owner took away stays away, unless
         this sentence begins where they can see it (below). Neither is a repaint
         where the page is (a cue while paused, a new Voice repainting the
         sentence), which keeps whether the page was following it. */
      if (message.reveal && !lookupHeld && !lookupKeepBrowsing) setBrowsing(false);
      /* \`recover\` means a sentence beginning, and only a new Utterance is one.
         The engine cues the Utterance it is speaking again when the speed
         changes or a Voice is switched mid-sentence (#71): nothing began, so a
         page the owner took away stays away, and a page that follows is left
         for the words to move — the correction that follows the cue does. */
      var begins = !!message.recover && !(state && state.utterance === message.utterance);
      var following = message.reveal || begins || !!(state && state.follow);
      state = {
        utterance: message.utterance,
        utteranceRanges: message.utteranceRanges,
        words: message.words,
        durationMs: message.durationMs,
        epoch: window.performance.now(),
        next: 0,
        held: false,
        reported: false,
        follow: following,
        /* The documents this Utterance has already been placed in; see placeOnce. */
        placed: new WeakSet(),
        /* The section follow() asked epub.js to display for this Utterance, until
           it arrives; see attach. */
        awaiting: null
      };
      var wrong = mismatch(message.utteranceRanges);
      if (wrong) {
        report(wrong);
        state = null;
        clearHighlights();
        return;
      }
      /* Whether or not the section is on screen, the state is kept: attach()
         installs the highlight when epub.js renders it. And the page is followed
         either way — a Block whose section epub.js has not rendered still has its
         CFI here, and that is exactly the case where the reading has crossed into
         text the reader cannot see. */
      var shown = showUtterance();
      /* Zotero-TTS's rule, and no setting (ADR 0050): the owner who took the
         page away while listening gets it back by itself at a sentence they can
         see beginning. One they cannot see leaves it where they put it — and in
         particular displays nothing, which is what follow() would do for a
         sentence whose section is not on the page. */
      if (!message.reveal && begins && browsing && !lookupHeld && !lookupKeepBrowsing && onVisiblePage(shown)) setBrowsing(false);
      if (message.reveal || (begins && !browsing)) follow(shown);
      /* **What is on the page has been reported**, checked once per Utterance —
         and then the section after it asked for if it is missing. Neither depends
         on where the page is or on whether this Utterance could be painted.

         The sweep went here when nothing else reported a section epub.js had put
         on the page by itself — 'rendered' never reached this program (ADR 0036)
         and 'relocated' comes only when a scroll stops. The content hook now does;
         this stays as a second look. Measured on the owner's book at 05:31, in the
         state the 04:43 reading died in:
         views [3, 4d, 5d] with section 5 holding a live document, \`known\` still
         108, and section 5 never adopted — because \`liveContents\` adopts only the
         section it is asked about, and nothing asks about a section the reading
         has not reached. One \`rendition.getContents()\` and a WeakMap lookup per
         rendered view, once a sentence; \`adopt\` is idempotent per document. */
      sweep();
      renderAhead(sectionSpoken(message.utteranceRanges));
      if (!shown) return;
      start();
      return;
    }
    if (message.kind === 'correct') {
      /* A correction for an Utterance we are not showing means a cue was missed.
         The engine re-cues before correcting, so this one is stale. */
      if (!state || state.utterance !== message.utterance) return;
      /* The correction is authoritative: the epoch and the word both come from it
         rather than from what the loop had reached on its own. This is the whole
         of the drift correction, once a second (ADR 0005). */
      state.epoch = window.performance.now() - message.elapsedMs;
      state.held = message.hold;
      state.next = message.word + 1;
      showAt(message.word);
      if (message.hold) stop();
      else start();
    }
  }

${debugMode ? rendererLogSplice() : ''}  window.${HIGHLIGHTER} = function (message) {
    if (!message) return;
    /* Every message is an eval of its own, so an uncaught throw here is lost —
       no stack reaches Hermes and nothing on the React Native side notices. It is
       reported instead. This is the project's "report, never hang" and not a
       capability check: it branches on nothing and offers no second way to
       highlight. */
    try {
      dispatch(message);
    } catch (error) {
      report('could not draw the highlight: ' + error);
    }
  };

  return true;
})();
true;
`;
}

/**
 * Debug Mode's addition to the program (#113): `renderer-log.ts`'s source, and
 * the three lines that join it to the program's own names. Inside the
 * program's closure, before its entry point, so that it can read the sections
 * `renderAhead` asked for and the ones that reported, and wrap two function
 * bindings without touching their bodies: `renderAhead`, so that each call says
 * what it did, and `dispatch`, for the one message only Debug Mode sends and to
 * let the watchdog look again at every Clip cue.
 */
function rendererLogSplice(): string {
  return (
    '  var RENDERER = ' + JSON.stringify(RENDERER_MESSAGE) + ';\n' +
    RENDERER_LOG_SOURCE +
    '  var rendererLog = installRendererLog({ rendition: rendition, asked: asked, bySection: bySection, ' +
    'post: function (line) { post({ type: RENDERER, line: line }); } });\n' +
    '  renderAhead = rendererLog.traceRenderAhead(renderAhead);\n' +
    /* A tap the Tap Lock kept from acting (#336): the line a "tapping does
       nothing" report needs, which the Debug Log had none of. */
    "  lockedTap = function (what) { post({ type: RENDERER, line: 'a tap on ' + what + ' did nothing: the Tap Lock is on' }); };\n" +
    '  var dispatchPlain = dispatch;\n' +
    "  dispatch = function (message) {\n" +
    "    if (message && message.kind === 'snapshot') {\n" +
    '      rendererLog.snapshot(message.why);\n' +
    '      return;\n' +
    '    }\n' +
    "    if (message && message.kind === 'speak') rendererLog.watch();\n" +
    '    var wasHeld = !!(state && state.held);\n' +
    '    dispatchPlain(message);\n' +
    "    if (message && (message.kind === 'hold' || (message.kind === 'speak' && wasHeld))) {\n" +
    "      rendererLog.playback(message.kind, state ? state.utterance : null, state ? state.next - 1 : null, !!(state && state.held), state ? Math.min(state.durationMs, Math.max(0, window.performance.now() - state.epoch)) : 0);\n" +
    '    }\n' +
    '  };\n'
  );
}
