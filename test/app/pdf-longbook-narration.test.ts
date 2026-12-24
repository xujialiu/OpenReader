import { sdtFixture } from './pdf-sdt-fixture';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { asDocumentId, type ReadingPlace } from '../../src/core/document';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../src/core/document/pdf-layout';
import { pdfReadingPlace } from '../../src/core/document/pdf-position';
import { segmentNarration } from '../../src/core/segmenter/sentencex';
import { pdfReadingPercentage } from '../../src/app/pdf-progress';
import { forgetPdf, loadPdf } from '../../src/app/pdf';
import { DEFAULT_SETTINGS } from '../../src/app/settings';
import { useReading, type Reading } from '../../src/app/use-reading';
import { pdfPlan, readPdfPlan } from '../../src/offline/pdf-plan';
import { PdfReader } from '../../src/renderer/pdf-reader';

const host = vi.hoisted(() => ({ extract: vi.fn(), readSdt: vi.fn(), provider: vi.fn(), engine: vi.fn() }));
vi.mock('expo', () => ({ requireNativeModule: () => ({ extractCached: host.extract, readSdt: host.readSdt, forgetExtraction: vi.fn() }) }));
vi.mock('expo-file-system', () => ({ Paths: { document: 'fixture' }, File: class {} }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: null }));
vi.mock('../../src/app/library', () => ({ documentFile: () => ({ uri: 'fixture' }) }));
vi.mock('react-native', () => ({ useColorScheme: () => 'light' }));
vi.mock('@epubjs-react-native/core', () => ({
  useReader: () => ({ injectJavascript() {}, goToLocation() {}, changeTheme() {} }),
}));
vi.mock('../../src/playback', () => ({ createPlaybackEngine: host.engine }));
vi.mock('../../src/offline/runtime', () => ({
  hasSavedVoice: () => false, inventoryReady: () => true, offlineProvider: host.provider,
}));
vi.mock('../../src/now-playing', () => ({ lockScreenPosition() {}, restateNowPlaying() {} }));
vi.mock('../../src/app/body-text-sizes', () => ({ readBodyTextSize: () => 16, writeBodyTextSize() {} }));
vi.mock('../../src/core/segmenter/sentencex', async importOriginal => {
  const splitter = await importOriginal<typeof import('../../src/core/segmenter/sentencex')>();
  return { ...splitter, segmentNarration: vi.fn(splitter.segmentNarration) };
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const id = asDocumentId('sha256:' + 'd'.repeat(64))!;
function source(last = 'We arrived.') {
  return {
    pages: ['We ran. The path leads', 'to the lake. ' + last].map((text, page) => ({
      text, width: 500, height: 600, label: String(page + 1),
      lines: [{ start: 0, end: text.length, x: 30, y: 80, width: 390, height: 12 }],
    })),
    outline: [],
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  host.extract.mockResolvedValue(JSON.stringify(source()));
  host.readSdt.mockResolvedValue(sdtFixture(source(), [[0, 1]]));
});
afterEach(() => forgetPdf(id));

async function open(resume: ReadingPlace | null = null) {
  const pdf = new PdfReader();
  let reading!: Reading;
  function Probe() {
    reading = useReading(DEFAULT_SETTINGS, { hasKey: false, writtenAt: 0 }, resume, id,
      undefined, undefined, undefined, undefined, undefined, pdf);
    return null;
  }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Probe)); });
  const layout = await loadPdf(id);
  const noop = () => {};
  await act(async () => {
    reading.opened(layout.language);
    pdf.attach({ command: async () => {} }, layout, 0, reading.bridge.readerProps.onWebViewMessage, noop, noop, noop);
  });
  const { utterance, known } = reading.status;
  await act(async () => { pdf.detach(); tree.unmount(); });
  return { utterance, known };
}

it('shares one split across Reading, changed positions, Download and reopening (#710)', async () => {
  expect((await open()).known).toBe(3);
  const layout = await loadPdf(id);
  const utterances: ReturnType<typeof segmentNarration> = vi.mocked(segmentNarration).mock.results[0].value;
  expect(Object.isFrozen(layout.blocks)).toBe(true);
  expect(Object.isFrozen(layout.blocks[0])).toBe(true);
  expect(Object.isFrozen(utterances)).toBe(true);
  expect(Object.isFrozen(utterances[1].spans[0])).toBe(true);
  const positions = utterances.map(u => pdfReadingPlace(u, layout.blocks)!);
  expect(positions.map(position => pdfReadingPercentage(layout, position))).toEqual([0, 16, 74]);
  expect(pdfHit(layout, 1, 0)?.block).toBe(utterances[1].spans.at(-1)!.block);
  const plan = await readPdfPlan(id);
  expect(plan.chapters.map(c => c.texts)).toEqual([
    ['We ran.', 'The path leads to the lake.'], ['The path leads to the lake.', 'We arrived.'],
  ]);
  expect(await open(positions[1])).toEqual({ known: 3, utterance: 1 });
  expect(host.engine).not.toHaveBeenCalled();
  expect(host.provider).not.toHaveBeenCalled();
  expect(host.extract).toHaveBeenCalledOnce();
  expect(segmentNarration).toHaveBeenCalledOnce();
});

it('separates languages, replacement layouts and mutable input', async () => {
  const first = await loadPdf(id);
  pdfPlan(first, pdfRanges);
  pdfPlan({ ...first, language: 'de' }, pdfRanges);
  pdfPlan({ ...first, language: 'de' }, pdfRanges);
  expect(vi.mocked(segmentNarration).mock.calls.map(call => call[1])).toEqual(['en', 'de']);
  forgetPdf(id);
  host.extract.mockResolvedValueOnce(JSON.stringify(source('We returned.')));
  host.readSdt.mockResolvedValueOnce(sdtFixture(source('We returned.'), [[0, 1]]));
  expect((await readPdfPlan(id)).chapters[1].texts.at(-1)).toBe('We returned.');
  expect(segmentNarration).toHaveBeenCalledTimes(3);
  const mutable = buildPdfLayout(source());
  pdfPlan(mutable, pdfRanges);
  const end = mutable.blocks.at(-1)!;
  end.text = end.text.replace('We arrived.', 'We stopped.');
  expect(pdfPlan(mutable, pdfRanges).chapters[1].texts.at(-1)).toBe('We stopped.');
});

it('retries an interrupted split without publishing a partial result', async () => {
  const layout = await loadPdf(id);
  vi.mocked(segmentNarration).mockImplementationOnce(() => { throw new Error('Interrupted'); });
  expect(() => pdfPlan(layout, pdfRanges)).toThrow('Interrupted');
  expect(pdfPlan(layout, pdfRanges).chapters[1].texts.at(-1)).toBe('We arrived.');
});

it('also reuses a split first requested by Download and keeps chapter edits private', async () => {
  const plan = await readPdfPlan(id);
  plan.chapters[0].texts.pop();
  expect((await open()).known).toBe(3);
  expect((await readPdfPlan(id)).chapters[0].texts).toHaveLength(2);
  expect(segmentNarration).toHaveBeenCalledOnce();
});
