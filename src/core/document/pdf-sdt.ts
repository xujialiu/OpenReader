import { continuesSentence, endsMidSentence } from '../segmenter/rejoin';
import type { PdfLayout, PdfRange, PdfRun, PdfSource, PdfSpelling } from './pdf';
import { expandPdfGlyphs } from './pdf-glyphs';
import { documentSpellings, hyphenBreak } from './pdf-hyphens';
import { numberedHeadingKey } from './pdf-layout-order';
import { citationNodes, physicalParts, plain, type PhysicalPart } from './pdf-sdt-flow';
import { displayRect, mappedText, type Box, type PdfStructuredText, type SdtNode, type TextPiece } from './pdf-sdt-geometry';
import { pageAlignment, spokenFragment, visiblePieces } from './pdf-sdt-ranges';

export type { PdfStructuredText } from './pdf-sdt-geometry';

interface Fragment {
  page: number;
  text: string;
  runs: PdfRun[];
  part: PhysicalPart;
  boxes: Box[];
  location?: { block: number; offset: number };
  afterFigureText?: number;
  citations?: { at: number; text: string; gap: boolean }[];
}

function catalogPage(doc: PdfStructuredText, ref: number[]) {
  // PDF page ranges are half open. A container ref can prefix a leaf.
  const compare = (a: number[], b: number[]) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
    return a.length - b.length;
  };
  const end = [...ref];
  end[end.length - 1]++;
  return doc.catalog.pages.findIndex(p => p.contentRange?.length === 2 &&
    compare(p.contentRange[0], ref) <= 0 && compare(end, p.contentRange[1]) <= 0);
}

function endsInSoftHyphen(node: SdtNode) {
  const last = node.content?.at(-1)?.anchor?.textMap;
  if (!last) return false;
  try { return !!(JSON.parse(last).at(-1)?.[0] & 1); } catch { return false; }
}

// Two independent SDT regions cannot both claim the same native occurrence.
// Check before deriving physical locators, tap ranges or silent destinations.
function removeConflicts(fragments: Fragment[], length: number) {
  const claimed = new Uint8Array(length);
  for (const f of fragments) for (const r of f.runs) {
    for (let i = r.start; i < r.end; i++) claimed[i] = claimed[i] ? 2 : 1;
  }
  if (!claimed.includes(2)) return;
  for (const f of fragments) {
    const runs: PdfRun[] = [];
    for (const run of f.runs) {
      // A composed letter cannot retain just its accent or its base.
      if (run.expandedLength && claimed.subarray(run.start, run.end).includes(2)) continue;
      for (let start = run.start; start < run.end;) {
        while (start < run.end && claimed[start] === 2) start++;
        let end = start;
        while (end < run.end && claimed[end] === 1) end++;
        if (end > start) runs.push({ ...run, start, end, offset: run.offset + start - run.start });
        start = end;
      }
    }
    f.runs = runs;
  }
}

function mergeRanges(runs: PdfRun[]): PdfRange[] {
  const ranges: PdfRange[] = [];
  for (const { page, start, end } of runs) {
    const last = ranges.at(-1);
    if (last?.end === start && last.page === page) last.end = end;
    else ranges.push({ page, start, end });
  }
  return ranges;
}

function originalSpellings(layout: PdfLayout, alreadyExpanded: Set<number>[]) {
  layout.blocks.forEach((block, i) => {
    let original = '', from = 0;
    const extra: number[] = [];
    for (const run of layout.runs[i]) {
      const page = layout.source.pages[run.page];
      if (!run.expandedLength && page.originalText === undefined) continue;
      // Keep recovered pairs and already expanded private glyphs in the
      // earlier SDT quotation. Undo only corrections that changed speech.
      if (run.expandedLength && alreadyExpanded[run.page].has(run.start)) continue;
      const raw = (page.originalText ?? page.text).slice(run.start, run.end);
      const length = run.expandedLength ?? run.end - run.start;
      // A longer native spelling is a canonical decomposition. Text Anchors
      // already compare NFC, so keep the SDT offsets in both spellings.
      if (raw.length > length || block.text.slice(run.offset, run.offset + length) === raw) continue;
      original += block.text.slice(from, run.offset) + raw;
      from = run.offset + length;
      for (let j = raw.length; j < length; j++) extra.push(run.offset + j);
    }
    if (from) block.pdfOriginalText = original + block.text.slice(from);
    if (extra.length) block.pdfExtraOffsets = extra;
  });
}

interface FragmentIndex {
  fragments: Map<PhysicalPart, Fragment[]>;
  byPage: Fragment[][];
  alreadyExpanded: Set<number>[];
}

function alignParts(source: PdfSource, structure: PdfStructuredText, parts: PhysicalPart[]): FragmentIndex {
  const alignments = source.pages.map((p, i) => pageAlignment(p, structure.catalog.pages[i], i));
  const fragments = new Map<PhysicalPart, Fragment[]>();
  const byPage: Fragment[][] = source.pages.map(() => []);

  for (const part of parts) {
    const groups: { page: number; pieces: TextPiece[] }[] = [];
    let pending = '';
    const children = part.node.content ?? [];
    const citations = part.silent ? undefined : citationNodes(structure, children);
    for (const child of children) {
      if (child.text === undefined) continue;
      // Before #912 only a single linked leaf with brackets or
      // superscript digits was silent. Preserve exactly that earlier text.
      const omit = citations?.has(child) && ((child.style?.sup || /^\s*\[/.test(child.text)) &&
        /^\s*\[?\s*\d+(?:\s*[,–—-]\s*\d+)*\s*\]?\s*$/u.test(child.text) ? 'previously silent' : 'citation');
      for (const piece of mappedText(child, part.rects)) {
        const pages = [...new Set(piece.rects.map(r => r[0]))];
        if (!piece.text.trim() && pages.length !== 1) {
          pending += piece.text;
          continue;
        }
        if (pages.length > 1) throw new Error('A PDF text fragment has no distinct physical page.');
        const page = pages[0] ?? catalogPage(structure, part.ref);
        if (!source.pages[page]) throw new Error('A PDF text fragment is outside the document.');
        let group = groups.at(-1);
        if (group?.page !== page) groups.push(group = { page, pieces: [] });
        if (pending) group.pieces.push({ text: pending, rects: [] });
        pending = '';
        group.pieces.push(omit ? { ...piece, omit } : piece);
      }
    }
    const physical: Fragment[] = [];
    for (const { page, pieces } of groups) {
      const alignment = alignments[page];
      const visible = visiblePieces(source.pages[page], alignment.transform, pieces);
      const spoken = spokenFragment(visible, alignment);
      if (!spoken.text.trim()) continue;
      const transform = alignment.transform;
      const boxes = transform ? part.rects.filter(r => r[0] === page).map(r => displayRect(r, transform)) : [];
      const f = { page, ...spoken, part, boxes };
      physical.push(f);
      byPage[page].push(f);
    }
    fragments.set(part, physical);
  }
  byPage.forEach((fs, page) => {
    removeConflicts(fs, source.pages[page].text.length);
    if (!source.pages[page].expansions?.length) return;
    for (const f of fs) {
      if (f.part.silent) continue;
      const expanded = expandPdfGlyphs(source.pages, f.text, f.runs);
      if (expanded) {
        for (const citation of f.citations ?? []) {
          for (const at of expanded.extra) if (at <= citation.at) citation.at++;
        }
        f.text = expanded.text;
        f.runs = expanded.runs;
      }
    }
  });
  return { fragments, byPage, alreadyExpanded: alignments.map(a => a.alreadyExpanded) };
}

// A linked list item can break after punctuation or before a parenthesis.
// Require a cased word rather than inserting spaces in decimals or units.
function listWordBreak(left: string, right: string) {
  if (/(?:https?:\/\/|www\.)\S+$/iu.test(left)) return false;
  return (/[.,;:!?%)\]”]$/u.test(left) && /^[\p{Ll}\p{Lu}]/u.test(right)) ||
    (/[\p{Ll}\p{Lu}]{2}$/u.test(left) && /^\([\p{Ll}\p{Lu}]/u.test(right));
}

function appendBlocks(layout: PdfLayout, chains: PhysicalPart[][], { fragments }: FragmentIndex) {
  let spellings: Set<string> | undefined;
  const citations = new Map<number, NonNullable<Fragment['citations']>>();
  for (const [item, chain] of chains.entries()) {
    let previous: Fragment | undefined;
    for (const part of chain) for (const f of fragments.get(part)!) {
      if (part.formerFigureParagraph) {
        f.afterFigureText = layout.blocks.length;
        continue;
      }
      const role = part.node.type === 'heading' ? 'heading' : 'paragraph';
      const current = layout.blocks.length;
      let block = current, offset = 0;
      if (previous) {
        const last = layout.blocks[current - 1];
        const linked = part !== previous.part;
        const soft = linked && endsInSoftHyphen(previous.part.node);
        // A retained hard hyphen may belong to the word or to a suspended
        // compound. Only collect spellings for documents with such a break.
        const hyphen = linked && !soft && last.text.endsWith('-') && /^[a-z]/.test(f.text)
          ? hyphenBreak(last.text, f.text, spellings ??= documentSpellings(layout.source)) : undefined;
        const punctuation = linked && !soft && part.node.type === 'listitem' && listWordBreak(last.text, f.text);
        const gap = hyphen === 'space' || punctuation || (linked && !soft &&
          /[\p{L}\p{N}]$/u.test(last.text) && /^[\p{L}\p{N}]/u.test(f.text)) ? ' ' : '';
        const automaticGap = /\s$/u.test(last.text) || /^\s/u.test(f.text) ? '' : ' ';
        // Preserve separate physical Blocks wherever the shared segmenter
        // reproduces SDT's join exactly. For a split word, initial capital,
        // or punctuation the explicit link has to win over its EPUB heuristic.
        if (hyphen || punctuation || automaticGap !== gap || role !== 'paragraph' || last.role !== 'paragraph' ||
            !endsMidSentence(last.text) || !continuesSentence(f.text) || !/\p{L}/u.test(last.text)) {
          block = current - 1;
          if (hyphen === 'remove') {
            last.text = last.text.slice(0, -1);
            const runs = layout.runs[block], r = runs.at(-1);
            if (r && r.offset + (r.expandedLength ?? r.end - r.start) > last.text.length) {
              if (--r.end <= r.start) runs.pop();
            }
            layout.pageSpans![block].at(-1)!.end--;
          }
          last.text += gap;
          offset = last.text.length;
          last.text += f.text;
        }
      }
      if (block === current) {
        const first = f.runs[0];
        const cfi = first?.offset === 0 ? 'pdf:1:' + f.page + ':' + first.start : 'pdf:sdt:' + f.page + ':' + block;
        const headingNumber = part.node.type === 'heading' ? /^\d+(?:\.\d+)*\.(?=\s)/u.exec(f.text) : null;
        layout.blocks.push({
          id: 'b' + block, cfi, section: 'document.pdf', sectionIndex: 0, item: role === 'heading' ? undefined : item,
          role, text: f.text, headingNumberEnd: headingNumber?.[0].length,
        });
        layout.pages.push([]);
        layout.pageSpans!.push([]);
        layout.runs.push([]);
      }
      if (f.citations?.length) {
        const markers = citations.get(block) ?? [];
        for (const marker of f.citations) markers.push({ ...marker, at: marker.at + offset });
        citations.set(block, markers);
      }
      f.location = { block, offset };
      const pages = layout.pages[block];
      if (!pages.includes(f.page)) pages.push(f.page);
      layout.pageSpans![block].push({ page: f.page, start: offset, end: offset + f.text.length });
      for (const r of f.runs) layout.runs[block].push({ ...r, offset: r.offset + offset });
      if (!layout.anchors.has('p' + f.page)) layout.anchors.set('p' + f.page, block);
      previous = f;
    }
  }
  return citations;
}

function anchorLayout(layout: PdfLayout, structure: PdfStructuredText, parts: PhysicalPart[], { fragments, byPage }: FragmentIndex) {
  let nextBlock = layout.blocks.length;
  for (let page = layout.source.pages.length - 1; page >= 0; page--) {
    nextBlock = layout.anchors.get('p' + page) ?? nextBlock;
    layout.anchors.set('p' + page, nextBlock);
  }
  const targets = new Map<Fragment, Fragment | undefined>();
  let nextBody: Fragment | undefined;
  for (let i = parts.length - 1; i >= 0; i--) {
    const group = fragments.get(parts[i])!;
    for (let j = group.length - 1; j >= 0; j--) {
      const f = group[j];
      if (f.location) nextBody = f;
      if (!f.part.silent) continue;
      // Some auxiliary floats are listed after an entire page's body. A
      // continuation printed below the float still precedes the next page.
      const below = f.part.object ? byPage[f.page].find(body => body.location &&
        (body.part.node.previousPart || nextBody?.page !== f.page) && body.boxes.some(b => {
          const column = f.boxes.filter(a =>
            Math.min(b.right, a.right) - Math.max(b.left, a.left) > (b.right - b.left) / 2);
          return column.length && column.every(a => b.top >= a.bottom - 1);
        })) : undefined;
      const target = below ?? nextBody;
      targets.set(f, target);
      if (f.part.object) {
        let next = target?.location;
        if (f.afterFigureText !== undefined) {
          next = f.afterFigureText < layout.blocks.length ? { block: f.afterFigureText, offset: 0 } : undefined;
        }
        for (const range of mergeRanges(f.runs)) {
          const first = f.runs[0];
          const formerText = f.afterFigureText !== undefined && first.offset === 0 && range.start === first.start ? f.text : undefined;
          layout.silentRegions!.push({ ...range, next, formerText });
        }
      }
    }
  }

  // Contents is PDFKit's native outline. Prefer the SDT outline's exact
  // content ref on the same page, then the heading's text and destination.
  const byRef = new Map<string, Fragment[]>();
  for (const part of parts) {
    const fs = fragments.get(part)!;
    if (!fs.length) continue;
    for (let length = 1; length <= part.ref.length; length++) {
      const ref = part.ref.slice(0, length).join('.');
      if (!byRef.has(ref)) byRef.set(ref, fs);
    }
  }
  const headings = new Map<string, Fragment[]>(), catalog = new Map<string, Fragment[]>();
  const key = (title: string) => title.trim().normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase();
  const add = (named: Map<string, Fragment[]>, title: string, fs: Fragment[]) => {
    const name = key(title), known = named.get(name) ?? [];
    named.set(name, known.concat(fs));
  };
  for (const part of parts) if (part.node.type === 'heading') {
    const title = plain(part.node), fs = fragments.get(part)!;
    add(headings, title, fs);
    // The same private code can have different expansions even on one
    // page. Only the aligned fragments know this heading's spelling.
    if (/[\ue000-\uf8ff]/u.test(title)) {
      const printed = fs.map(f => f.text).join('');
      if (key(printed) !== key(title)) add(headings, printed, fs);
    }
  }
  function outline(entries: NonNullable<PdfStructuredText['catalog']['outline']>) {
    for (const entry of entries) {
      const fs = entry.ref && byRef.get(entry.ref.join('.'));
      if (fs) add(catalog, entry.title, fs);
      if (entry.children) outline(entry.children);
    }
  }
  outline(structure.catalog.outline ?? []);
  const entries = layout.source.outline;
  const groups = new Map<string, number[]>();
  const candidates = entries.map(({ page, title, y }, i) => {
    const name = key(title), id = page + ':' + name;
    const group = groups.get(id) ?? [];
    group.push(i);
    groups.set(id, group);
    const refs = catalog.get(name)?.filter(f => f.page === page);
    if (refs?.length) return refs;
    const local = byPage[page] ?? [];
    let standalone = headings.get(name)?.filter(f => f.page === page) ?? [];
    if (!standalone.length) {
      const numbered = numberedHeadingKey(name);
      if (numbered) standalone = local.filter(f => f.part.node.type === 'heading' &&
        numberedHeadingKey(key(f.text)) === numbered);
    }
    // A page-only destination prefers a standalone heading. Coordinates
    // can instead identify an inline heading at a paragraph boundary.
    if (!name || (standalone.length && !y)) return standalone;
    const inline = local.filter(f => {
      if (f.part.node.type !== 'paragraph' || f.part.node.previousPart || f.location?.offset !== 0) return false;
      const text = key(f.text);
      return text.startsWith(name + '. ') || text.startsWith(name + ': ');
    });
    return standalone.concat(inline);
  });

  // Page-only bookmarks can be aliases. Assign successive occurrences only
  // when a unique intervening heading confirms every pair in physical order.
  const resolved = candidates.slice();
  for (const indices of groups.values()) {
    const matches = candidates[indices[0]];
    if (indices.length < 2 || matches.length !== indices.length || indices.some(i => entries[i].y ||
        entries[i].x !== entries[indices[0]].x)) continue;
    const page = byPage[entries[indices[0]].page];
    const ordered = indices.every((i, n) => {
      if (!n) return true;
      const before = page.indexOf(matches[n - 1]), after = page.indexOf(matches[n]);
      return candidates.slice(indices[n - 1] + 1, i).some(group => {
        if (group.length !== 1) return false;
        const between = page.indexOf(group[0]);
        return before < between && between < after;
      });
    });
    if (ordered) indices.forEach((i, n) => { resolved[i] = [matches[n]]; });
  }
  entries.forEach(({ page, x, y }, i) => {
    const possible = resolved[i].length ? resolved[i] : y ? byPage[page]?.filter(f => f.location) ?? [] : [];
    let best = possible[0];
    // Quarter-turned headings can share the same displayed height. A
    // horizontal bookmark coordinate can distinguish their printed columns.
    if (possible.length > 1 && (y || x)) {
      let vertical = Infinity, horizontal = Infinity;
      for (const f of possible) for (const b of f.boxes) {
        const dy = y ? Math.abs(y - b.top) : 0;
        const dx = x ? Math.max(b.left - x, x - b.right, 0) : 0;
        if (dy < vertical || (dy === vertical && dx < horizontal)) {
          best = f;
          vertical = dy;
          horizontal = dx;
        }
      }
    }
    const anchor = 'h' + i;
    const target = best?.location ?? targets.get(best)?.location;
    layout.anchors.set(anchor, target?.block ?? (best?.part.silent ? layout.blocks.length : layout.anchors.get('p' + page)) ?? layout.blocks.length);
    if (best?.part.silent) {
      // A missing range does not give the following prose to this chapter.
      const run = best.runs[0];
      (layout.silentHeadings ??= new Map()).set(anchor, run ? { page, start: run.start, end: run.end } : null);
    }
  });
}

/** Project one complete SDT into Reading order with original PDFKit selection coordinates. */
export function buildSdtPdfLayout(source: PdfSource, structure: PdfStructuredText): PdfLayout {
  if (!/^1\.2\.\d+$/.test(structure.schemaVersion) || !Array.isArray(structure.content) ||
      structure.catalog?.pages?.length !== source.pages.length) throw new Error('Incompatible PDF structured text.');
  const layout: PdfLayout = {
    source, language: source.language?.trim() || 'en', blocks: [], anchors: new Map(),
    pages: [], runs: [], pageSpans: [], silentRegions: [],
  };
  const { parts, chains } = physicalParts(structure);
  const index = alignParts(source, structure, parts);
  // An omitted occurrence still competes with spoken copies on the same
  // page, even when PDFKit could not map individual glyphs to a selection.
  layout.omittedText = index.byPage.map(group => group.filter(f => f.part.silent).map(f => f.text));
  const citations = appendBlocks(layout, chains, index);
  anchorLayout(layout, structure, parts, index);
  originalSpellings(layout, index.alreadyExpanded);
  for (const [i, markers] of citations) {
    const block = layout.blocks[i];
    if (block.pdfOriginalText) {
      block.pdfLegacy = withCitations(block.pdfOriginalText, markers, block.pdfExtraOffsets);
    }
    Object.assign(block, withCitations(block.text, markers));
  }
  return layout;
}

// Reconstruct the projection before #912 without adding the markers to
// speech or changing a single PDFKit range.
function withCitations(text: string, markers: NonNullable<Fragment['citations']>, extra?: number[]): PdfSpelling {
  const omitted: number[] = [], added = extra?.slice() ?? [];
  let from = 0, earlier = '', expanded = 0;
  for (const marker of markers) {
    while (extra && extra[expanded] < marker.at) expanded++;
    const at = marker.at - expanded;
    earlier += text.slice(from, at);
    for (let j = 0; j < marker.text.length; j++) omitted.push(earlier.length + j);
    earlier += marker.text;
    // A space introduced at the omission (#726) belongs to the current
    // spelling only, including when the marker was already silent.
    if (marker.gap) added.push(marker.at);
    from = at + Number(marker.gap);
  }
  return { pdfOriginalText: earlier + text.slice(from), pdfOmittedOffsets: omitted,
    pdfExtraOffsets: added.length ? added.sort((a, b) => a - b) : undefined };
}
