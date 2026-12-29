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
    content: page.text.slice(start, end).split(/(?= )/u).map((text, j) => ({ text, style: { bold: !j } })),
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
  it.each(['3.4 Birds', '3.4 | Birds'])('matches the complete SDT heading for “%s” in another column (#681)', title => {
    const page = pageOf(['Earlier prose.', '3.14. Birds', '3.4. Birds', 'Birds nest here.']);
    Object.assign(page.lines[1], { width: 180 });
    Object.assign(page.lines[2], { x: 310, y: page.lines[1].y, width: 180 });
    for (const y of [0, page.lines[1].y]) {
      const layout = sdtTargets(page, [title], [1, 2], [y], [{ title: '3.4. Birds', ref: [2] }]);
      expect(destinations(layout)).toEqual([page.lines[2].start]);
      expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([
        ['Earlier prose.', '3.14. Birds'], ['3.4. Birds', 'Birds nest here.'],
      ]);
    }
    expect(destinations(sdtTargets(page, ['3.4 Bird'], [1, 2]))).toEqual([0]);
    expect(destinations(sdtTargets(page, [title], [1]))).toEqual([0]);
    expect(destinations(sdtTargets(page, [title], [1, 2], [], [{ title, ref: [1] }]))).toEqual([page.lines[1].start]);
  });

  it('preserves a silent SDT heading with a different numbered outline spelling (#681)', () => {
    const page = pageOf(['Intro.', '3.4. References', '1. Gray.', 'Appendix', 'Final section.']);
    const layout = sdtTargets(page, ['3.4 References', 'Appendix'], [1, 3]);
    expect(destinations(layout)).toEqual([page.lines[1].start, page.lines[3].start]);
    expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.title)).toEqual(['Part 1', 'Appendix']);
  });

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

  it.each(['  Field survey', '  Field survey. The tide rose.'])(
    'targets the first printed letter of “%s” before and after SDT is ready (#1043)', title => {
      const data = pageOf(['Opening prose.', title, 'Later prose.']);
      const layout = sdtTargets(data, ['Field survey'], title.includes('.') ? [] : [1]);
      const reader = new PdfReader(), jumps: unknown[] = [];
      const view = { command: async (json: string) => {
        const command = JSON.parse(json);
        if (command.kind === 'go') jumps.push(command);
      } };
      const attach = (ready: boolean) => reader.attach(view, ready ? layout : {
        ...layout, blocks: [], pages: [], runs: [], anchors: new Map(),
      }, 0, () => {}, () => {}, () => {}, () => {}, true, 0, !ready);
      const choose = () => {
        reader.send({ kind: 'browse' });
        reader.goToLocation('document.pdf#h0');
      };
      attach(false);
      choose();
      attach(true);
      choose();
      const start = data.text.indexOf('Field');
      const fallback = { kind: 'go', page: 0, ranges: [] };
      const heading = { ...fallback, ranges: [{ page: 0, start, end: start + 1 }] };
      expect(jumps).toEqual([fallback, heading, heading]);
      // The first actual letter is uncertain. A later word cannot replace it.
      layout.runs[1][0].offset++;
      layout.runs[1][0].start++;
      choose();
      expect(jumps.at(-1)).toEqual(fallback);
      reader.detach();
    },
  );

  it('keeps a silent heading with uncertain geometry from targeting the next section (#630)', () => {
    const page = pageOf(['Opening prose.', 'References', 'References', 'Appendix', 'Final words.']);
    const source = { pages: [page], outline: ['Opening', 'References'].map(title => ({ title, page: 0, depth: 0 })) };
    const layout = buildSdtPdfLayout(source, {
      schemaVersion: '1.2.0', metadata: {}, catalog: { pages: [{ viewRect: [0, 0, 600, 800] }] },
      content: [0, 1, 3, 4].map(i => {
        const { start, end, y } = page.lines[i];
        return { type: i === 1 || i === 3 ? 'heading' : 'paragraph',
          anchor: { pageRects: [[0, 40, 800 - y - (i === 1 ? 42 : 12), 500, 800 - y]] },
          content: [{ text: page.text.slice(start, end) }] };
      }),
    });
    const reader = new PdfReader(), commands: unknown[] = [];
    reader.attach({ command: async json => { commands.push(JSON.parse(json)); } },
      layout, 0, () => {}, () => {}, () => {}, () => {});
    reader.goToLocation('document.pdf#h1');
    expect.soft(commands.at(-1)).toEqual({ kind: 'go', page: 0, ranges: [] });
    reader.send({ kind: 'contentsPlace', request: 1 });
    reader.event({ kind: 'place', request: 1, page: 0, bounds: { x: 0, y: 180, width: 600, height: 250 } });
    expect(pdfPlan(layout, pdfRanges).chapters.map(c => [c.title, c.texts])).toEqual([
      ['Opening', ['Opening prose.', 'Appendix', 'Final words.']],
    ]);
    reader.detach();
  });

  it('assigns each SDT inline heading to its own Download chapter (#630)', () => {
    const data = pageOf(['Intro.', 'Field survey. The tide rose.', 'Results: We found shells.']);
    const layout = sdtTargets(data, ['Field survey', 'Results'], []);
    expect(destinations(layout)).toEqual([data.lines[1].start, data.lines[2].start]);
    expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([
      ['Intro.'], ['Field survey.', 'The tide rose.'], ['Results: We found shells.'],
    ]);
    expect(destinations(sdtTargets(data, ['Field', 'We found shells'], []))).toEqual([0, 0]);
  });

  it('distinguishes a page-only SDT title from a coordinate naming an inline heading (#630)', () => {
    const data = pageOf(['Intro.', 'Field survey. The tide rose.', 'Field survey', 'Birds arrived.']);
    const [inline, full] = data.lines.slice(1);
    expect(destinations(sdtTargets(data, ['Field survey'], [2], [0]))).toEqual([full.start]);
    expect(destinations(sdtTargets(data, ['Field survey', 'Field survey'], [2], [inline.y, full.y])))
      .toEqual([inline.start, full.start]);
    expect(destinations(sdtTargets(data, ['Field survey'], [2], [inline.y], [{ title: 'Field survey', ref: [2] }])))
      .toEqual([full.start]);
  });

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
  it('matches a complete SDT heading with a verified private glyph in its own font (#1040)', () => {
    const raw = 'The \ue01fat';
    const page = pageOf(['Opening prose.', raw, 'Later prose.', raw, 'Closing words.']);
    const [first, second] = [page.lines[1].start, page.lines[3].start];
    page.expansions = [{ at: first + 4, text: 'fi' }, { at: second + 4, text: 'fl' }];
    const titles = ['The fiat', 'The flat'];
    const layout = sdtTargets(page, titles, [1, 3]);
    expect(destinations(layout)).toEqual([first, second]);
    expect(pdfPlan(layout, pdfRanges).chapters.map(row => row.texts)).toEqual([
      ['Opening prose.'], ['The fiat', 'Later prose.'], ['The flat', 'Closing words.'],
    ]);
    expect(destinations(sdtTargets(page, [raw], [1, 3]))).toEqual([first]);
    expect(destinations(sdtTargets(page, ['The fiats'], [1, 3]))).toEqual([0]);
    expect(destinations(sdtTargets(page, [titles[0]], [1, 3], [], [{ title: titles[0], ref: [3] }]))).toEqual([second]);
    expect(destinations(sdtTargets({ ...page, expansions: [] }, titles, [1, 3]))).toEqual([0, 0]);
  });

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
