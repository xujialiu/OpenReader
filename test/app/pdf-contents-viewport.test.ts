import { describe, expect, it, vi } from 'vitest';
import { pdfNavigation } from '../../src/app/pdf-navigation';
import { contentsOf, currentRow } from '../../src/core/document/contents';
import type { PdfPage } from '../../src/core/document/pdf';
import { buildPdfLayout } from '../../src/core/document/pdf-layout';
import { CONTENTS_PLACE_MESSAGE, type WebViewMessage } from '../../src/renderer/messages';
import { PdfReader } from '../../src/renderer/pdf-reader';

function open(columns = false, silent = false) {
  const page: PdfPage = { width: 600, height: 900, label: 'i', text: '', lines: [] };
  const titles = ['First', silent ? 'References' : 'Last'];
  const ending = silent ? ['References', '1. A book.', '2. A paper.'] : ['Last', 'Closing lines.', 'Night falls.'];
  for (const [i, text] of ['First', 'Opening lines.', 'Early birds.', ...ending].entries()) {
    const start = page.text.length;
    page.text += text + '\n';
    page.lines.push({
      start, end: start + text.length, width: columns ? 230 : 480, height: 16,
      x: columns && i >= 3 ? 320 : 30,
      y: columns ? 40 + i % 3 * 50 : [20, 60, 90, 720, 790, 820][i],
    });
  }
  const source = {
    pages: [page, { ...page, text: '', lines: [] }],
    outline: titles.map(title => ({ title, page: 0, depth: 0 })),
  };
  const layout = buildPdfLayout(source);
  const reader = new PdfReader();
  const command = vi.fn(async (_json: string) => {});
  const messages: WebViewMessage[] = [];
  reader.attach({ command }, layout, 0, m => messages.push(m), () => {}, () => {}, () => {});
  messages.length = 0;
  const contents = contentsOf(pdfNavigation(source), ['document.pdf']);
  function row() {
    const reply = messages.at(-1);
    return reply?.type === CONTENTS_PLACE_MESSAGE && reply.place ?
      currentRow(contents, { ...reply.place, anchors: layout.anchors })?.row : undefined;
  }
  return { reader, messages, row, command, layout };
}

describe('the visible PDF passage in Contents', () => {
  it.each(['heading', 'silent heading', 'new heading', 'drag', 'page number', 'unresolved'])(
    'refines the page chosen before SDT only for a current Contents destination (%s) (#685)', action => {
      const { reader, layout, command } = open(false, action === 'silent heading');
      const jumps = () => command.mock.calls.map(([json]) => JSON.parse(json)).filter(c => c.kind === 'go');
      const choose = (fragment: string) => {
        reader.send({ kind: 'browse' });
        reader.goToLocation('document.pdf#' + fragment);
      };
      choose(action === 'new heading' ? 'h0' : 'h1');
      const prepared = jumps().at(-1);
      expect(prepared.ranges).toHaveLength(1);
      reader.detach();
      command.mockClear();
      const original = { ...layout, blocks: [], pages: [], runs: [], anchors: new Map(), silentHeadings: undefined };
      reader.attach({ command }, original, 1, () => {}, () => {}, () => {}, () => {}, true, 1, true);
      choose('h1');
      expect(jumps()).toEqual([{ kind: 'go', page: 0, ranges: [] }]);
      reader.event({ kind: 'page', page: 0 });
      if (action === 'new heading') choose('h0');
      if (action === 'drag') reader.event({ kind: 'browse' });
      if (action === 'page number') choose('p0');
      if (action === 'unresolved') layout.anchors.delete('h1');
      command.mockClear();
      reader.attach({ command }, layout, 0, () => {}, () => {}, () => {}, () => {}, true, 1);
      expect(jumps()).toEqual(action.includes('heading') ? [prepared] : []);
      expect(reader.browsing).toBe(true);
      reader.detach();
    });

  it.each([
    { columns: false, x: 0, y: 660, width: 600, height: 240, expected: 1 },
    { columns: false, x: 0, y: 55, width: 600, height: 800, expected: 0 },
    { columns: true, x: 300, y: 0, width: 300, height: 200, expected: 1 },
    { columns: true, x: 0, y: 0, width: 300, height: 200, expected: 0 },
  ])('resolves the first visible passage at x=$x y=$y', ({ columns, x, y, width, height, expected }) => {
    const { reader, messages, row, command } = open(columns);
    reader.goToLocation('document.pdf#h1');
    reader.send({ kind: 'contentsPlace', request: 9 });
    expect(messages).toEqual([]);
    expect(JSON.parse(command.mock.calls.at(-1)![0])).toEqual({ kind: 'place', request: 9 });
    reader.event({ kind: 'place', request: 9, page: 0, bounds: { x, y, width, height } });
    expect(messages.at(-1)).toMatchObject({ type: CONTENTS_PLACE_MESSAGE, request: 9 });
    expect(row()).toBe(expected);
    reader.detach();
  });

  it('keeps a visible silent outline heading selectable', () => {
    const { reader, row } = open(false, true);
    reader.send({ kind: 'contentsPlace', request: 3 });
    reader.event({ kind: 'place', request: 3, page: 0, bounds: { x: 0, y: 700, width: 600, height: 200 } });
    expect(row()).toBe(1);
    reader.detach();
  });

  it('keeps the page fallback on an empty page and ignores obsolete samples', () => {
    const { reader, messages } = open();
    reader.event({ kind: 'page', page: 1 });
    reader.send({ kind: 'contentsPlace', request: 4 });
    reader.send({ kind: 'contentsPlace', request: 5 });
    reader.event({ kind: 'place', request: 4, page: 0 });
    expect(messages).toEqual([]);
    reader.event({ kind: 'place', request: 5, page: 1 });
    expect(messages).toEqual([{ type: CONTENTS_PLACE_MESSAGE, request: 5, place: { sectionIndex: 0, block: 6 } }]);
    reader.detach();
  });
});
