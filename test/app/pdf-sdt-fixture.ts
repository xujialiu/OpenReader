import type { PdfSource } from '../../src/core/document/pdf';

/** One SDT paragraph per printed line. Each pair in links is a verified
 * continuation between two top-level blocks, just as in the worker JSON. */
export function sdtFixture(source: PdfSource, links: [number, number][] = []) {
  let ordinal = 0;
  const pages = source.pages.map(p => {
    const start = ordinal;
    ordinal += p.lines.length;
    return { viewRect: [0, 0, p.width, p.height], label: p.label, contentRange: [[start], [ordinal]] };
  });
  const content = source.pages.flatMap((p, page) => p.lines.map(l => {
    let text = p.text.slice(l.start, l.end);
    for (const e of (p.expansions ?? []).slice().reverse()) {
      if (e.at >= l.start && e.at < l.end) {
        const at = e.at - l.start;
        text = text.slice(0, at) + e.text + text.slice(at + 1);
      }
    }
    const rect = [page, l.x, p.height - l.y - l.height, l.x + l.width, p.height - l.y];
    const width = l.width / text.length;
    const textMap = JSON.stringify([[0, ...rect, ...Array.from(text, () => width)]]);
    return { type: 'paragraph', anchor: { pageRects: [rect] }, content: [{ text, anchor: { textMap } }],
      previousPart: undefined as number[] | undefined, nextPart: undefined as number[] | undefined };
  }));
  for (const [from, to] of links) {
    content[from].nextPart = [to];
    content[to].previousPart = [from];
  }
  return JSON.stringify({ schemaVersion: '1.2.0', metadata: { processor: { type: 'pdf', version: 14 },
    dateCreated: '2026-12-24T00:00:00Z', source: { contentType: 'application/pdf', hash: '0'.repeat(32) } },
  catalog: { pages, outline: [] }, content });
}
