import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BLOCKS_MESSAGE,
  DOCUMENT_MESSAGE,
  FOLLOWING_STATE_MESSAGE,
  ILLUSTRATION_MESSAGE,
  PROBLEM_MESSAGE,
  SELECTION_MESSAGE,
  TAP_MESSAGE,
} from '../../src/renderer/messages';
import { useReaderBridge, type ReaderBridge, type ReaderBridgeOptions } from '../../src/renderer/reader-bridge';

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
});
