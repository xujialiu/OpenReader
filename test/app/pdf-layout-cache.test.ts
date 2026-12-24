import { beforeEach, expect, it, vi } from 'vitest';
import { asDocumentId, createLocator, readingPlaceAt } from '../../src/core/document';
import { pdfRanges } from '../../src/core/document/pdf-layout';
import { matchesSelection } from '../../src/core/document/pdf-passage';
import { pdfReadingPlace } from '../../src/core/document/pdf-position';
import { segmentNarration } from '../../src/core/segmenter/sentencex';
import { SEGMENTATION } from '../../src/core/segmenter/revision';
import { PDF_REVISION, pdfPlan } from '../../src/offline/pdf-plan';
import { pdfReadingPercentage } from '../../src/app/pdf-progress';

const native = vi.hoisted(() => ({ readForLayout: vi.fn(), storePreparedPart: vi.fn() }));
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
  expect(native.storePreparedPart.mock.calls.map(call => call[3])).toEqual(waiting ? ['layout'] : []);
  if (reader) expect((await reader).blocks[0].text).toContain('The office closed.');
});

it('restores a fresh process with the same joined sentence, original spelling, selection and Download (#741)', async () => {
  const first = await (await import('../../src/app/pdf')).loadPdf(id);
  expect(native.readForLayout).toHaveBeenCalledWith('original', id, [1, PDF_REVISION, SEGMENTATION].join('/'));
  expect(native.storePreparedPart.mock.calls.map(call => call[3])).toEqual(['layout']);
  (await import('../../src/core/document/pdf-narration')).pdfNarration(first.blocks, 'en');
  (await import('../../src/core/document/pdf-passage')).selectionOrder(first.source);
  const [snapshot, split, order] = native.storePreparedPart.mock.calls.map(call => call[4]);
  expect(JSON.parse(snapshot)).not.toHaveProperty('source');
  native.readForLayout.mockResolvedValue([source, 'stamp', snapshot, split, order]);
  vi.resetModules();
  const build = vi.spyOn(await import('../../src/core/document/pdf-layout'), 'buildPdfLayout');
  const segment = vi.spyOn(await import('../../src/core/segmenter/sentencex'), 'segmentNarration');
  const margins = vi.spyOn(await import('../../src/core/document/pdf-layout-filter'), 'separateMargins');
  const { pdfNarration } = await import('../../src/core/document/pdf-narration');
  const { selectionOrder } = await import('../../src/core/document/pdf-passage');
  const restored = await (await import('../../src/app/pdf')).loadPdf(id);
  expect(build).not.toHaveBeenCalled();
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

it.each(['missing selection', 'damaged narration', 'different language'])('rebuilds only the needed result after %s', async failure => {
  const first = await (await import('../../src/app/pdf')).loadPdf(id);
  (await import('../../src/core/document/pdf-passage')).selectionOrder(first.source);
  (await import('../../src/core/document/pdf-narration')).pdfNarration(first.blocks, 'en');
  const [layout, order, split] = native.storePreparedPart.mock.calls.map(call => call[4]);
  native.readForLayout.mockResolvedValue([source, 'stamp', layout, failure === 'damaged narration' ? '{' : split,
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
