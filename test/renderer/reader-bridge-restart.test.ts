import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { segmentDocument } from '../../src/app/segment';
import { BLOCKS_MESSAGE, DOCUMENT_LINK_MESSAGE, DOCUMENT_MESSAGE, FOLLOWING_STATE_MESSAGE, SELECTION_MESSAGE, TEXT_ERROR_MESSAGE, type ReportedBlock } from '../../src/renderer/messages';
import { useReaderBridge, type ReaderBridge } from '../../src/renderer/reader-bridge';
import { standInPage } from './stand-in-page';

/**
 * The page's web content process ended and a new page is mounted in its place
 * (#120): the real bridge, with the library's `useReader` faked so every message
 * the page would be sent is recorded.
 *
 * On the owner's iPhone iOS ended the process while the app was suspended, and
 * the reader came back blank with a paused Reading. The new page knows none of
 * the Blocks the Reading was built from, so the sentence can be painted again
 * only once the new page has reported its section, and only once.
 */

const page = vi.hoisted(() => ({
  sent: [] as Record<string, unknown>[],
  displayed: [] as string[],
}));

vi.mock('@epubjs-react-native/core', () => ({
  useReader: () => ({
    injectJavascript(code: string) {
      const found = /\((\{.*\})\); true;$/.exec(code);
      if (found) page.sent.push(JSON.parse(found[1]) as Record<string, unknown>);
    },
    goToLocation(cfi: string) {
      page.displayed.push(cfi);
    },
    theme: null,
    changeTheme() {},
  }),
}));
vi.mock('../../src/debug/debug-log', () => ({ debugLog: () => {}, cutText: (text: string) => text }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function section(index: number, texts: readonly string[]): ReportedBlock[] {
  return texts.map((text, at) => ({
    id: `${index}.${at}`,
    text,
    role: 'paragraph' as const,
    section: `s${index}.xhtml`,
    sectionIndex: index,
    cfi: `epubcfi(/6/${2 * (index + 1)}!/4/${2 * (at + 1)})`,
  }));
}

const FIRST = section(0, ['The first chapter opens.', 'It goes on a while.']);
const SECOND = section(1, ['The second chapter is where the reading stopped.', 'Another sentence follows it.']);
const THIRD = section(2, ['A third chapter, further on.']);

let bridge: ReaderBridge;
let renderer: ReactTestRenderer | null = null;

/** The real bridge, mounted in a component that renders nothing; `bridge` is what it returned last. */
function mount(onTextError?: (section: number, detail: string) => void) {
  let latest: ReaderBridge | null = null;
  function Probe() {
    latest = useReaderBridge({ onTextError });
    return null;
  }
  act(() => {
    renderer = create(createElement(Probe));
  });
  bridge = latest!;
}

function report(blocks: ReportedBlock[]) {
  bridge.readerProps.onWebViewMessage({
    type: BLOCKS_MESSAGE,
    sectionIndex: blocks[0].sectionIndex,
    section: blocks[0].section,
    blocks,
    sizes: null,
  });
}

/** A bridge with three sections reported and segmented, as an open Reading has them. */
function opened() {
  mount();
  bridge.readerProps.onWebViewMessage({ type: DOCUMENT_MESSAGE, spine: 3, hrefs: ['s0.xhtml', 's1.xhtml', 's2.xhtml'] });
  for (const blocks of [FIRST, SECOND, THIRD]) report(blocks);
  const all = [...FIRST, ...SECOND, ...THIRD];
  const utterances = segmentDocument(all, 'en');
  bridge.setUtterances(utterances, all);
  return utterances;
}

/** The Utterance that starts in Block `id`. */
function utteranceIn(utterances: ReturnType<typeof segmentDocument>, id: string, all: ReportedBlock[]): number {
  const at = all.findIndex((block) => block.id === id);
  return utterances.findIndex((one) => one.spans[0].block === at);
}

const kinds = () => page.sent.map((message) => message.kind);

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
  page.sent.length = 0;
  page.displayed.length = 0;
});

it('refreshes Markdown links on binding changes and restart, rejecting stale or malformed messages (#902, #903)', () => {
  const onDocumentLink = vi.fn();
  const origin = 's0.xhtml#or-source-4';
  const href = '../other.md#head';
  function Probe({ links }: { links: string[] }) {
    bridge = useReaderBridge({ markdownLinks: links, onDocumentLink });
    return null;
  }
  act(() => { renderer = create(createElement(Probe, { links: [href] })); });
  const receive = bridge.readerProps.onWebViewMessage;
  const installed = () => receive({ type: DOCUMENT_MESSAGE, spine: 1, hrefs: ['s0.xhtml'] });
  const bindingMessages = () => page.sent.filter(message => message.kind === 'markdownLinks');
  installed();
  const link = { type: DOCUMENT_LINK_MESSAGE, href, origin };
  for (const invalid of [{ href: 42 }, { href: '' }, { href: 'javascript:void(0)' }, { href: '../other.md' },
    { origin: undefined }, { origin: {} }, { origin: '' }]) receive({ ...link, ...invalid });
  expect(onDocumentLink).not.toHaveBeenCalled();
  receive(link);
  receive({ ...link, href: 'https://example.org/doc' });
  receive({ ...link, href: 'mailto:paper@example.org' });
  expect(onDocumentLink.mock.calls).toEqual([[href, origin], ['https://example.org/doc', origin], ['mailto:paper@example.org', origin]]);
  bridge.restart();
  installed();
  act(() => { renderer!.update(createElement(Probe, { links: [] })); });
  receive(link);
  expect(onDocumentLink).toHaveBeenCalledTimes(3);
  expect(bindingMessages()).toEqual([[href], [href], []].map(hrefs => ({ kind: 'markdownLinks', hrefs })));
  expect(page.displayed).toEqual([]);
});

it('leaves web links unopened without a callback', () => {
  mount();
  bridge.readerProps.onWebViewMessage({ type: DOCUMENT_LINK_MESSAGE, href: 'https://example.org/', origin: 's0.xhtml#place' });
  expect(page.displayed).toEqual([]);
  expect(page.sent).toEqual([]);
});

describe('selection delivery across a close, a hidden Reader or a replacement page (#578)', () => {
  it.each(['close', 'hide', 'restart'])('discards old messages and accepts the same word immediately after %s', (boundary) => {
    mount();
    const selected = vi.fn();
    bridge.onSelection(selected);
    bridge.setLookupEnabled(true);
    function book() {
      const web = standInPage();
      const section = web.addSection(0, '<p>A word.</p>');
      web.sweep();
      return () => {
        for (const message of page.sent.splice(0)) if (message.kind === 'lookup') web.send(message);
        const start = web.posted.length;
        web.select(section, 'word');
        const messages = web.posted.slice(start).filter(m => m.type === SELECTION_MESSAGE);
        expect(messages.map(m => m.selecting)).toEqual([true, false]);
        return messages;
      };
    }
    let choose = book();
    const deliver = bridge.readerProps.onWebViewMessage;
    const [start, release] = choose();
    deliver(start);
    expect(selected).toHaveBeenCalledOnce();
    selected.mockClear();
    if (boundary === 'restart') {
      bridge.restart();
      choose = book();
      deliver({ type: DOCUMENT_MESSAGE, spine: 1, hrefs: ['s0.xhtml'] });
    } else if (boundary === 'hide') {
      bridge.setLookupEnabled(false);
      bridge.setLookupEnabled(true);
    } else {
      bridge.closeLookup(false);
    }
    deliver(release);
    deliver(start);
    expect.soft(selected).not.toHaveBeenCalled();
    const [again, settled] = choose();
    deliver(again);
    deliver(release);
    deliver(settled);
    const session = selected.mock.calls[0][0].session;
    if (boundary === 'restart') expect(session).not.toBe(start.session);
    else expect(session).toBe(again.session);
    expect(selected.mock.calls.map(([m]) => m)).toEqual([{ ...again, session }, { ...settled, session }]);
  });

  it('keeps handle changes in the new session through repeated page replacements (#1105)', () => {
    mount();
    const selected = vi.fn();
    bridge.onSelection(selected);
    bridge.setLookupEnabled(true);
    const sessions = new Set<number>();
    for (const generation of [0, 1, 2]) {
      if (generation) bridge.restart();
      const deliver = bridge.readerProps.onWebViewMessage;
      deliver({ type: DOCUMENT_MESSAGE, spine: 1, hrefs: ['s0.xhtml'] });
      for (const [session, text] of [[1, 'cloud'], [1, 'white cloud'], [2, 'soil']] as const) {
        deliver({ type: SELECTION_MESSAGE, generation, text, multipleWords: text.includes(' '), selecting: false, session });
      }
      const [first, adjusted, next] = selected.mock.calls.map(([m]) => m.session);
      expect(adjusted).toBe(first);
      sessions.add(first);
      sessions.add(next);
      selected.mockClear();
    }
    expect(sessions.size).toBe(6);
  });
});

describe('a Contents start across a page restart (#880)', () => {
  const document = { type: DOCUMENT_MESSAGE, spine: 3, hrefs: ['s0.xhtml', 's1.xhtml', 's2.xhtml'] };
  function start() {
    mount();
    bridge.readerProps.onWebViewMessage(document);
    report(FIRST);
    bridge.setUtterances(segmentDocument(FIRST, 'en'), FIRST);
  }

  it.each(['before', 'during'])('keeps a heading requested %s replacement until its own section reports', when => {
    start();
    if (when === 'before') bridge.goToSection(2, 'heading');
    bridge.restart();
    page.displayed.length = 0;
    if (when === 'during') bridge.goToSection(2, 'heading');
    expect.soft(page.displayed).toEqual([]);
    page.displayed.length = 0;
    bridge.readerProps.onWebViewMessage(document);
    report(FIRST);
    report(SECOND);
    bridge.readerProps.onWebViewMessage(document);
    expect(page.displayed).toEqual(['s2.xhtml#heading']);
    bridge.restart();
    bridge.readerProps.onWebViewMessage(document);
    report(THIRD);
    bridge.restart();
    bridge.readerProps.onWebViewMessage(document);
    expect(page.displayed).toEqual(['s2.xhtml#heading', 's2.xhtml#heading']);
  });

  it.each(['before', 'during'])('restores a Sync position requested %s replacement until its chapter reports (#950)', when => {
    start();
    bridge.show(0);
    const target = THIRD[0].cfi;
    if (when === 'before') bridge.goTo(target);
    bridge.restart();
    page.sent.length = page.displayed.length = 0;
    if (when === 'during') bridge.goTo(target);
    expect.soft(page.displayed).toEqual([]);
    page.displayed.length = 0;
    bridge.readerProps.onWebViewMessage(document);
    report(FIRST); // Unchanged Blocks cannot trigger another request from the Reading.
    bridge.readerProps.onWebViewMessage(document);
    expect(page.displayed).toEqual([target]);
    expect(kinds()).not.toContain('speak');
    bridge.restart();
    bridge.readerProps.onWebViewMessage(document);
    report(THIRD);
    bridge.restart();
    bridge.readerProps.onWebViewMessage(document);
    expect(page.displayed).toEqual([target, target]);
  });

  it('keeps only the latest destination when a pending Sync position is superseded (#950)', () => {
    start();
    bridge.goToSection(1);
    bridge.restart();
    page.displayed.length = 0;
    bridge.goTo(SECOND[1].cfi);
    bridge.goTo(THIRD[0].cfi);
    bridge.readerProps.onWebViewMessage(document);
    expect(page.displayed).toEqual([THIRD[0].cfi]);
    report(FIRST);
    bridge.show(0);
    bridge.restart();
    bridge.readerProps.onWebViewMessage(document);
    expect(page.displayed).toEqual([THIRD[0].cfi]);
  });

  it.each(['Sync', 'Contents'])('prepares a pending %s start behind a Saved Highlight on the new page (#950)', kind => {
    function Probe() {
      bridge = useReaderBridge({
        onBlocks(blocks, section) {
          bridge.setUtterances(segmentDocument(blocks, 'en'), blocks);
          if (section.index === 0) bridge.show(0);
          // The Reading retries a pending adoption on changed reports.
          if (section.index === 1 && kind === 'Sync') bridge.goTo(THIRD[0].cfi);
          if (section.index === 2) bridge.show(blocks.length - 1);
        },
      });
      return null;
    }
    act(() => { renderer = create(createElement(Probe)); });
    const install = () => bridge.readerProps.onWebViewMessage(document);
    install();
    report(FIRST);
    if (kind === 'Sync') bridge.goTo(THIRD[0].cfi);
    else bridge.goToSection(2, 'heading');
    bridge.restart();
    page.sent.length = page.displayed.length = 0;
    const excerpt = 'epubcfi(/6/4!/4/2,/1:1,/1:4)';
    bridge.browse(1, '', excerpt);
    install();
    report(FIRST);
    expect.soft(page.sent.filter(m => m.kind === 'prepare').map(m => m.section)).toEqual([2]);
    report(SECOND);
    report(THIRD);
    expect.soft(page.displayed).toEqual([excerpt]);
    expect(page.sent.filter(m => m.kind === 'speak').at(-1)).toMatchObject({ utterance: 4, reveal: false });
    bridge.returnToReading(4);
    expect(kinds().at(-1)).toBe('return');
    page.sent.length = 0;
    bridge.restart();
    install();
    expect(kinds()).not.toContain('prepare');
  });

  it('retries a displaced position on Play after offscreen preparation failed (#950)', () => {
    start();
    bridge.goTo(THIRD[0].cfi);
    bridge.browse(1);
    page.sent.length = page.displayed.length = 0;
    bridge.restart();
    bridge.readerProps.onWebViewMessage(document);
    expect.soft(page.sent.filter(m => m.kind === 'prepare').map(m => m.section)).toEqual([2]);
    bridge.readerProps.onWebViewMessage({ type: TEXT_ERROR_MESSAGE, sectionIndex: 2, detail: 'Unavailable' });
    bridge.resumeFollowing();
    expect(page.sent.filter(m => m.kind === 'prepare').map(m => m.section)).toEqual([2, 2]);
  });

  it.each(['return', 'seek'])('keeps only the required text when a %s replaces the browse (#950)', action => {
    start();
    bridge.show(0);
    bridge.goTo(THIRD[0].cfi);
    if (action === 'return') bridge.restart();
    bridge.browse(1);
    if (action === 'return') bridge.returnToReading(0);
    else {
      bridge.show(1);
      bridge.restart();
    }
    page.sent.length = page.displayed.length = 0;
    bridge.readerProps.onWebViewMessage(document);
    expect(page.displayed).toEqual([]);
    expect(page.sent.filter(m => m.kind === 'prepare').map(m => m.section)).toEqual(action === 'return' ? [2] : []);
  });

  it('does not display the chapter again when the Reading shows its sentence from onBlocks', () => {
    function Probe() {
      bridge = useReaderBridge({
        onBlocks(blocks) {
          bridge.setUtterances(segmentDocument(blocks, 'en'), blocks);
          bridge.show(0);
        },
      });
      return null;
    }
    act(() => { renderer = create(createElement(Probe)); });
    bridge.readerProps.onWebViewMessage(document);
    bridge.goToSection(2, 'heading');
    bridge.restart();
    page.displayed.length = 0;
    bridge.readerProps.onWebViewMessage(document);
    report(THIRD);
    expect(page.displayed).toEqual(['s2.xhtml#heading']);
    expect(kinds().filter(kind => kind === 'speak')).toHaveLength(1);
  });

  it('keeps only the last start and does not reveal a previous row over it', () => {
    start();
    bridge.show(0);
    bridge.goToSection(1);
    bridge.restart();
    page.sent.length = 0;
    page.displayed.length = 0;
    bridge.goToSection(2);
    bridge.goToSection(1, 'latest');
    bridge.readerProps.onWebViewMessage(document);
    report(FIRST);
    expect(page.displayed).toEqual(['s1.xhtml#latest']);
    expect(kinds()).not.toContain('speak');
  });

  it.each(['start', 'sentence', 'browse'])('forgets a pending chapter after a newer %s choice', action => {
    start();
    bridge.goToSection(2);
    if (action === 'start') bridge.goToSection(0);
    if (action === 'sentence') bridge.show(0);
    if (action === 'browse') bridge.browse(1);
    bridge.restart();
    page.displayed.length = 0;
    bridge.readerProps.onWebViewMessage(document);
    report(FIRST);
    expect(page.displayed).toEqual([]);
  });
});

describe('Browsing while the EPUB page opens (#956)', () => {
  const document = { type: DOCUMENT_MESSAGE, spine: 3, hrefs: ['s0.xhtml', 's1.xhtml', 's2.xhtml'] };

  it.each(['before', 'after', 'new start'])('respects the latest destination when the opening position lands (%s)', when => {
    function Probe() {
      bridge = useReaderBridge({
        onBlocks(blocks) {
          bridge.setUtterances(segmentDocument(blocks, 'en'), blocks);
          // A stored Reading Position lands synchronously during onBlocks.
          bridge.show(0);
        },
      });
      return null;
    }
    act(() => { renderer = create(createElement(Probe)); });
    const mark = 'epubcfi(/6/6!/4/2,/1:0,/1:7)';
    if (when === 'before') bridge.browse(2, '', mark);
    bridge.readerProps.onWebViewMessage(document);
    if (when !== 'before') bridge.browse(2, '', mark);
    if (when === 'new start') bridge.goToSection(0);
    report(FIRST);
    expect(page.displayed[0]).toBe(mark);
    expect(page.sent.find(m => m.kind === 'speak')).toMatchObject({ utterance: 0, reveal: when === 'new start' });
    bridge.returnToReading(0);
    expect(kinds().at(-1)).toBe('return');
    bridge.browse(2, '', mark);
    bridge.show(1);
    expect(page.sent.at(-1)).toMatchObject({ kind: 'speak', utterance: 1, reveal: true });
  });

  it.each(['excerpt', 'drag'])('keeps an intervening %s when the first Clip arrives, until another Play', action => {
    opened();
    bridge.show(0);
    bridge.resumeFollowing();
    if (action === 'excerpt') bridge.browse(2, '', 'epubcfi(/6/6!/4/2,/1:0,/1:7)');
    else bridge.readerProps.onWebViewMessage({ type: FOLLOWING_STATE_MESSAGE, following: false });
    const clip = { utterance: 0, words: null, duration: 2, rate: 1 };
    bridge.clock.onClip(clip, { reveal: true });
    expect(page.sent.at(-1)).toMatchObject({ kind: 'speak', utterance: 0, reveal: false, recover: true });
    bridge.resumeFollowing();
    bridge.clock.onClip(clip, { reveal: true });
    expect(page.sent.at(-1)).toMatchObject({ kind: 'speak', utterance: 0, reveal: true });
  });

  it('lets a newer Play supersede a queued excerpt even when the Clip arrives after installation', () => {
    opened();
    bridge.show(0);
    bridge.restart();
    bridge.browse(2, '', 'epubcfi(/6/6!/4/2,/1:0,/1:7)');
    bridge.resumeFollowing();
    bridge.readerProps.onWebViewMessage(document);
    report(FIRST);
    bridge.clock.onClip({ utterance: 0, words: null, duration: 2, rate: 1 }, { reveal: true });
    expect.soft(page.displayed).toEqual([]);
    expect(page.sent.at(-1)).toMatchObject({ kind: 'speak', utterance: 0, reveal: true });
  });

  it('delivers the last Saved Highlight once when the first page installs', () => {
    mount();
    bridge.browse(0, '', 'epubcfi(/6/2!/4/2,/1:1,/1:3)');
    bridge.browse(1, '', 'epubcfi(/6/4!/4/2[part:1],/1:10,/1:14)');
    expect.soft(page.displayed).toEqual([]);
    page.sent.length = page.displayed.length = 0;
    bridge.readerProps.onWebViewMessage(document);
    bridge.readerProps.onWebViewMessage(document);
    expect(page.displayed).toEqual(['epubcfi(/6/4!/4/2,/1:10,/1:14)']);
    expect(kinds().filter(kind => kind === 'browse')).toHaveLength(1);
  });

  it('keeps the new Contents choice when the old sentence reports on the replacement page', () => {
    opened();
    bridge.show(0);
    bridge.restart();
    bridge.browse(2, 'heading');
    expect.soft(page.displayed).toEqual([]);
    page.sent.length = page.displayed.length = 0;
    bridge.readerProps.onWebViewMessage(document);
    report(FIRST);
    expect(page.displayed).toEqual(['s2.xhtml#heading']);
    expect(kinds()).toContain('browse');
    expect(page.sent.find(message => message.kind === 'speak')).toMatchObject({ utterance: 0, reveal: false });
    bridge.restart();
    bridge.readerProps.onWebViewMessage(document);
    expect(page.displayed).toEqual(['s2.xhtml#heading']);
  });

  it.each(['return', 'seek'])('drops the queued choice on a newer %s', choice => {
    opened();
    bridge.show(0);
    bridge.restart();
    bridge.browse(2, 'heading');
    if (choice === 'return') bridge.returnToReading(0);
    else bridge.show(1);
    page.sent.length = page.displayed.length = 0;
    bridge.readerProps.onWebViewMessage(document);
    report(FIRST);
    expect(page.displayed).toEqual([]);
    expect(kinds()).not.toContain('browse');
    expect(page.sent.find(message => message.kind === 'speak')).toMatchObject({ reveal: true });
  });
});

describe('the visible chapter while the page opens (#1081)', () => {
  const document = { type: DOCUMENT_MESSAGE, spine: 3, hrefs: ['s0.xhtml', 's1.xhtml', 's2.xhtml'] };
  const requests = () => page.sent.filter(m => m.kind === 'contentsPlace').map(m => m.request);
  const reply = (request: unknown, block: number) => bridge.readerProps.onWebViewMessage({
    type: 'openreader:contents-place', request, place: { sectionIndex: 1, block },
  });

  it.each(['initial', 'replacement'])('samples once for the latest opening on the %s page', which => {
    mount();
    const install = () => bridge.readerProps.onWebViewMessage(document);
    if (which === 'replacement') {
      install();
      bridge.restart();
    }
    const old = vi.fn(), current = vi.fn();
    bridge.contentsPlace(old);
    bridge.contentsPlace(current);
    expect.soft(requests()).toEqual([]);
    page.sent.length = 0;
    install();
    install();
    expect(requests()).toHaveLength(1);
    reply(requests()[0], 3);
    reply(requests()[0], 4);
    expect(old).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledExactlyOnceWith({ sectionIndex: 1, block: 3 });
    bridge.restart();
    install();
    expect(requests()).toHaveLength(1);
  });

  it('replaces an unanswered measurement and ignores the retired page’s reply', () => {
    opened();
    const current = vi.fn();
    bridge.contentsPlace(current);
    expect(requests()).toHaveLength(1);
    bridge.restart();
    reply(requests()[0], 0);
    expect.soft(current).not.toHaveBeenCalled();
    bridge.readerProps.onWebViewMessage(document);
    expect(requests()).toHaveLength(2);
    reply(requests()[1], 2);
    expect(current).toHaveBeenCalledExactlyOnceWith({ sectionIndex: 1, block: 2 });
  });
});

describe('missing text across a page restart (#845)', () => {
  const document = { type: DOCUMENT_MESSAGE, spine: 3, hrefs: ['s0.xhtml', 's1.xhtml', 's2.xhtml'] };
  const requests = () => page.sent.filter(m => m.kind === 'prepare').map(m => m.section);
  afterEach(() => { vi.useRealTimers(); });

  it.each(['before', 'during'])('delivers a request made %s replacement once per new page until the section reports', when => {
    vi.useFakeTimers();
    const failed = vi.fn();
    mount(failed);
    const deliver = bridge.readerProps.onWebViewMessage;
    deliver(document);
    report(SECOND);
    if (when === 'before') bridge.prepareSection(0);
    bridge.restart();
    page.sent.length = 0;
    bridge.prepareSection(0);
    expect.soft(requests()).toEqual([]);
    page.sent.length = 0;
    deliver(document);
    deliver(document);
    bridge.prepareSection(0);
    expect(requests()).toEqual([0]);
    bridge.restart();
    deliver(document);
    expect(requests()).toEqual([0, 0]);
    report(FIRST);
    bridge.restart();
    deliver(document);
    expect(requests()).toEqual([0, 0]);
    expect(page.displayed).toEqual([]);
    vi.advanceTimersByTime(15_000);
    expect(failed).not.toHaveBeenCalled();
  });

  it('keeps the deadline and retires failed, expired or unmounted requests', () => {
    vi.useFakeTimers();
    const failed = vi.fn();
    mount(failed);
    const deliver = bridge.readerProps.onWebViewMessage;
    deliver(document);
    bridge.prepareSection(0);
    bridge.prepareSection(2);
    deliver({ type: TEXT_ERROR_MESSAGE, sectionIndex: 2, detail: 'Unavailable' });
    vi.advanceTimersByTime(14_999);
    bridge.restart();
    page.sent.length = 0;
    deliver(document);
    expect(requests()).toEqual([0]);
    bridge.restart();
    vi.advanceTimersByTime(1);
    deliver(document);
    expect(requests()).toEqual([0]);
    expect(failed.mock.calls.map(([index]) => index)).toEqual([2, 0]);
    bridge.prepareSection(0);
    act(() => renderer!.unmount());
    renderer = null;
    vi.advanceTimersByTime(15_000);
    expect(failed).toHaveBeenCalledTimes(2);
  });
});

describe('a new page after the web content process ended (#120)', () => {
  it('receives the double-tap setting again and can switch back to ordinary clicks (#555)', () => {
    function Probe({ enabled }: { enabled: boolean }) {
      bridge = useReaderBridge({ doubleTapToChooseSentence: enabled });
      return null;
    }
    act(() => { renderer = create(createElement(Probe, { enabled: true })); });
    bridge.restart();
    page.sent.length = 0;
    bridge.readerProps.onWebViewMessage({ type: DOCUMENT_MESSAGE, spine: 1, hrefs: ['s0.xhtml'] });
    expect(page.sent).toContainEqual({ kind: 'doubleTap', on: true });
    act(() => { renderer!.update(createElement(Probe, { enabled: false })); });
    expect(page.sent.at(-1)).toEqual({ kind: 'doubleTap', on: false });
  });

  it('falls back without a sentence CFI and requests the missing section before painting (#256)', () => {
    mount();
    const blocks = SECOND.map(block => ({ ...block, cfi: '' }));
    report(blocks);
    bridge.setUtterances(segmentDocument(blocks, 'en'), blocks);
    bridge.clock.onClip({ utterance: 0, words: null, duration: 2, rate: 1 } as never);
    expect(bridge.restart()).toBeNull();
    page.sent.length = 0;
    bridge.readerProps.onWebViewMessage({ type: DOCUMENT_MESSAGE, spine: 3, hrefs: ['s0.xhtml', 's1.xhtml', 's2.xhtml'] });
    report(FIRST);
    expect(page.displayed).toEqual(['1']);
    expect(kinds()).not.toContain('speak');
    report(blocks);
    expect(page.sent).toContainEqual(expect.objectContaining({ kind: 'speak', utterance: 0, reveal: true }));
  });

  it('opens at the Block of the sentence last cued, and paints it once its section reports, with the correction and the hold', () => {
    const utterances = opened();
    const at = utteranceIn(utterances, '1.0', [...FIRST, ...SECOND, ...THIRD]);
    bridge.clock.onClip({ utterance: at, words: [{ start: 0, end: 0.4, charStart: 0, charEnd: 3 }, { start: 0.4, end: 0.9, charStart: 4, charEnd: 10 }], duration: 2, rate: 1 } as never);
    bridge.clock.onPosition({ utterance: at, clipPosition: 0.6, contentPosition: 0.6, inGap: false });
    bridge.hold({ stop: true });

    expect(bridge.restart()).toBe(SECOND[0].cfi);

    page.sent.length = 0;
    bridge.readerProps.onWebViewMessage({ type: DOCUMENT_MESSAGE, spine: 3, hrefs: ['s0.xhtml', 's1.xhtml', 's2.xhtml'] });
    report(FIRST);
    expect(kinds()).not.toContain('speak');

    report(SECOND);
    const after = page.sent.filter((message) => ['speak', 'correct', 'hold'].includes(String(message.kind)));
    expect(after.map((message) => message.kind)).toEqual(['speak', 'correct', 'hold']);
    expect(after[0]).toMatchObject({ utterance: at, reveal: true });
    expect(after[1]).toMatchObject({ utterance: at, word: 1 });

    page.sent.length = 0;
    report(SECOND);
    expect(kinds()).not.toContain('speak');
  });

  it('holds back the cues and corrections of a playing Reading until the new page knows their section', () => {
    const utterances = opened();
    const all = [...FIRST, ...SECOND, ...THIRD];
    const at = utteranceIn(utterances, '1.0', all);
    bridge.clock.onClip({ utterance: at, words: null, duration: 2, rate: 1 } as never);
    expect(bridge.restart()).toBe(SECOND[0].cfi);

    page.sent.length = 0;
    const next = utteranceIn(utterances, '1.1', all);
    bridge.clock.onClip({ utterance: next, words: null, duration: 2, rate: 1 } as never);
    bridge.clock.onPosition({ utterance: next, clipPosition: 0.5, contentPosition: 0.5, inGap: false });
    expect(kinds()).toEqual([]);

    report(SECOND);
    expect(page.sent.filter((message) => message.kind === 'speak')).toEqual([expect.objectContaining({ utterance: next, reveal: true })]);
    expect(kinds()).not.toContain('hold');

    page.sent.length = 0;
    const later = utteranceIn(utterances, '2.0', all);
    bridge.clock.onClip({ utterance: later, words: null, duration: 2, rate: 1 } as never);
    expect(page.sent).toEqual([]);
    expect(page.displayed).toEqual([THIRD[0].cfi]);
    report(THIRD);
    expect(page.sent).toEqual([expect.objectContaining({ kind: 'speak', utterance: later })]);
  });

  it('asks the new page for the section the Reading moved into while it loaded', () => {
    const utterances = opened();
    const all = [...FIRST, ...SECOND, ...THIRD];
    bridge.clock.onClip({ utterance: utteranceIn(utterances, '1.1', all), words: null, duration: 2, rate: 1 } as never);
    expect(bridge.restart()).toBe(SECOND[1].cfi);

    const later = utteranceIn(utterances, '2.0', all);
    bridge.clock.onClip({ utterance: later, words: null, duration: 2, rate: 1 } as never);
    page.sent.length = 0;
    report(SECOND);
    expect(kinds()).not.toContain('speak');
    expect(page.displayed).toEqual([THIRD[0].cfi]);

    report(THIRD);
    expect(page.sent.filter((message) => message.kind === 'speak')).toEqual([expect.objectContaining({ utterance: later, reveal: true })]);
  });

  it('has nothing to paint and holds nothing back when no sentence had been cued', () => {
    opened();
    expect(bridge.restart()).toBeNull();
    page.sent.length = 0;
    report(SECOND);
    expect(kinds()).not.toContain('speak');
    bridge.hold();
    expect(kinds()).toContain('hold');
  });

  it.each(['show', 'clip'] as const)('after the initial repaint, %s waits for an old chapter the new page has never reported (#195)', (method) => {
    const utterances = opened();
    const all = [...FIRST, ...SECOND, ...THIRD];
    const at = utteranceIn(utterances, '1.0', all);
    bridge.show(at);
    bridge.restart();
    report(SECOND);
    page.sent.length = 0;
    const target = utteranceIn(utterances, '0.1', all);
    if (method === 'show') bridge.show(target);
    else bridge.clock.onClip({ utterance: target, words: null, duration: 2, rate: 1 });
    expect(kinds()).not.toContain('speak');
    expect(page.displayed).toEqual([FIRST[1].cfi]);
    bridge.clock.onPosition({ utterance: target, clipPosition: 0.6, contentPosition: 0.6, inGap: false });
    bridge.hold({ stop: true });
    report(THIRD); // Unrelated report cannot release the cue or repeat display.
    expect(page.displayed).toHaveLength(1);
    expect(kinds()).not.toContain('speak');
    report(FIRST);
    expect(page.sent.filter((m) => ['speak', 'correct', 'hold'].includes(String(m.kind))).map((m) => m.kind)).toEqual(['speak', 'correct', 'hold']);
    expect(page.sent.at(-1)).toEqual({ kind: 'hold', stop: true });
    page.sent.length = 0;
    report(FIRST);
    expect(kinds()).not.toContain('speak');
  });

  it('replaces a waiting target, and ignores the earlier chapter arriving afterwards (#195)', () => {
    const utterances = opened();
    const all = [...FIRST, ...SECOND, ...THIRD];
    bridge.show(utteranceIn(utterances, '1.0', all));
    bridge.restart(); report(SECOND);
    bridge.show(utteranceIn(utterances, '0.0', all));
    const target = utteranceIn(utterances, '2.0', all);
    bridge.show(target);
    page.sent.length = 0;
    report(FIRST);
    expect(kinds()).not.toContain('speak');
    report(THIRD);
    expect(page.sent.filter((m) => m.kind === 'speak')).toEqual([expect.objectContaining({ utterance: target })]);
    expect(page.displayed).toEqual([FIRST[0].cfi, THIRD[0].cfi]);
  });

  it('can replace a waiting target with one the current page already knows (#195)', () => {
    const utterances = opened();
    const all = [...FIRST, ...SECOND, ...THIRD];
    const known = utteranceIn(utterances, '1.0', all);
    bridge.show(known); bridge.restart(); report(SECOND);
    bridge.show(0);
    page.sent.length = 0;
    bridge.show(known);
    expect(page.sent.filter((m) => m.kind === 'speak')).toEqual([expect.objectContaining({ utterance: known })]);
    page.sent.length = 0;
    report(FIRST);
    expect(kinds()).not.toContain('speak');
  });

  it('does not take back a browsed page for an unrevealed cue; M explicitly requests its missing section (#195)', () => {
    const utterances = opened();
    const all = [...FIRST, ...SECOND, ...THIRD];
    bridge.show(utteranceIn(utterances, '1.0', all));
    bridge.restart(); report(SECOND);
    bridge.readerProps.onWebViewMessage({ type: FOLLOWING_STATE_MESSAGE, following: false });
    page.sent.length = 0;
    bridge.clock.onClip({ utterance: 0, words: null, duration: 2, rate: 1 }, { reveal: false, recover: true });
    expect(kinds()).not.toContain('speak');
    expect(page.displayed).toEqual([]);
    bridge.returnToReading(0);
    expect(page.displayed).toEqual([FIRST[0].cfi]);
    report(FIRST);
    expect(page.sent.filter((m) => m.kind === 'speak')).toEqual([expect.objectContaining({ utterance: 0, reveal: true })]);
  });

  it('waits for installation before displaying a new target and forgets readiness at every restart (#195)', () => {
    opened();
    bridge.show(0);
    bridge.restart();
    bridge.show(4);
    expect(page.displayed).toEqual([]);
    bridge.readerProps.onWebViewMessage({ type: DOCUMENT_MESSAGE, spine: 3, hrefs: ['s0.xhtml', 's1.xhtml', 's2.xhtml'] });
    expect(page.displayed).toEqual([THIRD[0].cfi]);
    report(THIRD);
    bridge.restart();
    page.sent.length = 0;
    bridge.show(0);
    expect(kinds()).not.toContain('speak');
    report(THIRD);
    expect(page.displayed.at(-1)).toBe(FIRST[0].cfi);
    expect(kinds()).not.toContain('speak');
    report(FIRST);
    expect(kinds()).toContain('speak');
  });

  it('sends the decided body text size again, so the new page stops measuring', () => {
    mount();
    bridge.readerProps.onWebViewMessage({ type: DOCUMENT_MESSAGE, spine: 3, hrefs: ['s0.xhtml', 's1.xhtml', 's2.xhtml'] });
    const long = section(0, ['A long paragraph of plain body text. '.repeat(40)]);
    bridge.readerProps.onWebViewMessage({ type: BLOCKS_MESSAGE, sectionIndex: 0, section: 's0.xhtml', blocks: long, sizes: [[16, 5000]] });
    expect(kinds()).toContain('measured');

    bridge.restart();
    page.sent.length = 0;
    bridge.readerProps.onWebViewMessage({ type: DOCUMENT_MESSAGE, spine: 3, hrefs: ['s0.xhtml', 's1.xhtml', 's2.xhtml'] });
    expect(kinds()).toContain('measured');
  });
});

it.each([['part/1,2', ''], ['part:1', '/2'], ['part!1', '/2']])('browses to a Saved Highlight under ID %s (#607)', (id, child) => {
  opened();
  bridge.browse(1, '', 'epubcfi(/6/4[chapter]!/4/2[' + id + ']' + child + ',/1:10,/1:14)');
  expect(page.displayed.at(-1)).toBe('epubcfi(/6/4[chapter]!/4/2' + child + ',/1:10,/1:14)');
});

it('keeps the spoken paragraph below an ID with a path delimiter through page replacement (#974)', () => {
  mount();
  const blocks = SECOND.map(block => ({ ...block, cfi: 'epubcfi(/6/4[chapter]!/4/2[part/one]/4)' }));
  report(blocks);
  bridge.setUtterances(segmentDocument(blocks, 'en'), blocks);
  bridge.show(0);
  const target = 'epubcfi(/6/4[chapter]!/4/2/4)';
  expect.soft(bridge.restart()).toBe(target);
  report(blocks);
  bridge.clear();
  bridge.restart();
  report(FIRST);
  bridge.show(0);
  expect(page.displayed).toEqual([target]);
});
