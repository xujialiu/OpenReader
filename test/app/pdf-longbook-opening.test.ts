import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PdfView from '../../src/app/pdf-view';
import { DEFAULT_SETTINGS } from '../../src/app/settings';
import { useReading, type Reading } from '../../src/app/use-reading';
import { asDocumentId, createLocator, readingPlaceAt, type ReadingPlace } from '../../src/core/document';
import { buildPdfLayout } from '../../src/core/document/pdf-layout';
import { PdfReader, type PdfEvent } from '../../src/renderer/pdf-reader';

const native = vi.hoisted(() => ({
  load: vi.fn(), read: vi.fn(), save: vi.fn(), close: vi.fn(),
}));
vi.mock('expo', () => ({ requireNativeView: () => 'NativePage' }));
vi.mock('../../src/app/pdf', () => ({
  readPdfPage: native.read, loadPdf: native.load,
  openPdfPageWriter: () => ({ save: native.save, close: native.close }),
}));
vi.mock('react-native', () => ({ useColorScheme: () => 'light' }));
vi.mock('@epubjs-react-native/core', () => ({
  useReader: () => ({ injectJavascript() {}, goToLocation() {}, changeTheme() {} }),
}));
vi.mock('../../src/playback', () => ({ createPlaybackEngine: vi.fn() }));
vi.mock('../../src/offline/runtime', () => ({
  hasSavedVoice: () => false, inventoryReady: () => true, offlineProvider: vi.fn(),
}));
vi.mock('../../src/now-playing', () => ({ lockScreenPosition() {}, restateNowPlaying() {} }));
vi.mock('../../src/app/body-text-sizes', () => ({ readBodyTextSize: () => 16, writeBodyTextSize() {} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const layout = buildPdfLayout({
  pages: ['First day.', 'Second day.', 'Third day.', 'Last day.'].map(text => ({
    text, width: 500, height: 650, label: '', lines: [{ start: 0, end: text.length, x: 40, y: 90, width: 80, height: 10 }],
  })),
  outline: [],
});
const saved = (text = 'Second day.') =>
  readingPlaceAt(createLocator('pdf', 'pdf:1:1:0'), text, 0, text.length);
let tree: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(async () => {
  await act(async () => { tree?.unmount(); });
  tree = undefined;
  vi.useRealTimers();
});

async function show(page: number, resume: ReadingPlace | null = null, letter = 'c') {
  const id = asDocumentId('sha256:' + letter.repeat(64))!;
  let resolve!: (data: typeof layout) => void;
  native.read.mockReturnValue(page);
  native.load.mockReturnValue(new Promise(done => { resolve = done; }));
  const pdf = new PdfReader();
  const ready = vi.fn(), onPage = vi.fn(), error = vi.fn();
  const commands: { kind: string; page?: number; follow?: boolean }[] = [];
  let reading!: Reading;
  let adopted = false;
  function Probe() {
    reading = useReading(DEFAULT_SETTINGS, { hasKey: false, writtenAt: 0 }, resume, id,
      undefined, undefined, undefined, undefined, undefined, pdf);
    const props = {
      id, reader: pdf, uri: id, ready, onPage, error, onSkip: vi.fn(),
      opened: reading.opened, receive: reading.bridge.readerProps.onWebViewMessage, hasPosition: !!resume || adopted,
    };
    return createElement(PdfView, props);
  }
  const screen = () => createElement(Probe, { key: id });
  await act(async () => {
    if (tree) tree.update(screen());
    else tree = create(screen(), { createNodeMock: () => ({ command: async (json: string) => { commands.push(JSON.parse(json)); } }) });
  });
  const view = tree!.root.find(node => !!node.props.onPdfEvent);
  const receive = view.props.onPdfEvent;
  const event = (nativeEvent: PdfEvent) => act(async () => { receive({ nativeEvent }); });
  return {
    onPage, ready, error, commands, event,
    go: () => commands.filter(c => c.kind === 'go'),
    get initialPage() { return view.props.initialPage; },
    get status() { return reading.status; },
    load: () => act(async () => { resolve(layout); }),
    adopt: () => act(async () => {
      adopted = true;
      reading.resumeAt(saved());
      tree!.update(screen());
    }),
  };
}

it.each([true, false])('opens at the browsing page once with native first = %s (#713)', async nativeFirst => {
  const p = await show(3);
  expect(p.initialPage).toBe(3);
  if (!nativeFirst) await p.load();
  await p.event({ kind: 'ready', page: 3 });
  if (nativeFirst) await p.load();
  await p.event({ kind: 'ready', page: 3 });
  expect(p.ready).toHaveBeenCalledOnce();
  expect(p.go()).toEqual([]);
  expect(p.onPage).toHaveBeenCalledWith(3);
  expect(p.status.following).toBe(true);
});

it('keeps a drag within the opening page and the new page that follows it', async () => {
  const p = await show(2);
  await p.event({ kind: 'ready', page: 2 });
  await p.event({ kind: 'browse' });
  vi.advanceTimersByTime(300);
  expect(native.save).toHaveBeenLastCalledWith(2);
  await p.event({ kind: 'page', page: 3 });
  await p.load();
  expect(p.status.following).toBe(false);
  expect(p.go()).toEqual([]);
  expect(p.onPage).toHaveBeenLastCalledWith(3);
});

it('does not write a cover on interruption or use the old response for another book', async () => {
  const old = await show(3);
  await old.event({ kind: 'ready', page: 3 });
  const next = await show(1, null, 'a');
  expect(native.close).toHaveBeenCalledWith(null);
  expect(next.initialPage).toBe(1);
  await old.event({ kind: 'page', page: 0 });
  await old.load();
  vi.advanceTimersByTime(300);
  expect(native.save).not.toHaveBeenCalled();
  expect(old.ready).not.toHaveBeenCalled();
  await next.event({ kind: 'ready', page: 1 });
  await next.load();
  expect(next.onPage).toHaveBeenCalledWith(1);
});

it.each(['saved', 'adopted'])('gives the %s position precedence without a trip to the local page', async kind => {
  const p = await show(3, kind === 'saved' ? saved() : null);
  if (kind === 'adopted') await p.adopt();
  expect(p.initialPage).toBe(0);
  await p.event({ kind: 'ready', page: 0 });
  await p.load();
  expect(p.status.utterance).toBe(1);
  expect(p.go()).toEqual([]);
  expect(p.commands).toContainEqual(expect.objectContaining({ kind: 'paint', follow: true }));
});

it('keeps the page as a fallback after a failed quotation, including with an older native view', async () => {
  const p = await show(3, saved('Other words.'));
  await p.event({ kind: 'ready', page: 0 });
  await p.load();
  expect(p.go()).toEqual([{ kind: 'go', page: 3 }]);
});

it('keeps a newer gesture when Sync adopts a sentence during extraction', async () => {
  const p = await show(2);
  await p.event({ kind: 'ready', page: 2 });
  await p.event({ kind: 'browse' });
  await p.event({ kind: 'page', page: 3 });
  await p.adopt();
  await p.load();
  expect(p.status.utterance).toBe(1);
  expect(p.go()).toEqual([]);
  expect(p.status.following).toBe(false);
  expect(p.onPage).toHaveBeenLastCalledWith(3);
});

it('accepts the cover when the canvas rejects an out-of-range local page', async () => {
  const p = await show(4);
  await p.event({ kind: 'ready', page: 0 });
  await p.load();
  expect(p.go()).toEqual([]);
  expect(p.onPage).toHaveBeenLastCalledWith(0);
});

it('reports the verified opening page even when native will not send a page change', async () => {
  const first = readingPlaceAt(createLocator('pdf', 'pdf:1:0:0'), 'First day.', 0, 10);
  const p = await show(3, first);
  await p.event({ kind: 'ready', page: 0 });
  await p.load();
  expect(p.status.utterance).toBe(0);
  expect(p.go()).toEqual([]);
  expect(p.onPage).toHaveBeenCalledExactlyOnceWith(0);
  vi.advanceTimersByTime(300);
  expect(native.save).toHaveBeenLastCalledWith(0);
});

it('reveals a verified Sync adoption made after native readiness', async () => {
  const p = await show(2);
  await p.event({ kind: 'ready', page: 2 });
  await p.adopt();
  await p.load();
  expect(p.status.utterance).toBe(1);
  expect(p.go()).toEqual([]);
  expect(p.commands).toContainEqual(expect.objectContaining({ kind: 'paint', follow: true }));
  expect(p.onPage).toHaveBeenLastCalledWith(1);
});

it('replays a tap on the early opening page without a late jump', async () => {
  const p = await show(2);
  await p.event({ kind: 'ready', page: 2 });
  await p.event({ kind: 'tap', page: 2, offset: 1, x: 50, y: 85 });
  await p.load();
  expect(p.status.utterance).toBe(2);
  expect(p.go()).toEqual([]);
});
