import { describe, expect, it } from 'vitest';
import type { PdfLayout, PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionMargins, selectionOrder, selectionText } from '../../../src/core/document/pdf-passage';
import { buildSdtPdfLayout, type PdfStructuredText } from '../../../src/core/document/pdf-sdt';
import { pdfPlan } from '../../../src/offline/pdf-plan';
import { PdfReader } from '../../../src/renderer/pdf-reader';

function pageOf(lines: string[]): PdfPage {
  const page: PdfPage = { lines: [], text: '', label: '', width: 600, height: 800 };
  for (const [index, text] of lines.entries()) {
    const start = page.text.length;
    page.text += text + '\n';
    page.lines.push({ start, end: start + text.length, x: 40, y: 90 + index * 30, width: 460, height: 12 });
  }
  return page;
}

function targets(page: PdfPage, titles: string[], ys: number[] = []) {
  const outline = titles.map((title, index) => ({ page: 0, depth: 0, title, y: ys[index] }));
  return buildPdfLayout({ pages: [page], outline });
}

function sdtTargets(page: PdfPage, titles: string[], headings: number[], ys: number[] = [],
  catalog?: PdfStructuredText['catalog']['outline']) {
  const outline = titles.map((title, index) => ({ page: 0, depth: 0, title, y: ys[index] }));
  const content = page.lines.map(({ start, end, x, y, width, height }, i) => ({
    type: headings.includes(i) ? 'heading' : 'paragraph',
    anchor: { pageRects: [[0, x, page.height - y - height, x + width, page.height - y]] },
    content: [{ text: page.text.slice(start, end) }],
  }));
  return buildSdtPdfLayout({ pages: [page], outline }, {
    schemaVersion: '1.2.0', metadata: {}, content,
    catalog: { pages: [{ viewRect: [0, 0, page.width, page.height] }], outline: catalog },
  });
}

function destinations(layout: PdfLayout) {
  const reader = new PdfReader();
  const starts: number[] = [];
  reader.attach({ command: async json => {
    const command = JSON.parse(json);
    if (command.kind === 'go') starts.push(command.ranges[0].start);
  } }, layout, 0, () => {}, () => {}, () => {}, () => {});
  layout.source.outline.forEach((_, i) => reader.goToLocation('document.pdf#h' + i));
  reader.detach();
  return starts;
}

describe('PDF outline destinations', () => {
  const names = ['Overview', 'First survey', 'Overview', 'Second survey', 'Overview'];
  const page = pageOf(names.flatMap((name, i) => [name, 'The survey describes sample ' + i + '.']));

  it.each([[], [0, 0, 0, 0, 0]].map(ys => ({ ys })))('respects the intervening headings with coordinates $ys', ({ ys }) => {
    const layout = targets(page, names, ys);
    const starts = names.map((_, i) => page.lines[2 * i].start);
    expect(destinations(layout)).toEqual(starts);
    const plan = pdfPlan(layout, pdfRanges);
    for (const [i, start] of starts.entries()) {
      expect(layout.anchors.get('h' + i)).toBe(pdfHit(layout, 0, start)?.block);
      expect(plan.chapters[i].texts).toEqual([names[i], 'The survey describes sample ' + i + '.']);
    }
  });

  it.each([false, true])('distinguishes repeated SDT headings with catalog entries %s (#680)', withCatalog => {
    const headings = names.map((_, i) => i * 2);
    const catalog = withCatalog ? names.map((title, i) => ({ title, ref: [headings[i]] })) : undefined;
    const read = (titles: string[], ys: number[]) => sdtTargets(page, titles, headings, ys, catalog);
    const starts = headings.map(i => page.lines[i].start);
    for (const ys of [[], names.map(() => 0)]) {
      const layout = read(names, ys);
      expect(destinations(layout)).toEqual(starts);
      expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual(
        names.map((title, i) => [title, 'The survey describes sample ' + i + '.']));
    }
    expect(destinations(read(names, [330, 150, 210, 270, 90]))).toEqual([starts[4], starts[1], starts[2], starts[3], starts[0]]);
    expect(destinations(read(['Overview', 'Overview', 'Overview'], []))).toEqual(Array(3).fill(starts[0]));
    expect(destinations(read(['First survey', 'First survey'], []))).toEqual(Array(2).fill(starts[1]));
  });

  it('allows multiple entries for one heading and honours explicit reverse destinations', () => {
    const [first, , middle, , next, , , , last] = page.lines;
    expect(destinations(targets(page, ['First survey', 'First survey']))).toEqual([middle.start, middle.start]);
    expect(destinations(targets(page, names, [last.y, middle.y, next.y, 270, first.y])))
      .toEqual([last.start, middle.start, next.start, page.lines[6].start, first.start]);
    expect(destinations(targets(page, ['Overview', 'Overview', 'Overview']))).toEqual(Array(3).fill(first.start));
  });
});

describe('Numbered outline labels', () => {
  it('uses the whole number and title even when a different column has the same height', () => {
    const page = pageOf([
      'The first column begins.', '3.14. Distant regions', 'The next survey starts.', 'The first column ends.',
      'The second column begins.', '3.4. Distant regions', '3.5. Survey results', 'The next method follows.',
    ]);
    page.lines.forEach((line, i) => Object.assign(line, { x: i < 4 ? 40 : 320, y: 100 + (i % 4) * 18, width: 240 }));
    const layout = targets(page, ['3.4 Distant regions', '3.5 Survey results'], [118, 136]);
    expect(destinations(layout)).toEqual([page.lines[5].start, page.lines[6].start]);
    expect(pdfPlan(layout, pdfRanges).chapters.slice(-2).map(row => row.texts.join(' ')))
      .toEqual(['3.4. Distant regions', '3.5. Survey results The next method follows.']);
  });

  it('matches a separate number and tightly wrapped title while keeping original offsets', () => {
    const page = pageOf(['A previous line.', '2.1', 'High‒altitude', 'flightand', 'navigation', 'The ascent begins.']);
    Object.assign(page.lines[1], { width: 20 });
    Object.assign(page.lines[2], { x: 80, y: 120, width: 320 });
    page.lines[3].y = 134;
    page.lines[4].y = 148;
    const layout = targets(page, ['2.1 | High&#x2012;altitude flight and navigation'], [90]);
    expect(destinations(layout)).toEqual([page.lines[1].start]);
    const block = layout.anchors.get('h0')!;
    expect(layout.blocks[block]).toMatchObject({ role: 'heading', text: '2.1 High‒altitude flightand navigation' });
    expect(layout.runs[block].map(r => r.start)).toEqual(page.lines.slice(1, 5).map(l => l.start));
    expect(layout.blocks[block + 1].text).toBe('The ascent begins.');
  });

  it('rejects a prefix inside prose, a different number and a title across a large gap', () => {
    const page = pageOf(['First line.', '1.3. Wide fields attract birds.', '1.30. Wide fields', '1.3', 'Wide fields']);
    const layout = targets(page, ['1.3 | Wide fields'], [90]);
    expect(destinations(layout)).toEqual([0]);
    expect(layout.blocks.some(b => b.role === 'heading')).toBe(false);
  });
});

describe('A full PDF heading and an inline prefix on one page', () => {
  const page = pageOf(['Field survey. The morning was calm.', 'More examples.', 'Field survey', 'Birds arrived.']);
  page.lines[2].height = 17;

  it.each([undefined, 0])('selects the standalone section when y is %s', y => {
    const layout = targets(page, ['Field survey'], y === undefined ? [] : [y]);
    expect(destinations(layout)).toEqual([page.lines[2].start]);
    expect(pdfPlan(layout, pdfRanges).chapters.map(ch => ch.texts.join(' '))).toEqual([
      'Field survey. The morning was calm. More examples.', 'Field survey Birds arrived.',
    ]);
  });

  it('honours coordinates naming the inline entry and two separate headings', () => {
    const [first, , last] = page.lines;
    expect(destinations(targets(page, ['Field survey'], [first.y]))).toEqual([first.start]);
    expect(destinations(targets(page, ['Field survey', 'Field survey'], [first.y, last.y])))
      .toEqual([first.start, last.start]);
  });
});

describe('Outline spellings and one-unit PDF ligatures', () => {
  it.each([
    ['Fieldwork in the ﬁeld', 'Fieldwork in the field'],
    ['1. The oﬃce', '1 The office'],
    ['Final ﬂight', 'Final flight'],
  ])('keeps the original tap and word offsets for %s', (text, title) => {
    const data = pageOf(['Opening prose.', text, 'The next paragraph begins.']);
    const page = { ...data, originalText: data.text.replace(/[ﬁﬃﬂ]/u, ' ') };
    const layout = targets(page, [title]);
    const start = data.lines[1].start;
    expect(destinations(layout)).toEqual([start]);
    const block = layout.anchors.get('h0')!;
    expect(layout.blocks[block]).toMatchObject({ text, role: 'heading' });
    const offset = text.search(/[ﬁﬃﬂ]/u);
    expect(pdfHit(layout, 0, start + offset)).toEqual({ block, offset });
    const commands: string[] = [];
    const reader = new PdfReader();
    reader.attach({ command: async value => { commands.push(value); } }, layout, 0, () => {}, () => {}, () => {}, () => {});
    const span = { block: layout.blocks[block].id, start: 0, end: text.length, text };
    reader.send({ kind: 'speak', utterance: 1, reveal: true, durationMs: 800, utteranceRanges: [span],
      words: [{ atMs: 0, ranges: [{ ...span, start: offset }] }] });
    expect(JSON.parse(commands.at(-1)!).word).toEqual([{ page: 0, start: start + offset, end: start + text.length }]);
    reader.detach();
  });

  it('does not expand a real space into letters', () => {
    const page = pageOf(['Opening prose.', 'The  eld', 'Closing lines.']);
    expect(destinations(targets(page, ['The field']))).toEqual([0]);
  });

  it('retains a repeated outlined title in the top margin in both spellings', () => {
    const page = pageOf(['First ﬁeld', 'Then came the rain.']);
    page.lines[0].y = 12;
    const outline = ['First field', 'First ﬁeld', 'First  field'].map((title, page) => ({ title, page, depth: 0 }));
    const layout = buildPdfLayout({ pages: [page, page, page, page], outline });
    const ordered = selectionOrder(layout.source).map(lines => selectionText(layout.source, lines));
    expect(ordered).toEqual([page.text.trim(), page.text.trim(), page.text.trim(), 'Then came the rain.']);
    expect(selectionMargins(layout.source)).toEqual([{ page: 3, start: 0, end: 10 }]);
    expect(layout.blocks.filter(b => b.role === 'heading').map(b => b.text)).toEqual(Array(3).fill('First ﬁeld'));
  });
});
