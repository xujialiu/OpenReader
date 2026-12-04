/**
 * The **Contents**: a Document's own list of its parts, flattened into the rows a
 * list shows, and the rule that says which row the reading is in (ADR 0020).
 *
 * ADR 0020 removed the progress bar, and named what replaces half of it: "it must
 * mount scrolled to the current chapter with that row marked, because with the
 * progress bar gone this is the only thing that answers 'where am I'." So being
 * subtly wrong here is the expensive defect, and most of this file is about
 * saying exactly how wrong the answer is allowed to be.
 *
 * ## What arrives, and what it is worth
 *
 * The EPUB library's template already posts the whole navigation at load
 * (`@epubjs-react-native/core`'s `lib/module/template.js:230-235`, forwarded by
 * `View.js:258-268`), as a tree of `{ id, href, label, parent?, subitems }`. Two
 * things about that shape are measured rather than assumed, and both are traps:
 *
 * - **The two navigation formats arrive differently.** NCX `src` is raw,
 *   relative to the NCX file. The bundled EPUB 3 `navItem` instead joins each
 *   href to the navigation path, rooted at the package directory, adding `/`
 *   even when the navigation and package are siblings (#125). The spine's hrefs
 *   are package-relative. The lookup matches both spellings after resolving local
 *   dot segments (#403): `Other/chapter.xhtml` must not match `Text/chapter.xhtml`.
 *   NCX in another directory still needs its own base to resolve correctly;
 *   `unreachable` reports unmatched rows rather than quietly choosing a file.
 * - **`id` is not always a string.** epub.js's `ncxItem` computes it as
 *   `getAttribute('id') || false`, so a `navPoint` with no `id` yields the boolean
 *   `false`; a navigation document's `navItem` falls back to the href, so two
 *   entries pointing at one file share an id. The library's own type says
 *   `id: string`. So the id is display-and-key material only, never identity, and
 *   the nesting is read from `subitems` — never from `parent`, which is that same
 *   unreliable id.
 *
 * ## The one currency out
 *
 * A row's destination is a **spine index**, for `goToSection`. Nothing here can
 * produce a CFI: a CFI is a path into a rendered document's DOM, and the DOM
 * lives in the WebView. So `ContentsRow.target` is a spine index or null, and a
 * union with an unreachable CFI branch would be a stub that pretends to work.
 *
 * The row keeps its fragment separately. The reader opens it using the spine
 * item's original href (#307), and the page reports where each fragment starts
 * so that rows sharing a file can be told apart (#212).
 */

/**
 * A navigation entry as the EPUB library reports one.
 *
 * Structural, so the library's own `Section` objects can be passed straight in —
 * `src/core/` may not import the library (`eslint.config.js`), and it does not
 * need to.
 *
 * `parent` is deliberately absent: it is an id, ids are not reliably unique (see
 * the file comment), and `subitems` already carries the nesting completely.
 */
export interface NavigationEntry {
  /** Whatever the document called it. `false` for an `ncx` `navPoint` with no `id` — hence the runtime check, not the type. */
  id: string;
  /** NCX's raw `src`, or EPUB 3's package-rooted href, possibly carrying a fragment. */
  href: string;
  /** The source document for a fragment-only href, identified before epub.js joins the href to its directory. */
  navigationHref?: string;
  /** The label as the document wrote it, untrimmed. */
  label: string;
  /** The entries beneath this one. Optional because the library types it `Array<any>`. */
  subitems?: readonly NavigationEntry[];
}

/** One row of the list: one navigation entry, flattened. */
export interface ContentsRow {
  /**
   * The entry's own id, trusted for nothing. Not unique in general, and not a
   * key: `rows` is an array and a row's index in it is what the list scrolls to.
   */
  id: string;
  /** What the row shows. Trimmed, with runs of whitespace collapsed — see `labelOf`. */
  label: string;
  /** 0 for a top-level entry, one more for each level under it. What the list indents by. */
  depth: number;
  /**
   * This row heads its section: a top-level entry that has entries under it.
   *
   * A heading is **also an ordinary destination** and keeps its `target`. In the
   * owner's book each volume's own entry points at a real spine item
   * (`第一卷 平庸少年` → `Text/chapter1.xhtml`, spine 3), so a heading that could
   * not be tapped would make that spine item unreachable from the contents.
   */
  heading: boolean;
  /** Which section this row belongs to — an index into `Contents.sections`. */
  section: number;
  /** The spine item to seek to, for `goToSection`, or null when the href names nothing in the spine. */
  target: number | null;
  /**
   * The href's fragment as the download plan spells it (`fragmentOf`), or the
   * empty string when it has none. Used to open the row and to tell apart rows
   * that share a spine item.
   */
  fragment: string;
  /**
   * The href exactly as it arrived, fragment and all.
   *
   * Here so that an unreachable row can be reported rather than merely being
   * dead, and **not** a thing to seek to: `goTo` takes a CFI and `goToSection`
   * takes an index, and an href is neither (ADR 0020 — "do not add a third").
   */
  href: string;
}

/**
 * One run of rows under one heading, as a half-open range of `Contents.rows`.
 *
 * A range rather than a copy of the rows, because there is then exactly one array
 * of rows and one numbering — the numbering the list scrolls to and the one
 * `currentRow` returns. Two arrays would be two things to keep in step.
 *
 * `rows[start].heading` says whether this section has a heading at all. A run of
 * top-level entries with nothing under them — the owner's book opens with two,
 * the cover and the introduction — is one **unheaded** section, because a sticky
 * header with nothing beneath it is not a heading, and because a book with no
 * nesting at all must not become two thousand sections of one row.
 */
export interface ContentsSection {
  start: number;
  end: number;
}

/** A Document's contents, ready for a list. */
export interface Contents {
  /** Every entry, in document order, one row each. */
  rows: readonly ContentsRow[];
  /** The rows grouped, in the same order. Contiguous and gapless: `sections[0].start` is 0 and each `end` is the next `start`. */
  sections: readonly ContentsSection[];
  /**
   * How many rows have no `target`.
   *
   * Equal to `rows.length` with an empty `spine` (the document message has not
   * arrived yet) and with a navigation whose hrefs are relative to somewhere
   * else. Both are states a caller should say out loud rather than present as a
   * list of rows that do nothing.
   */
  unreachable: number;
}

/** The contents of a Document with no navigation. ADR 0020: epub.js resolves a book with neither a navigation document nor an `ncx` to an empty `Navigation` "that resolves normally rather than an error", so this is ordinary and not a failure. */
export const EMPTY_CONTENTS: Contents = { rows: [], sections: [], unreachable: 0 };

/**
 * Flatten a navigation tree into the rows and sections a list renders, and
 * resolve each row to the spine item it names.
 *
 * `spine` is the spine items' hrefs **in spine order** — `spine[i]` is the href
 * of spine item `i`, which is the number `goToSection` takes. Only the WebView
 * knows them; see this directory's README for what the renderer must send.
 *
 * The renderer identifies the source on individual fragment-only entries. A caller
 * with a separately reported navigation document can also supply its manifest href.
 *
 * Document order is preserved exactly: a row's index in `rows` is its position in
 * the document's own list, which is what makes "scroll to the current row" mean
 * anything.
 */
export function contentsOf(
  navigation: readonly NavigationEntry[],
  spine: readonly string[],
  navigationHref?: string,
): Contents {
  const byHref = spineLookup(spine);
  const rows: ContentsRow[] = [];
  const sections: { start: number; end: number }[] = [];
  /** Whether the section being filled is headed, which decides whether a childless top-level entry may join it. */
  let headed = false;
  let unreachable = 0;

  const visit = (entry: NavigationEntry, depth: number): void => {
    // A falsy child: older epub.js `parseNavList` pushed `navItem`'s undefined
    // return for an `<li>` with neither an `<a>` nor a `<span>` in it.
    if (!entry) return;
    const subitems = Array.isArray(entry.subitems) ? entry.subitems : [];
    const href = typeof entry.href === 'string' ? entry.href : '';
    const heading = depth === 0 && subitems.length > 0;

    if (depth === 0 && (sections.length === 0 || heading || headed)) {
      sections.push({ start: rows.length, end: rows.length });
      headed = heading;
    }

    const target = targetOf(byHref, href, entry.navigationHref ?? navigationHref);
    if (target === null) unreachable++;
    rows.push({
      id: typeof entry.id === 'string' ? entry.id : '',
      label: labelOf(entry.label),
      depth,
      heading,
      section: sections.length - 1,
      target,
      fragment: fragmentOf(href),
      href,
    });

    for (const child of subitems) visit(child, depth + 1);
  };

  // A tree, not a graph: the navigation crosses the bridge as JSON, and JSON
  // cannot express a cycle. So the walk needs no seen-set and no depth cap.
  for (const entry of navigation) visit(entry, 0);

  // Ends last, from the next section's start, so a section cannot end before the
  // children of its own heading. Setting `end` while walking is how that breaks.
  for (let at = 0; at < sections.length; at++) {
    sections[at].end = at + 1 < sections.length ? sections[at + 1].start : rows.length;
  }

  return { rows, sections, unreachable };
}

/**
 * The label a row shows.
 *
 * epub.js hands back `textContent` verbatim — `ncxItem` does
 * `navLabel.textContent ? navLabel.textContent : ""` with no trim — so a
 * pretty-printed `<navLabel><text>\n  第1章\n</text></navLabel>` arrives with its
 * indentation attached. Collapsed and trimmed here because the row is one line,
 * which is what a browser would have done with the same text.
 *
 * Deliberately **not** Unicode-normalised. ADR 0008's normalisation is for text
 * anchors, where two spellings of the same characters must compare equal; a label
 * is only ever displayed, and rewriting what the document says to display it
 * would be a change nobody asked for. Measured on the owner's book: 0 of 2,076
 * labels carry leading or trailing whitespace, a newline, a tab or a run of two
 * spaces — so on that book this function is the identity, and it is here for the
 * books that are not that one.
 */
function labelOf(label: unknown): string {
  return typeof label === 'string' ? label.replace(/\s+/gu, ' ').trim() : '';
}

const externalHref = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i;

/** A lookup key only. The reader needs the original spine href when it opens a fragment. */
function hrefKey(href: string): string {
  if (externalHref.test(href)) return href;
  // Explicitly local keys keep e.g. ./part:one.xhtml distinct from a URI with scheme "part".
  const rooted = href.startsWith('/');
  const prefix = rooted ? '/./' : './';
  const local = (rooted ? href.slice(1) : href).replace(/%[a-f\d]{2}/gi, escape => escape.toUpperCase());
  if (!/(?:^|\/)\.{1,2}(?:[/?#]|$)/.test(local)) return prefix + local;

  const suffix = local.search(/[?#]/);
  const path = suffix < 0 ? local : local.slice(0, suffix);
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '.') continue;
    // An unmatched parent may point outside the package directory. Its base is unknown.
    const previous = parts.at(-1);
    if (part === '..' && previous !== undefined && previous !== '..') parts.pop();
    else parts.push(part);
  }
  if (path.endsWith('/.') || path.endsWith('/..')) parts.push('');
  return prefix + parts.join('/') + local.slice(path.length);
}

/**
 * Every spelling of every spine href, mapped to its index.
 *
 * Match the three spellings in epub.js's `Spine.append`: the href, `decodeURI`
 * of it and `encodeURI` of it. Local paths also accept the package-rooted form
 * from EPUB 3 navItem (#125) and equivalent dot segments (#403).
 *
 * - **The first occurrence wins**, where `Spine.append` overwrites and so keeps
 *   the last. A spine that lists one href twice is legal and rare; the earlier
 *   item is the one in document order, and it is the choice that keeps a row's
 *   target from going backwards as the list goes forwards.
 * - **Neither conversion is allowed to throw.** `decodeURI('a%zz.xhtml')` and
 *   `encodeURI('\uD800')` both raise `URIError`, and epub.js raises it out of
 *   `unpack` and loses the book. A spelling that cannot be computed is simply not
 *   registered.
 */
function spineLookup(spine: readonly string[]): Map<string, number> {
  const byHref = new Map<string, number>();
  const put = (spelling: string, index: number): void => {
    if (spelling === '') return;
    const key = hrefKey(spelling);
    if (!byHref.has(key)) byHref.set(key, index);
    // EPUB 3 navItem's tocPath.join roots a package-relative path (#125).
    if (key.startsWith('./')) {
      const rooted = '/' + key;
      if (!byHref.has(rooted)) byHref.set(rooted, index);
    }
  };
  for (let index = 0; index < spine.length; index++) {
    const href = spine[index];
    if (typeof href !== 'string') continue;
    put(href, index);
    put(recode(decodeURI, href), index);
    put(recode(encodeURI, href), index);
  }
  return byHref;
}

const recode = (convert: (value: string) => string, href: string): string => {
  try {
    return convert(href);
  } catch {
    return '';
  }
};

/**
 * The spine item an entry's href names, or null.
 *
 * Only the path identifies the spine item. The row carries the fragment to the
 * reader separately (#307).
 *
 * A fragment-only href comes from epub.js with its source directory prepended
 * (#471). Only the navigation file can supply the missing filename.
 */
function targetOf(byHref: Map<string, number>, href: string, navigationHref?: string): number | null {
  const hash = href.indexOf('#');
  const bare = hash === -1 ? href : href.slice(0, hash);
  if (hash >= 0 && typeof navigationHref === 'string' && (bare === '' || bare.endsWith('/'))) {
    // Compare the package-relative directory after the path join performed by navItem.
    const directory = navigationHref.slice(0, navigationHref.lastIndexOf('/') + 1);
    const directoryKey = (path: string) => hrefKey(path.replace(/\/+/g, '/').replace(/^\//, ''));
    if (bare === '' || (!externalHref.test(bare) && directoryKey(bare) === directoryKey(directory))) {
      return byHref.get(hrefKey(navigationHref)) ?? null;
    }
  }
  return bare ? byHref.get(hrefKey(bare)) ?? null : null;
}

/**
 * An href's fragment as the download plan spells it: decoded, as
 * `navigation.ts` decodes it, and as written when it does not decode (#201).
 * The empty string when there is none.
 *
 * One spelling for the three places that compare fragments: a Contents row, a
 * chapter of the plan, and the page's report of where each fragment starts
 * (`BlocksMessage.anchors`), which decodes the same way.
 */
export function fragmentOf(href: string): string {
  const hash = href.indexOf('#');
  if (hash === -1) return '';
  const written = href.slice(hash + 1);
  try {
    return decodeURIComponent(written);
  } catch {
    return written;
  }
}

/**
 * Where the reading is, as much of it as the contents can use.
 *
 * `ReportedBlock` satisfies the first field, so the Block the reading is on goes
 * straight in. That is the point of taking an object rather than a number: a
 * spine index, a row index and a Block's ordinal are all numbers, and passing the
 * wrong one would type-check and answer confidently.
 *
 * The other two are what tell apart the rows that share a spine item (#212). A
 * fragment names an element, and where an element falls needs the rendered
 * document, so only the page can say it: when it reports a section's Blocks it
 * says at which Block each of the Document's Contents fragments in that section
 * starts. With both fields the rule resolves inside the file; without either it
 * answers by the spine item alone, as ADR 0020 first had it.
 */
export interface ReadingSpineItem {
  /** The spine index of the section the reading is in — `ReportedBlock.sectionIndex`. */
  sectionIndex: number;
  /**
   * The ordinal, within its spine item, of the Block the reading is in, or of
   * the first Block of the stretch it is in (`anchoredStart`). Absent or null
   * when only the spine item is known.
   */
  block?: number | null;
  /**
   * Where each of the Document's Contents fragments found in this spine item
   * starts, as a Block ordinal, keyed by `fragmentOf`'s spelling. A fragment
   * that is not here is not in this spine item. Absent or null when the page has
   * not said.
   */
  anchors?: ReadonlyMap<string, number> | null;
  /** All reported sections, so an unlisted continuation can inherit the last placed chapter of a shared file. */
  anchorsBySection?: ReadonlyMap<number, ReadonlyMap<string, number>>;
}

/**
 * The first Block of the stretch `block` is in: the latest anchor at or before
 * it, or the top of the spine item.
 *
 * `currentRow` gives the same answer for this as for `block` itself, because the
 * rule only ever compares the reading with where rows start. So a caller that
 * hands the place on can pass this instead, and the place then changes when the
 * reading crosses into another chapter rather than at every sentence.
 */
export function anchoredStart(anchors: ReadonlyMap<string, number>, block: number): number {
  let start = 0;
  for (const at of anchors.values()) if (at <= block && at > start) start = at;
  return start;
}

/**
 * How exactly the current row was pinned down. The list can mark a row either
 * way; a caller that shows "where am I" in words should not claim more than this
 * allows.
 */
export type RowPrecision =
  /** Exactly one row names the spine item the reading is in. Nothing is being guessed. */
  | 'exact'
  /**
   * More than one row names it, the page has not said where their fragments
   * start, and the **first** of them is reported.
   *
   * Rows sharing a spine item differ only by their fragment, a fragment names
   * an element, and where an element falls needs the rendered document. Until
   * the page has said (`ReadingSpineItem.anchors`), the first row is the coarse
   * answer: it contains the reading when it is a part and the others are its
   * chapters, and it may not when they are siblings, which is why the lock
   * screen names it only in the first case (`chapterOf`, #212).
   */
  | 'shared'
  /**
   * No row names the spine item the reading is in, so the nearest row before it
   * is reported.
   *
   * Ordinary, not a malformed book: the owner's book has 2,077 spine items and
   * 2,076 navigation entries, and the one with no entry is spine item 1,
   * `Text/copyright.xhtml`. Reading it reports the cover.
   */
  | 'before';

/** Which row the reading is in. */
export interface CurrentRow {
  /** An index into `Contents.rows`. */
  row: number;
  precision: RowPrecision;
}

/**
 * The row the reading is in, or null when no row can contain it.
 *
 * The rule, stated once: **the row whose spine item is the latest one at or
 * before the reading's.** The first row in navigation order is the coarse
 * answer until the page locates the chapters of a shared file. An unlisted
 * continuation inherits the chapter at the end of the preceding listed file.
 *
 * Written that way rather than as "the last row at or before the reading"
 * because the two differ on a navigation whose entries are not in spine order,
 * where the second rule returns whichever such row happens to come last in the
 * list — an arbitrary answer that reads like a considered one. On the owner's
 * book the order never goes backwards (measured: 0 decreases across 2,076
 * entries) and the two rules agree.
 *
 * Null when the contents are empty, when no row resolved to a spine item at all,
 * and when every row that did resolve points past the reading — a book whose
 * navigation begins at spine item 3 while the reading is in item 0.
 *
 * **Inside a spine item that several rows share** (#212), and once the page has
 * said where their fragments start: the row whose fragment starts latest at or
 * before the reading's Block, `'exact'`. A row with no fragment starts at the
 * top of the spine item; of two rows that start at one Block, the later in
 * document order is the narrower one (a chapter under its part) and wins; a row
 * whose fragment the page did not find in that spine item is passed over, as the
 * download passes it over (#167). A reading above every row it could place is in
 * what comes before the first of them, and the answer is the nearest row before
 * it, `'before'`: the last row of the latest spine item before, all of whose rows
 * the reading is past. With no row it could place, or without the page's answer,
 * it stays `'shared'`.
 *
 * Only a shared spine item is resolved this way. One row naming a spine item is
 * `'exact'` wherever its fragment starts, as it always was: text above a lone
 * chapter's heading is still that chapter's file.
 *
 * What it cannot do, in one place:
 *
 * - **It resolves no finer than a Block**, and only where the page has reported
 *   the spine item.
 * - **It does not read a CFI.** A CFI's first component does encode the spine
 *   position, but decoding it would put epub.js's CFI dialect inside `src/core/`,
 *   which is precisely what ADR 0008 keeps out — Zotero's generator and resolver
 *   already disagree about that dialect. The renderer reports `sectionIndex`
 *   beside every Block; that is the number.
 * - **It does not read a Block id.** `highlighter.ts:334` mints it as
 *   `sectionIndex + '.' + ordinal`, so the spine index is in there as a decimal
 *   prefix — and parsing it back out would be a second numbering to keep in step
 *   with one that already crosses the bridge.
 */
export function currentRow(contents: Contents, reading: ReadingSpineItem): CurrentRow | null {
  return rowOfPlace(contents.rows, (row) => row.target, (row) => row.fragment, reading);
}

/**
 * `currentRow`'s rule over any list whose rows name a spine item and a fragment
 * the same way, for a list that is not the Contents: the download drawer's
 * chapters (#88). One rule, so the two drawers and the lock screen never name
 * different rows for one reading.
 */
export function rowOfPlace<Row>(
  rows: readonly Row[],
  sectionOf: (row: Row) => number | null,
  fragmentOfRow: (row: Row) => string,
  reading: ReadingSpineItem,
): CurrentRow | null {
  const targets = rows.map(sectionOf);
  const coarse = rowOfSection(targets, reading.sectionIndex);
  if (!coarse) return null;

  // Undefined when no row could be placed, null when every placed row is later.
  function atBlock(section: number, block: number, anchors: ReadonlyMap<string, number>): number | null | undefined {
    let row: number | null | undefined;
    let start = -1;
    for (let index = 0; index < rows.length; index++) {
      if (targets[index] !== section) continue;
      const fragment = fragmentOfRow(rows[index]);
      const at = fragment === '' ? 0 : anchors.get(fragment);
      if (at === undefined) continue;
      if (row === undefined) row = null;
      // Of two rows starting at one Block, the later is the narrower.
      if (at <= block && at >= start) {
        row = index;
        start = at;
      }
    }
    return row;
  }

  function preceding(fallback: number): CurrentRow {
    const section = targets[fallback]!;
    const anchors = reading.anchorsBySection?.get(section);
    const last = anchors && atBlock(section, Infinity, anchors);
    return { row: last ?? fallback, precision: 'before' };
  }

  if (coarse.precision === 'before') return preceding(coarse.row);
  const anchors = reading.anchors ?? reading.anchorsBySection?.get(reading.sectionIndex);
  if (coarse.precision !== 'shared' || !anchors || reading.block == null) return coarse;
  const row = atBlock(reading.sectionIndex, reading.block, anchors);
  if (row === undefined) return coarse;
  if (row !== null) return { row, precision: 'exact' };
  // Above every row of its file: the nearest row before is the last of the
  // latest spine item before, since the reading is past all of them.
  let before = -1;
  let latest = -1;
  for (let index = 0; index < rows.length; index++) {
    const target = targets[index];
    if (target === null || target >= reading.sectionIndex || target < latest) continue;
    latest = target;
    before = index;
  }
  return before >= 0 ? preceding(before) : null;
}

/**
 * `currentRow`'s rule by spine item alone, over a bare list of spine items, one
 * per row and null for a row that names none: the coarse answer `rowOfPlace`
 * refines.
 */
export function rowOfSection(targets: readonly (number | null)[], sectionIndex: number): CurrentRow | null {
  const at = sectionIndex;
  /** The latest spine item at or before the reading that any row names. */
  let latest = -1;
  let row = -1;
  /** How many rows name `latest`. More than one and the answer is coarse. */
  let sharing = 0;
  for (let index = 0; index < targets.length; index++) {
    const target = targets[index];
    if (target === null || target > at) continue;
    if (target > latest) {
      latest = target;
      row = index;
      sharing = 1;
    } else if (target === latest) {
      sharing++;
    }
  }
  if (row < 0) return null;
  if (latest !== at) return { row, precision: 'before' };
  return { row, precision: sharing > 1 ? 'shared' : 'exact' };
}
