import { expect, it } from 'vitest';
import { pdfReadingPercentage } from '../../../src/app/pdf-progress';
import type { PdfPage, PdfSource } from '../../../src/core/document/pdf';
import { pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { pdfNarration } from '../../../src/core/document/pdf-narration';
import { passageFor, selectionRanges } from '../../../src/core/document/pdf-passage';
import { pdfPlaces, pdfReadingPlace, pdfSilentResume } from '../../../src/core/document/pdf-position';
import { buildSdtPdfLayout, type PdfStructuredText } from '../../../src/core/document/pdf-sdt';
import { resolveResume } from '../../../src/renderer/cursor';
import { pdfPlan } from '../../../src/offline/pdf-plan';

type Node = PdfStructuredText['content'][number];
type Row = [text: string, x: number, y: number, w: number];
function sheet(rows: Row[]): PdfPage {
  const page: PdfPage = { width: 400, height: 600, text: '', lines: [], label: '' };
  for (const [text, x, y, width] of rows) {
    const start = page.text.length;
    page.text += text + '\n';
    page.lines.push({ x, y, width, height: 10, start, end: start + text.length });
  }
  return page;
}

function node(type: string, value: string, page: number, x: number, y: number, w: number, extra?: Partial<Node>): Node {
  return { type, anchor: { pageRects: [[page, x, 590 - y, x + w, 600 - y]] }, content: [{ text: value }], ...extra };
}

function project(source: PdfSource, content: Node[], outline?: PdfStructuredText['catalog']['outline']) {
  return buildSdtPdfLayout(source, { schemaVersion: '1.2.0', metadata: {}, catalog: {
    pages: source.pages.map(() => ({ viewRect: [0, 0, 400, 600] })), outline,
  }, content });
}

it('omits only confirmed clipped SDT lines across a page continuation (#665)', () => {
  const first = 'The river flows', last = 'into the sea.', hidden = 'Hidden example.';
  const middle = sheet([[hidden, 10, 40, 150]]);
  const page = { ...middle, lines: [], clippedLines: middle.lines, allTextClipped: true };
  const source = { pages: [sheet([[first, 10, 40, 150]]), page, sheet([[last, 10, 40, 150]])], outline: [] };
  const layout = project(source, [
    node('paragraph', first, 0, 10, 40, 150, { nextPart: [2] }),
    node('paragraph', hidden, 1, 10, 40, 150),
    node('paragraph', last, 2, 10, 40, 150, { previousPart: [0] }),
  ]);
  const sentence = first + ' ' + last;
  expect(pdfNarration(layout.blocks, 'en').map(u => u.text)).toEqual([sentence]);
  expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([[sentence], [], [sentence]]);
  expect(pdfHit(layout, 1, 0)).toBeNull();
  expect(pdfHit(layout, 2, 0)).toEqual({ block: 1, offset: 0 });
});

it('keeps printed SDT text beside a clipped run and declines unverified omissions (#665)', () => {
  const raw = 'Hidden example.', visible = 'Printed example.';
  const page = sheet([[raw, 10, 40, 150], [visible, 10, 60, 150]]);
  const source = { pages: [{ ...page, clippedLines: [page.lines[0]], lines: [page.lines[1]] }], outline: [] };
  const read = (text: string, top = 40) => project(source, [
    node('paragraph', '', 0, 10, 40, 150, { content: [
      { text, anchor: { pageRects: [[0, 10, 590 - top, 160, 600 - top]] } },
      { text: ' ' + visible, anchor: { pageRects: [[0, 10, 530, 160, 540]] } },
    ] }),
  ]);
  const current = read(raw);
  const split = project(source, [node('paragraph', '', 0, 10, 40, 150, { content: [
    { text: 'Hidden', anchor: { pageRects: [[0, 10, 550, 67, 560]] } },
    { text: ' example.', style: { bold: true }, anchor: { pageRects: [[0, 70, 550, 160, 560]] } },
  ] })]);
  expect(split.blocks).toEqual([]);
  expect(pdfPlan(current, pdfRanges).chapters[0].texts).toEqual([visible]);
  expect(pdfHit(current, 0, page.lines[1].start)).toEqual({ block: 0, offset: 0 });
  expect(read('Other words.').blocks[0].text).toBe('Other words. ' + visible);
  expect(read(raw, 90).blocks[0].text).toBe(raw + ' ' + visible);
  source.pages[0].lines.unshift(page.lines[0]);
  expect(read(raw).blocks[0].text).toBe(raw + ' ' + visible);
});

it('rejoins the explicit page continuation past a figure and embedded table title for Reading and Download', () => {
  const opening = 'See Figure 1 and Table 2. The tidal pools contain';
  const ending = 'three shells. Another sentence follows.';
  const source = { outline: [], pages: [
    sheet([[opening, 10, 40, 300], ['A B C', 50, 65, 80], ['Figure 1. Shore', 30, 80, 100]]),
    sheet([['Table 2. Marine survey', 15, 40, 160], [ending, 10, 80, 300]]),
  ] };
  const layout = project(source, [
    node('paragraph', opening, 0, 10, 40, 300, { nextPart: [3] }),
    node('image', 'A B C', 0, 50, 65, 80), node('caption', 'Figure 1. Shore', 0, 30, 80, 100),
    node('paragraph', ending, 1, 10, 80, 300, { previousPart: [0] }),
    node('table', 'Table 2. Marine survey', 1, 15, 40, 160),
  ]);
  const us = pdfNarration(layout.blocks, layout.language);
  const joined = 'The tidal pools contain three shells.';
  expect(us.map(u => u.text)).toEqual(['See Figure 1 and Table 2.', joined, 'Another sentence follows.']);
  expect(layout.pages).toEqual([[0], [1]]);
  expect(layout.anchors.get('p1')).toBe(1);
  expect(us[1].spans.map(s => layout.pages[s.block])).toEqual([[0], [1]]);
  expect(pdfReadingPlace(us[1], layout.blocks)).toBeTruthy();
  expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([
    ['See Figure 1 and Table 2.', joined], [joined, 'Another sentence follows.'],
  ]);
  const cell = { page: 1, start: 9, end: 15 };
  expect(layout.source).toBe(source);
  const saved = passageFor(layout, [cell])!;
  expect(saved.text).toBe('Marine');
  expect(selectionRanges(saved.cfi)).toEqual([cell]);
  expect(pdfHit(layout, 1, 9)).toBeNull();
  expect(layout.silentRegions?.find(r => r.page === 1 && r.start <= 9 && 9 < r.end)?.next)
    .toEqual({ block: 1, offset: 0 });
  const old = project(source, [node('paragraph', 'Table 2. Marine survey', 1, 15, 40, 160)]);
  const savedRow = pdfReadingPlace(pdfNarration(old.blocks, 'en')[0], old.blocks)!;
  expect(pdfSilentResume(layout, savedRow, us)).toEqual({ page: 1, utterance: 1 });
  expect(pdfSilentResume(layout, { ...savedRow, anchor: { ...savedRow.anchor, exact: 'Unrelated' } }, us)).toBeNull();
});

it.each([['   First body sentence.', 1], ['——', 2]] as const)('resumes beyond a silent table followed by “%s” (#882)', (after, expected) => {
  const rows: Row[] = [['Before.', 10, 20, 120], ['Total 34', 10, 40, 100],
    [after, 10, 70, 160], ['Last sentence.', 10, 90, 140]];
  const source = { pages: [sheet(rows)], outline: [] };
  const nodes = rows.map(([text, x, y, w]) => node('paragraph', text, 0, x, y, w));
  const old = project(source, nodes);
  const place = pdfReadingPlace(pdfNarration(old.blocks, 'en')[1], old.blocks)!;
  const resume = (content: Node[]) => {
    const layout = project(source, content);
    const us = pdfNarration(layout.blocks, 'en');
    const found = pdfSilentResume(layout, place, us);
    expect(found?.page).toBe(0);
    return found!.utterance;
  };
  nodes[1].type = 'table';
  expect(resume(nodes)).toBe(expected);
  expect(resume(nodes.slice(0, 2))).toBe(-1);
});

it.each([
  ['A proﬁle is printed.', 'A profile is printed.'],
  ['An oﬃce.', 'An office.'],
  ['The ﬂowers opened.', 'The flowers opened.'],
])('verifies earlier spellings at the original silent PDF row “%s” (#937)', (aligned, spoken) => {
  const after = 'The tide fell.';
  const page = sheet([[aligned, 10, 40, 200]]);
  const raw = aligned.replace(/[ﬁﬃﬂ]/u, ' ');
  page.originalText = raw + '\n';
  const source = { pages: [sheet([[spoken, 10, 40, 200]]), page, sheet([[after, 10, 40, 200]])], outline: [] };
  const read = (type: string) => project(source, [
    node('paragraph', spoken, 0, 10, 40, 200), node(type, spoken, 1, 10, 40, 200),
    node('paragraph', after, 2, 10, 40, 200),
  ]);
  const old = read('paragraph'), layout = read('table');
  const saved = pdfReadingPlace(pdfNarration(old.blocks, 'en')[1], old.blocks)!;
  const current = pdfNarration(layout.blocks, 'en');
  const progress = pdfReadingPercentage(layout, pdfReadingPlace(current[1], layout.blocks)!);
  expect(progress).toBeGreaterThan(0);
  for (const exact of [aligned, spoken, raw]) {
    const place = { ...saved, anchor: { ...saved.anchor, exact } };
    expect.soft(pdfReadingPercentage(layout, place)).toBe(progress);
    expect.soft(pdfSilentResume(layout, place, current)).toEqual({ page: 1, utterance: 1 });
    expect(pdfSilentResume(layout, { ...place, anchor: { ...place.anchor, prefix: 'Other.' } }, current)).toBeNull();
  }
  for (const text of [raw, aligned.replace(/[ﬁﬃﬂ]/u, 'ﬀ'), aligned.replace('e', 'ｅ')]) {
    const changed = { ...layout, source: { ...source, pages: [...source.pages] } };
    changed.source.pages[1] = sheet([[text, 10, 40, 200]]);
    expect(pdfSilentResume(changed, saved, current)).toBeNull();
  }
});

it.each([
  ['A smalbag.', 'A small bag.', 6, 'l '],
  ['A smallbag.', 'A small bag.', 7, ' '],
  ['A \ue01feld.', 'A field.', 2, 'fi'],
] as const)('resumes after the verified silent row “%s” before searching for earlier prose (#937)',
  (raw, printed, offset, text) => {
    const after = 'The tide fell.';
    const page = sheet([[printed, 10, 20, 180], [raw, 10, 60, 180], [after, 10, 100, 180]]);
    const source = { pages: [page], outline: [] };
    const { start } = page.lines[1];
    const correction = [{ at: start + offset, text }];
    if (text === 'fi') page.expansions = correction;
    else page.insertions = correction;
    const read = (type: string) => project(source, [
      node('paragraph', printed, 0, 10, 20, 180), node(type, printed, 0, 10, 60, 180),
      node('paragraph', after, 0, 10, 100, 180),
    ]);
    const old = read('paragraph'), layout = read('table');
    const saved = pdfReadingPlace(pdfNarration(old.blocks, 'en')[1], old.blocks)!;
    const current = pdfNarration(layout.blocks, 'en');
    const next = pdfReadingPlace(current[1], layout.blocks)!;
    expect(pdfReadingPercentage(layout, saved)).toBe(pdfReadingPercentage(layout, next));
    const resume = (exact: string, prefix = '') => pdfSilentResume(layout,
      { ...saved, anchor: { ...saved.anchor, exact, prefix } }, current);
    expect(resume(printed)).toEqual({ page: 0, utterance: 1 });
    expect(resume(raw)).toEqual({ page: 0, utterance: 1 });
    expect(resume(printed, 'Different prefix')).toBeNull();
    expect(resume('A different row.')).toBeNull();
    page.expansions = page.insertions = undefined;
    expect(resume(printed)).toBeNull();
  });

it.each(['Table 3. Lake depth', 'Lake depth'])('skips the caption “%s” and keeps independent and detached prose', title => {
  const values = [title, 'Depth in metres', 'Shallow 12 8 6', 'a Depth at low tide.',
    'The second site has an outlet.', 'Detached 5 6 7', 'See Table 3.'];
  const rows: Row[] = values.map((text, i) => [text, 10, i === 5 ? 240 : 20 + i * 12, 150]);
  const types = ['caption', 'table', 'paragraph', 'paragraph', 'paragraph', 'paragraph', 'paragraph'];
  const layout = project({ outline: [], pages: [sheet(rows)] }, rows.map(([t, x, y, w], i) =>
    node(types[i], t, 0, x, y, w, i < 6 ? { flowClass: 'auxiliary' } : undefined)));
  expect(layout.blocks.map(b => b.text)).toEqual(values.slice(4));
  expect(pdfHit(layout, 0, 0)).toBeNull();
  expect(passageFor(layout, [{ page: 0, start: 0, end: title.length }])?.text).toBe(title);
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual(values.slice(4));
});

it.each(['Table 7 lists all field stations by number.', 'Table 1.5 shows a summary of the results.'])(
  'keeps a detached prose reference classified as a caption between matching body lines: %s (#890)', reference => {
    const before = 'We record the weather.', after = 'The tide rose.';
    const page = sheet([[before, 30, 104, 240], [reference, 30, 159, 213], [after, 30, 249, 219]]);
    const source = { pages: [page], outline: [] };
    const a = node('paragraph', before, 0, 30, 104, 240);
    const b = node('caption', reference, 0, 30, 159, 213, { flowClass: 'auxiliary' });
    const c = node('paragraph', after, 0, 30, 249, 219);
    const layout = project(source, [a, b, c]);
    expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual([before, reference, after]);
    expect(pdfHit(layout, 0, page.lines[1].start)).toEqual({ block: 1, offset: 0 });
    const auxiliary = { ...c, flowClass: 'auxiliary' };
    expect(project(source, [a, b, auxiliary]).blocks.map(block => block.text)).toEqual([before, reference, after]);
    expect(project(source, [{ ...a, flowClass: 'auxiliary' }, b, auxiliary]).blocks.map(block => block.text)).toEqual([before, after]);
    const note = node('paragraph', 'Note: values are estimates.', 0, 30, 172, 200, { flowClass: 'auxiliary' });
    expect(project(source, [a, b, note]).blocks.map(block => block.text)).not.toContain(reference);
    const grid = node('table', 'West 3 12 4', 0, 30, 172, 200);
    for (const middle of [
      node('caption', 'Table 7. Field stations.', 0, 30, 159, 213),
      node('caption', 'Figure 1. Monitoring stations.', 0, 30, 159, 213),
      node('caption', reference, 0, 170, 159, 200),
      { ...b, flowClass: 'excluded' },
    ]) expect(project(source, [a, middle, c]).blocks.map(block => block.text)).toEqual([before, after]);
    expect(project(source, [a, b, c, grid]).blocks.map(block => block.text)).toEqual([before, after]);
    expect(project(source, [b, c]).blocks.map(block => block.text)).toEqual([after]);
  },
);

it('keeps a sparse plot above its caption out of Reading and Download and resumes in prose (#768)', () => {
  const labels: Row[] = ['10', '20', '30', '40', '50', '60'].map((t, i) => [t, 30 + i % 2 * 150, 30 + 30 * i, 12]);
  const caption: Row = ['Fig. 4. Readings', 25, 208, 180];
  const prose: Row = ['Figure 4 shows 10, 20 and 30.', 25, 240, 180];
  const page = sheet([...labels, caption, prose]);
  const source = { pages: [page], outline: [] };
  const chart: Node = {
    type: 'paragraph', anchor: { pageRects: [[0, 30, 410, 192, 570]] },
    content: labels.map(([value, x, y, w], i) => ({ text: (i ? ' ' : '') + value,
      anchor: { textMap: JSON.stringify([[0, 0, x, 590 - y, x + w, 600 - y, 6, 6]]) } })),
  };
  const title = node('caption', caption[0], 0, 25, 208, 180);
  const body = node('paragraph', prose[0], 0, 25, 240, 180);
  const labelsText = labels.map(l => l[0]).join(' ');
  const before = project(source, [chart, body]);
  const saved = pdfReadingPlace(pdfNarration(before.blocks, 'en')[0], before.blocks)!;
  const layout = project(source, [chart, title, body]);
  const us = pdfNarration(layout.blocks, 'en');
  expect(us.map(u => u.text)).toEqual([prose[0]]);
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual([prose[0]]);
  expect(pdfSilentResume(layout, saved, us)).toEqual({ page: 0, utterance: 0 });
  for (const line of page.lines.slice(0, -1)) {
    const range = { page: 0, start: line.start, end: line.end };
    expect(passageFor(layout, [range])?.text).toBe(page.text.slice(line.start, line.end));
    expect(pdfHit(layout, 0, line.start)).toBeNull();
  }
  expect(pdfHit(layout, 0, page.lines.at(-1)!.start)).toEqual({ block: 0, offset: 0 });

  const dense = { ...chart, content: chart.content!.map((c, i) => ({ ...c,
    anchor: { textMap: JSON.stringify([[0, 0, 30, 560 - 30 * i, 192, 570 - 30 * i, 81, 81]]) } })) };
  const rows = { ...chart, content: chart.content!.map((c, i) => ({ ...c,
    anchor: { textMap: JSON.stringify([[0, 0, 30 + i * 15, 550, 42 + i * 15, 560, 6, 6]]) } })) };
  const mixed = { ...chart, content: [...chart.content!, { text: ' All samples aged.',
    anchor: { pageRects: [[0, 55, 520, 160, 530]] } }] };
  expect(project(source, [mixed, title, body]).blocks[0].text).toBe(labelsText + ' All samples aged.');
  for (const [candidate, next] of [
    [dense, title], [rows, title], [{ ...chart, content: [{ text: labelsText }] }, title],
    [{ ...chart, nextPart: [2] }, title], [chart, node('caption', 'Sources', 0, 25, 208, 180)],
    [chart, node('caption', caption[0], 0, 218, 208, 160)], [chart, node('caption', caption[0], 0, 25, 270, 180)],
  ]) {
    expect(project(source, [candidate, next, body]).blocks[0].text).toBe(labelsText);
  }
  const other = node('caption', caption[0], 1, 25, 208, 180);
  expect(project({ ...source, pages: [page, sheet([caption])] }, [chart, other, body]).blocks[0].text).toBe(labelsText);
});

it.each(['AB CD', 'AB C D'])('excludes distributed panel letters %s only above their own numbered caption (#846)', text => {
  const caption = 'Fig. 4. Survey (A) Top. (B) Side. (C) Base. (D) Rear.';
  const body = 'Figure 4 explains how ABCD works.';
  const page = sheet([['A', 15, 20, 7], ['B', 155, 20, 7], ['C', 15, 120, 7], ['D', 155, 120, 7],
    [caption, 15, 143, 170], [body, 15, 160, 170]]);
  const source = { pages: [page], outline: [] };
  const panel: Node = { type: 'paragraph', anchor: { pageRects: [[0, 15, 470, 162, 580]] }, content: [{
    text, anchor: { textMap: JSON.stringify(page.lines.slice(0, 4).map(l => [0, 0, l.x, 590 - l.y, l.x + 7, 600 - l.y])) },
  }] };
  const title = node('caption', caption, 0, 15, 143, 170);
  const prose = node('paragraph', body, 0, 15, 160, 170);
  const layout = project(source, [panel, title, prose]);
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual([body]);
  expect(passageFor(layout, [{ page: 0, start: 2, end: 3 }])?.text).toBe('B');
  expect(pdfHit(layout, 0, 2)).toBeNull();
  const translated = node('caption', '图 4. (A) 甲 (B) 乙 (C) 丙 (D) 丁', 0, 15, 143, 170);
  expect(project(source, [panel, translated, prose]).blocks.map(b => b.text)).toEqual([body]);
  for (const [candidate, next] of [
    [node('paragraph', text, 0, 15, 120, 28), title], [{ ...panel, previousPart: [0] }, title],
    [panel, node('caption', caption, 0, 210, 143, 170)],
    [panel, node('caption', caption.replace('(D)', '(E)'), 0, 15, 143, 170)],
  ]) expect(project(source, [candidate, next, prose]).blocks[0].text).toBe(text);
});

it('matches split panel rows and ranges of keys with scale labels, preserving measurements in prose (#846)', () => {
  const page = sheet([['AB', 10, 20, 280], ['CD', 10, 160, 280], ['Fig. 1. (A–D)', 50, 180, 200]]);
  const panel = (type: string, text: string, y: number) => node(type, text, 0, 10, y, 280, {
    content: [{ text, anchor: { textMap: JSON.stringify([[0, 0, 10, 590 - y, 290, 600 - y, 273, 7]]) } }],
  });
  const a = panel('paragraph', 'AB', 20), b = panel('caption', 'CD', 160);
  const title = node('caption', 'Fig. 1. (A–D)', 0, 50, 180, 200);
  expect(project({ pages: [page], outline: [] }, [a, b, title]).blocks).toEqual([]);
  const measured = { ...a, content: [...a.content!, { text: ' 20μm 20μm' }] };
  const pair = node('caption', 'Figure 1. (A–B)', 0, 50, 40, 200);
  expect(project({ pages: [page], outline: [] }, [measured, pair]).blocks).toEqual([]);
  const comparison = { ...a, content: [...a.content!, { text: ' measures 20μm.' }] };
  expect(project({ pages: [page], outline: [] }, [comparison, pair]).blocks[0].text).toBe('AB measures 20μm.');
});

function diagram(values: string[], x: number, y: number, width = 150): Node {
  const height = 18 * Math.ceil(values.length / 3);
  return { type: 'paragraph', anchor: { pageRects: [[0, x, 600 - y - height, x + width, 600 - y]] },
    content: values.map((word, i) => {
      const left = x + i % 3 * width / 3, top = 600 - y - 18 * Math.floor(i / 3);
      const run = [0, 0, left, top - 7, left + 20, top, ...Array(word.replace(/\s/g, '').length).fill(3)];
      return { text: (i ? ' ' : '') + word, anchor: { textMap: JSON.stringify([run]) } };
    }) };
}

it('skips measured diagram labels and nested captions while retaining independent prose (#866)', () => {
  const body = 'Data for 20, 30, 40, 50, 60, 70 and 80 are in Fig. 8.';
  const labels = ['Up', 'Down', 'Left', 'Hub', 'Side', 'Wing', 'Base', 'Rear', 'Top'];
  const chart = diagram(labels, 10, 20);
  const title = node('caption', 'Figure 8. View / 视图', 0, 10, 90, 145);
  const explanation = node('paragraph', body, 0, 210, 30, 170);
  const source = { pages: [sheet([['Up', 10, 20, 20], [body, 210, 30, 170]])], outline: [] };
  const tag = node('caption', 'A', 0, 45, 40, 12);
  const label = node('paragraph', 'Axis', 0, 50, 60, 20);
  const layout = project(source, [chart, tag, label, title, explanation]);
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual([body]);
  expect(pdfHit(layout, 0, 0)).toBeNull();
  expect(passageFor(layout, [{ page: 0, start: 0, end: 2 }])?.text).toBe('Up');
  expect(pdfHit(layout, 0, 3)).toEqual({ block: 0, offset: 0 });

  const numeric = diagram(['Values', '20', '30', '40', '50', '60', '70', '80', 'were recorded.'], 10, 20);
  const counts = diagram(['In May', '20', '30', '40', '50', '60', '70', '80', 'were low.'], 10, 20);
  for (const [candidate, caption] of [
    [chart, node('caption', '图 8. View', 0, 220, 90, 150)],
    [chart, node('caption', 'Fig. 8. Remote', 0, 10, 400, 150)],
    [numeric, title], [counts, title], [{ ...chart, nextPart: [2] }, title],
    [node('paragraph', labels.join(' '), 0, 10, 65, 130), title],
  ]) expect(project(source, [candidate, caption, explanation]).blocks).toHaveLength(2);
  const chinese = node('caption', '图 8. 视图 / View', 0, 10, 90, 145);
  expect(project(source, [chart, chinese, explanation]).blocks.map(b => b.text)).toEqual([body]);
});

it('recognizes and stops at a numbered figure caption across style changes (#866)', () => {
  const labels = diagram(['East', 'West', 'Hill', 'Lake', 'Road', 'Port', 'Gate', 'Post', 'Dock'], 10, 20);
  const caption = (x: number, y: number) => node('caption', '', 0, x, y, 140, {
    content: [{ text: 'Figure', style: { bold: true } }, { text: ' ' }, { text: '3. Routes.' }],
  });
  const title = caption(10, 93);
  const body = node('paragraph', 'The walk took an hour.', 0, 10, 130, 140);
  const source = { pages: [sheet([['East', 10, 20, 20], ['The walk took an hour.', 10, 130, 140]])], outline: [] };
  const layout = project(source, [labels, title, body]);
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual(['The walk took an hour.']);
  expect(pdfHit(layout, 0, 0)).toBeNull();
  expect(passageFor(layout, [{ page: 0, start: 0, end: 4 }])?.text).toBe('East');
  const next = node('caption', 'Figure 4. Other routes.', 0, 10, 93, 140);
  for (const separated of [[caption(210, 93)], [caption(10, 45), next]]) {
    expect(project(source, [labels, ...separated, body]).blocks[0].text).toContain('East West');
  }
});

it.each([33, 47])('keeps a detached heading grouped with diagram labels on %i pt rows (#866)', spacing => {
  const heading = 'Survey results', body = 'The survey continued.';
  const words = ['North', 'East', 'West', 'Port', 'Lake', 'Bay', 'Road', 'Trail', 'Brook'];
  const bottom = 350 - 2 * spacing;
  const labels = words.map((word, i) => {
    const x = 40 + 85 * (i % 3), y = 368 - spacing * Math.floor(i / 3) - 9 * (i % 3);
    return [0, 0, x, y, x + 20, y + 10, ...Array(word.length).fill(4)];
  });
  const field: Node = { text: words.join(' '), anchor: { textMap: JSON.stringify(labels) } };
  const title = node('caption', '', 0, 30, 628 - bottom, 140, {
    content: [{ text: 'Figure', style: { bold: true } }, { text: ' 5. Locations.' }],
  });
  const prose = node('paragraph', body, 0, 30, 430, 195);
  const page = sheet([[heading, 30, 54, 124], [body, 30, 430, 195]]);
  const read = (top: number, prefix: Node[]) => project({ pages: [page], outline: [] }, [{
    type: 'paragraph', flowClass: 'auxiliary', anchor: { pageRects: [[0, 30, bottom, 230, top]] },
    content: [...prefix, field],
  }, title, prose]);
  const layout = read(546, [{ text: heading, style: { bold: true }, anchor: { pageRects: [[0, 30, 526, 154, 546]] } }, { text: ' ' }]);
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual([[heading, ...words].join(' '), body]);
  expect(pdfHit(layout, 0, 0)).toEqual({ block: 0, offset: 0 });
  expect(read(378, []).blocks.map(b => b.text)).toEqual([body]);
  const inset = { text: 'Key ', style: { bold: true }, anchor: { pageRects: [[0, 30, 385, 55, 395]] } };
  expect(read(395, [inset]).blocks.map(b => b.text)).toEqual([body]);
});

it('distinguishes measured rows of diagram labels from dense or mixed text (#866)', () => {
  const labels = ['Oak Elm Yew', 'Bay Ash Fir', 'Sun Fog Ice'];
  const title = node('caption', 'Figure 8. Locations.', 0, 20, 165, 200);
  const body = node('paragraph', 'The survey continued.', 0, 20, 220, 200);
  const source = { pages: [sheet([])], outline: [] };
  const grid = (gap: number, extra = false): Node => {
    const runs = labels.map((_, i) => [0, 0, 20, 550 - 45 * i, 65 + 2 * gap, 560 - 45 * i,
      5, 5, 5, [gap, 5], 5, 5, [gap, 5], 5, 5]);
    const content: Node[] = [{ text: labels.join(' '), anchor: { textMap: JSON.stringify(runs) } }];
    if (extra) content.unshift({ text: 'Plant survey ', anchor: { pageRects: [[0, 20, 570, 120, 580]] } });
    return { type: 'paragraph', flowClass: 'auxiliary', content,
      anchor: { pageRects: [[0, 20, 460, 65 + 2 * gap, extra ? 580 : 560]] } };
  };
  const order = (chart: Node) => project(source, [chart, title, body]).blocks.map(b => b.text);
  expect(order(grid(65))).toEqual(['The survey continued.']);
  const incomplete = grid(65);
  incomplete.content![0].anchor!.textMap = '[[]]';
  for (const control of [grid(3), grid(65, true), incomplete, { ...grid(65), flowClass: undefined }]) {
    expect(order(control)[0]).toContain(labels.join(' '));
  }
});

it('links stacked numeric plots through internal legends above a shared caption (#866)', () => {
  const numbers = Array.from({ length: 30 }, (_, i) => String(i + 10));
  const upper = diagram(numbers, 10, 10), lower = diagram(numbers, 10, 210);
  const key = node('caption', 'Measurements', 0, 15, 194, 80);
  const inset = node('caption', 'Scale', 0, 20, 275, 40);
  const mark = diagram(['V2', 'μ'], 10, 382);
  const title = node('caption', 'Fig. 10. The survey', 0, 10, 412, 160);
  const source = { pages: [sheet([])], outline: [] };
  const data = [upper, key, lower, inset, mark];
  expect(project(source, [...data, title]).blocks).toEqual([]);
  expect(project(source, data).blocks).toHaveLength(3);
  const other = node('paragraph', 'Readings were taken in winter.', 0, 215, 380, 165);
  expect(project(source, [upper, key, lower, inset, other, title]).blocks).toHaveLength(3);
});

it('skips panel labels grouped as a chart paragraph and resumes after them in Reading order (#746)', () => {
  const before = 'Figure 7 shows the';
  const after = 'daily totals.';
  const title = 'Figure 7. Counts by day';
  const labels = 'A Morning 0 5 10 B Evening 0 5 10';
  const panel = 'First survey';
  const legend = 'Panels A and B show both surveys.';
  const prose = 'An independent observation.';
  const aux = { flowClass: 'auxiliary' };
  const rows: Row[] = [[title, 20, 30, 180], ['A', 25, 60, 8], [panel, 38, 80, 90],
    [labels.slice(2), 30, 105, 220], [legend, 20, 146, 210], [before, 20, 190, 240]];
  const source = { outline: [], pages: [sheet(rows), sheet([[after, 20, 30, 140],
    ['Discussion', 20, 70, 120], [prose, 20, 110, 150]])] };
  const chart = node('paragraph', labels, 0, 20, 55, 260, {
    ...aux, anchor: { pageRects: [[0, 20, 470, 280, 545]] },
  });
  const contents = [
    node('paragraph', before, 0, 20, 190, 240, { nextPart: [5] }),
    node('caption', title, 0, 20, 30, 180, aux), node('caption', panel, 0, 38, 80, 90, aux),
    chart, node('caption', legend, 0, 20, 146, 210, aux),
    node('paragraph', after, 1, 20, 30, 140, { previousPart: [0] }),
    node('heading', 'Discussion', 1, 20, 70, 120), node('paragraph', prose, 1, 20, 110, 150, aux),
  ];
  // With an independent title, the same paragraph is still eligible for speech.
  const old = project(source, contents.map((n, i) => i === 1 ? { ...n, content: [{ text: 'Survey' }] } : n));
  const oldCue = pdfNarration(old.blocks, 'en').find(u => u.text === labels)!;
  const saved = pdfReadingPlace(oldCue, old.blocks)!;
  const layout = project(source, contents);
  const us = pdfNarration(layout.blocks, 'en');
  expect(us.map(u => u.text)).toEqual([before + ' ' + after, 'Discussion', prose]);
  expect(pdfPlan(layout, pdfRanges).chapters.flatMap(c => c.texts)).not.toContain(labels);
  const start = source.pages[0].lines[1].start;
  expect(passageFor(layout, [{ page: 0, start, end: start + 1 }])?.text).toBe('A');
  expect(pdfHit(layout, 0, start)).toBeNull();
  expect(pdfSilentResume(layout, saved, us)).toEqual({ page: 0, utterance: 1 });
  expect(pdfSilentResume(layout, { ...saved, anchor: { ...saved.anchor, exact: 'Unrelated' } }, us)).toBeNull();
});

it.each([
  ['an independent auxiliary paragraph', 'The counts were 1 2 3 in the survey.', 40, 'Panels A and B.'],
  ['a panel caption in the other column', 'A 0 5 10 B 0 5 10', 250, 'Panels A and B.'],
  ['a new figure title below the paragraph', 'A 0 5 10 B 0 5 10', 40, 'Figure 9. The next survey.'],
] as const)('keeps speech for %s near a chart', (_, text, panelX, legend) => {
  const rows: Row[] = [['Figure 8. Survey', 20, 25, 150], ['Morning', panelX, 70, 60],
    [text, 35, 110, 160], [legend, 20, 150, 170]];
  const aux = { flowClass: 'auxiliary' };
  const nodes = rows.map(([value, x, y, w]) => node('caption', value, 0, x, y, w, aux));
  nodes[2] = { ...nodes[2], type: 'paragraph', anchor: { pageRects: [[0, 20, 470, 220, 550]] } };
  const layout = project({ pages: [sheet(rows)], outline: [] }, nodes);
  expect(layout.blocks.map(block => block.text)).toContain(text);
});

it.each([
  ['paired legend', 'Figure 2. Tide levels', 'HW, high water.', 124, true],
  ['no figure title', 'Summary', 'HW, high water.', 124, false],
  ['ordinary right caption', 'Figure 2. Tide levels', 'However, the scale varies.', 124, false],
  ['misaligned columns', 'Figure 2. Tide levels', 'HW, high water.', 145, false],
] as const)('limits suppression across a 14 pt gap to the verified left column: %s', (_, title, right, rightY, paired) => {
  const left = 'Width indicates the number of samples.', continuation = 'LW, low water.';
  const body = 'See Figure 2 for details.', sidebar = 'An independent observation.';
  const rows: Row[] = [[title, 20, 25, 220], ['Panel A', 90, 100, 30], ['Image', 30, 100, 320],
    [left, 20, 124, 150], [continuation, 20, 136, 120], [right, 185, rightY, 160],
    [sidebar, 185, rightY + 11, 160], [body, 20, 200, 200]];
  const types = ['caption', 'caption', 'image', 'paragraph', 'paragraph', 'caption', 'paragraph', 'paragraph'];
  const contents = rows.map(([text, x, y, w], i) => node(types[i], text, 0, x, y, w,
    i === 7 ? {} : { flowClass: 'auxiliary' }));
  contents[5].anchor!.pageRects![0][2] -= 12; // The right column spans both left lines.
  const source = { pages: [sheet(rows)], outline: [] };
  const layout = project(source, contents);
  const expected = paired ? [sidebar, body] : [left, continuation, sidebar, body];
  expect(pdfNarration(layout.blocks, 'en').map(u => u.text)).toEqual(expected);
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual(expected);
  for (const i of [3, 4]) {
    const { start, end } = source.pages[0].lines[i];
    expect(passageFor(layout, [{ page: 0, start, end }])?.text).toBe(rows[i][0]);
    expect(pdfHit(layout, 0, start) === null).toBe(paired);
  }
  const singleLeft = project(source, contents.filter((_, i) => i !== 4));
  expect(singleLeft.blocks.map(b => b.text)).toEqual(expected.filter(text => text !== continuation));
});

it.each([
  ['• The rate was 15%', 'of the total.', ' '],
  ['• At noon,', 'we saw birds.', ' '],
  ['• See Mr.', 'Brown tomorrow.', ' '],
  ['• We left early', '(before sunrise).', ' '],
  ['• The gulls (white)', 'flew away.', ' '],
  ['• The rate was 15', '% of the total.', ''],
  ['• At noon, ', 'we saw birds.', ''],
  ['• The value was 3.', '14 metres.', ''],
])('preserves the word boundary in a linked SDT list item after “%s” (#942)', (first, second, gap) => {
  const source = { outline: [], pages: [sheet([[first, 10, 540, 250]]), sheet([[second, 10, 40, 250]])] };
  const layout = project(source, [
    { type: 'list', content: [node('listitem', first, 0, 10, 540, 250, { nextPart: [1, 0] })] },
    { type: 'list', content: [node('listitem', second, 1, 10, 40, 250, { previousPart: [0, 0] })] },
  ]);
  const joined = first + gap + second;
  expect(pdfNarration(layout.blocks, 'en').map(u => u.text)).toEqual([joined]);
  expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([[joined], [joined]]);
  const hit = pdfHit(layout, 1, 0)!;
  expect(layout.blocks[hit.block].text.slice(hit.offset)).toBe(second);
  if (gap) expect(pdfRanges(layout, 0, first.length, first.length + 1)).toEqual([]);
});

it('retains nested listitem boundaries and follows reciprocal full paths independently of the initial letter', () => {
  const rows: Row[] = [['The ship entered', 5, 10, 150], ['a separate item', 5, 35, 150], ['New York.', 5, 60, 150]];
  const list = (content: Node[]) => ({ type: 'list', content });
  const layout = project({ outline: [], pages: [sheet(rows)] }, [
    list([node('listitem', rows[0][0], 0, 5, 10, 150, { nextPart: [1, 0] }),
      node('listitem', rows[1][0], 0, 5, 35, 150)]),
    list([node('listitem', rows[2][0], 0, 5, 60, 150, { previousPart: [0, 0] })]),
  ]);
  expect(pdfNarration(layout.blocks, 'en').map(u => u.text)).toEqual(['The ship entered New York.', 'a separate item']);
  expect(pdfHit(layout, 0, layout.source.pages[0].text.indexOf('New York'))).toEqual({ block: 0, offset: 17 });
});

it.each([
  ['We offer two-', 'or three-day walks.', ' '],
  ['The first forty-', 'seven birds flew.', ''],
  ['They visited a well-', 'lit hut beside a well-lit tent.', ''],
])('retains the compound hyphen in linked SDT parts beginning “%s” (#653)', (first, second, gap) => {
  const source = { outline: [], pages: [sheet([[first, 10, 540, 250]]), sheet([[second, 10, 40, 250]])] };
  const layout = project(source, [
    node('paragraph', first, 0, 10, 540, 250, { nextPart: [1] }),
    node('paragraph', second, 1, 10, 40, 250, { previousPart: [0] }),
  ]);
  const joined = first + gap + second;
  expect(pdfNarration(layout.blocks, 'en').map(u => u.text)).toEqual([joined]);
  expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([[joined], [joined]]);
  expect(pdfHit(layout, 0, first.length - 1)).toEqual({ block: 0, offset: first.length - 1 });
  expect(pdfHit(layout, 1, 0)).toEqual({ block: 0, offset: first.length + gap.length });
  expect(pdfRanges(layout, 0, 0, joined.length)).toEqual([
    { page: 0, start: 0, end: first.length }, { page: 1, start: 0, end: second.length },
  ]);
});

it('preserves precise page membership even across a split word with an unmapped continuation', () => {
  const first = 'We saw sea-';
  const layout = project({ outline: [], pages: [sheet([[first, 10, 10, 100]]), sheet([])] }, [
    node('paragraph', first, 0, 10, 10, 100, { nextPart: [1] }),
    node('paragraph', 'birds. More flew past.', 1, 10, 10, 150, { previousPart: [0] }),
  ]);
  expect(pdfNarration(layout.blocks, 'en').map(u => u.text)).toEqual(['We saw seabirds.', 'More flew past.']);
  expect(layout.pageSpans).toEqual([[
    { page: 0, start: 0, end: 10 }, { page: 1, start: 10, end: layout.blocks[0].text.length },
  ]]);
  expect(pdfRanges(layout, 0, 10, 15)).toEqual([]);
  expect(pdfHit(layout, 0, 10)).toBeNull();
});

it('uses each discontiguous rectangle, leaves ambiguous text unpainted and restores later verified offsets', () => {
  const rows: Row[] = [
    ['Same words.', 10, 10, 90], ['Same words.', 160, 10, 90], ['West.', 10, 50, 60],
    ['West.', 90, 50, 60], ['East.', 170, 50, 60], ['Stable again.', 10, 80, 90],
  ];
  const page = sheet(rows);
  const layout = project({ pages: [page], outline: [] }, [
    node('paragraph', 'Same words.', 0, 0, 10, 300),
    { type: 'paragraph', anchor: { pageRects: [[0, 10, 540, 70, 550], [0, 170, 540, 230, 550]] },
      content: [{ text: 'West. East.' }] },
    node('paragraph', rows[5][0], 0, 10, 80, 90),
  ]);
  expect(layout.blocks[0].cfi).toBe('pdf:sdt:0:0');
  expect(layout.runs[0]).toEqual([]);
  expect(layout.runs[1].map(r => r.start)).toEqual([page.lines[2].start, page.lines[4].start]);
  expect(layout.blocks[2].cfi).toBe('pdf:1:0:' + page.lines[5].start);
  expect(pdfHit(layout, 0, page.lines[3].start)).toBeNull();
  expect(pdfHit(layout, 0, page.lines[5].start + 7)).toEqual({ block: 2, offset: 7 });
});

it('uses each matched private glyph at its own offset in SDT, Reading and Download (#770)', () => {
  const raw = 'A \ue01f\ue01fh \ue01fag. We le\ue01f.';
  const printed = 'A fifth flag. We left.';
  const page = sheet([[raw, 10, 10, 170], ['An o\ue01fce.', 10, 30, 100]]);
  const spellings = ['fi', 'ft', 'fl', 'ft', 'ffi'];
  page.expansions = [...page.text.matchAll(/\ue01f/gu)].map((m, i) => ({ at: m.index, text: spellings[i] }));
  const layout = project({ pages: [page], outline: [] }, [
    node('paragraph', raw, 0, 10, 10, 170), node('paragraph', 'An office.', 0, 10, 30, 100),
  ]);
  expect(layout.blocks[0]).toMatchObject({ text: printed, pdfOriginalText: raw });
  expect(layout.pageSpans![0]).toEqual([{ page: 0, start: 0, end: printed.length }]);
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual(['A fifth flag.', 'We left.', 'An office.']);
  for (const { at, text } of page.expansions) {
    const { block, offset } = pdfHit(layout, 0, at)!;
    expect(layout.blocks[block].text.slice(offset, offset + text.length)).toBe(text);
    for (let i = 0; i < text.length; i++) {
      expect(pdfRanges(layout, block, offset + i, offset + i + 1)).toEqual([{ page: 0, start: at, end: at + 1 }]);
    }
  }
  const us = pdfNarration(layout.blocks, 'en');
  const old = pdfReadingPlace(us[1], layout.blocks, 'original')!;
  expect(old.anchor.exact).toBe('We le\ue01f.');
  expect(pdfPlaces(us, layout.blocks).at(old.locator)[0].match!(old.anchor)).toMatchObject({
    start: printed.indexOf('We'), end: printed.length,
  });
});

it.each(['The field to our le\ue01f.', 'The \ue01feld to our left.'])(
  'matches a mixture of verified glyphs and expanded spellings on one line: %s (#770)', earlier => {
    const raw = 'The \ue01feld to our le\ue01f.', printed = 'The field to our left.';
    const page = sheet([[raw, 10, 10, 150]]);
    const glyphs = [{ at: raw.indexOf('\ue01f'), text: 'fi' }, { at: raw.lastIndexOf('\ue01f'), text: 'ft' }];
    const content = [node('paragraph', earlier, 0, 10, 10, 150)];
    const source = { pages: [page], outline: [] };
    const before = project(source, content);
    const saved = pdfReadingPlace(pdfNarration(before.blocks, 'en')[0], before.blocks)!;
    page.expansions = glyphs;
    const layout = project(source, content);
    expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual([printed]);
    expect(pdfRanges(layout, 0, 0, printed.length)).toEqual([{ page: 0, start: 0, end: raw.length }]);
    for (const { at, text } of glyphs) {
      const offset = printed.indexOf(text);
      expect(pdfHit(layout, 0, at)).toEqual({ block: 0, offset });
      expect(pdfRanges(layout, 0, offset + 1, offset + 2)).toEqual([{ page: 0, start: at, end: at + 1 }]);
    }
    const places = pdfPlaces(pdfNarration(layout.blocks, 'en'), layout.blocks);
    expect([...places.places()][0].match!(saved.anchor)).toMatchObject({ start: 0, end: printed.length, ambiguous: false });
    const wrong = node('paragraph', earlier.replace(/fi|ft/u, 'fl'), 0, 10, 10, 150);
    expect(project(source, [wrong]).runs[0]).toEqual([]);
    const twice = sheet([[raw, 10, 10, 150], [raw, 200, 10, 150]]);
    twice.expansions = glyphs.concat(glyphs.map(g => ({ ...g, at: twice.lines[1].start + g.at })));
    expect(project({ pages: [twice], outline: [] }, [node('paragraph', earlier, 0, 10, 10, 340)]).runs[0]).toEqual([]);
  },
);

it('still matches the expanded spelling beside an unrelated private symbol (#770)', () => {
  const raw = '\ue001 A \ue01feld.';
  const page = sheet([[raw, 10, 10, 120]]);
  page.expansions = [{ at: 4, text: 'fi' }];
  const layout = project({ pages: [page], outline: [] }, [node('paragraph', '\ue001 A field.', 0, 10, 10, 120)]);
  expect(pdfHit(layout, 0, 5)).toEqual({ block: 0, offset: 6 });
  expect(layout.blocks[0].pdfOriginalText).toBe(raw);
});

it('leaves unresolved private glyphs alone when occurrences compete or native evidence is missing (#770)', () => {
  const raw = 'A \ue01fat.';
  const page = sheet([[raw, 10, 10, 80], [raw, 140, 10, 80], [raw, 10, 60, 80]]);
  page.expansions = [{ at: 2, text: 'fl' }, { at: page.lines[1].start + 2, text: 'fi' }];
  const broad = node('paragraph', raw, 0, 10, 10, 210);
  const narrow = node('paragraph', raw, 0, 10, 10, 80);
  for (const nodes of [[broad], [narrow, { ...narrow }]]) {
    const layout = project({ pages: [page], outline: [] }, [...nodes, node('paragraph', raw, 0, 10, 60, 80)]);
    expect(layout.blocks.map(b => b.text)).toEqual(Array(nodes.length + 1).fill(raw));
    expect(layout.runs.slice(0, -1).every(runs => !runs.length)).toBe(true);
    expect(pdfHit(layout, 0, page.lines[2].start + 2)).toEqual({ block: nodes.length, offset: 2 });
  }
});

it('maps both letters of a verified collapsed pair to their original PDFKit position (#928)', () => {
  const raw = 'Al daywas rain', printed = 'All day was rain';
  const page = sheet([[raw, 10, 10, 160], [printed, 200, 10, 160]]);
  const source = { pages: [page], outline: [] };
  const read = (text: string, width = 160) => project(source, [node('paragraph', text, 0, 10, 10, width)]);
  expect(read(printed).runs[0]).toEqual([]);
  page.insertions = [{ at: 2, text: 'l' }, { at: 6, text: ' ' }];
  const layout = read(printed);
  expect(pdfHit(layout, 0, 0)).toEqual({ block: 0, offset: 0 });
  expect(pdfHit(layout, 0, 1)).toEqual({ block: 0, offset: 1 });
  for (const i of [1, 2]) expect(pdfRanges(layout, 0, i, i + 1)).toEqual([{ page: 0, start: 1, end: 2 }]);
  expect(pdfHit(layout, 0, 6)).toEqual({ block: 0, offset: 8 });
  expect(pdfRanges(layout, 0, 0, printed.length)).toEqual([
    { page: 0, start: 0, end: 6 }, { page: 0, start: 6, end: raw.length },
  ]);
  expect(passageFor(layout, [{ page: 0, start: 0, end: 2 }])?.text).toBe('All');
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual([printed]);
  expect(layout.blocks[0].pdfOriginalText).toBeUndefined();
  expect(read(printed, 350).runs[0]).toEqual([]);
  expect(read('Alt day was rain').runs[0]).toEqual([]);
  expect(pdfHit(read(raw), 0, 6)).toEqual({ block: 0, offset: 6 });
});

it('maps a second dropped letter at a recovered word boundary in the same SDT line (#928)', () => {
  const raw = 'sumermorninggrasbesidehome', printed = 'summer morning grass beside home';
  const page = sheet([[raw, 10, 10, 200]]);
  page.insertions = [
    { at: 3, text: 'm' }, { at: 5, text: ' ' }, { at: 12, text: ' ' },
    { at: 16, text: 's ' }, { at: 22, text: ' ' },
  ];
  const layout = project({ pages: [page], outline: [] }, [node('paragraph', printed, 0, 10, 10, 200)]);
  expect(pdfRanges(layout, 0, 0, 6)).toEqual([{ page: 0, start: 0, end: 5 }]);
  expect(pdfRanges(layout, 0, 15, 20)).toEqual([{ page: 0, start: 12, end: 16 }]);
  expect(pdfHit(layout, 0, 16)).toEqual({ block: 0, offset: 21 });
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual([printed]);
});

it.each([
  ['Al the \ue01felds.', 'All the \ue01felds.', 'All the fields.'],
  ['Al the \ue01felds to our le\ue01f.', 'All the fields to our le\ue01f.', 'All the fields to our left.'],
  ['Al the \ue01felds to our le\ue01f.', 'All the \ue01felds to our left.', 'All the fields to our left.'],
])('maps a verified repeated letter with private glyphs in “%s” (#1030)', (raw, earlier, printed) => {
  const page = sheet([[raw, 10, 10, 160], [raw, 210, 10, 160]]);
  const source = { pages: [page], outline: [] };
  const read = (text = earlier, width = 160) => project(source, [node('paragraph', text, 0, 10, 10, width)]);
  page.expansions = [...page.text.matchAll(/\ue01f/gu)].map(m => ({
    at: m.index, text: page.text[m.index + 1] === '.' ? 'ft' : 'fi',
  }));
  const old = read();
  const place = pdfReadingPlace(pdfNarration(old.blocks, 'en')[0], old.blocks)!;
  expect(old.runs[0]).toEqual([]);
  page.insertions = page.lines.map(line => ({ at: line.start + 2, text: 'l' }));
  const layout = read();
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual([printed]);
  expect(pdfRanges(layout, 0, 0, printed.length)).toEqual([{ page: 0, start: 0, end: raw.length }]);
  expect(pdfHit(layout, 0, 0)).toEqual({ block: 0, offset: 0 });
  expect(pdfHit(layout, 0, 7)).toEqual({ block: 0, offset: 8 });
  expect(pdfRanges(layout, 0, 2, 3)).toEqual([{ page: 0, start: 1, end: 2 }]);
  expect(passageFor(layout, [{ page: 0, start: 0, end: raw.length }])?.text).toBe(printed);
  expect(layout.blocks[0].pdfOriginalText).toBe(earlier);
  expect(pdfReadingPercentage(layout, place)).toBe(0);
  expect(read(earlier, 360).runs[0]).toEqual([]);
  expect(read(earlier.replace('All', 'Alt')).runs[0]).toEqual([]);
});

it('maps both units of a decomposed SDT accent without changing the spoken spelling (#807)', () => {
  const raw = 'Café noir', spoken = 'Cafe\u0301 noir';
  const page = sheet([[raw, 20, 10, 90], [spoken, 170, 10, 90]]);
  const layout = project({ pages: [page], outline: [] }, [node('heading', spoken, 0, 20, 10, 90)]);
  expect(pdfRanges(layout, 0, 0, spoken.length)).toEqual([{ page: 0, start: 0, end: raw.length }]);
  expect(layout.blocks[0].text).toBe(spoken);
  for (const offset of [3, 4]) {
    expect(pdfRanges(layout, 0, offset, offset + 1)).toEqual([{ page: 0, start: 3, end: 4 }]);
  }
  expect(pdfHit(layout, 0, 5)).toEqual({ block: 0, offset: 6 });
  for (const [value, width] of [['Cafe', 90], ['Cafe\u0300 noir', 90], [spoken, 260]] as const) {
    expect(project({ pages: [page], outline: [] }, [node('heading', value, 0, 20, 10, width)]).runs[0]).toEqual([]);
  }
});

it('maps a composed SDT letter to the whole decomposed PDFKit accent and keeps later positions (#887)', () => {
  const raw = 'Cafe\u0301 noir. Das Gru\u0308n bleibt.', spoken = 'Café noir. Das Grün bleibt.';
  const page = sheet([[raw, 10, 10, 160], [spoken, 210, 10, 160]]);
  const source = { pages: [page], outline: [] };
  const paragraph = node('paragraph', spoken, 0, 10, 10, 160);
  const layout = project(source, [paragraph]);
  expect(pdfRanges(layout, 0, 0, spoken.length)).toEqual([{ page: 0, start: 0, end: raw.length }]);
  for (const [start, offset] of [[3, 3], [raw.indexOf('u'), spoken.indexOf('ü')]]) {
    const range = { page: 0, start, end: start + 2 };
    expect(pdfRanges(layout, 0, offset, offset + 1)).toEqual([range]);
    expect(passageFor(layout, [range])?.text).toBe(raw.slice(start, start + 2));
    for (const unit of [start, start + 1]) expect(pdfHit(layout, 0, unit)).toEqual({ block: 0, offset });
    expect(pdfHit(layout, 0, start + 2)).toEqual({ block: 0, offset: offset + 1 });
  }
  const old = project(source, [node('paragraph', raw, 0, 10, 10, 160)]);
  const place = pdfReadingPlace(pdfNarration(old.blocks, 'en')[1], old.blocks)!;
  const us = pdfNarration(layout.blocks, 'en');
  expect(pdfPlaces(us, layout.blocks).at(place.locator)[0].match!(place.anchor)).toMatchObject({
    start: spoken.indexOf('Das'), end: spoken.length, ambiguous: false,
  });
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual(['Café noir.', 'Das Grün bleibt.']);
  for (const [value, width] of [['Cafe', 160], ['Cafè noir.', 160], [spoken, 360]] as const) {
    expect(project(source, [node('paragraph', value, 0, 10, 10, width)]).runs[0]).toEqual([]);
  }
  const gap = sheet([[raw.replace('e', 'e '), 10, 10, 160]]);
  expect(pdfRanges(project({ pages: [gap], outline: [] }, [paragraph]), 0, 3, 4)).toEqual([]);
});

it('skips a running heading between matching excluded copies, keeping the body and chapter opening (#836)', () => {
  const title = 'Valleys 5';
  const pages = Array.from({ length: 3 }, (_, i) =>
    sheet([[title, 220, 22, 110], [String(12 + i), 350, 22, 20], [title, 40, 90, 110]]));
  const excluded = { flowClass: 'excluded' };
  const first = node('paragraph', title, 0, 220, 22, 110, excluded);
  const current = node('heading', title, 1, 220, 22, 110);
  const number = node('paragraph', '13', 1, 350, 22, 20, excluded);
  const last = node('paragraph', title, 2, 220, 22, 110, excluded);
  const body = node('heading', title, 1, 40, 90, 110);
  const source = { pages, outline: [] };
  const layout = project(source, [first, current, number, body, last]);
  expect(layout.blocks.map(b => b.text)).toEqual([title]);
  expect(pdfHit(layout, 1, 0)).toBeNull();
  expect(pdfHit(layout, 1, pages[1].lines[2].start)).toEqual({ block: 0, offset: 0 });
  expect(pdfPlan(layout, pdfRanges).chapters[1].texts).toEqual([title]);
  for (const controls of [[current, number, last], [first, current, number], [first, current, last]]) {
    expect(project(source, controls).blocks.map(b => b.text)).toEqual([title]);
  }
});

it('applies the native affine transform and maps a specific occurrence in PDFKit UTF-16 offsets', () => {
  const text = '𠮷 saw an oﬃce.';
  const page = sheet([[text, 210, 60, 110], [text, 30, 60, 110]]);
  page.pdfTransform = [0, 1, 1, 0, 10, 20];
  const layout = project({ outline: [], pages: [page] }, [{
    type: 'paragraph', anchor: { pageRects: [[0, 40, 20, 50, 130]] },
    content: [{ text: '𠮷 saw an office.' }],
  }]);
  const offset = page.text.lastIndexOf('ﬃ'), speech = layout.blocks[0].text.indexOf('ffi');
  expect(layout.blocks[0].pdfOriginalText).toBe(text);
  expect(pdfRanges(layout, 0, speech + 1, speech + 2)).toEqual([{ page: 0, start: offset, end: offset + 1 }]);
  expect(pdfHit(layout, 0, page.text.indexOf('ﬃ'))).toBeNull();
  expect(pdfHit(layout, 0, offset)).toEqual({ block: 0, offset: speech });
});

it.each(['(1)', '(1, 2)', '[1]–[2]', '(1)-(2)', '[1–2]'])(
  'omits verified numeric citations across SDT styles: %s (#912)', marker => {
    const before = 'We saw birds', after = ' today.', raw = before + marker + after;
    const page = sheet([[raw, 10, 40, 200], ['1. Gray.', 10, 80, 100], ['2. White.', 10, 100, 100]]);
    const source = { pages: [page], outline: [] };
    const first = node('listitem', '1. Gray.', 0, 10, 80, 100, { reference: true });
    const second = node('listitem', '2. White.', 0, 10, 100, 100, { reference: true });
    for (const parts of [[marker], [marker.slice(0, 1), marker.slice(1, -1), marker.slice(-1)]]) {
      const body = node('paragraph', raw, 0, 10, 40, 200);
      body.content = [{ text: before }, ...parts.map((text, i) =>
        ({ text, refs: marker === '(1)' ? [[1]] : [[1], [2]], style: { italic: i === 1 } })), { text: after }];
      const layout = project(source, [body, first, second]);
      expect(pdfNarration(layout.blocks, 'en').map(u => u.text)).toEqual([before + after]);
      expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual([before + after]);
      const start = before.length, end = start + marker.length;
      expect(passageFor(layout, [{ page: 0, start, end }])?.text).toBe(marker);
      expect(pdfHit(layout, 0, start + 1)).toBeNull();
      expect(pdfHit(layout, 0, end + 1)).toEqual({ block: 0, offset: start + 1 });
    }
  });

it.each(['(1)', '(1, 2)', '[1]–[2]'])('resumes the cited occurrence after %s becomes silent (#1028)', marker => {
  const before = 'We saw birds', after = ' today. More arrived.', raw = before + marker + after;
  const rows: Row[] = [[raw, 10, 10, 240], [raw, 10, 40, 240], ['1. Gray.', 10, 80, 90], ['2. White.', 10, 100, 90]];
  const source = { pages: [sheet(rows)], outline: [] };
  const nodes = rows.map(([text, x, y, w], i) => node(i < 2 ? 'paragraph' : 'listitem', text, 0, x, y, w, { reference: i >= 2 }));
  // Before #912 the linked citation was part of the second quotation.
  const earlier = project(source, nodes);
  const old = pdfNarration(earlier.blocks, 'en');
  const saved = pdfReadingPlace(old[2], earlier.blocks)!;
  const following = pdfReadingPlace(old[3], earlier.blocks)!;
  nodes[1].content = [{ text: before }, ...Array.from(marker, text => ({ text, refs: [[2], [3]] })), { text: after }];
  const layout = project(source, nodes);
  const current = pdfNarration(layout.blocks, 'en');
  const resume = (place: typeof saved) => resolveResume(place, current, layout.blocks, { spine: 1, reported: new Set([0]) });
  expect(current[2].text).toBe('We saw birds today.');
  expect(resume(saved)).toMatchObject({ outcome: 'resumed', utterance: 2, moved: null, agreement: 'exact' });
  expect(resume(following)).toMatchObject({ outcome: 'resumed', utterance: 3, moved: null });
  expect(pdfReadingPercentage(layout, saved)).toBe(pdfReadingPercentage(layout, pdfReadingPlace(current[2], layout.blocks)!));
  expect(resume({ ...saved, anchor: { ...saved.anchor, exact: before + '(9) today.' } })).toMatchObject({ outcome: 'lost' });
  const start = source.pages[0].lines[1].start + before.length;
  expect(passageFor(layout, [{ page: 0, start, end: start + marker.length }])?.text).toBe(marker);
});

it('retains both earlier PDF spellings when a ligature precedes a silent citation (#1028)', () => {
  const raw = 'The o\ue010ce(1) was open. We left.';
  const page = sheet([[raw, 10, 40, 240]]);
  page.expansions = [{ at: 5, text: 'ffi' }];
  const source = { pages: [page], outline: [] };
  const body = node('paragraph', raw, 0, 10, 40, 240);
  const earlier = project(source, [body]);
  const old = pdfNarration(earlier.blocks, 'en');
  body.content = [{ text: 'The o\ue010ce' }, { text: '(1)', refs: [[1]] }, { text: ' was open. We left.' }];
  const layout = project(source, [body, { type: 'note' }]);
  const current = pdfNarration(layout.blocks, 'en');
  expect(current[0].text).toBe('The office was open.');
  for (const [i, u] of old.entries()) {
    const saved = pdfReadingPlace(u, earlier.blocks)!;
    expect(pdfReadingPlace(current[i], layout.blocks, 'original')).toEqual(saved);
    expect(resolveResume(saved, current, layout.blocks, { spine: 1, reported: new Set([0]) }))
      .toMatchObject({ outcome: 'resumed', utterance: i, moved: null });
  }
  const legacy = pdfReadingPlace(old[0], earlier.blocks, 'original')!;
  expect(pdfReadingPercentage(layout, legacy)).toBe(0);
});

it('keeps amounts, years, prose and uncertain SDT citation targets (#912)', () => {
  for (const [text, refs] of [
    ['(12)', []], ['(2024)', [[1]]], ['(3.5 mg)', [[1]]], ['(see page 1)', [[1]]],
    ['(1)', [[2]]], ['(1)', [[1], [2]]], ['(1)', [[3]]], ['1', [[1]]],
  ] as const) {
    const raw = 'See ' + text + ' here.';
    const body = node('paragraph', raw, 0, 10, 40, 200);
    body.content = [{ text: 'See ' }, { text, refs: refs.map(r => [...r]) }, { text: ' here.' }];
    const layout = project({ pages: [sheet([[raw, 10, 40, 200]])], outline: [] }, [
      body, { type: 'listitem', reference: true }, { type: 'math' },
    ]);
    expect(layout.blocks[0].text).toBe(raw);
  }
});

it.each(['1', '[1]'])('separates prose words divided by a verified SDT marker %s (#726)', marker => {
  const before = 'We saw birds', after = 'today.', raw = before + marker + after;
  const start = before.length, end = start + marker.length;
  const linked = { text: marker, style: { sup: marker === '1' }, refs: [[1]] };
  function read(left: string, right: string) {
    const page = sheet([[left + marker + right, 10, 40, 200], ['1. Details.', 10, 80, 100]]);
    const body = node('paragraph', '', 0, 10, 40, 200, { content: [{ text: left }, linked, { text: right }] });
    return project({ pages: [page], outline: [] }, [body, node('note', '1. Details.', 0, 10, 80, 100)]);
  }
  const layout = read(before, after);
  // Before #726 the verified marker was already silent but supplied no gap.
  const earlier = [{ ...layout.blocks[0], text: before + after }];
  const saved = pdfReadingPlace(pdfNarration(earlier, 'en')[0], earlier)!;
  expect(pdfReadingPercentage(layout, saved)).toBe(0);
  const joined = before + ' ' + after;
  expect(pdfNarration(layout.blocks, 'en').map(u => u.text)).toEqual([joined]);
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual([joined]);
  expect(passageFor(layout, [{ page: 0, start, end }])?.text).toBe(marker);
  expect(pdfHit(layout, 0, start)).toBeNull();
  expect(pdfHit(layout, 0, end)).toEqual({ block: 0, offset: start + 1 });
  expect(pdfRanges(layout, 0, start, start + 1)).toEqual([]);
  expect(pdfRanges(layout, 0, 0, joined.length)).toEqual([
    { page: 0, start: 0, end: start }, { page: 0, start: end, end: raw.length },
  ]);
  expect(read(before, ' ' + after).blocks[0].text).toBe(joined);
  expect(read(before, '.').blocks[0].text).toBe(before + '.');
  expect(read('潮', '水').blocks[0].text).toBe('潮水');
});

it('retains SDT bibliography, note and citation exclusions and navigates to the first following spoken heading', () => {
  const rows: Row[] = ['We observed birds1.', 'References', '1. A bibliography entry.', 'Note text.',
    'Appendix', 'The index 2 is ordinary.'].map((t, i) => [t, 10, 40 + i * 20, 200]);
  const ns = rows.map(([t, x, y, w], i) => node(['paragraph', 'heading', 'listitem', 'note', 'heading', 'paragraph'][i], t, 0, x, y, w));
  ns[0].content = [{ text: 'We observed birds' }, { text: '1', style: { sup: true }, refs: [[2]] }, { text: '.' }];
  ns[2].reference = true;
  const page = sheet(rows);
  const layout = project({ pages: [page], outline: [{ title: 'References', page: 0, depth: 0 }] }, ns);
  expect(layout.silentRegions).toEqual([]);
  expect(layout.blocks.map(b => b.text)).toEqual(['We observed birds.', 'Appendix', rows[5][0]]);
  expect(pdfHit(layout, 0, page.text.indexOf('1'))).toBeNull();
  expect(pdfHit(layout, 0, page.text.indexOf('.'))).toEqual({ block: 0, offset: 17 });
  expect(layout.silentHeadings?.get('h0')).toEqual({ page: 0, start: page.lines[1].start, end: page.lines[1].end });
  expect(layout.anchors.get('h0')).toBe(1);
});

it.each(['3.1 References', '12.3.1. Works Cited', '2.1 参考文献：'])('skips the bibliography under “%s” only (#885)', title => {
  const texts = ['2.1 References in prose', 'See our references.', title, '1. Smith, 2001.', '2. Green, 2002.',
    'Appendix', 'All tides are local.'];
  const rows: Row[] = texts.map((t, i) => [t, 20, 30 + i * 25, 200]);
  const page = sheet(rows);
  const [intro, body, heading, first, second, appendix, end] = rows.map(([t, x, y, w], i) =>
    node(['heading', 'paragraph', 'heading', 'listitem', 'listitem', 'heading', 'paragraph'][i], t, 0, x, y, w));
  const outline = [title, 'Appendix'].map(title => ({ page: 0, depth: 0, title }));
  const layout = project({ pages: [page], outline }, [intro, body, heading, { type: 'list', content: [first, second] }, appendix, end]);
  const expected = [texts[0], texts[1], texts[5], texts[6]];
  expect(pdfNarration(layout.blocks, 'en').map(u => u.text)).toEqual(expected);
  expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([expected.slice(0, 2), expected.slice(2)]);
  expect(layout.anchors.get('h0')).toBe(2);
  expect(layout.anchors.get('h1')).toBe(2);
  const { start, end: stop } = page.lines[4];
  expect(pdfHit(layout, 0, start)).toBeNull();
  expect(passageFor(layout, [{ page: 0, start, end: stop }])?.text).toBe(texts[4]);
});

it('uses SDT textMap line membership within a broad block, with malformed maps falling back to its rectangles', () => {
  const page = sheet([['Repeat', 20, 10, 70], ['Repeat', 210, 10, 70]]);
  const block = node('paragraph', '', 0, 0, 10, 300);
  block.content = [{ text: 'Repeat', anchor: { textMap: JSON.stringify([[0, 0, 210, 580, 280, 590, 10, 10, 10, 10, 10, 10]]) } }];
  const source = { outline: [], pages: [page] };
  expect(project(source, [block]).runs[0][0].start).toBe(page.lines[1].start);
  block.content[0].anchor!.textMap = '[[]]';
  expect(project(source, [block]).runs[0]).toEqual([]);
});

it('rejects a different schema or page count before publishing a layout', () => {
  const source = { pages: [sheet([])], outline: [] };
  expect(() => buildSdtPdfLayout(source, { schemaVersion: '1.2.0', metadata: {}, catalog: { pages: [] }, content: [] })).toThrow();
  expect(() => buildSdtPdfLayout(source, { schemaVersion: '1.1.0', metadata: {}, catalog: { pages: [{}] }, content: [] })).toThrow();
});

it('distinguishes an SDT outline ref from another heading with the same name and looks ahead on empty pages', () => {
  const source = { outline: [{ page: 1, depth: 0, title: 'Survey' }], pages: [
    sheet([]), sheet([['Overview', 10, 10, 100], ['Survey', 10, 35, 100], ['Target', 10, 60, 100]]), sheet([]),
  ] };
  const layout = project(source, [
    node('paragraph', 'Overview', 1, 10, 10, 100), node('heading', 'Survey', 1, 10, 35, 100),
    { type: 'list', content: [node('listitem', 'Target', 1, 10, 60, 100)] },
  ], [{ title: 'Survey', ref: [2] }]);
  expect([...['p0', 'p1', 'h0', 'p2'].map(key => layout.anchors.get(key))]).toEqual([0, 0, 2, 3]);
});

it('keeps a raised exponent audible and ignores a part link with no matching predecessor', () => {
  const page = sheet([['x2.', 0, 10, 100], ['next paragraph', 0, 30, 100]]);
  const first = node('paragraph', '', 0, 0, 10, 100, { nextPart: [1] });
  first.content = [{ text: 'x' }, { text: '2', style: { sup: true } }, { text: '.' }];
  const layout = project({ outline: [], pages: [page] }, [first, node('paragraph', 'next paragraph', 0, 0, 30, 100)]);
  expect(layout.blocks.map(b => b.text)).toEqual(['x2.', 'next paragraph']);
  expect(pdfHit(layout, 0, 1)).toEqual({ block: 0, offset: 1 });
});
