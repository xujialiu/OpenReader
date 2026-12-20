import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { asDocumentId } from '../../src/core/document';
import { forgetPdf, readPdfPage } from '../../src/app/pdf';
import PdfView from '../../src/app/pdf-view';
import { PdfReader } from '../../src/renderer/pdf-reader';

const disk = vi.hoisted(() => ({
  files: new Map<string, string>(), full: false,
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
vi.mock('expo', () => ({
  requireNativeView: () => 'NativePage',
  requireNativeModule: () => ({ extract: async () => disk.source }),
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
  await act(async () => { send(0, 'ready'); });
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
