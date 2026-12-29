import type { PdfRange, PdfSource } from './pdf';

export function selectionText(source: PdfSource, ranges: readonly PdfRange[], original = false): string {
  const parts = excerpt(source, ranges, original ? 'original' : 'printed');
  return parts ? parts.map(part => part.text).join('').trim() : '';
}

export function excerpt(source: PdfSource, ranges: readonly PdfRange[], mode: 'original' | 'printed' | 'legacy' | 'aligned') {
  const parts: { text: string; inserted?: boolean }[] = [];
  for (const [i, { page, start, end }] of ranges.entries()) {
    const sheet = source.pages[page];
    if (!sheet) return null;
    // Some PDFs supply a blank for a printed ligature. The verified
    // replacement has the same length, but Share still sees PDFKit's text.
    const text = mode === 'printed' || mode === 'aligned' ? sheet.text : sheet.originalText ?? sheet.text;
    if (!text || start < 0 || start >= end || end > text.length) return null;
    if (i) parts.push({ text: '\n' });
    function slice(from: number, to: number) {
      if (mode !== 'printed' || !sheet.expansions) return text.slice(from, to);
      let part = '';
      for (const glyph of sheet.expansions) {
        if (glyph.at < from) continue;
        if (glyph.at >= to) break;
        part += text.slice(from, glyph.at) + glyph.text;
        from = glyph.at + 1;
      }
      return part + text.slice(from, to);
    }
    let cursor = start;
    if (mode !== 'original') {
      for (const { at, text: extra } of sheet.insertions ?? []) {
        if (at <= start) continue;
        if (at > end) break;
        // The next word break may be recovered at the same offset or
        // already present in PDFKit. Only the letter belongs to this word.
        const boundary = extra.endsWith(' ') || at === text.length || /[\s.,;:!?…)\]}”’]/u.test(text[at]);
        const addition = at < end ? extra : boundary ? extra.trimEnd() : '';
        if (!addition) continue;
        parts.push({ text: slice(cursor, at) }, { text: addition, inserted: true });
        cursor = at;
      }
    }
    parts.push({ text: slice(cursor, end) });
  }
  return parts;
}
