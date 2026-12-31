import type { PdfLayout, PdfPage, PdfRange } from '../core/document/pdf';
import { pdfHit, pdfPages, pdfRanges } from '../core/document/pdf-layout';
import { measurePdfHighlight, passageFor, selectionMargins, selectionOrder, selectionRanges, matchesSelection } from '../core/document/pdf-passage';
import type { ReadingPlace } from '../core/document';
import { pdfLocator, pdfPositionSpans, pdfSilentResume } from '../core/document/pdf-position';
import { HIGHLIGHT_PALETTE, type HighlightPaintMark } from '../core/document/saved-highlight';
import type { Utterance } from '../core/segmenter';
import { wordIndexAt } from './cursor';
import { DEFAULT_HIGHLIGHT_COLOURS, toPicker, type HighlightColours } from './highlight-colours';
import {
  BLOCKS_MESSAGE, CONTENTS_PLACE_MESSAGE, DOCUMENT_MESSAGE, FOLLOWING_STATE_MESSAGE, HIGHLIGHT_GROUPS_MESSAGE,
  SELECTION_MESSAGE, TAP_MESSAGE, type BlockRange, type HighlightMessage, type SpeakMessage, type WebViewMessage,
} from './messages';

// Keep the EPUB rule for adjoining word segments (#323). A single
// apostrophe or hyphen joins a compound, unlike a dash or a spaced hyphen.
const compound = /^[-'’‐‑]$/u;
const hanOrKana = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
function multipleLookupWords(text: string, view?: PdfViewHandle): boolean {
  let segmenter: Intl.Segmenter | undefined;
  try {
    if (typeof Intl.Segmenter === 'function') segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
  } catch { /* The grapheme-only adapter rejects word granularity. */ }
  let end = -1;
  if (segmenter) {
    for (const part of segmenter.segment(text)) {
      if (!part.isWordLike) continue;
      if (end >= 0 && !compound.test(text.slice(end, part.index))) return true;
      end = part.index + part.segment.length;
    }
    return false;
  }

  // Hermes needs Apple dictionary boundaries for unspaced phrases (#1011).
  // Decide synchronously, before the Drawer can send text to either service.
  try {
    const multiple = view?.multipleLookupWords?.(text);
    if (typeof multiple === 'boolean') return multiple;
  } catch { /* Keep selection usable if the native call fails. */ }

  // Older native modules can still count word-like runs across punctuation.
  // Preserve decimal/group separators and internal letter stops.
  for (const part of text.matchAll(/[\p{L}\p{N}][\p{L}\p{M}\p{N}\p{Pc}\u00ad\u200c\u200d]*/gu)) {
    // A run can span scripts (NHKニュース). Han and kana can themselves
    // form a single word together. Never count those characters separately.
    if (hanOrKana.test(part[0]) && /[\p{Script=Latin}\p{Nd}]/u.test(part[0])) return true;
    if (end >= 0) {
      const gap = text.slice(end, part.index);
      const number = /^[.,，．\u202f\u066b\u066c]$/u.test(gap) && /\p{Nd}/u.test(text[end - 1]) && /^\p{Nd}/u.test(part[0]);
      const letters = /^[.:·：]$/u.test(gap) && /\p{L}/u.test(text[end - 1]) && /^\p{L}/u.test(part[0]) &&
        !hanOrKana.test(text[end - 1]) && !hanOrKana.test(part[0]);
      if (!compound.test(gap) && !number && !letters) return true;
    }
    end = part.index + part[0].length;
  }
  return false;
}

interface PageBounds { x: number; y: number; width: number; height: number }

export type PdfEvent =
  | { kind: 'ready'; page: number; geometryMs?: number; nativeReadyAtMs?: number; nativeReadyUptimeMs?: number }
  | { kind: 'page'; page: number }
  | { kind: 'place'; request: number; page: number; bounds?: PageBounds }
  | { kind: 'recover'; request: number }
  | { kind: 'error'; detail: string }
  | { kind: 'tap'; page: number; offset: number; x: number; y: number }
  | { kind: 'selection'; ranges: PdfRange[]; top: number; bottom: number; adjusted?: boolean }
  | { kind: 'browse' };

export interface PdfViewHandle {
  command(json: string): Promise<void>;
  multipleLookupWords?(text: string): boolean | undefined;
}
export interface PdfInsets { readonly top: number; readonly bottom: number; readonly openBottom?: number }
interface PdfTap {
  event: Extract<PdfEvent, { kind: 'tap' }>;
  time: number;
  sequence: number;
  locked: boolean;
}

/** Keep only lines intersecting the visible part of the original page.
 * Their PDF offsets need not follow Reading order, especially in columns. */
function visibleBlock(layout: PdfLayout, page: number, bounds?: PageBounds) {
  const pageStart = layout.anchors.get('p' + page) ?? null;
  const data = layout.source.pages[page];
  if (!bounds || !data) return pageStart;
  const visible = data.lines.filter(line =>
    line.y + line.height > bounds.y && line.y < bounds.y + bounds.height &&
    line.x + line.width > bounds.x && line.x < bounds.x + bounds.width);
  const inView = (range: PdfRange) => range.page === page &&
    visible.some(line => line.start < range.end && line.end > range.start);
  let first: number | undefined;
  for (const [key, range] of layout.silentHeadings ?? []) {
    if (!range) continue;
    const block = layout.anchors.get(key);
    if (block !== undefined && (first === undefined || block < first) && inView(range)) first = block;
  }
  if (pageStart !== null) for (let i = pageStart; i < (first ?? layout.runs.length); i++) {
    if (layout.pages[i].includes(page) && layout.runs[i].some(inView)) return i;
  }
  return first ?? pageStart;
}

export function skippedPages(pages: readonly number[], source?: readonly PdfPage[]) {
  function display(page: number) {
    const number = String(page + 1);
    const label = source?.[page]?.label.trim();
    return label && label !== number ? number + ' (' + label + ')' : number;
  }
  const spans: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    const from = pages[i];
    while (pages[i + 1] === pages[i] + 1) i++;
    spans.push(from === pages[i] ? display(from) : display(from) + '–' + display(pages[i]));
  }
  return 'Skipped page' + (pages.length === 1 ? ' ' : 's ') + spans.join(', ');
}

/** One transport per mounted Document. The same ReaderBridge that owns
 * Utterances and the audio clock drives a native PDF view instead of WebKit. */
export class PdfReader {
  private layout?: PdfLayout;
  private view?: PdfViewHandle;
  private receive?: (message: WebViewMessage) => void;
  private notice?: (pages: number[]) => void;
  private changed?: (page: number) => void;
  private error?: (reason: string) => void;
  private page = 0;
  private contentsRequest?: number;
  private following = true;
  private recovery = 0;
  private openingBrowse = false;
  private reportingBlocks = false;
  private resumeSearch?: AbortController;
  private restoreFrom?: number;
  private sourceOnly = false;
  private insets: PdfInsets = { top: 0, bottom: 0 };
  private readonly insetListeners = new Set<() => void>();
  private linePosition = 0.5;
  private continuous = false;
  private sequence = 0;
  private doubleTap = false;
  private tapLock = false;
  private pendingTaps: PdfTap[] = [];
  private pendingBrowse?: string;
  // null retires grips already drawn by the native canvas before attachment.
  private pendingSelection?: Extract<PdfEvent, { kind: 'selection' }> | null;
  private session = 1;
  private generation = 0;
  private lookup?: { following: boolean; browsed: boolean };
  private lookupEnabled = true;
  private activeSelection = '';
  private marks: (HighlightPaintMark & { ranges: PdfRange[] })[] = [];
  private colours = DEFAULT_HIGHLIGHT_COLOURS;
  private cue?: SpeakMessage;
  private timer?: ReturnType<typeof setTimeout>;
  private sentence: PdfRange[] = [];
  private word: PdfRange[] = [];
  private sentencePages: number[] = [];
  private wordPage?: number;
  private lastSpoken?: { index: number; page: number };
  private start?: { index: number; page: number };
  private blockIndices = new Map<string, number>();

  getInsets = () => this.insets;

  subscribeInsets = (listener: () => void) => {
    this.insetListeners.add(listener);
    return () => { this.insetListeners.delete(listener); };
  };

  private setInsets(next: PdfInsets) {
    const { top, bottom, openBottom } = this.insets;
    if (next.top === top && next.bottom === bottom && next.openBottom === openBottom) return;
    this.insets = next;
    for (const listener of this.insetListeners) listener();
  }

  attach(view: PdfViewHandle, layout: PdfLayout, page: number, receive: (message: WebViewMessage) => void,
    changed: (page: number) => void, notice: (pages: number[]) => void, error: (reason: string) => void,
    restore = true, openingPage = 0, sourceOnly = false) {
    this.cancelResume();
    this.view = view;
    if (this.sourceOnly && !this.following) restore = false;
    this.sourceOnly = sourceOnly;
    this.layout = layout;
    this.pageSpans = pdfPositionSpans(layout);
    this.receive = receive;
    this.changed = changed;
    this.notice = notice;
    this.error = error;
    this.blockIndices = new Map(layout.blocks.map((block, i) => [block.id, i]));
    this.page = page >= 0 && page < layout.source.pages.length ? page : 0;
    const order = selectionOrder(layout.source), margins = selectionMargins(layout.source);
    this.command({ kind: 'order', ranges: order.flat(), margins });
    const target = this.pendingBrowse;
    this.pendingBrowse = undefined;
    this.following = true; // DOCUMENT_MESSAGE resets the bridge to Following.
    receive({ type: DOCUMENT_MESSAGE, spine: 1, hrefs: ['document.pdf'] });
    if (this.pendingSelection !== undefined) {
      const selection = this.pendingSelection;
      this.pendingSelection = undefined;
      // Before receiving the order, native could only check the hit on
      // the page. Verify the entire printed word before opening lookup.
      const printed = ({ page, start, end }: PdfRange) => {
        const contains = (line: PdfRange) => line.page === page && line.start <= start && end <= line.end;
        return order[page]?.some(contains) || margins.some(contains);
      };
      if (selection?.ranges.every(printed)) {
        if (restore) this.restoreFrom = openingPage;
        this.event(selection);
      } else this.command({ kind: 'select', ranges: [] });
    }
    // A mark is already verifiable on the original, even if SDT fails.
    const tap = this.pendingTaps.at(-1);
    if (tap) this.selectMark(tap.event, restore ? openingPage : undefined);
    if (this.lookup) restore = false;
    // Reporting Blocks can synchronously reveal a saved sentence. Resolve
    // that cursor without moving a page already browsed during extraction.
    this.openingBrowse = !restore || !!target;
    this.reportingBlocks = true;
    if (!sourceOnly) receive({ type: BLOCKS_MESSAGE, sectionIndex: 0, section: 'document.pdf', sizes: null,
      anchors: [...layout.anchors], blocks: layout.blocks });
    this.reportingBlocks = false;
    this.openingBrowse = false;
    // A fallback search can outlive this report. Do not jump to the local
    // page, or save the cover over it, while the sentence is still pending.
    if (restore && !target && !sourceOnly) {
      this.restoreFrom = openingPage;
      if (!this.resumeSearch) this.finishResume();
    }
    if (!restore || target) this.follow(false);
    if (target) this.goToLocation(target, true);
    if (!sourceOnly) {
      for (const tap of this.pendingTaps) this.tap(tap);
      this.pendingTaps = [];
    }
    if (this.contentsRequest !== undefined) this.command({ kind: 'place', request: this.contentsRequest });
  }

  detach() {
    this.cancelResume();
    clearTimeout(this.timer);
    this.sourceOnly = false;
    this.layout = undefined;
    this.pageSpans = undefined;
    this.contentsRequest = undefined;
    this.blockIndices.clear();
    this.pendingTaps = [];
    this.pendingBrowse = undefined;
    this.pendingSelection = undefined;
    this.lookup = undefined;
    this.activeSelection = '';
    this.marks = [];
    this.cue = this.lastSpoken = this.start = undefined;
    this.sentence = [];
    this.sentencePages = [];
    this.wordPage = undefined;
    this.word = [];
    this.following = true;
    this.recovery++;
    this.view = undefined;
    this.receive = undefined;
    this.changed = this.error = this.notice = undefined;
  }

  get resolving() { return !!this.resumeSearch; }

  pageSpans?: PdfLayout['pageSpans'];

  get omittedText() { return this.layout?.omittedText; }

  get browsing() { return !this.following || this.openingBrowse; }

  beginResume() {
    // Sync can replace the opening position without retiring its page fallback.
    this.resumeSearch?.abort();
    this.resumeSearch = new AbortController();
    return this.resumeSearch.signal;
  }

  cancelResume() {
    this.resumeSearch?.abort();
    this.resumeSearch = undefined;
    this.restoreFrom = undefined;
  }

  finishResume() {
    this.resumeSearch = undefined;
    const openingPage = this.restoreFrom;
    this.restoreFrom = undefined;
    if (openingPage === undefined || !this.following) return;
    if (this.sentence.length) this.page = this.sentence[0].page;
    else if (this.page !== openingPage) this.command({ kind: 'go', page: this.page });
    this.changed?.(this.page);
  }

  private command(value: { kind: string; [key: string]: unknown }) {
    const view = this.view;
    if (view) void view.command(JSON.stringify(value)).catch(e => {
      if (view === this.view) this.error?.(String(e));
    });
  }

  restoreSilentPosition(position: ReadingPlace, utterances: readonly Utterance[]) {
    const found = this.layout && pdfSilentResume(this.layout, position, utterances);
    if (!found) return null;
    if (!this.openingBrowse) {
      this.page = found.page;
      if (!this.reportingBlocks) this.goToLocation('document.pdf#p' + found.page);
    }
    return found.utterance;
  }

  private pagesFor(spans: readonly BlockRange[]) {
    const layout = this.layout;
    if (!layout) return [];
    return [...new Set(spans.flatMap(span => {
      const block = this.blockIndices.get(span.block);
      return block === undefined ? [] : pdfPages(layout, block, span.start, span.end);
    }))];
  }

  private paintRanges(spans: readonly BlockRange[]) {
    const layout = this.layout;
    if (!layout) return [];
    const ranges: PdfRange[] = [];
    for (const span of spans) {
      const block = this.blockIndices.get(span.block);
      if (block === undefined) return [];
      // When a word or sentence contains an uncertain occurrence, a paint of
      // its other half would continue pointing at the wrong spoken position.
      const runs = layout.runs[block];
      const text = layout.blocks[block].text;
      let offset = span.start;
      let low = 0, high = runs.length;
      while (low < high) {
        const mid = (low + high) >>> 1, run = runs[mid];
        if (run.offset + (run.expandedLength ?? run.end - run.start) <= offset) low = mid + 1;
        else high = mid;
      }
      for (let i = low; i < runs.length && runs[i].offset < span.end; i++) {
        const run = runs[i];
        if (/\S/u.test(text.slice(offset, run.offset))) return [];
        offset = run.offset + (run.expandedLength ?? run.end - run.start);
      }
      if (/\S/u.test(text.slice(offset, span.end))) return [];
      ranges.push(...pdfRanges(layout, block, span.start, span.end));
    }
    const painted: PdfRange[] = [];
    for (let i = 0; i < ranges.length; i++) {
      const range = ranges[i];
      painted.push(range);
      const page = layout.source.pages[range.page];
      if (page.text[range.end] !== '\u00ad') continue;
      // A silent discretionary hyphen can occupy visible width in PDFKit.
      // Extend its preceding selection only as far as the printed line.
      const line = page.lines.find(l => l.start <= range.start && range.end < l.end);
      while (line && range.end < line.end && page.text[range.end] === '\u00ad') {
        range.end++;
        const next = ranges[i + 1];
        if (next?.page === range.page && next.start === range.end && next.end <= line.end) {
          range.end = next.end;
          i++;
        }
      }
    }
    return painted;
  }

  /** Test actual spans, since the page can start halfway through a Block. */
  firstOnPage(utterances: readonly Utterance[]) {
    const layout = this.layout;
    if (!layout) return -1;
    let index = -1, nearest = Infinity;
    for (const [i, utterance] of utterances.entries()) {
      if (!utterance.speakable) continue;
      for (const { block, start, end } of utterance.spans) {
        if (!layout.pages[block].some(p => this.page <= p && p < nearest)) continue;
        for (const page of pdfPages(layout, block, start, end)) {
          if (this.page <= page && page < nearest) {
            index = i;
            nearest = page;
          }
        }
      }
      if (nearest === this.page) break;
    }
    this.start = index < 0 ? undefined : { index, page: this.page };
    return index;
  }

  private reportGap(cue: SpeakMessage) {
    // A zero-duration reveal points the cursor before a Clip arrives.
    // A different choice cancels the search from the initial page and
    // breaks continuous Reading, even if it points just one sentence on.
    if (cue.durationMs <= 0 && cue.reveal) {
      this.lastSpoken = undefined;
      if (this.start?.index !== cue.utterance) this.start = undefined;
    }
    if (!this.sentencePages.length || cue.durationMs <= 0 || (!cue.reveal && !cue.recover)) return;
    const next = this.sentencePages[0];
    const previous = this.lastSpoken;
    const from = this.start?.index === cue.utterance ? this.start.page :
      previous && previous.index + 1 === cue.utterance ? previous.page + 1 : next;
    const skipped: number[] = [];
    const gap = (from: number, to: number) => {
      for (let page = from; page < to; page++) {
        const anchor = this.layout?.anchors.get('p' + page);
        // SDT may speak this page later, after the current continuation.
        if (anchor !== undefined && this.layout?.pages[anchor]?.includes(page)) continue;
        skipped.push(page);
      }
    };
    gap(from, next);
    for (let i = 1; i < this.sentencePages.length; i++) {
      gap(this.sentencePages[i - 1] + 1, this.sentencePages[i]);
    }
    if (skipped.length && previous?.index !== cue.utterance) this.notice?.(skipped);
    this.start = undefined;
    this.lastSpoken = { index: cue.utterance, page: this.sentencePages.at(-1)! };
  }

  private follow(on: boolean) {
    this.recovery++;
    if (on && this.lookup) return;
    if (on === this.following) return;
    this.following = on;
    this.receive?.({ type: FOLLOWING_STATE_MESSAGE, following: on });
  }

  private holdPage() {
    // Until verification ends, this.page may still name the local fallback.
    // A drag or selection need not cross a page boundary.
    if (this.restoreFrom !== undefined || this.sourceOnly) {
      this.page = this.restoreFrom ?? this.page;
      this.restoreFrom = undefined;
      this.changed?.(this.page);
    }
    this.follow(false);
  }

  setColours(colours: HighlightColours) {
    this.colours = colours;
    if (this.cue) this.paint();
  }

  private paint(follow = this.following && !this.openingBrowse, request?: number) {
    const word = this.word[0];
    const line = this.continuous && follow && word ? this.layout?.source.pages[word.page]?.lines
      .find(l => l.start <= word.start && word.start < l.end) : undefined;
    this.command({ kind: 'paint', sentence: this.sentence, word: this.word, follow, request,
      line: line ? { page: word.page, start: line.start, end: line.end } : undefined,
      sentenceColour: toPicker(this.colours.sentence), wordColour: toPicker(this.colours.word),
      linePosition: this.linePosition });
    if (follow && !this.word.length && !this.sentence.length) {
      const page = this.cue?.words?.length ? this.wordPage : this.sentencePages[0];
      if (page !== undefined && this.page !== page) {
        this.page = page;
        this.command({ kind: 'go', page });
      }
    }
  }

  /** Schedule only known boundaries. Each correction re-anchors the next
   * wake to the audio graph, including rate changes and missed cues. */
  private tick(origin: number, hold = false, first = false, request?: number) {
    clearTimeout(this.timer);
    const words = this.cue?.words;
    if (!words?.length) {
      if (first) this.paint(undefined, request);
      return;
    }
    const elapsed = performance.now() - origin;
    const at = wordIndexAt(words, elapsed);
    const ranges = at < 0 ? [] : this.paintRanges(words[at].ranges);
    const page = at < 0 ? this.sentencePages[0] : this.pagesFor(words[at].ranges)[0] ??
      (this.sentencePages.length === 1 ? this.sentencePages[0] : undefined);
    if (first || ranges.length || this.word.length || this.wordPage !== page) {
      this.wordPage = page;
      this.word = ranges;
      this.paint(undefined, request);
    }
    const next = words[at + 1];
    if (next && !hold) this.timer = setTimeout(() => this.tick(origin), Math.max(1, next.atMs - elapsed));
  }

  goToLocation = (target: string, pending = false) => {
    const ranges = selectionRanges(target);
    if (!this.layout) {
      // Highlights is available before the PDF text arrives. A pending
      // resume locator is resolved by the Blocks report itself.
      if (!this.following && ranges.length) {
        this.pendingBrowse = target;
        this.pendingTaps = [];
      }
      return;
    }
    const fragment = target.split('#').at(-1) ?? '';
    const outline = /^h\d+$/.test(fragment) ? this.layout.source.outline[Number(fragment.slice(1))] : null;
    const page = ranges[0]?.page ?? pdfLocator(target)?.page ?? outline?.page ??
      (/^p\d+$/.test(fragment) ? Number(fragment.slice(1)) : 0);
    if (!this.layout.source.pages[page]) return;
    // The original already knows the heading's page. Refine the jump
    // once SDT supplies its range, without repeating a page-only jump.
    this.pendingBrowse = this.sourceOnly && outline ? target : undefined;
    const anchor = this.layout.anchors.get(fragment);
    if (outline && anchor !== undefined) {
      // SDT can keep leading whitespace without any corresponding PDFKit
      // range. Require a verified opening character after that padding.
      const first = /\S/u.exec(this.layout.blocks[anchor]?.text ?? '');
      const silent = this.layout.silentHeadings?.get(fragment);
      const line = silent !== undefined ? silent :
        first && pdfRanges(this.layout, anchor, first.index, first.index + first[0].length)[0];
      if (line?.page === page) ranges.push(line);
    }
    if (pending && !ranges.length) return;
    this.page = page;
    this.changed?.(page);
    this.command({ kind: 'go', page, ranges });
  };

  send = (m: HighlightMessage) => {
    const layout = this.layout;
    switch (m.kind) {
      case 'speak': {
        this.cue = m;
        this.sentence = this.paintRanges(m.utteranceRanges);
        this.sentencePages = this.pagesFor(m.utteranceRanges);
        this.wordPage = undefined;
        this.word = [];
        if (m.reveal) this.follow(true);
        // Only a newly spoken sentence can recover Following. Ask native
        // once, while it is painting the first cue, never at a word tick.
        const recover = !this.lookup && !this.following && m.recover && m.durationMs > 0 && this.lastSpoken?.index !== m.utterance;
        this.recovery++;
        this.reportGap(m);
        this.tick(performance.now(), false, true, recover ? this.recovery : undefined);
        break;
      }
      case 'correct':
        if (m.utterance === this.cue?.utterance) this.tick(performance.now() - m.elapsedMs, m.hold);
        break;
      case 'hold':
        this.recovery++;
        clearTimeout(this.timer);
        if (this.continuous && this.following && this.word.length) this.command({ kind: 'hold' });
        break;
      case 'clear':
        this.recovery++;
        clearTimeout(this.timer);
        this.start = this.lastSpoken = undefined;
        this.sentence = []; this.word = []; this.cue = undefined;
        this.sentencePages = []; this.wordPage = undefined;
        this.paint(false);
        break;
      case 'browse':
        // A Contents or Highlights jump can stay on this page, so there
        // may be no native page event to retire a tap waiting for SDT.
        this.pendingTaps = [];
        if (this.pendingSelection) this.pendingSelection = null;
        this.follow(false);
        break;
      case 'doubleTap': this.doubleTap = m.on; break;
      case 'tapLock':
        if (this.tapLock !== m.on) this.sequence++;
        this.tapLock = m.on;
        break;
      case 'return': this.follow(true); this.paint(); break;
      case 'followOnly': this.command({ kind: 'lock', locked: m.on, linksAsText: m.linksAsText }); break;
      case 'following':
        if (this.linePosition !== m.linePosition || this.continuous !== (m.scrolling === 'continuous')) {
          this.linePosition = m.linePosition;
          this.continuous = m.scrolling === 'continuous';
          if (this.following && this.sentence.length) this.paint();
        }
        break;
      case 'inset':
        this.setInsets({ top: this.insets.top, bottom: Math.max(m.bottomPx, m.openPx), openBottom: m.openPx || undefined });
        break;
      case 'bar':
        this.setInsets({ ...this.insets, top: m.reservedPx });
        break;
      case 'contentsPlace':
        this.contentsRequest = m.request;
        this.command({ kind: 'place', request: m.request });
        break;
      case 'savedHighlights':
        if (!layout) break;
        this.marks = m.marks.flatMap(mark => {
          const ranges = selectionRanges(mark.cfi);
          return ranges.length && matchesSelection(layout.source, ranges, mark.text) ? [{ ...mark, ranges }] : [];
        });
        this.command({ kind: 'marks', marks: this.marks.map(({ id, ranges, colour, hasNote }) =>
          ({ id, ranges, colour: HIGHLIGHT_PALETTE[colour], hasNote })) });
        break;
      case 'measureHighlight': {
        const group = layout && measurePdfHighlight(layout, m.passage, m.marks);
        this.receive?.({ type: HIGHLIGHT_GROUPS_MESSAGE, request: m.request, groups: group ? [group] : [] });
        break;
      }
      case 'lookup':
        if (m.generation !== undefined) this.generation = m.generation;
        if (m.enabled !== undefined) this.lookupEnabled = m.enabled;
        if (m.close || m.enabled === false) {
          this.session++;
          if (!layout || m.close) this.pendingTaps = [];
          if (this.pendingSelection) this.pendingSelection = null;
          this.activeSelection = '';
          this.command({ kind: 'select', ranges: [] });
          const previous = this.lookup;
          this.lookup = undefined;
          if (previous?.following && (m.resumeFollow || !previous.browsed)) {
            this.follow(true);
            if (m.resumeFollow && this.cue) this.paint();
          }
        }
        if (m.expand && m.expand.from === this.activeSelection) {
          const ranges = selectionRanges(m.expand.to);
          this.select(ranges, 0, 0);
          this.command({ kind: 'select', ranges });
        }
        if (m.releaseBrowsing) this.follow(true);
        break;
    }
  };

  private select(ranges: PdfRange[], top: number, bottom: number, tapped?: HighlightPaintMark) {
    if (!this.lookupEnabled) return;
    const passage = this.layout && passageFor(this.layout, ranges);
    if (!passage) return;
    if (!this.lookup) {
      // Keep painting speech, but stop any native glide and hold the page
      // through handle changes and later cues until the Drawer closes.
      this.lookup = { following: this.following, browsed: false };
      this.holdPage();
      if (this.cue) this.paint(false);
    }
    // A long press can already have crossed other marks before release.
    // Only reopen an enclosing passage. A partial overlap still needs the
    // full selection for joining, including every line on later pages.
    const mark = tapped ?? this.marks.find(m => ranges.every(selected => m.ranges.some(saved =>
      saved.page === selected.page && saved.start <= selected.start && saved.end >= selected.end)));
    this.activeSelection = passage.cfi;
    this.receive?.({
      type: SELECTION_MESSAGE, text: passage.text, generation: this.generation, session: this.session,
      location: { ...passage, top, bottom, inside: mark?.id ?? null },
      multipleWords: multipleLookupWords(passage.text, this.view), selecting: false,
      tappedMark: tapped ? tapped.hasNote ? 'note' : 'highlight' : undefined,
    });
  }

  private selectMark(event: PdfTap['event'], openingPage?: number) {
    const mark = this.marks.find(m => m.ranges.some(r => r.page === event.page &&
      r.start <= event.offset && event.offset < r.end));
    if (!mark) return false;
    this.pendingTaps = [];
    if (!this.lookupEnabled) return true;
    if (openingPage !== undefined) this.restoreFrom = openingPage;
    this.session++;
    this.select(mark.ranges, event.y, event.y, mark);
    this.command({ kind: 'select', ranges: mark.ranges });
    return true;
  }

  private tap(tap: PdfTap) {
    const { event, time, sequence, locked } = tap;
    if (this.selectMark(event) || this.lookup) return;
    if (!this.layout || this.sourceOnly) {
      // Preserve the lock and time of the touch. Even a locked tap can
      // turn out to be on a Saved Highlight when the original arrives.
      this.pendingTaps.push(tap);
      this.pendingTaps = this.pendingTaps.slice(this.doubleTap ? -2 : -1);
      return;
    }
    if (locked) return;
    const hit = pdfHit(this.layout, event.page, event.offset);
    if (hit) this.receive?.({ type: TAP_MESSAGE, block: this.layout.blocks[hit.block].id, offset: hit.offset,
      touch: { sequence, time } });
  }

  event(event: PdfEvent, time = performance.now()) {
    if (!this.layout) {
      if (event.kind === 'selection') this.pendingSelection = event.ranges.length && this.lookupEnabled ? event : undefined;
      else if (this.pendingSelection && (event.kind === 'tap' || event.kind === 'browse' || event.kind === 'page')) {
        this.pendingSelection = null;
      }
    }
    if (event.kind === 'tap') {
      this.pendingBrowse = undefined;
      this.tap({ event, time, sequence: ++this.sequence, locked: this.tapLock });
      return;
    }
    if (event.kind === 'browse' || event.kind === 'selection') {
      this.sequence++;
      this.pendingBrowse = undefined;
      this.pendingTaps = [];
    } else if (event.kind === 'page') this.pendingTaps = [];
    if (!this.layout) return;
    switch (event.kind) {
      case 'recover':
        if (!this.following && event.request === this.recovery) {
          this.follow(true);
          this.paint();
        }
        break;
      case 'place':
        if (event.request !== this.contentsRequest) return;
        this.contentsRequest = undefined;
        this.receive?.({ type: CONTENTS_PLACE_MESSAGE, request: event.request,
          place: { sectionIndex: 0, block: visibleBlock(this.layout, event.page, event.bounds) } });
        break;
      case 'page':
        if (this.sourceOnly && this.page !== event.page) this.pendingBrowse = undefined;
        this.page = event.page;
        if (this.restoreFrom !== undefined) this.restoreFrom = event.page;
        this.changed?.(this.page);
        break;
      case 'browse':
        if (this.lookup) this.lookup.browsed = true;
        this.holdPage();
        break;
      case 'selection':
        // Reusing an edit session moves its Saved Highlight automatically.
        if (!event.ranges.length) break;
        if (!event.adjusted) this.session++;
        this.select(event.ranges, event.top, event.bottom);
        break;
    }
  }
}
