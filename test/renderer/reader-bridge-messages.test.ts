import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readingExtent, segmentDocument } from '../../src/app/segment';
import {
  BLOCKS_MESSAGE,
  DOCUMENT_MESSAGE,
  FOLLOWING_STATE_MESSAGE,
  ILLUSTRATION_MESSAGE,
  PROBLEM_MESSAGE,
  type ReportedBlock,
  SELECTION_MESSAGE,
  TAP_MESSAGE,
} from '../../src/renderer/messages';
import { useReaderBridge, type ReaderBridge, type ReaderBridgeOptions } from '../../src/renderer/reader-bridge';
import { standInPage } from './stand-in-page';

/**
 * A message from the page is taken only with every field its type carries (ADR
 * 0077). The real bridge, with the library's `useReader` faked as in
 * `reader-bridge-restart.test.ts`, and each message parsed from JSON the way the
 * library's `View.js` parses it before handing it over.
 *
 * Found in the bug hunt of 2026-10-11: the bridge went by `type` alone, so a
 * Blocks message without `blocks` threw out of `onWebViewMessage` and a problem
 * without a `detail` still became the Player's note.
 */

vi.mock('@epubjs-react-native/core', () => ({
  useReader: () => ({ injectJavascript() {}, goToLocation() {}, theme: null, changeTheme() {} }),
}));
vi.mock('../../src/debug/debug-log', () => ({ debugLog: () => {}, cutText: (text: string) => text }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let renderer: ReactTestRenderer | null = null;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
});

const callbacks = () => ({ onBlocks: vi.fn(), onAnchors: vi.fn(), onDocument: vi.fn(), onProblem: vi.fn(), onFollowing: vi.fn(), onTap: vi.fn() });

function mount(options: ReaderBridgeOptions) {
  let latest: ReaderBridge | null = null;
  function Probe() {
    latest = useReaderBridge(options);
    return null;
  }
  act(() => {
    renderer = create(createElement(Probe));
  });
  return latest! as ReaderBridge;
}

function arrive(bridge: ReaderBridge, message: unknown) {
  bridge.readerProps.onWebViewMessage(JSON.parse(JSON.stringify(message)));
}

const BLOCK = { id: '0.0', text: 'Chapter One.', role: 'heading', section: 'a.xhtml', sectionIndex: 0, cfi: 'epubcfi(/6/2!/4/2)' };

it('keeps Reading contiguous across a missing file while waiting for named sections (#858)', () => {
  const web = standInPage({ spine: [
    { href: 'a.xhtml', linear: true },
    { linear: false },
    { href: 'b.xhtml', linear: true },
    { href: 'notes.xhtml', linear: false },
  ] });
  web.addSection(0, '<p>First.</p>');
  web.addSection(2, '<p>Second.</p>');
  web.sweep();
  const reported = new Set<number>();
  let blocks: readonly ReportedBlock[] = [];
  const bridge = mount({
    onBlocks(next, section) {
      reported.add(section.index);
      blocks = next;
    },
  });
  expect(web.posted[0]).toEqual({ type: DOCUMENT_MESSAGE, spine: 4, hrefs: ['a.xhtml', '', 'b.xhtml', 'notes.xhtml'], language: 'en' });
  for (const message of web.posted) arrive(bridge, message);
  expect(blocks.map(block => block.id)).toEqual(['0.0', '2.0']);
  expect(readingExtent(segmentDocument(blocks, 'en'), blocks, 0, reported, 4)).toEqual({ end: 2, next: 3 });
  expect(reported.has(1)).toBe(true);
  expect(reported.has(3)).toBe(false);
});

describe('Double-tap to choose a sentence (#555)', () => {
  const passage = { ...BLOCK, role: 'paragraph' as const, text: 'Read this line. Read this line.' };
  function reader(enabled = true) {
    const choices: number[] = [];
    const bridge = mount({ doubleTapToChooseSentence: enabled, onTap: index => choices.push(index) });
    bridge.setUtterances(segmentDocument([passage], 'en'), [passage]);
    let sequence = 0;
    const tap = (offset: number, time: number) => arrive(bridge, {
      type: TAP_MESSAGE, block: passage.id, offset, touch: { sequence: ++sequence, time },
    });
    return { choices, bridge, tap };
  }

  it('waits for a second tap anywhere in the same occurrence and consumes the pair once', () => {
    const { choices, tap } = reader();
    tap(1, 100);
    expect(choices).toEqual([]);
    tap(17, 200); // Same words in the next sentence.
    expect(choices).toEqual([]);
    tap(28, 550); // Different word in the second copy, exactly 350 ms later.
    expect(choices).toEqual([1]);
    tap(28, 610);
    expect(choices).toEqual([1]);
  });

  it('preserves immediate single taps when off', () => {
    const { tap, choices } = reader(false);
    tap(18, 10);
    expect(choices).toEqual([1]);
    tap(1, 80);
    expect(choices).toEqual([1, 0]);
  });

  it('starts again at 351 ms and keeps a pair when an earlier chapter renumbers the sentence', () => {
    const { bridge, choices, tap } = reader();
    tap(4, 0);
    tap(2, 351);
    expect(choices).toEqual([]);
    const blocks = [{ ...passage, id: 'earlier', text: 'An earlier chapter.' }, passage];
    bridge.setUtterances(segmentDocument(blocks, 'en'), blocks);
    tap(11, 451);
    expect(choices).toEqual([1]);
  });

  it('never accepts taps under Tap Lock, including ones still arriving from the page', () => {
    const { tap, bridge, choices } = reader();
    bridge.setTapLock(true);
    tap(1, 100);
    tap(1, 130);
    bridge.setTapLock(false);
    tap(1, 150);
    expect(choices).toEqual([]);
  });

  it('ignores incomplete or invalid touch data even when single tapping is enabled', () => {
    const { choices, bridge } = reader(false);
    for (const touch of [null, {}, { sequence: 2 }, { sequence: -1, time: 1 }, { sequence: 1.5, time: 1 },
      { sequence: 1, time: '1' }, { sequence: 1, time: -5 }]) {
      arrive(bridge, { type: TAP_MESSAGE, block: passage.id, offset: 1, touch });
    }
    expect(choices).toEqual([]);
  });

  it.each([
    ['a lock and unlock', (bridge: ReaderBridge) => { bridge.setTapLock(true); bridge.setTapLock(false); }],
    ['a new page', (bridge: ReaderBridge) => bridge.restart()],
    ['opening the Player', (bridge: ReaderBridge) => { bridge.setFollowOnly(true, true); bridge.setFollowOnly(false, false); }],
    ['a Skip', (bridge: ReaderBridge) => bridge.show(1)],
    ['choosing a Contents row', (bridge: ReaderBridge) => bridge.browse(1)],
    ['returning to the Reading', (bridge: ReaderBridge) => bridge.returnToReading(null)],
    ['clearing the Reading', (bridge: ReaderBridge) => bridge.clear()],
    ['a Player action', (bridge: ReaderBridge) => bridge.cancelSentenceTap()],
    ['a Word Lookup', (bridge: ReaderBridge) => arrive(bridge, {
      type: SELECTION_MESSAGE, text: 'line', multipleWords: false, selecting: false,
    })],
  ] as const)('starts a fresh pair after %s', (_, interrupt) => {
    const { bridge, choices, tap } = reader();
    tap(1, 100);
    interrupt(bridge);
    tap(2, 200);
    expect(choices).toEqual([]);
    tap(3, 300);
    expect(choices).toEqual([0]);
  });

  it.each([false, true])('honours a fast WebKit double tap (separate first click: %s)', firstClick => {
    const { bridge, choices } = reader();
    const page = standInPage();
    const section = page.addSection(0, '<p id="line">Read this line. Read this line.</p>');
    page.sweep();
    page.send({ kind: 'doubleTap', on: true });
    const line = section.document.getElementById('line');
    page.contact(section, line, 0, 66);
    if (firstClick) page.click(section, line);
    page.contact(section, line, 66, 116);
    page.click(section, line);
    for (const message of page.posted.splice(0)) arrive(bridge, message);
    expect(choices).toEqual([0]);
    page.contact(section, line, 210, 260);
    page.click(section, line);
    for (const message of page.posted.splice(0)) arrive(bridge, message);
    expect(choices).toEqual([0]);
  });

  it('uses both touch positions when WebKit combines clicks and keeps the latest unmatched sentence', () => {
    const { bridge, choices } = reader();
    const page = standInPage();
    const section = page.addSection(0, '<p id="line">Read this line. Read this line.</p>');
    page.sweep();
    page.send({ kind: 'doubleTap', on: true });
    const line = section.document.getElementById('line');
    page.contact(section, line, 0, 60);
    page.contact(section, line, 66, 120, { offset: 18 });
    page.click(section, line);
    for (const message of page.posted.splice(0)) arrive(bridge, message);
    expect(choices).toEqual([]);
    page.contact(section, line, 160, 211, { offset: 29 });
    for (const message of page.posted) arrive(bridge, message);
    expect(choices).toEqual([1]);
  });

  it('excludes cancelled, moving and held fingers, and keeps ordinary mouse input after a drag', () => {
    const { bridge, choices } = reader();
    const page = standInPage();
    const section = page.addSection(0, '<p id="line">Read this line. Read this line.</p>');
    page.sweep();
    page.send({ kind: 'doubleTap', on: true });
    const line = section.document.getElementById('line');
    page.contact(section, line, 0, 50);
    page.contact(section, line, 80, 120, { cancel: true });
    page.contact(section, line, 160, 210, { move: 18 });
    page.contact(section, line, 240, 290);
    page.contact(section, line, 310, 1110);
    for (const message of page.posted.splice(0)) arrive(bridge, message);
    expect(choices).toEqual([]);
    for (const { fn } of section.listeners.get('pointerdown') ?? []) fn({ type: 'pointerdown', pointerType: 'mouse' });
    page.click(section, line);
    for (const message of page.posted) arrive(bridge, message);
    expect(choices).toEqual([0]);
  });

  it.each([
    { dx: 50, dy: 0, collapsed: false, tap: false },
    { dx: 0, dy: 50, collapsed: true, tap: false },
    { dx: 8, dy: 8, collapsed: false, tap: false },
    { dx: 6, dy: 8, collapsed: false, tap: true },
  ])('checks the full contact before counting a returning finger $dx,$dy as a tap (#1073)', ({ dx, dy, collapsed, tap }) => {
    const { bridge, choices } = reader();
    const page = standInPage();
    const section = page.addSection(0, '<p id="line">Read this line. Read this line.</p>');
    page.sweep();
    page.send({ kind: 'doubleTap', on: true });
    if (collapsed) page.send({ kind: 'followOnly', on: true, linksAsText: true });
    const target = section.document.getElementById('line');
    page.contact(section, target, 0, 60);
    const point = { target, identifier: 100, screenX: 20, screenY: 10, clientX: 20, clientY: 10 };
    const moved = { ...point, screenX: 20 + dx, screenY: 10 + dy, clientX: 20 + dx, clientY: 10 + dy };
    for (const [type, timeStamp, finger] of [
      ['touchstart', 100, point], ['touchmove', 132, moved], ['touchmove', 145, point], ['touchend', 160, point],
    ] as const) {
      for (const { fn } of section.listeners.get(type) ?? []) {
        fn({ type, timeStamp, target, currentTarget: section.document, touches: type === 'touchend' ? [] : [finger], changedTouches: [finger] });
      }
    }
    for (const message of page.posted.splice(0)) arrive(bridge, message);
    expect(choices).toEqual(tap ? [0] : []);
    if (tap) return;
    page.contact(section, target, 200, 240);
    for (const message of page.posted.splice(0)) arrive(bridge, message);
    expect(choices).toEqual([]);
    page.contact(section, target, 270, 310);
    for (const message of page.posted) arrive(bridge, message);
    expect(choices).toEqual([0]);
  });

  it('counts actual contacts in the page, including a drag and a tap on blank space that send no sentence', () => {
    const { bridge, choices } = reader();
    const page = standInPage();
    const section = page.addSection(0, '<p id="line">Read this line. Read this line.</p><div id="blank"></div>');
    page.sweep();
    page.send({ kind: 'doubleTap', on: true });
    const blocks = page.blocks(section);
    bridge.setUtterances(segmentDocument(blocks, 'en'), blocks);
    const touch = (time: number, target: string) => {
      const node = section.document.getElementById(target);
      page.contact(section, node, time, time + 45);
      page.click(section, node);
      for (const message of page.posted.splice(0)) arrive(bridge, message);
    };
    touch(0, 'line');
    expect(choices).toEqual([]);
    touch(60, 'blank');
    touch(120, 'line');
    page.touch(section, 'touchstart', [7, 300]);
    page.touch(section, 'touchmove', [7, 300]);
    page.touch(section, 'touchmove', [7, 360]);
    page.touch(section, 'touchend');
    touch(250, 'line');
    expect(choices).toEqual([]);
    touch(650, 'line');
    expect(choices).toEqual([]);
    touch(800, 'line');
    expect(choices).toEqual([0]);
  });

  it('leaves ordinary links and mouse clicks alone, protecting link text only when it chooses a sentence', () => {
    const { bridge, choices } = reader();
    const page = standInPage();
    const section = page.addSection(0, '<p id="text">An ordinary sentence.</p><p><a id="link" href="ch7.xhtml">Seven</a></p>');
    page.sweep();
    page.send({ kind: 'doubleTap', on: true });
    const blocks = page.blocks(section);
    bridge.setUtterances(segmentDocument(blocks, 'en'), blocks);
    const click = (id: string, pointer: 'mouse' | 'touch') => {
      if (pointer === 'touch') {
        page.contact(section, section.document.getElementById(id), 100, 145);
      } else {
        for (const { fn } of section.listeners.get('pointerdown') ?? []) fn({ type: 'pointerdown', pointerType: 'mouse' });
      }
      page.click(section, section.document.getElementById(id));
      for (const message of page.posted.splice(0)) arrive(bridge, message);
    };
    click('link', 'touch');
    expect(page.followed).toEqual(['/OEBPS/ch7.xhtml']);
    expect(choices).toEqual([]);
    click('text', 'touch');
    click('link', 'mouse');
    click('text', 'mouse');
    expect(choices).toEqual([0]);
    page.send({ kind: 'followOnly', on: true, linksAsText: true });
    click('link', 'touch');
    expect(choices).toEqual([0]);
    click('link', 'touch');
    expect(choices).toEqual([0, 1]);
    expect(page.followed).toEqual(['/OEBPS/ch7.xhtml', '/OEBPS/ch7.xhtml']);
  });
});

describe('a message with a known type is taken only whole', () => {
  it('takes each well-formed message', () => {
    const seen = callbacks();
    const bridge = mount(seen);
    arrive(bridge, { type: DOCUMENT_MESSAGE, spine: 1, hrefs: ['a.xhtml'] });
    arrive(bridge, { type: BLOCKS_MESSAGE, sectionIndex: 0, section: 'a.xhtml', blocks: [], sizes: null });
    arrive(bridge, { type: BLOCKS_MESSAGE, sectionIndex: 0, section: 'a.xhtml', blocks: [BLOCK], sizes: [[16, 120]] });
    arrive(bridge, { type: BLOCKS_MESSAGE, sectionIndex: 0, section: 'a.xhtml', blocks: [{ ...BLOCK, text: 'lower cost', role: 'paragraph', item: 2 }], sizes: null });
    arrive(bridge, { type: PROBLEM_MESSAGE, utterance: -1, detail: 'a Range moved' });
    arrive(bridge, { type: FOLLOWING_STATE_MESSAGE, following: false });
    expect(seen.onDocument).toHaveBeenCalledTimes(1);
    expect(seen.onBlocks).toHaveBeenCalledTimes(3);
    expect(seen.onProblem).toHaveBeenCalledWith(expect.objectContaining({ detail: 'a Range moved' }));
    // The document message's own `onFollowing(true)`, then this one.
    expect(seen.onFollowing).toHaveBeenLastCalledWith(false);
  });

  it.each([
    ['a Blocks message with no blocks', { type: BLOCKS_MESSAGE, sectionIndex: 0 }],
    ['a Blocks message whose blocks are not Blocks', { type: BLOCKS_MESSAGE, sectionIndex: 0, section: 'a.xhtml', blocks: [{ text: 'x' }], sizes: null }],
    ['a Blocks message whose Block names its list item by anything but a count', { type: BLOCKS_MESSAGE, sectionIndex: 0, section: 'a.xhtml', blocks: [{ ...BLOCK, item: 'first' }], sizes: null }],
    ['a drop cap past the end of the Block', { type: BLOCKS_MESSAGE, sectionIndex: 0, section: 'a.xhtml', blocks: [{ ...BLOCK, dropCapEnd: BLOCK.text.length + 1 }], sizes: null }],
    ['a Blocks message with no section index', { type: BLOCKS_MESSAGE, section: 'a.xhtml', blocks: [BLOCK], sizes: null }],
    ['a Blocks message with sizes that are not sizes', { type: BLOCKS_MESSAGE, sectionIndex: 0, section: 'a.xhtml', blocks: [BLOCK], sizes: 'many' }],
    ['a Blocks message whose anchors are an object', { type: BLOCKS_MESSAGE, sectionIndex: 0, section: 'a.xhtml', blocks: [BLOCK], sizes: null, anchors: { c1: 0 } }],
    ['a Blocks message whose anchor has no Block', { type: BLOCKS_MESSAGE, sectionIndex: 0, section: 'a.xhtml', blocks: [BLOCK], sizes: null, anchors: [['c1', -1]] }],
    ['a document message with invalid language', { type: DOCUMENT_MESSAGE, spine: 1, hrefs: ['a.xhtml'], language: [] }],
    ['a document message with no hrefs', { type: DOCUMENT_MESSAGE, spine: 1 }],
    ['a problem with no detail', { type: PROBLEM_MESSAGE }],
    ['a following state that is not a boolean', { type: FOLLOWING_STATE_MESSAGE, following: 'yes' }],
    ['a tap with no offset', { type: TAP_MESSAGE, block: '0.0' }],
  ])('drops %s, and throws nothing', (_, message) => {
    const seen = callbacks();
    const bridge = mount(seen);
    expect(() => arrive(bridge, message)).not.toThrow();
    for (const callback of Object.values(seen)) expect(callback).not.toHaveBeenCalled();
  });

  it('accepts only an opaque RGB colour beside the illustration source (#571)', () => {
    const onIllustration = vi.fn();
    const bridge = mount({ onIllustration });
    const src = 'file:///book/publication/chart.svg#left';
    for (const background of [undefined, null, 0, '#12345678', 'transparent', 'url(file:///other.png)', '#abc123; color:red']) {
      arrive(bridge, { type: ILLUSTRATION_MESSAGE, src, background });
    }
    expect(onIllustration).not.toHaveBeenCalled();
    arrive(bridge, { type: ILLUSTRATION_MESSAGE, src, background: '#fee6ba' });
    expect(onIllustration).toHaveBeenCalledExactlyOnceWith(src, '#fee6ba');
  });

  it('hands on where each Contents fragment starts, whether or not the Blocks changed (#212)', () => {
    const seen = callbacks();
    const bridge = mount(seen);
    const message = { type: BLOCKS_MESSAGE, sectionIndex: 4, section: 'a.xhtml', blocks: [{ ...BLOCK, sectionIndex: 4 }], sizes: null, anchors: [['constructor', 0], ['c2', 3]] };
    arrive(bridge, message);
    arrive(bridge, message);
    expect(seen.onBlocks).toHaveBeenCalledTimes(1);
    expect(seen.onAnchors).toHaveBeenCalledTimes(2);
    expect(seen.onAnchors).toHaveBeenLastCalledWith(4, new Map([['constructor', 0], ['c2', 3]]));
    arrive(bridge, { type: BLOCKS_MESSAGE, sectionIndex: 5, section: 'b.xhtml', blocks: [], sizes: null });
    expect(seen.onAnchors).toHaveBeenCalledTimes(2);
  });

  it('delivers only the current Contents opening’s visible place, once', () => {
    const bridge = mount({});
    const old = vi.fn();
    const current = vi.fn();
    bridge.contentsPlace(old);
    bridge.contentsPlace(current);
    const reply = { type: 'openreader:contents-place', place: { sectionIndex: 1, block: 3 } };
    arrive(bridge, { ...reply, request: 1 });
    arrive(bridge, { ...reply, request: 2, place: { sectionIndex: 1, block: -1 } });
    expect(current).not.toHaveBeenCalled();
    arrive(bridge, { ...reply, request: 2 });
    arrive(bridge, { ...reply, request: 2 });
    expect(current).toHaveBeenCalledExactlyOnceWith(reply.place);
    expect(old).not.toHaveBeenCalled();
  });

  it('passes a Saved Highlight with a separate range check only when that check is text', () => {
    const bridge = mount({});
    const selected = vi.fn();
    bridge.setLookupEnabled(true);
    bridge.onSelection(selected);
    const location = { section: 0, cfi: 'range', text: 'Red\nfox', block: 0, endBlock: 0, offset: 0, inside: null, top: 0, bottom: 10 };
    const message = { type: SELECTION_MESSAGE, text: location.text, multipleWords: true, selecting: false };
    arrive(bridge, { ...message, location: { ...location, rangeText: 42 } });
    expect(selected).not.toHaveBeenCalled();
    arrive(bridge, { ...message, location: { ...location, rangeText: 'Redfox' } });
    expect(selected).toHaveBeenCalledWith(expect.objectContaining({ location: { ...location, rangeText: 'Redfox' } }));
  });

  it('drops a selection with no text while Look Up is on', () => {
    const bridge = mount({});
    const selected = vi.fn();
    bridge.setLookupEnabled(true);
    bridge.onSelection(selected);
    arrive(bridge, { type: SELECTION_MESSAGE, multipleWords: true, selecting: false });
    expect(selected).not.toHaveBeenCalled();
    arrive(bridge, { type: SELECTION_MESSAGE, text: 'word', multipleWords: false, selecting: false });
    expect(selected).toHaveBeenCalledWith(expect.objectContaining({ text: 'word' }));
  });

  it('only accepts a release from the current lookup generation (#578)', () => {
    const bridge = mount({});
    const selected = vi.fn();
    bridge.setLookupEnabled(true);
    bridge.onSelection(selected);
    const release = { type: SELECTION_MESSAGE, text: 'word', multipleWords: false, selecting: false };
    bridge.closeLookup(false);
    for (const generation of [undefined, null, -1, 0, 0.5, '1', 2]) arrive(bridge, { ...release, generation });
    expect(selected).not.toHaveBeenCalled();
    arrive(bridge, { ...release, generation: 1 });
    expect(selected).toHaveBeenCalledOnce();
  });
});
