import { sdtFixture } from './pdf-sdt-fixture';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { asDocumentId, createLocator, readingPositionAt, type DocumentId } from '../../src/core/document';
import { buildSdtPdfLayout } from '../../src/core/document/pdf-sdt';
import { useReadingPercentage } from '../../src/app/document-progress';
import { forgetPdf, loadPdf, prepareImportedPdf } from '../../src/app/pdf';
import PdfView from '../../src/app/pdf-view';
import { readPdfPlan } from '../../src/offline/pdf-plan';
import { PdfReader } from '../../src/renderer/pdf-reader';

const extract = vi.hoisted(() => vi.fn<(uri: string) => Promise<string>>());
vi.mock('react-native', () => ({ Button: 'Button', View: 'View' }));
vi.mock('expo', () => ({ requireNativeModule: () => ({ extractCached: extract, readSdt: async () => sdtFixture(JSON.parse(json)), forgetExtraction: vi.fn() }), requireNativeView: () => 'NativePage' }));
vi.mock('expo-file-system', () => ({ Paths: { document: 'fixture' }, File: class {} }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: null }));
vi.mock('../../src/app/library', () => ({ documentFile: (id: string) => ({ uri: id }) }));
vi.mock('../../src/core/document/pdf-sdt', async importOriginal => {
  const layout = await importOriginal<typeof import('../../src/core/document/pdf-sdt')>();
  return { ...layout, buildSdtPdfLayout: vi.fn(layout.buildSdtPdfLayout) };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const [a, b, c] = ['a', 'b', 'c'].map(letter => asDocumentId('sha256:' + letter.repeat(64))!);
const text = 'The rain fell.';
const json = JSON.stringify({
  outline: [],
  pages: [1, 2].map(label => ({
    label: String(label), text, width: 400, height: 600,
    lines: [{ start: 0, end: text.length, x: 30, y: 160, width: 80, height: 12 }],
  })),
});
const position = readingPositionAt(createLocator('pdf', 'pdf:1:1:0'), text, 0, text.length, { at: 10, device: 'phone' });
const mounted = new Set<ReactTestRenderer>();

function Row({ id, saved }: { id: DocumentId; saved: typeof position | null }) {
  return String(useReadingPercentage(id, saved));
}

async function mount(id: DocumentId, view = false, saved: typeof position | null = position) {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(view ? createElement(PdfView, {
      id, uri: id, reader: new PdfReader(), receive: vi.fn(), ready: vi.fn(), opened: vi.fn(),
      onPage: vi.fn(), onSkip: vi.fn(), error: vi.fn(),
    }) : createElement(Row, { id, saved }));
    mounted.add(tree);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
    await vi.dynamicImportSettled();
  });
  return {
    value: () => tree.toJSON(),
    update: async (next: typeof position | null) => {
      await act(async () => { tree.update(createElement(Row, { id, saved: next })); });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
        await vi.dynamicImportSettled();
      });
    },
    leave: () => act(async () => { tree.unmount(); mounted.delete(tree); }),
  };
}

function delayFirst() {
  let resolve!: (json: string) => void;
  extract.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  return (result = json) => act(async () => { resolve(result); });
}
const calls = () => extract.mock.calls.map(([id]) => id);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  extract.mockReset().mockResolvedValue(json);
  vi.mocked(buildSdtPdfLayout).mockClear();
});
afterEach(async () => {
  await act(async () => { for (const tree of mounted) tree.unmount(); });
  mounted.clear();
  for (const id of [a, b, c]) forgetPdf(id);
  vi.useRealTimers();
});

it('skips abandoned Library rows ahead of a Reader and discards the unused native reply (#708)', async () => {
  const finish = delayFirst();
  const first = await mount(a);
  const next = await mount(b);
  await first.leave();
  await next.leave();
  const foreground = await loadPdf(c);
  await finish();
  expect(calls()).toEqual([a, c]);
  expect(buildSdtPdfLayout).toHaveBeenCalledOnce();
  expect(await loadPdf(c)).toBe(foreground);
});

it('lets Download take a waiting book immediately and shares the work with its row', async () => {
  const finish = delayFirst();
  const first = await mount(a);
  const other = await mount(b);
  const wanted = await mount(c);
  await act(async () => {
    const plan = await readPdfPlan(c);
    expect(plan.chapters.map(row => row.texts)).toEqual([[text], [text]]);
  });
  expect(calls()).toEqual([a, c]);
  expect(wanted.value()).toBe('50');
  await finish();
  expect(calls()).toEqual([a, c, b]);
  expect(first.value()).toBe('50');
  expect(other.value()).toBe('50');
});

it('takes a waiting import straight to Reading while the other imports only warm their native sources', async () => {
  const finish = delayFirst();
  const first = prepareImportedPdf(a);
  const next = prepareImportedPdf(b);
  const wanted = prepareImportedPdf(c);
  await vi.advanceTimersByTimeAsync(0);
  expect(calls()).toEqual([a]);
  await mount(c, true);
  await wanted;
  expect(calls()).toEqual([a, c]);
  expect(buildSdtPdfLayout).toHaveBeenCalledOnce();
  await finish();
  await first;
  await vi.advanceTimersByTimeAsync(0);
  await next;
  expect(calls()).toEqual([a, c, b]);
  expect(buildSdtPdfLayout).toHaveBeenCalledOnce();
  await loadPdf(c);
  expect(calls()).toEqual([a, c, b]);
});

it('finishes native preparation without a layout when a concurrent Reading leaves', async () => {
  const finish = delayFirst();
  const prepared = prepareImportedPdf(a);
  const reading = await mount(a, true);
  await reading.leave();
  await finish();
  await prepared;
  expect(calls()).toEqual([a]);
  expect(buildSdtPdfLayout).not.toHaveBeenCalled();
});

it('drops a removed import before idle without opening its file', async () => {
  const prepared = prepareImportedPdf(a);
  await forgetPdf(a);
  await expect(prepared).rejects.toThrow('cancelled');
  await vi.advanceTimersByTimeAsync(0);
  expect(calls()).toEqual([]);
});

it('keeps queued imports behind a Download while PDFKit drains a deleted import', async () => {
  const finish = delayFirst();
  const deleted = prepareImportedPdf(a);
  const next = prepareImportedPdf(b);
  await vi.advanceTimersByTimeAsync(0);
  await forgetPdf(a);
  await vi.advanceTimersByTimeAsync(0);
  await readPdfPlan(c);
  expect(calls()).toEqual([a, c]);
  const cancelled = expect(deleted).rejects.toThrow('cancelled');
  await finish();
  await cancelled;
  await vi.advanceTimersByTimeAsync(0);
  await next;
  expect(calls()).toEqual([a, c, b]);
});

it('keeps an extraction needed by a foreground consumer after a Library row goes away', async () => {
  const finish = delayFirst();
  const row = await mount(a);
  const reading = loadPdf(a);
  await row.leave();
  await finish();
  expect((await reading).blocks).toHaveLength(2);
  expect(calls()).toEqual([a]);
});

it('skips layout after the only PdfView detaches and allows a later visit', async () => {
  const finish = delayFirst();
  const view = await mount(a, true);
  await view.leave();
  await finish();
  expect(buildSdtPdfLayout).not.toHaveBeenCalled();
  expect((await loadPdf(a)).blocks).toHaveLength(2);
  expect(calls()).toEqual([a, a]);
});

it.each(['invalid', 'rejected'])('%s extraction releases the next row and permits retry', async failure => {
  const finish = delayFirst();
  if (failure === 'rejected') extract.mockRejectedValueOnce(new Error('Unavailable'));
  else extract.mockResolvedValueOnce('bad JSON');
  await mount(a);
  const failed = await mount(b);
  const other = await mount(c);
  await finish();
  expect(failed.value()).toBe('null');
  expect(other.value()).toBe('50');
  await failed.leave();
  expect((await mount(b)).value()).toBe('50');
  expect(calls()).toEqual([a, b, c, b]);
});

it('forgets a waiting row before a new copy of its Document is opened', async () => {
  const finish = delayFirst();
  await mount(a);
  const old = await mount(b);
  forgetPdf(b);
  const fresh = await loadPdf(b);
  await finish();
  expect(calls()).toEqual([a, b]);
  expect(old.value()).toBe('null');
  expect(fresh.blocks).toHaveLength(2);
});

it('lets a new view join a running extraction without resurrecting the old view', async () => {
  const finish = delayFirst();
  const old = await mount(a, true);
  await old.leave();
  const row = await mount(a);
  await finish();
  expect(row.value()).toBe('50');
  expect(calls()).toEqual([a]);
  expect(buildSdtPdfLayout).toHaveBeenCalledOnce();
});

it('an invalidated reply cannot publish a layout after removal and immediate reimport', async () => {
  const finish = delayFirst();
  const old = await mount(a);
  forgetPdf(a);
  const next = await mount(a);
  await finish('invalid');
  expect(next.value()).toBe('50');
  expect(old.value()).toBe('null');
  expect(calls()).toEqual([a, a]);
  expect(buildSdtPdfLayout).toHaveBeenCalledOnce();
});

it('reuses a verified result on return but checks a new position even with the same Stamp (#709)', async () => {
  for (const id of [a, b, a, b, b]) {
    const row = await mount(id);
    expect(row.value()).toBe('50');
    await row.leave();
  }
  expect(calls()).toEqual([a, b]);
  const changed = readingPositionAt(createLocator('pdf', 'pdf:1:0:0'), text, 0, text.length, position.stamp);
  const current = await mount(a, false, changed);
  expect(current.value()).toBe('0');
  await current.update(null);
  expect(current.value()).toBe('null');
  await current.update(position);
  expect(current.value()).toBe('50');
  const stale = readingPositionAt(position.locator, 'Gone.', 0, 5, position.stamp);
  await current.update(stale);
  expect(current.value()).toBe('null');
});

it('keeps a foreground layout available while other Library rows are measured', async () => {
  const view = await mount(a, true);
  const open = await loadPdf(a);
  expect((await mount(b)).value()).toBe('50');
  expect(await loadPdf(a)).toBe(open);
  expect(calls()).toEqual([a, b]);
  await view.leave();
  expect((await mount(c)).value()).toBe('50');
  await loadPdf(c);
  expect(calls()).toEqual([a, b, c]);
});

it('clears a verified percentage when the Document is removed and retries after refusal', async () => {
  const original = await mount(a);
  expect(original.value()).toBe('50');
  await original.leave();
  forgetPdf(a);
  extract.mockRejectedValueOnce(new Error('File unavailable'));
  const failed = await mount(a);
  expect(failed.value()).toBe('null');
  await failed.leave();
  expect((await mount(a)).value()).toBe('50');
  expect(calls()).toEqual([a, a, a]);
});

it('matches the first render by Document and exact position, including 0% and late replies (#761)', async () => {
  const start = readingPositionAt(createLocator('pdf', 'pdf:1:0:0'), text, 0, text.length, position.stamp);
  const old = await mount(a);
  expect(old.value()).toBe('50');
  await old.leave();
  const zero = await mount(b, false, start);
  expect(zero.value()).toBe('0');
  await zero.leave();

  const finish = delayFirst();
  let row!: ReactTestRenderer;
  await act(async () => { row = create(createElement(Row, { id: c, saved: position })); mounted.add(row); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); await vi.dynamicImportSettled(); });
  expect(calls()).toEqual([a, b, c]);
  expect(row.toJSON()).toBe('null');
  async function show(id: DocumentId, saved: typeof position | null) {
    await act(async () => { row.update(createElement(Row, { id, saved })); });
    return row.toJSON();
  }
  expect(await show(a, position)).toBe('50');
  expect(await show(b, start)).toBe('0');
  await finish();
  expect(row.toJSON()).toBe('0');
  expect(await show(b, null)).toBe('null');
  expect(await show(b, position)).toBe('null');
  await act(async () => { await vi.advanceTimersByTimeAsync(0); await vi.dynamicImportSettled(); });
  expect(row.toJSON()).toBe('50');
  expect(await show(a, start)).toBe('null');
  expect(await show(c, position)).toBe('null');
});

it('asks for the same persistent extraction after the app restarts and discards it on removal (#740)', async () => {
  const sources = new Map<string, string>();
  const extractCached = vi.fn(async (uri: string, id: string) => {
    const saved = sources.get(id);
    if (saved !== undefined) return saved;
    const source = await extract(uri);
    sources.set(id, source);
    return source;
  });
  const forgetExtraction = vi.fn(async (id: string) => { sources.delete(id); });
  const expo = await import('expo');
  const module = vi.spyOn(expo, 'requireNativeModule').mockReturnValue({ extract, extractCached, forgetExtraction, readSdt: async () => sdtFixture(JSON.parse(json)) });
  try {
    const first = await loadPdf(c);
    vi.resetModules();
    const restarted = await import('../../src/app/pdf');
    const reopened = await restarted.loadPdf(c);
    expect(reopened.blocks).toEqual(first.blocks);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(extractCached).toHaveBeenCalledWith(c, c);
    await restarted.forgetPdf(c);
    await restarted.loadPdf(c);
    expect(extract).toHaveBeenCalledTimes(2);
  } finally {
    module.mockRestore();
  }
});
