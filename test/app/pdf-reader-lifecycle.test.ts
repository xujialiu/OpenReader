import { createElement } from 'react';
import { Segmenter as GraphemeSegmenter } from 'unicode-segmenter/intl-adapter';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import { useReading, type Reading } from '../../src/app/use-reading';
import PdfView from '../../src/app/pdf-view';
import { createLocator, readingPlaceAt, readLocator, type DocumentId, type ReadingPlace } from '../../src/core/document';
import type { PdfLayout } from '../../src/core/document/pdf';
import { pdfNarration } from '../../src/core/document/pdf-narration';
import { pdfReadingPlace } from '../../src/core/document/pdf-position';
import { buildSdtPdfLayout } from '../../src/core/document/pdf-sdt';
import { sdtFixture } from './pdf-sdt-fixture';
import { nativePdfTaps } from './pdf-native-taps';
import { buildPdfLayout } from '../../src/core/document/pdf-layout';
import { PdfReader, type PdfEvent } from '../../src/renderer/pdf-reader';

const probe = vi.hoisted(() => ({
  load: vi.fn<(id: DocumentId, options: { original(source: PdfLayout['source']): void }) => Promise<PdfLayout>>(),
  read: vi.fn(() => 0),
  native: vi.fn(),
  starts: [] as number[],
  cue: (_: number) => {},
}));
vi.mock('expo', () => ({ requireNativeView: () => 'NativePage', requireNativeModule: probe.native }));
vi.mock('react-native', () => ({ Button: 'Button', View: 'View', useColorScheme: () => 'light' }));
vi.mock('@epubjs-react-native/core', () => ({ useReader: () => ({ injectJavascript() {}, goToLocation() {}, changeTheme() {} }) }));
vi.mock('../../src/app/pdf', () => ({
  loadPdf: probe.load, readPdfPage: probe.read, keepPdfPage() {},
  openPdfPageWriter: () => ({ save() {}, close() {} }),
}));
vi.mock('../../src/playback', async () => ({
  ...(await vi.importActual<typeof import('../../src/playback/navigation')>('../../src/playback/navigation')),
  createPlaybackEngine: ({ clock }: { clock: { onClip(cue: unknown): void } }) => {
    let playing = false;
    probe.cue = utterance => clock.onClip({ utterance, duration: 1, words: null, rate: 1 });
    return {
      load(_: unknown, from: number) { probe.starts.push(from); },
      play() { playing = true; }, pause() { playing = false; },
      seek() {}, stopAfter() {}, cancelVoiceSwitch() {}, dispose: async () => {},
      snapshot: () => ({ playing, utterance: 0, rate: 1, queued: 0, fetching: 0 }),
    };
  },
}));
vi.mock('../../src/offline/runtime', () => ({
  hasSavedVoice: () => false, inventoryReady: () => true,
  offlineProvider: () => ({ capabilities: { wordTimestamps: false } }),
}));
vi.mock('../../src/now-playing', () => ({ lockScreenPosition() {}, restateNowPlaying() {} }));
vi.mock('../../src/app/body-text-sizes', () => ({ readBodyTextSize: () => 16, writeBodyTextSize() {} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const id = ('sha256:' + 'c'.repeat(64)) as DocumentId;
const settings: AppSettings = { ...DEFAULT_SETTINGS, provider: 'local', enabledProviders: ['local'], voice: 'test' };
const layout = buildPdfLayout({
  pages: ['First sentence.', '', 'Third page.', 'Another sentence begins', 'on the last page. More prose.', ''].map(text => ({
    text, width: 500, height: 600, label: '', lines: text ?
      [{ start: 0, end: text.length, x: 50, y: 80, width: 380, height: 12 }] : [],
  })),
  outline: [{ title: 'Later', depth: 0, page: 2 }],
});

let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => { tree?.unmount(); });
  tree = undefined;
  probe.starts.length = 0;
  vi.useRealTimers();
});

async function mount(initial = 0, resume: ReadingPlace | null = null, doubleTapToChooseSentence = false) {
  const pdf = new PdfReader();
  const ready = vi.fn(), error = vi.fn(), onPage = vi.fn(), onSkip = vi.fn(), pointed = vi.fn();
  const commands: { kind: string; page?: number; follow?: boolean }[] = [];
  const view = { command: async (json: string) => { commands.push(JSON.parse(json)); } };
  let resolve!: (layout: PdfLayout) => void;
  probe.read.mockReturnValue(initial);
  probe.load.mockReturnValue(new Promise(done => { resolve = done; }));
  let reading!: Reading;
  function Probe() {
    reading = useReading({ ...settings, doubleTapToChooseSentence }, { hasKey: false, writtenAt: 0 }, resume, id,
      undefined, undefined, undefined, pointed, undefined, pdf);
    return createElement(PdfView, {
      reader: pdf, id, uri: 'file:///sample.pdf', ready, error, onPage, onSkip,
      opened: reading.opened, receive: reading.bridge.readerProps.onWebViewMessage,
    });
  }
  await act(async () => { tree = create(createElement(Probe), { createNodeMock: () => view }); });
  const native = tree!.root.find(node => !!node.props.onPdfEvent).props.onPdfEvent;
  const original = probe.load.mock.calls.at(-1)![1].original;
  return {
    ready, error, onPage, onSkip, pointed, commands,
    original: () => act(async () => { original(layout.source); }),
    event: (nativeEvent: PdfEvent) => act(async () => { native({ nativeEvent }); }),
    load: (data = layout) => act(async () => { resolve(data); }),
    press: (action: (reading: Reading) => void) => act(async () => { action(reading); }),
    get status() { return reading.status; },
  };
}

describe('PDF Reader and Reading', () => {
  it('waits for Pause before moving to a late desktop sentence and lets subsequent speech win', async () => {
    const p = await mount();
    await p.load();
    await p.event({ kind: 'ready', page: 0 });
    await p.press(r => r.play());
    await p.press(r => {
      probe.cue(0);
      expect(r.resumeAt(readingPlaceAt(createLocator('pdf', 'pdf:page:2'), 'Third page.', 0, 11))).toBe(false);
    });
    expect(p.status.utterance).toBe(0);
    await p.press(r => r.pause());
    expect(p.status.utterance).toBe(1);
    await p.press(r => r.play());
    await p.press(r => {
      probe.cue(1);
      expect(r.readingPosition()).toBeNull();
      expect(r.resumeAt(readingPlaceAt(createLocator('pdf', 'pdf:page:0'), 'First sentence.', 0, 15))).toBe(false);
      probe.cue(2);
    });
    await p.press(r => r.pause());
    expect(p.status.utterance).toBe(2);
    await p.press(r => expect(r.readingPosition()?.anchor.exact).toContain('Another sentence'));
  });

  it('starts at the complete local sentence and does not re-stamp the desktop fragment on the first cue', async () => {
    const remote = readingPlaceAt(createLocator('pdf', 'pdf:page:4'), 'on the last page.', 0, 17);
    const p = await mount(0, remote);
    await p.load();
    await p.event({ kind: 'ready', page: 0 });
    expect(p.status.utterance).toBe(2);
    await p.press(r => r.play());
    expect(probe.starts).toEqual([2]);
    await p.press(r => {
      probe.cue(2);
      expect(r.readingPosition()).toBeNull();
      probe.cue(3);
      expect(r.readingPosition()?.anchor.exact).toBe('More prose.');
    });
  });

  it('reports a missing desktop passage and leaves its Stamp alone on a fallback Play', async () => {
    const remote = readingPlaceAt(createLocator('pdf', 'pdf:page:1'), 'Third page.', 0, 11);
    const p = await mount(2, remote);
    await p.load();
    await p.event({ kind: 'ready', page: 0 });
    expect(p.status.resumeNeedsAttention).toBe(true);
    expect(p.status.utterance).toBeNull();
    await p.press(r => r.play());
    expect(probe.starts).toEqual([1]);
    await p.press(r => {
      probe.cue(1);
      expect(r.readingPosition()).toBeNull();
      probe.cue(2);
      expect(r.readingPosition()?.anchor.exact).toBe('Another sentence begins on the last page.');
    });
  });

  it('saves the physical start page of a new sentence within a continued SDT Block', async () => {
    const source = { ...layout.source, pages: layout.source.pages.map((page, i) => i !== 3 ? page :
      { ...page, text: 'Another sentence ended.' }) };
    const data = buildSdtPdfLayout(source, JSON.parse(sdtFixture(source, [[2, 3]])));
    const p = await mount();
    await p.load(data);
    await p.event({ kind: 'ready', page: 0 });
    const sentences = pdfNarration(data.blocks, data.language);
    const at = sentences.findIndex(u => u.text === 'More prose.');
    expect(at).toBeGreaterThan(0);
    expect(data.blocks[sentences[at].spans[0].block].cfi).toContain(':3:');
    await p.press(r => r.play());
    await p.press(r => {
      probe.cue(at);
      expect(readLocator(r.readingPosition()!.locator, 'pdf')).toBe('pdf:page:4');
    });
  });

  it('waits for the verified PDF sentence on Play without revealing the local fallback first (#766)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const p = await mount(4, moved);
    await p.load(longBook());
    await p.event({ kind: 'ready', page: 0 });
    await p.press(r => r.play());
    expect(probe.starts).toEqual([]);
    expect(p.status.buffering).toBe(true);
    expect(p.onPage).not.toHaveBeenCalled();
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(probe.starts).toEqual([1]);
    expect(p.onPage).toHaveBeenCalledExactlyOnceWith(2);
    expect(p.commands.filter(c => c.kind === 'go')).toEqual([]);
    expect(p.pointed).not.toHaveBeenCalled();
  });

  it.each(['newer Sync', 'tap', 'Browsing', 'Pause'])('respects %s during a whole-PDF search (#766)', async action => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const p = await mount(4, moved);
    await p.event({ kind: 'ready', page: 0 });
    await p.load(longBook());
    expect(p.status.utterance).toBeNull();
    if (action === 'newer Sync') {
      await p.press(r => { r.resumeAt(readingPlaceAt(createLocator('pdf', 'pdf:1:0:0'), 'First sentence.', 0, 15)); });
    } else if (action === 'tap') {
      await p.event({ kind: 'tap', page: 0, offset: 5, x: 60, y: 84 });
    } else if (action === 'Browsing') {
      await p.event({ kind: 'browse' });
      await p.event({ kind: 'page', page: 3 });
    } else {
      await p.press(r => r.play());
      await p.press(r => r.pause());
    }
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(probe.starts).toEqual([]);
    expect(p.status.utterance).toBe(action === 'tap' || action === 'newer Sync' ? 0 : 1);
    expect(p.pointed).toHaveBeenCalledTimes(action === 'tap' ? 1 : 0);
    expect(p.commands.filter(c => c.kind === 'go')).toEqual([]);
    if (action === 'Browsing') {
      expect(p.status.following).toBe(false);
      expect(p.onPage).toHaveBeenLastCalledWith(3);
      expect(p.onPage).not.toHaveBeenCalledWith(2);
      expect(p.commands.at(-1)).toMatchObject({ kind: 'paint', follow: false });
    }
  });

  it('does not let a delayed miss override a drag within the opening page (#766)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const p = await mount(4, missing);
    await p.event({ kind: 'ready', page: 0 });
    await p.load(longBook());
    await p.event({ kind: 'browse' });
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(p.commands.filter(c => c.kind === 'go')).toEqual([]);
    await p.press(r => r.play());
    expect(probe.starts).toEqual([0]);
  });

  it('accepts Back while looking for a moved sentence without saving or painting a late position (#766)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const p = await mount(4, moved);
    await p.event({ kind: 'ready', page: 0 });
    await p.load(longBook());
    expect(p.onPage).not.toHaveBeenCalled();
    expect(p.status.utterance).toBeNull();
    await act(async () => { tree!.unmount(); tree = undefined; });
    const count = p.commands.length;
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(p.commands).toHaveLength(count);
    expect(p.onPage).not.toHaveBeenCalled();
    expect(p.pointed).not.toHaveBeenCalled();
    expect(probe.starts).toEqual([]);
  });

  it('retains the page reached before text extraction', async () => {
    const p = await mount(2);
    await p.event({ kind: 'ready', page: 0 });
    await p.event({ kind: 'browse' });
    await p.event({ kind: 'page', page: 4 });
    await p.load();
    await p.press(r => r.play());
    expect(probe.starts).toEqual([2]);
    expect(p.commands.filter(c => c.kind === 'go')).toEqual([]);
    expect(p.onPage).toHaveBeenLastCalledWith(4);
  });

  it('keeps a tap before text extraction', async () => {
    const p = await mount();
    await p.event({ kind: 'ready', page: 0 });
    await p.event({ kind: 'page', page: 4 });
    await p.event({ kind: 'tap', page: 4, offset: 20, x: 60, y: 84 });
    await p.load();
    expect(p.status.utterance).toBe(3);
  });

  const early = { kind: 'selection' as const, ranges: [{ page: 0, start: 0, end: 5 }], top: 12, bottom: 28 };

  it.each(['absent', 'grapheme-only'] as const)('asks the PDF module for word boundaries with %s JS segmentation (#1011)', async capability => {
    const text = '学习语言，知识';
    const p = await mount();
    const selected = vi.fn();
    await p.press(r => { r.bridge.setLookupEnabled(true); r.bridge.onSelection(selected); });
    await p.load(buildPdfLayout({ outline: [], pages: [{ text, label: '', width: 500, height: 600,
      lines: [{ start: 0, end: text.length, x: 50, y: 80, width: 140, height: 12 }] }] }));
    await p.event({ kind: 'ready', page: 0 });
    const multipleLookupWords = vi.fn((passage: string) => passage === '学习语言');
    probe.native.mockReturnValue({ multipleLookupWords });
    const choose = (end: number, adjusted = true) => p.event({ ...early, ranges: [{ page: 0, start: 0, end }], adjusted });
    vi.stubGlobal('Intl', Object.create(Intl, { Segmenter: { value: capability === 'absent' ? undefined : GraphemeSegmenter } }));
    try {
      await choose(4, false);
      await choose(2);
      expect(selected.mock.calls.map(([s]) => [s.text, s.multipleWords])).toEqual([['学习语言', true], ['学习', false]]);
      expect(probe.native).toHaveBeenCalledWith('OpenReaderPdf');
      expect(multipleLookupWords.mock.calls).toEqual([['学习语言'], ['学习']]);
      expect(selected.mock.calls[1][0].session).toBe(selected.mock.calls[0][0].session);

      // A missing export in an earlier binary or a failed native call must
      // still deliver the complete passage with its punctuation boundaries.
      probe.native.mockReturnValueOnce({}).mockReturnValueOnce({
        multipleLookupWords() { throw new Error('Native call unavailable'); },
      });
      await choose(text.length);
      await choose(2);
      expect(selected.mock.calls.slice(2).map(([s]) => [s.text, s.multipleWords])).toEqual([[text, true], ['学习', false]]);
    } finally {
      vi.unstubAllGlobals();
      probe.native.mockReset();
    }
  });

  it.each([false, true])('delivers only the latest verified press with original first=%s (#894)', async original => {
    const block = layout.blocks[1];
    const p = await mount(4, readingPlaceAt(createLocator('pdf', block.cfi), block.text, 0, block.text.length));
    const selected = vi.fn();
    await p.press(r => { r.bridge.setLookupEnabled(true); r.bridge.onSelection(selected); });
    await p.event({ kind: 'ready', page: 0 });
    await p.event({ ...early, ranges: [{ page: 0, start: 6, end: 14 }] });
    await p.event(early);
    expect(selected).not.toHaveBeenCalled();
    if (original) {
      await p.original();
      expect(selected).toHaveBeenCalledOnce();
    }
    await p.load();
    expect(selected).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      text: 'First', location: expect.objectContaining({ cfi: 'pdf-selection:1:0.0.5', top: 12, bottom: 28 }),
    }));
    expect(p.status.utterance).toBe(1);
    expect(p.status.following).toBe(false);
    expect(p.commands.filter(c => c.kind === 'paint').at(-1)).toMatchObject({ follow: false });
    expect(p.pointed).not.toHaveBeenCalled();
  });

  it.each(['clear', 'drag', 'close', 'disable', 'Back', 'unprinted'])('discards an early PDF selection after %s (#894)', async action => {
    const p = await mount();
    const selected = vi.fn();
    await p.press(r => { r.bridge.setLookupEnabled(true); r.bridge.onSelection(selected); });
    await p.event({ kind: 'ready', page: 0 });
    await p.event(early);
    if (action === 'clear') await p.event({ ...early, ranges: [] });
    if (action === 'drag') await p.event({ kind: 'browse' });
    if (action === 'close') await p.press(r => r.bridge.closeLookup(false));
    if (action === 'disable') await p.press(r => { r.bridge.setLookupEnabled(false); r.bridge.setLookupEnabled(true); });
    if (action === 'Back') await act(async () => { tree!.unmount(); tree = undefined; });
    const pages = [...layout.source.pages];
    if (action === 'unprinted') pages[0] = { ...pages[0], lines: [], allTextClipped: true };
    await p.load({ ...layout, source: { ...layout.source, pages } });
    expect(selected).not.toHaveBeenCalled();
    expect(p.pointed).not.toHaveBeenCalled();
  });

  it('holds the selected original through SDT attachment without choosing speech on a second tap (#891)', async () => {
    const block = layout.blocks[1];
    const p = await mount(4, readingPlaceAt(createLocator('pdf', block.cfi), block.text, 0, block.text.length));
    await p.press(r => r.bridge.setLookupEnabled(true));
    await p.event({ kind: 'ready', page: 0 });
    await p.original();
    await p.event({ kind: 'selection', ranges: [{ page: 0, start: 0, end: 5 }], top: 5, bottom: 20 });
    await p.load();
    expect(p.commands.filter(c => c.kind === 'paint').at(-1)).toMatchObject({ follow: false });
    await p.event({ kind: 'selection', ranges: [], top: 0, bottom: 0 });
    await p.event({ kind: 'tap', page: 0, offset: 4, x: 60, y: 84 });
    expect(p.pointed).not.toHaveBeenCalled();
    expect(p.status.utterance).toBe(1);
    await p.press(r => r.bridge.closeLookup(false));
    await p.event({ kind: 'tap', page: 0, offset: 4, x: 60, y: 84 });
    expect(p.status.utterance).toBe(0);
  });

  it.each(['original', 'verification'])('uses the visible page after lookup during %s and a missed resume (#891)', async phase => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const p = await mount(4, missing);
    await p.press(r => r.bridge.setLookupEnabled(true));
    await p.event({ kind: 'ready', page: 0 });
    if (phase === 'original') await p.original();
    else await p.load(longBook());
    await p.event({ kind: 'selection', ranges: [{ page: 0, start: 0, end: 5 }], top: 5, bottom: 20 });
    if (phase === 'original') await p.load();
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(p.commands.filter(c => c.kind === 'go')).toEqual([]);
    await p.press(r => r.bridge.closeLookup(false));
    await p.press(r => r.play());
    expect(probe.starts).toEqual([0]);
  });

  it('keeps a drag on the original page while SDT is pending even without a page event (#685)', async () => {
    const p = await mount(4, missing);
    await p.event({ kind: 'ready', page: 0 });
    await p.original();
    await p.event({ kind: 'browse' });
    await p.load();
    expect(p.commands.filter(c => c.kind === 'go')).toEqual([]);
    expect(p.status.following).toBe(false);
    await p.press(r => r.play());
    expect(probe.starts).toEqual([0]);
  });

  it.each(['Contents', 'Saved Highlight', 'no later action'])(
    'replays a tap while SDT is pending only if still current after %s (#685)', async action => {
      const block = layout.blocks[1];
      const p = await mount(4, readingPlaceAt(createLocator('pdf', block.cfi), block.text, 0, block.text.length));
      await p.event({ kind: 'ready', page: 0 });
      await p.original();
      await p.event({ kind: 'tap', page: 0, offset: 2, x: 60, y: 84 });
      // A jump on the same page produces no native page change.
      if (action === 'Contents') await p.press(r => r.bridge.browse(0, 'p0'));
      if (action === 'Saved Highlight') await p.press(r => r.bridge.browse(0, '', 'pdf-selection:1:0.6.14'));
      await p.load();
      const tapped = action === 'no later action';
      expect(p.pointed).toHaveBeenCalledTimes(tapped ? 1 : 0);
      expect(p.status.utterance).toBe(tapped ? 0 : 1);
      expect(p.status.following).toBe(tapped);
      await p.press(r => r.play());
      expect(probe.starts).toEqual([tapped ? 0 : 1]);
    });

  it('does not replay a tap abandoned by a later drag', async () => {
    const p = await mount();
    await p.event({ kind: 'ready', page: 0 });
    await p.event({ kind: 'tap', page: 0, offset: 4, x: 60, y: 84 });
    await p.event({ kind: 'browse' });
    await p.event({ kind: 'page', page: 2 });
    await p.load();
    expect(p.status.utterance).toBeNull();
    expect(p.status.following).toBe(false);
    expect(p.pointed).not.toHaveBeenCalled();
  });

  it.each([false, true])('keeps Tap Lock on the queued PDF tap with original attached=%s (#888)', async attached => {
    const p = await mount();
    await p.event({ kind: 'ready', page: 0 });
    if (attached) await p.original();
    const tap = { kind: 'tap', page: 0, offset: 2, x: 60, y: 84 } as const;
    await p.press(r => r.bridge.setTapLock(true));
    await p.event(tap);
    await p.press(r => r.bridge.setTapLock(false));
    await p.load();
    expect(p.pointed).not.toHaveBeenCalled();
    expect(p.status.utterance).toBeNull();
    await p.event(tap);
    expect(p.status.utterance).toBe(0);
  });

  it.each(['cached', 'original', 'dismissed'])('opens a current Saved Highlight under Tap Lock (%s) (#888, #894)', async phase => {
    const p = await mount();
    await p.event({ kind: 'ready', page: 0 });
    const selected = vi.fn();
    await p.press(r => {
      r.bridge.setLookupEnabled(true);
      r.bridge.onSelection(selected);
      r.bridge.setTapLock(true);
      r.bridge.setSavedHighlights([{ id: 7, cfi: 'pdf-selection:1:0.0.5', section: 0,
        text: 'First', colour: 'yellow', hasNote: true }]);
    });
    await p.event({ kind: 'tap', page: 0, offset: 2, x: 60, y: 84 });
    if (phase === 'dismissed') await p.press(r => r.bridge.closeLookup(false));
    if (phase === 'original') {
      await p.original();
      expect(selected).toHaveBeenCalledOnce();
    }
    await p.load();
    if (phase === 'dismissed') expect(selected).not.toHaveBeenCalled();
    else expect(selected).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tappedMark: 'note', text: 'First' }));
    expect(p.pointed).not.toHaveBeenCalled();
  });

  it('starts a new pair when Tap Lock changes between queued taps (#888)', async () => {
    const p = await mount(0, null, true);
    await p.event({ kind: 'ready', page: 0 });
    const tap = { kind: 'tap', page: 0, offset: 2, x: 60, y: 84 } as const;
    const now = vi.spyOn(performance, 'now').mockReturnValue(100);
    try {
      await p.event(tap);
      await p.press(r => { r.bridge.setTapLock(true); r.bridge.setTapLock(false); });
      now.mockReturnValue(300);
      await p.event(tap);
      await p.load();
      expect(p.pointed).not.toHaveBeenCalled();
      now.mockReturnValue(490);
      await p.event(tap);
      expect(p.status.utterance).toBe(0);
    } finally { now.mockRestore(); }
  });

  it.each(['drag', 'silent text'])('breaks the PDF double tap after %s (#888)', async action => {
    const p = await mount(0, null, true);
    await p.event({ kind: 'ready', page: 0 });
    const pages = [...layout.source.pages];
    pages[0] = { ...pages[0], text: 'First sentence.\nNote', lines: [...pages[0].lines,
      { start: 16, end: 20, x: 50, y: 100, width: 30, height: 12 }] };
    await p.load({ ...layout, source: { ...layout.source, pages } });
    const tap = { kind: 'tap', page: 0, offset: 2, x: 60, y: 84 } as const;
    const now = vi.spyOn(performance, 'now').mockReturnValue(100);
    try {
      await p.event(tap);
      await p.event(action === 'drag' ? { kind: 'browse' } : { ...tap, offset: 18, y: 105 });
      now.mockReturnValue(300);
      await p.event(tap);
      expect(p.pointed).not.toHaveBeenCalled();
      expect(p.status.utterance).toBeNull();
      now.mockReturnValue(490);
      await p.event(tap);
      expect(p.status.utterance).toBe(0);
    } finally { now.mockRestore(); }
  });

  it.runIf(process.platform === 'darwin').each([
    { action: 'blank', touches: [1100, 1200] },
    { action: 'page gap', touches: [1300, 1350] },
    { action: 'late', touches: [1351] },
    { action: 'queued', touches: [1351] },
    { action: 'boundary', touches: [1350] },
  ])('uses consecutive native PDF taps and their original interval ($action) (#888)', async ({ action, touches }) => {
    const events = nativePdfTaps();
    const p = await mount(0, null, true);
    await p.event({ kind: 'ready', page: 0 });
    if (action !== 'queued') await p.load();
    const now = vi.spyOn(performance, 'now').mockReturnValue(2000);
    try {
      await p.event(events[1000][0]);
      // A delayed second callback can also stretch a valid pair beyond 350 ms.
      if (action === 'boundary') now.mockReturnValue(3000);
      for (const time of touches) for (const event of events[time]) await p.event(event);
      if (action === 'queued') await p.load();
      if (action !== 'boundary') {
        expect(p.pointed).not.toHaveBeenCalled();
        expect(p.status.utterance).toBeNull();
        await p.event(events[1500][0]);
      }
      expect(p.status.utterance).toBe(0);
      expect(p.pointed).toHaveBeenCalledOnce();
    } finally { now.mockRestore(); }
  });

  it.runIf(process.platform === 'darwin').each([false, true])(
    'keeps a completed PDF choice when a blank tap follows during loading (double=%s) (#888)', async double => {
      const events = nativePdfTaps();
      const p = await mount(0, null, double);
      await p.event({ kind: 'ready', page: 0 });
      await p.event(events[1000][0]);
      if (double) await p.event(events[1200][0]);
      for (const miss of events[1300]) await p.event(miss);
      await p.load();
      expect(p.status.utterance).toBe(0);
    });

  it('observes Double-tap timing even when taps wait for the same layout', async () => {
    const p = await mount(0, null, true);
    const now = vi.spyOn(performance, 'now');
    try {
      await p.event({ kind: 'ready', page: 0 });
      now.mockReturnValue(100);
      await p.event({ kind: 'tap', page: 0, offset: 2, x: 60, y: 84 });
      now.mockReturnValue(3000);
      await p.event({ kind: 'tap', page: 0, offset: 3, x: 60, y: 84 });
      await p.load();
      expect(p.status.utterance).toBeNull();
      await p.event({ kind: 'tap', page: 0, offset: 4, x: 60, y: 84 });
      expect(p.status.utterance).toBe(0);
    } finally { now.mockRestore(); }
  });

  it('reopens the saved page once when text arrives first', async () => {
    const p = await mount(4);
    await p.load();
    expect(p.ready).not.toHaveBeenCalled();
    await p.event({ kind: 'ready', page: 0 });
    await p.event({ kind: 'ready', page: 0 });
    expect(p.ready).toHaveBeenCalledOnce();
    expect(p.commands.filter(c => c.kind === 'go')).toEqual([{ kind: 'go', page: 4 }]);
    await p.press(r => r.play());
    expect(probe.starts).toEqual([2]);
  });

  it('gives the saved Reading Position precedence over the browsing page', async () => {
    const block = layout.blocks[1];
    const p = await mount(4, readingPlaceAt(createLocator('pdf', block.cfi), block.text, 0, block.text.length));
    await p.event({ kind: 'ready', page: 0 });
    await p.load();
    expect(p.status.utterance).toBe(1);
    await p.press(r => r.play());
    expect(probe.starts).toEqual([1]);
  });

  it('ignores a late layout and native events after leaving', async () => {
    const p = await mount();
    await p.event({ kind: 'ready', page: 0 });
    await act(async () => { tree!.unmount(); tree = undefined; });
    await p.load();
    await p.event({ kind: 'error', detail: 'Closed' });
    await p.event({ kind: 'page', page: 4 });
    expect(p.error).not.toHaveBeenCalled();
    expect(p.ready).not.toHaveBeenCalled();
    expect(p.onPage).not.toHaveBeenCalled();
  });

  it('resolves a saved sentence without undoing a more recent drag', async () => {
    const block = layout.blocks[1];
    const p = await mount(2, readingPlaceAt(createLocator('pdf', block.cfi), block.text, 0, block.text.length));
    await p.event({ kind: 'ready', page: 0 });
    await p.event({ kind: 'browse' });
    await p.event({ kind: 'page', page: 4 });
    await p.load();
    expect(p.status.utterance).toBe(1);
    expect(p.status.following).toBe(false);
    expect(p.commands.at(-1)).toMatchObject({ kind: 'paint', follow: false });
    await p.press(r => r.play());
    expect(probe.starts).toEqual([1]);
  });

  it.each(['Contents', 'drag'])('keeps %s Browsing through a delayed first Clip', async action => {
    const p = await mount();
    await p.load();
    await p.event({ kind: 'ready', page: 0 });
    await p.press(r => r.play());
    if (action === 'Contents') await p.press(r => r.bridge.browse(0, 'h0'));
    else await p.event({ kind: 'browse' });
    await p.event({ kind: 'page', page: 2 });
    expect(p.status.following).toBe(false);
    await p.press(() => probe.cue(0));
    expect(p.status.following).toBe(false);
    expect(p.status.utterance).toBe(0);
    expect(p.commands.at(-1)).toMatchObject({ kind: 'paint', follow: false });
    await p.press(r => r.returnToReading());
    expect(p.status.following).toBe(true);
    expect(p.commands.at(-1)).toMatchObject({ kind: 'paint', follow: true });
  });

  it('still follows on Play after Browsing and on an explicit tap', async () => {
    const p = await mount();
    await p.load();
    await p.event({ kind: 'ready', page: 0 });
    await p.press(r => r.bridge.browse(0, 'p2'));
    await p.press(r => r.play());
    await p.press(() => probe.cue(1));
    expect(probe.starts).toEqual([1]);
    expect(p.status.following).toBe(true);
    await p.event({ kind: 'browse' });
    await p.event({ kind: 'tap', page: 4, offset: 20, x: 60, y: 84 });
    expect(p.status.utterance).toBe(3);
    expect(p.status.following).toBe(true);
  });

  it('does not count readable pages as skipped when a tap supersedes the first Play', async () => {
    const p = await mount();
    await p.load();
    await p.event({ kind: 'ready', page: 0 });
    await p.press(r => r.play());
    await p.event({ kind: 'tap', page: 4, offset: 20, x: 60, y: 84 });
    await p.press(() => probe.cue(3));
    expect(p.onSkip).not.toHaveBeenCalled();
  });

  it('does not announce a gap crossed by explicitly choosing the next sentence', async () => {
    const p = await mount();
    await p.load();
    await p.event({ kind: 'ready', page: 0 });
    await p.press(r => r.play());
    await p.press(() => probe.cue(0));
    await p.event({ kind: 'tap', page: 2, offset: 2, x: 60, y: 84 });
    await p.press(() => probe.cue(1));
    expect(p.onSkip).not.toHaveBeenCalled();
  });

  it.each([0, 1])('reports the unreadable page once from physical page index %i', async initial => {
    const p = await mount(initial);
    await p.load();
    await p.event({ kind: 'ready', page: 0 });
    await p.press(r => r.play());
    expect(probe.starts).toEqual([initial]);
    if (!initial) await p.press(() => probe.cue(0));
    await p.press(() => probe.cue(1));
    await p.press(() => probe.cue(1));
    expect(p.onSkip.mock.calls).toEqual([[[1]]]);
  });

  it('does not wrap to the cover from a trailing empty page', async () => {
    const p = await mount(5);
    await p.load();
    await p.event({ kind: 'ready', page: 0 });
    await p.press(r => r.play());
    expect(probe.starts).toEqual([]);
    expect(p.status.note).toBe('No readable text from this page onward.');
    await p.press(r => r.bridge.browse(0, 'p2'));
    await p.press(r => r.play());
    expect(probe.starts).toEqual([1]);
  });

  it('opens the latest Saved Highlight chosen during loading while keeping the saved sentence', async () => {
    const block = layout.blocks[1];
    const p = await mount(2, readingPlaceAt(createLocator('pdf', block.cfi), block.text, 0, block.text.length));
    await p.press(r => r.bridge.browse(0, '', 'pdf-selection:1:0.0.5'));
    await p.event({ kind: 'ready', page: 0 });
    await p.press(r => r.bridge.browse(0, '', 'pdf-selection:1:4.18.22'));
    await p.load();
    expect(p.commands.filter(c => c.kind === 'go')).toEqual([
      { kind: 'go', page: 4, ranges: [{ page: 4, start: 18, end: 22 }] },
    ]);
    expect(p.status.following).toBe(false);
    expect(p.status.utterance).toBe(1);
    await p.press(r => r.play());
    expect(probe.starts).toEqual([1]);
  });

  it('lets a later drag supersede a pending Saved Highlight', async () => {
    const p = await mount();
    await p.press(r => r.bridge.browse(0, '', 'pdf-selection:1:4.18.22'));
    await p.event({ kind: 'ready', page: 0 });
    await p.event({ kind: 'browse' });
    await p.event({ kind: 'page', page: 2 });
    await p.load();
    expect(p.status.following).toBe(false);
    expect(p.commands.filter(c => c.kind === 'go')).toEqual([]);
    await p.press(r => r.play());
    expect(probe.starts).toEqual([1]);
  });

  it('opens a verified old table position on its page and defers the complete following sentence until Play', async () => {
    const source = { outline: [], pages: ['It rained. The path leads', '1. Row 42.\nto the lake. We left.'].map(text => {
      let offset = 0;
      return { text, width: 500, height: 600, label: '', lines: text.split('\n').map((row, i) => {
        const start = offset;
        offset += row.length + 1;
        return { start, end: offset - 1, x: 50, y: 80 + 60 * i, width: 260, height: 12 };
      }) };
    }) };
    const prior = buildPdfLayout(source);
    const cell = pdfNarration(prior.blocks, prior.language).find(u => u.text.includes('Row 42'))!;
    const old = pdfReadingPlace(cell, prior.blocks)!;
    const structure = JSON.parse(sdtFixture(source, [[0, 2]]));
    structure.content[1].type = 'table';
    const migrated = buildSdtPdfLayout(source, structure);
    const p = await mount(0, old);
    await p.event({ kind: 'ready', page: 0 });
    await p.load(migrated);
    expect(p.onPage).toHaveBeenLastCalledWith(1);
    expect(p.status.utterance).toBeNull();
    expect(probe.starts).toEqual([]);
    await p.press(r => { expect(r.readingPosition()).toBeNull(); });
    await p.press(r => r.play());
    expect(probe.starts).toEqual([1]);
    expect(p.pointed).not.toHaveBeenCalled();
  });

  it('keeps Text Anchor recovery when a locator overlaps a silent region but the quotation disagrees', async () => {
    const saved = readingPlaceAt(createLocator('pdf', 'pdf:1:1:0'), 'Third page.', 0, 11);
    const data = { ...layout, source: { ...layout.source, pages: layout.source.pages.map((p, i) =>
      i === 1 ? { ...p, text: 'Row 42' } : p) }, silentRegions: [
      { page: 1, start: 0, end: 6, next: { block: 2, offset: 1 } },
    ] };
    const p = await mount(4, saved);
    await p.event({ kind: 'ready', page: 0 });
    await p.load(data);
    expect(p.status.utterance).toBe(1);
  });

  const missing = readingPlaceAt(createLocator('pdf', 'pdf:1:2:0'), 'Missing text.', 0, 13);

  it('uses the browsed page when there is no verifiable saved sentence', async () => {
    const p = await mount(2, missing);
    await p.load();
    await p.event({ kind: 'ready', page: 0 });
    await p.press(r => r.bridge.browse(0, 'p4'));
    await p.press(r => r.play());
    expect(probe.starts).toEqual([2]);
    expect(p.status.resumeNeedsAttention).toBe(true);
  });

  it('keeps searching forward from the current page after a failed resume and an empty tail', async () => {
    const p = await mount(5, missing);
    await p.load();
    await p.event({ kind: 'ready', page: 0 });
    await p.press(r => r.play());
    expect(probe.starts).toEqual([]);
    expect(p.status.note).toBe('No readable text from this page onward.');
    await p.press(r => r.bridge.browse(0, 'p1'));
    await p.press(r => r.play());
    expect(probe.starts).toEqual([1]);
    expect(p.status.resumeNeedsAttention).toBe(true);
  });

  it('preserves an explicitly selected sentence after an unverified adoption', async () => {
    const p = await mount();
    await p.load();
    await p.event({ kind: 'ready', page: 0 });
    await p.event({ kind: 'tap', page: 2, offset: 3, x: 60, y: 84 });
    await p.press(r => { r.resumeAt(missing); });
    await p.press(r => r.bridge.browse(0, 'p4'));
    await p.press(r => r.play());
    expect(probe.starts).toEqual([1]);
  });
});

const moved = readingPlaceAt(createLocator('pdf', 'pdf:1:0:0'), 'Third page.', 0, 11);

function longBook(): PdfLayout {
  const blocks = [...layout.blocks];
  const pages = [...layout.pages];
  const runs = [...layout.runs];
  for (let i = 0; i < 2200; i++) {
    blocks.push({ ...blocks[0], text: `Other line ${i}.`, id: 'extra' + i, cfi: 'pdf:sdt:4:' + i });
    pages.push([4]);
    runs.push([]);
  }
  return { ...layout, blocks, pages, runs };
}
