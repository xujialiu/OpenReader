import { sdtFixture } from './pdf-sdt-fixture';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { asDocumentId, createLocator, readingPositionAt } from '../../src/core/document';
import { useReadingPercentage } from '../../src/app/document-progress';
import { forgetPdf, loadPdf, readPdfPage } from '../../src/app/pdf';
import PdfView from '../../src/app/pdf-view';
import { PdfReader } from '../../src/renderer/pdf-reader';

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(), full: false, extract: vi.fn(), readSdt: vi.fn(),
  source: JSON.stringify({
    outline: [],
    pages: Array.from({ length: 15 }, (_, index) => ({
      text: 'An entry.', label: String(index + 1), width: 200, height: 300,
      lines: [{ start: 0, end: 9, x: 20, y: 120, width: 60, height: 10 }],
    })),
  }),
}));
vi.mock('../../src/app/library', () => ({ documentFile: () => ({ uri: 'file:///fixture.pdf' }) }));
vi.mock('../../modules/open-reader-offline', () => ({
  offlineNative: {
    writeJson(uri: string, value: string) {
      if (disk.full) throw new Error('Full');
      disk.files.set(uri, value);
    },
  },
}));
vi.mock('react-native', () => ({ Button: 'Button', View: 'View' }));
vi.mock('expo', () => ({
  requireNativeView: () => 'NativePage',
  requireNativeModule: () => ({ extractCached: disk.extract, readSdt: disk.readSdt, forgetExtraction: vi.fn() }),
}));
vi.mock('expo-file-system', () => ({
  Paths: { document: 'file:///fixture' },
  File: class {
    uri: string;
    constructor(parent: string, name: string) { this.uri = parent + '/' + name; }
    get exists() { return disk.files.has(this.uri); }
    textSync() { return disk.files.get(this.uri); }
    writeSync(value: string) {
      disk.files.set(this.uri, disk.full ? value.slice(0, 1) : value);
      if (disk.full) throw new Error('Full');
    }
    delete() { disk.files.delete(this.uri); }
  },
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const id = asDocumentId('sha256:' + 'b'.repeat(64))!;
const other = asDocumentId('sha256:' + 'c'.repeat(64))!;
const open = new Set<ReactTestRenderer>();

async function mount(document = id) {
  let tree!: ReactTestRenderer;
  const ready = vi.fn();
  const onPage = vi.fn();
  const props = {
    id: document, uri: 'file:///fixture.pdf', reader: new PdfReader(), receive: vi.fn(), opened: vi.fn(),
    ready, onPage, onSkip: vi.fn(), error: vi.fn(),
  };
  await act(async () => {
    tree = create(createElement(PdfView, props), { createNodeMock: () => ({ command: async () => {} }) });
    open.add(tree);
  });
  const page = tree.root.find(node => typeof node.type === 'string' && !!node.props.onPdfEvent);
  const send = (index: number, kind = 'page') => page.props.onPdfEvent({ nativeEvent: { kind, page: index } });
  await act(async () => {
    send(0, 'ready');
    // The first cache miss also imports the SDT builder. Native ready can win.
    await vi.dynamicImportSettled();
  });
  expect(ready).toHaveBeenCalledOnce();
  return {
    initial: onPage.mock.calls[0][0] as number,
    go: send,
    close: async () => { await act(async () => { tree.unmount(); open.delete(tree); }); },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  disk.files.clear();
  disk.full = false;
  disk.extract.mockReset().mockResolvedValue(disk.source);
  disk.readSdt.mockReset().mockResolvedValue(sdtFixture(JSON.parse(disk.source)));
});
afterEach(async () => {
  await act(async () => { for (const tree of open) tree.unmount(); });
  open.clear();
  forgetPdf(id);
  forgetPdf(other);
  vi.useRealTimers();
});

it('discards both a delayed save and cleanup after deletion (#677)', async () => {
  const first = await mount();
  first.go(5);
  forgetPdf(id);
  vi.advanceTimersByTime(400);
  expect(disk.files.size).toBe(0);
  await first.close();
  expect(disk.files.size).toBe(0);
  expect((await mount()).initial).toBe(0);
});

it.each([true, false])('the later view wins when the original unmounts last, reimport = %s', async reimport => {
  const first = await mount();
  first.go(3);
  if (reimport) forgetPdf(id);
  const second = await mount();
  second.go(7);
  await second.close();
  expect(readPdfPage(id)).toBe(7);
  await first.close();
  expect((await mount()).initial).toBe(7);
});

it('saves each PDF independently, including leaving before the timer', async () => {
  const first = await mount();
  first.go(3);
  first.go(5);
  const second = await mount(other);
  second.go(7);
  await second.close();
  vi.advanceTimersByTime(400);
  expect(readPdfPage(id)).toBe(5);
  expect(readPdfPage(other)).toBe(7);
  forgetPdf(other);
  first.go(9);
  await first.close();
  expect((await mount()).initial).toBe(9);
  expect(readPdfPage(other)).toBe(0);
});

it('a refused save preserves the last page and allows a retry on leave', async () => {
  const first = await mount();
  first.go(7);
  vi.advanceTimersByTime(400);
  disk.full = true;
  first.go(12);
  vi.advanceTimersByTime(400);
  expect(readPdfPage(id)).toBe(7);
  disk.full = false;
  await first.close();
  expect((await mount()).initial).toBe(12);
});

it('a late extraction after removal cannot overwrite a fresh layout or Reading Progress (#639)', async () => {
  let finish!: (text: string) => void;
  disk.extract.mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; }));
  const position = (page: number) => readingPositionAt(createLocator('pdf', 'pdf:1:' + page + ':0'),
    'An entry.', 0, 9, { at: page + 1, device: 'tablet' });
  function Result(_props: { value: number | null }) { return null; }
  function Row({ saved }: { saved: ReturnType<typeof position> }) {
    const value = useReadingPercentage(id, saved);
    return createElement(Result, { value });
  }
  async function show(page: number) {
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(createElement(Row, { saved: position(page) })); open.add(tree); });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
      await vi.dynamicImportSettled();
    });
    return tree;
  }
  const old = await show(3);
  expect(disk.extract).toHaveBeenCalledOnce();
  expect(old.root.findByType(Result).props.value).toBeNull();
  await act(async () => { old.unmount(); open.delete(old); });
  forgetPdf(id);
  const next = await show(9);
  expect(next.root.findByType(Result).props.value).toBe(60);
  const fresh = await loadPdf(id);
  await act(async () => { finish(JSON.stringify({ outline: [], pages: [] })); });
  expect(next.root.findByType(Result).props.value).toBe(60);
  expect(await loadPdf(id)).toBe(fresh);
  expect(disk.extract).toHaveBeenCalledTimes(2);
});

it.each(['-1', '1.5', 'invalid', '15'])('falls back to the first page for a stale saved index %s', async value => {
  disk.files.set('file:///fixture/pdf-page-' + id.slice(7), value);
  expect((await mount()).initial).toBe(0);
});

it('keeps original-page selection during failed preparation and retries in the same view', async () => {
  let reject!: (error: Error) => void;
  disk.readSdt.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
  const pdf = new PdfReader();
  pdf.send({ kind: 'bar', coveredPx: 43, reservedPx: 43 });
  const ready = vi.fn(), receive = vi.fn(), onPage = vi.fn();
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(createElement(PdfView, { id, uri: 'file:///fixture.pdf', reader: pdf, ready, receive, onPage,
      opened: vi.fn(), error: vi.fn(), onSkip: vi.fn() }), { createNodeMock: () => ({ command: async () => {} }) });
    open.add(tree);
  });
  const event = (nativeEvent: object) => tree.root.find(n => !!n.props.onPdfEvent).props.onPdfEvent({ nativeEvent });
  await act(async () => { event({ kind: 'ready', page: 0 }); });
  const select = () => event({ kind: 'selection', ranges: [{ page: 3, start: 0, end: 8 }], top: 24, bottom: 40 });
  await act(async () => { event({ kind: 'browse' }); event({ kind: 'page', page: 3 }); select(); });
  expect(receive).toHaveBeenCalledWith(expect.objectContaining({ text: 'An entry' }));
  await act(async () => { reject(new Error('Worker unavailable')); });
  expect(ready).not.toHaveBeenCalled();
  receive.mockClear();
  select();
  expect(receive).toHaveBeenCalledWith(expect.objectContaining({ text: 'An entry' }));
  const retry = tree.root.findByProps({ title: 'Retry PDF preparation' });
  // The error action takes a row of its own so the original stays readable.
  const insets = () => tree.root.find(n => !!n.props.onPdfEvent).props.initialInsets;
  expect(insets().top).toBe(0);
  expect(retry.parent?.props.style).toMatchObject({ alignItems: 'center', paddingTop: 43 });
  expect(retry.parent?.props.style.position).toBeUndefined();
  await act(async () => { retry.props.onPress(); });
  expect(ready).toHaveBeenCalledOnce();
  expect(insets().top).toBe(43);
  expect(disk.readSdt).toHaveBeenCalledTimes(2);
  expect(onPage).toHaveBeenLastCalledWith(3);
  expect(tree.root.findAllByProps({ title: 'Retry PDF preparation' })).toEqual([]);
});
