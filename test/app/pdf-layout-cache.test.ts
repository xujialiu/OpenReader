import { sdtFixture } from './pdf-sdt-fixture';
import { beforeEach, expect, it, vi } from 'vitest';
import { asDocumentId, createLocator, readingPlaceAt } from '../../src/core/document';
import { pdfRanges } from '../../src/core/document/pdf-layout';
import { matchesSelection } from '../../src/core/document/pdf-passage';
import { pdfReadingPlace } from '../../src/core/document/pdf-position';
import { segmentNarration } from '../../src/core/segmenter/sentencex';
import { SEGMENTATION } from '../../src/core/segmenter/revision';
import { PDF_REVISION, pdfPlan } from '../../src/offline/pdf-plan';
import { pdfReadingPercentage } from '../../src/app/pdf-progress';
import { audioKey } from '../../src/offline/catalog-keys';
import { testCatalog } from '../offline/sqlite';

const native = vi.hoisted(() => ({ readForLayout: vi.fn(), readSdt: vi.fn(), forgetExtraction: vi.fn(), storePreparedPart: vi.fn() }));
vi.mock('expo', () => ({ requireNativeModule: () => native }));
vi.mock('expo-file-system', () => ({ Paths: {}, File: class {} }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: null }));
vi.mock('../../src/app/library', () => ({ documentFile: () => ({ uri: 'original' }) }));

const id = asDocumentId('sha256:' + 'b'.repeat(64))!;
const source = JSON.stringify({
  language: 'en',
  pages: ['The o\ue010ce closed. The path leads', 'to the field. We left.'].map((text, index) => ({
    text, width: 500, height: 600, label: String(index + 1),
    lines: [{ start: 0, end: text.length, x: 30, y: 80, width: 390, height: 12 }],
    expansions: index ? [] : [{ at: text.indexOf('\ue010'), text: 'ffi' }],
  })),
  outline: [],
});

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  native.readForLayout.mockResolvedValue([source, 'stamp']);
  native.readSdt.mockResolvedValue(sdtFixture(JSON.parse(source), [[0, 1]]));
  native.storePreparedPart.mockResolvedValue(undefined);
});

it.each([false, true])('materializes an idle import only with a waiting Reader (waiting=%s)', async waiting => {
  let finish!: (parts: string[]) => void;
  let started!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  native.readForLayout.mockImplementationOnce(() => {
    started();
    return new Promise<string[]>(resolve => { finish = resolve; });
  });
  const { prepareImportedPdf, loadPdf } = await import('../../src/app/pdf');
  const preparation = prepareImportedPdf(id);
  await reading;
  const reader = waiting ? loadPdf(id) : undefined;
  finish([source, 'stamp']);
  await preparation;
  expect(native.readForLayout).toHaveBeenCalledOnce();
  expect(native.readSdt).toHaveBeenCalledTimes(waiting ? 1 : 0);
  expect(native.storePreparedPart.mock.calls.map(call => call[3])).toEqual(waiting ? ['layout'] : []);
  if (reader) expect((await reader).blocks[0].text).toContain('The office closed.');
});

it.each([false, true])('restores the joined sentence, selection and Download with raw SDT glyphs=%s (#741, #770)', async raw => {
  if (raw) {
    const workerSource = JSON.parse(source);
    delete workerSource.pages[0].expansions;
    native.readSdt.mockResolvedValue(sdtFixture(workerSource, [[0, 1]]));
  }
  const first = await (await import('../../src/app/pdf')).loadPdf(id);
  expect(native.readForLayout).toHaveBeenCalledWith('original', id, [2, PDF_REVISION, SEGMENTATION].join('/'));
  expect(native.storePreparedPart.mock.calls.map(call => call[3])).toEqual(['layout']);
  (await import('../../src/core/document/pdf-narration')).pdfNarration(first.blocks, 'en');
  (await import('../../src/core/document/pdf-passage')).selectionOrder(first.source);
  const [snapshot, split, order] = native.storePreparedPart.mock.calls.map(call => call[4]);
  expect(JSON.parse(snapshot)).not.toHaveProperty('source');
  native.readForLayout.mockResolvedValue([source, 'stamp', snapshot, split, order]);
  vi.resetModules();
  const build = vi.spyOn(await import('../../src/core/document/pdf-sdt'), 'buildSdtPdfLayout');
  const segment = vi.spyOn(await import('../../src/core/segmenter/sentencex'), 'segmentNarration');
  const margins = vi.spyOn(await import('../../src/core/document/pdf-layout-filter'), 'separateMargins');
  const { pdfNarration } = await import('../../src/core/document/pdf-narration');
  const { selectionOrder } = await import('../../src/core/document/pdf-passage');
  const restored = await (await import('../../src/app/pdf')).loadPdf(id);
  expect(build).not.toHaveBeenCalled();
  expect(native.readSdt).toHaveBeenCalledExactlyOnceWith('original', id, 'stamp');
  expect(native.storePreparedPart).toHaveBeenCalledTimes(3);
  expect(restored).toEqual(first);
  expect(Object.isFrozen(restored.blocks)).toBe(true);
  const utterances = pdfNarration(restored.blocks, 'en');
  expect(utterances.map(u => u.text)).toEqual(['The office closed.', 'The path leads to the field.', 'We left.']);
  const saved = pdfReadingPlace(utterances[0], first.blocks, 'original')!;
  expect(pdfReadingPercentage(restored, saved)).toBe(0);
  expect(pdfReadingPercentage(restored, readingPlaceAt(createLocator('pdf', 'pdf:1:0:0'), 'Other words.', 0, 12))).toBeNull();
  const ranges = selectionOrder(restored.source)[0];
  expect(segment).not.toHaveBeenCalled();
  expect(margins).not.toHaveBeenCalled();
  expect(matchesSelection(restored.source, ranges, 'The office closed. The path leads')).toBe(true);
  expect(matchesSelection(restored.source, ranges, 'The other office closed.')).toBe(false);
  expect(pdfPlan(restored, pdfRanges)).toEqual(pdfPlan(first, pdfRanges));
  expect(pdfNarration(restored.blocks, 'de')).toEqual(segmentNarration(first.blocks, 'de'));
  expect(segment).toHaveBeenCalledWith(restored.blocks, 'de');
});

it.each([false, true])('restores a citation across cached Blocks with an earlier ligature = %s (#1028)', async glyph => {
  const data = JSON.parse(source);
  const firstLine = glyph ? 'The o\ue010ce leads' : 'The path leads';
  const secondLine = 'to the field(1). We left.';
  data.pages[0].text = firstLine;
  data.pages[0].lines[0].end = firstLine.length;
  if (!glyph) delete data.pages[0].expansions;
  data.pages[1].text = secondLine;
  data.pages[1].lines[0].end = secondLine.length;
  const structure = JSON.parse(sdtFixture(data, [[0, 1]]));
  structure.content.push({ type: 'note' });
  structure.content[1].content = [{ text: 'to the field' }, { text: '(1)', refs: [[2]] }, { text: '. We left.' }];
  native.readSdt.mockResolvedValue(JSON.stringify(structure));
  const json = JSON.stringify(data);
  native.readForLayout.mockResolvedValue([json, 'stamp']);
  const first = await (await import('../../src/app/pdf')).loadPdf(id);
  const earlier = firstLine.replace('\ue010', 'ffi') + ' ' + secondLine;
  const saved = readingPlaceAt(createLocator('pdf', first.blocks[0].cfi), earlier, 0, earlier.indexOf(' We left.'));
  expect(first.blocks).toHaveLength(2);
  const snapshot = native.storePreparedPart.mock.calls[0][4];
  native.readForLayout.mockResolvedValue([json, 'stamp', snapshot]);
  vi.resetModules();
  const restored = await (await import('../../src/app/pdf')).loadPdf(id);
  expect(native.readSdt).toHaveBeenCalledOnce();
  expect(pdfReadingPercentage(restored, saved)).toBe(0);
  expect(pdfReadingPlace(segmentNarration(restored.blocks, 'en')[0], restored.blocks, 'original')).toEqual(saved);
});

it('ranks an omitted table occurrence before choosing a spoken copy from a new or cached PDF (#1126)', async () => {
  const lines = ['Body. Echo.', 'Cell. Echo.'];
  const data = { language: 'en', pages: [{ text: lines.join('\n'), width: 500, height: 600, label: '1',
    lines: lines.map((line, i) => {
      const start = i ? lines[0].length + 1 : 0;
      return { start, end: start + line.length, x: 30, y: 80 + i * 100, width: 150, height: 12 };
    }) }], outline: [] };
  const structure = JSON.parse(sdtFixture(data));
  structure.content[1].type = 'table';
  native.readSdt.mockResolvedValue(JSON.stringify(structure));
  const json = JSON.stringify(data);
  native.readForLayout.mockResolvedValue([json, 'stamp']);
  const first = await (await import('../../src/app/pdf')).loadPdf(id);
  const snapshot = native.storePreparedPart.mock.calls[0][4];
  native.readForLayout.mockResolvedValue([json, 'stamp', snapshot]);
  vi.resetModules();
  const restored = await (await import('../../src/app/pdf')).loadPdf(id);
  expect(native.readSdt).toHaveBeenCalledOnce();
  for (const layout of [first, restored]) {
    expect(layout.blocks.map(b => b.text)).toEqual([lines[0]]);
    const progress = (prefix: string) => pdfReadingPercentage(layout, {
      locator: createLocator('pdf', 'pdf:page:0'), anchor: { exact: 'Echo.', prefix, suffix: '' },
    });
    expect(progress('')).toBeNull();
    expect(progress('Cell. ')).toBeNull();
    expect(progress('Body. ')).toBeGreaterThan(0);
  }
});

it('Rechecks revision 26 bookmark coverage and reuses the saved Clips after the split (#680)', async () => {
  const lines = ['Overview', 'First example.', 'Overview', 'Second example.'];
  const text = lines.join('\n');
  let start = 0;
  const page = { text, width: 300, height: 200, label: '1', lines: lines.map((line, i) => {
    const end = start + line.length;
    const box = { start, end, x: 20, y: [40, 65, 135, 160][i], width: 120, height: 12 };
    start = end + 1;
    return box;
  }) };
  const outline = [40, 135].map(y => ({ title: 'Overview', page: 0, depth: 1, y }));
  const data = { pages: [page], outline };
  const structure = JSON.parse(sdtFixture(data));
  for (const i of [0, 2]) Object.assign(structure.content[i], { type: 'heading', level: 1 });
  native.readSdt.mockResolvedValue(JSON.stringify(structure));
  const old = { pages: [page], outline: outline.map(({ title, page, depth }) => ({ title, page, depth })) };
  native.readForLayout.mockResolvedValue([JSON.stringify(old), 'stamp']);
  const previous = pdfPlan(await (await import('../../src/app/pdf')).loadPdf(id), pdfRanges);
  expect(previous.chapters.map(c => c.texts)).toEqual([[], lines]);
  previous.sections![0]!.pdfRevision = 26;
  const cached = JSON.parse(native.storePreparedPart.mock.calls[0][4]);
  cached.revision = [1, 26, SEGMENTATION].join('/');

  const store = testCatalog();
  const { catalog } = store;
  const save = (plan: typeof previous, replacing: boolean) => catalog.saveSection('book', 0,
    plan.chapters.map(c => ({ ...c, keys: c.texts.map(audioKey) })), { sections: plan.sections, replacing });
  try {
    await catalog.initialize();
    await catalog.recordSegmentation(SEGMENTATION);
    await save(previous, false);
    for (const text of new Set(lines)) {
      const key = audioKey(text);
      await catalog.beginWrite('book', 'A', key);
      await catalog.commitWrite({ document: 'book', voice: 'A', key, path: key, format: 'encoded', size: 1 });
    }
    await catalog.initialize();
    expect.soft(await catalog.recheckSections()).toEqual([{ document: 'book', section: 0 }]);

    // Exercise the JS revision check independently of native source invalidation.
    vi.resetModules();
    native.readForLayout.mockResolvedValue([JSON.stringify(data), 'stamp', JSON.stringify(cached)]);
    const next = await (await import('../../src/offline/pdf-plan')).readPdfPlan(id, previous);
    expect(next.chapters.map(c => c.texts)).toEqual([lines.slice(0, 2), lines.slice(2)]);
    await save(next, true);
    await catalog.initialize();
    expect(await catalog.recheckSections()).toEqual([]);
    expect(await catalog.progress('book', 'A')).toEqual([
      { id: 'pdf:h0', complete: true, count: 2 }, { id: 'pdf:h1', complete: true, count: 2 },
    ]);
  } finally { store.close(); }
});

it('keeps an unmapped silent heading out of Download after reopening (#630)', async () => {
  const data = {
    pages: ['Introduction.', 'References', 'Appendix'].map(text => ({
      text, width: 500, height: 600, label: '',
      lines: [{ start: 0, end: text.length, x: 42, y: 110, width: 240, height: 10 }],
    })),
    outline: [{ title: 'References', page: 1, depth: 0 }],
  };
  const structure = JSON.parse(sdtFixture(data));
  for (const i of [1, 2]) structure.content[i].type = 'heading';
  data.pages[1].lines = [];
  native.readForLayout.mockResolvedValue([JSON.stringify(data), 'stamp']);
  native.readSdt.mockResolvedValue(JSON.stringify(structure));
  const first = await (await import('../../src/app/pdf')).loadPdf(id);
  native.readForLayout.mockResolvedValue([JSON.stringify(data), 'stamp', native.storePreparedPart.mock.calls[0][4]]);
  vi.resetModules();
  const reopened = await (await import('../../src/app/pdf')).loadPdf(id);
  expect(native.readSdt).toHaveBeenCalledOnce();
  for (const layout of [first, reopened]) {
    expect.soft(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([['Introduction.'], [], ['Appendix']]);
  }
});

it('restores the Contents destination for a silent bibliography heading', async () => {
  const lines = ['Introduction ends.', 'References', '1. Another report.'];
  let start = 0;
  const data = JSON.stringify({
    pages: [{ text: lines.join('\n'), width: 500, height: 600, label: '1',
      lines: lines.map((text, index) => {
        const end = start + text.length;
        const line = { start, end, x: 42, y: [110, 145, 161][index], width: 240, height: 10 };
        start = end + 1;
        return line;
      }) }],
    outline: [{ title: 'References', page: 0, depth: 0 }],
  });
  native.readForLayout.mockResolvedValue([data, 'new stamp']);
  const structure = JSON.parse(sdtFixture(JSON.parse(data)));
  Object.assign(structure.content[1], { type: 'heading', level: 1, flowClass: 'excluded' });
  Object.assign(structure.content[2], { reference: true, flowClass: 'excluded' });
  native.readSdt.mockResolvedValue(JSON.stringify(structure));
  const first = await (await import('../../src/app/pdf')).loadPdf(id);
  const target = first.silentHeadings?.get('h0');
  expect(target).toEqual({ page: 0, start: 19, end: 29 });
  native.readForLayout.mockResolvedValue([data, 'new stamp', native.storePreparedPart.mock.calls[0][4]]);
  vi.resetModules();
  const reopened = await (await import('../../src/app/pdf')).loadPdf(id);
  expect(reopened.silentHeadings?.get('h0')).toEqual(target);
  expect(reopened.anchors.get('h0')).toBe(reopened.blocks.length);
});

it.each(['{', '{}', '{"blocks":[],"runs":[],"pages":[],"anchors":[],"language":"de"}'])(
  'rebuilds unreadable or mismatched layout data and still opens when replacement storage fails', async bad => {
    native.readForLayout.mockResolvedValue([source, 'stamp', bad]);
    native.storePreparedPart.mockRejectedValue(new Error('Cache unavailable'));
    const layout = await (await import('../../src/app/pdf')).loadPdf(id);
    expect(layout.blocks[0].text).toContain('The office closed.');
    expect(native.storePreparedPart).toHaveBeenCalledOnce();
  });

it.each(['missing selection', 'damaged narration', 'legacy narration', 'different language'])('rebuilds only the needed result after %s', async failure => {
  const first = await (await import('../../src/app/pdf')).loadPdf(id);
  (await import('../../src/core/document/pdf-passage')).selectionOrder(first.source);
  (await import('../../src/core/document/pdf-narration')).pdfNarration(first.blocks, 'en');
  const [layout, order, split] = native.storePreparedPart.mock.calls.map(call => call[4]);
  native.readForLayout.mockResolvedValue([source, 'stamp', layout, failure === 'damaged narration' ? '{' :
    failure === 'legacy narration' ? JSON.stringify({ language: 'en', utterances: [] }) : split,
    failure === 'missing selection' ? '' : order]);
  native.storePreparedPart.mockClear();
  vi.resetModules();
  const restored = await (await import('../../src/app/pdf')).loadPdf(id);
  expect(native.storePreparedPart).not.toHaveBeenCalled();
  const language = failure === 'different language' ? 'de' : 'en';
  expect((await import('../../src/core/document/pdf-narration')).pdfNarration(restored.blocks, language))
    .toEqual(segmentNarration(first.blocks, language));
  expect((await import('../../src/core/document/pdf-passage')).selectionOrder(restored.source)).toEqual(JSON.parse(order).order);
  expect(native.storePreparedPart.mock.calls.map(call => call[3])).toEqual([failure === 'missing selection' ? 'selection' : 'narration']);
});

it.each(['missing runtime', 'refused', 'invalid JSON'])('preserves the original and blocks both speech consumers after %s', async failure => {
  const { loadPdf } = await import('../../src/app/pdf');
  const { readPdfPlan } = await import('../../src/offline/pdf-plan');
  const original = vi.fn();
  let extracted!: (parts: string[]) => void;
  native.readForLayout.mockImplementationOnce(() => new Promise<string[]>(resolve => { extracted = resolve; }));
  const readSdt = native.readSdt;
  if (failure === 'missing runtime') Object.assign(native, { readSdt: undefined });
  else if (failure === 'refused') readSdt.mockRejectedValueOnce(new Error('Unavailable'));
  else readSdt.mockResolvedValueOnce('{');
  try {
    const results = Promise.allSettled([loadPdf(id, { original }), readPdfPlan(id)]);
    await vi.dynamicImportSettled(); // Download has loaded its planner and joined the pending PDF.
    extracted([source, 'stamp']);
    expect((await results).map(r => r.status)).toEqual(['rejected', 'rejected']);
    expect(original).toHaveBeenCalledExactlyOnceWith(JSON.parse(source));
    expect(native.storePreparedPart).not.toHaveBeenCalled();
  } finally { native.readSdt = readSdt; }

  const [layout, plan] = await Promise.all([loadPdf(id), readPdfPlan(id)]);
  const { pdfNarration } = await import('../../src/core/document/pdf-narration');
  expect([...new Set(plan.chapters.flatMap(c => c.texts))]).toEqual(
    pdfNarration(layout.blocks, layout.language).filter(u => u.speakable).map(u => u.text));
  expect(native.readForLayout).toHaveBeenCalledTimes(2);
  expect(readSdt).toHaveBeenCalledTimes(failure === 'missing runtime' ? 1 : 2);
});

it.each(['cancel', 'remove'])('discards the pending SDT reply after %s', async action => {
  const { loadPdf, forgetPdf } = await import('../../src/app/pdf');
  let finish!: (sdt: string) => void;
  native.readSdt.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
  const controller = new AbortController();
  const old = loadPdf(id, { signal: controller.signal });
  await vi.waitFor(() => expect(native.readSdt).toHaveBeenCalledOnce());
  if (action === 'remove') await forgetPdf(id);
  else controller.abort();
  finish(sdtFixture(JSON.parse(source), [[0, 1]]));
  await expect(old).rejects.toThrow('cancelled');
  expect(native.storePreparedPart).not.toHaveBeenCalled();
  await loadPdf(id);
  expect(native.readSdt).toHaveBeenCalledTimes(2);
  expect(native.storePreparedPart.mock.calls.map(call => call[3])).toEqual(['layout']);
});

it('rejects an old layout and its narration even when all cached JSON is readable', async () => {
  const { buildPdfLayout } = await import('../../src/core/document/pdf-layout');
  const old = buildPdfLayout(JSON.parse(source));
  const snapshot = JSON.stringify({ ...old, anchors: [...old.anchors] });
  const speech = JSON.stringify({ language: 'en', utterances: [] });
  native.readForLayout.mockResolvedValue([source, 'stamp', snapshot, speech]);
  const layout = await (await import('../../src/app/pdf')).loadPdf(id);
  expect(native.readSdt).toHaveBeenCalledExactlyOnceWith('original', id, 'stamp');
  const { pdfNarration } = await import('../../src/core/document/pdf-narration');
  expect(pdfNarration(layout.blocks, layout.language).length).toBeGreaterThan(0);
  expect(native.storePreparedPart.mock.calls.map(call => call[3])).toEqual(['layout', 'narration']);
});

it('gives Reading and Download the same SDT order while the omitted original line stays selectable', async () => {
  const lines = ['A printed label.', 'An earlier printed sentence.', 'The introduction.'];
  let offset = 0;
  const page = { text: lines.join('\n'), label: '1', width: 500, height: 600, lines: lines.map((text, i) => {
    const line = { start: offset, end: offset + text.length, x: 52, y: 80 + 24 * i, width: 220, height: 12 };
    offset = line.end + 1;
    return line;
  }) };
  const source = { pages: [page], outline: [] };
  const structure = JSON.parse(sdtFixture(source));
  structure.content = [structure.content[2], structure.content[1]];
  structure.catalog.pages[0].contentRange = [[0], [2]];
  native.readForLayout.mockResolvedValue([JSON.stringify(source), 'stamp']);
  native.readSdt.mockResolvedValue(JSON.stringify(structure));
  const { loadPdf } = await import('../../src/app/pdf');
  const { readPdfPlan } = await import('../../src/offline/pdf-plan');
  const { pdfNarration } = await import('../../src/core/document/pdf-narration');
  const { pdfHit } = await import('../../src/core/document/pdf-layout');
  const [layout, plan] = await Promise.all([loadPdf(id), readPdfPlan(id)]);
  const expected = [lines[2], lines[1]];
  expect(pdfNarration(layout.blocks, layout.language).map(u => u.text)).toEqual(expected);
  expect(plan.chapters[0].texts).toEqual(expected);
  expect(pdfHit(layout, 0, 2)).toBeNull();
  expect(pdfHit(layout, 0, page.lines[2].start + 1)).toMatchObject({ block: 0 });
  expect(matchesSelection(layout.source, [{ page: 0, start: 0, end: lines[0].length }], lines[0])).toBe(true);
  expect(native.readSdt).toHaveBeenCalledOnce();
});
