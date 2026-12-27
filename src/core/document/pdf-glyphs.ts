import type { PdfPage, PdfRun } from './pdf';

// The same private character can have different spellings on one page.
// Expand only after layout has verified the individual PDFKit offsets.
export function expandPdfGlyphs(pages: PdfPage[], raw: string, source: PdfRun[]) {
  const runs: PdfRun[] = [], extra: number[] = [];
  let from = 0, text = '';
  for (const run of source) {
    const page = pages[run.page];
    let start = run.start;
    function copy(end: number) {
      if (end > start) runs.push({ ...run, start, end, offset: run.offset + start - run.start + extra.length });
    }
    if (!run.expandedLength) for (const glyph of page.expansions ?? []) {
      if (glyph.at < start) continue;
      if (glyph.at >= run.end) break;
      const at = run.offset + glyph.at - run.start;
      if (raw[at] !== page.text[glyph.at]) continue;
      copy(glyph.at);
      text += raw.slice(from, at);
      runs.push({ page: run.page, start: glyph.at, end: glyph.at + 1,
        offset: text.length, expandedLength: glyph.text.length });
      for (let i = 1; i < glyph.text.length; i++) extra.push(text.length + i);
      text += glyph.text;
      from = at + 1;
      start = glyph.at + 1;
    }
    copy(run.end);
  }
  return from ? { text: text + raw.slice(from), runs, extra } : undefined;
}
