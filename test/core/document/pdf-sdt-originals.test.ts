import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import type { PdfRange, PdfSource } from '../../../src/core/document/pdf';
import { pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { pdfNarration } from '../../../src/core/document/pdf-narration';
import { passageFor, selectionRanges } from '../../../src/core/document/pdf-passage';
import { buildSdtPdfLayout, type PdfStructuredText } from '../../../src/core/document/pdf-sdt';
import { pdfPlan } from '../../../src/offline/pdf-plan';

// Point OPENREADER_SDT_REPLAY at the private directory containing the 636-*
// directories. The original files and the independently measured PDFKit
// excerpts stay local. The ordinary suite uses synthetic pages.
const directory = process.env.OPENREADER_SDT_REPLAY;
function read<T>(name: string): T {
  return JSON.parse(readFileSync(join(directory!, '636-' + name + '.json'), 'utf8'));
}

function replay(name: string, native: string) {
  const source = read<PdfSource>(native);
  const layout = buildSdtPdfLayout(source, read<PdfStructuredText>('sdt/' + name));
  const probes = read<(PdfRange & { text: string })[]>('sdt/' + name + '-ranges');
  for (const { page, start, end, text } of probes) {
    const saved = passageFor(layout, [{ page, start, end }])!;
    expect(saved.text).toBe(text);
    expect(selectionRanges(saved.cfi)).toEqual([{ page, start, end }]);
  }
  expect(layout.runs.every((runs, i) => runs.every(r => {
    const native = source.pages[r.page].text.slice(r.start, r.end);
    const speech = layout.blocks[i].text.slice(r.offset, r.offset + (r.expandedLength ?? r.end - r.start));
    return native === speech || native.normalize('NFKC') === speech;
  }))).toBe(true);
  // Use the page partition on the whole document, including the textbook
  // which normally partitions Download by its native outline.
  const pages = pdfPlan({ ...layout, source: { ...source, outline: [] } }, pdfRanges).chapters;
  return { layout, pages, probes, utterances: pdfNarration(layout.blocks, layout.language) };
}

describe.skipIf(!directory)('ADR 0104 private original replays', () => {
  it('speaks the separate journal table title once and keeps the printed silent cell selectable', () => {
    const { layout, pages, probes } = replay('paper', 'paper/native');
    expect(layout.source.pages).toHaveLength(10);
    const [title, cell] = probes;
    const first = pdfHit(layout, title.page, title.start)!;
    expect(pages[title.page].texts).toHaveLength(2);
    expect(pages[title.page].texts.join(' ')).toBe(title.text);
    expect(pdfRanges(layout, first.block, first.offset, first.offset + title.text.length))
      .toEqual([{ page: title.page, start: title.start, end: title.end }]);
    expect(pdfHit(layout, cell.page, cell.start)).toBeNull();
    const region = layout.silentRegions!.find(r => r.page === cell.page && r.start <= cell.start && r.end >= cell.end)!;
    expect(region.next?.block).toBe(layout.anchors.get('p3'));
    expect(layout.pages[region.next!.block]).toEqual([3]);
  });

  it('resolves the printed halves of the textbook sentence to one Utterance owned by both pages', () => {
    const { layout, utterances, probes, pages } = replay('book', 'retina/production');
    expect(layout.source.pages).toHaveLength(529);
    const [a, b] = probes;
    const matches = probes.map(p => {
      const hit = pdfHit(layout, p.page, p.start)!;
      const last = pdfHit(layout, p.page, p.end - 1)!;
      expect(last.block).toBe(hit.block);
      expect(layout.blocks[hit.block].text.slice(hit.offset, last.offset + 1)).toBe(p.text);
      return utterances.filter(u => u.spans.some(s => s.block === hit.block && s.start <= hit.offset && last.offset < s.end));
    });
    expect(matches[0]).toHaveLength(1);
    expect(matches[1]).toEqual(matches[0]);
    const [u] = matches[0];
    expect(u.text.endsWith(a.text + ' ' + b.text)).toBe(true);
    expect(u.spans.map(s => layout.pages[s.block])).toEqual([[27], [28]]);
    expect(pages.flatMap((chapter, page) => chapter.texts.filter(t => t === u.text).map(() => page))).toEqual([27, 28]);
    expect(pages[27].texts.some(t => /Fig\s*1-2,\s*Table\s*1-1/iu.test(t))).toBe(true);
    expect(layout.silentRegions!.some(r => r.page === 28 && r.start < b.start &&
      r.next?.block === u.spans[1].block && r.next.offset === 0)).toBe(true);
  });
});
