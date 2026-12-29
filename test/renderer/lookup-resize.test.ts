import { createRequire } from 'node:module';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

import { HIGHLIGHT_PALETTE, highlightPaintMark } from '../../src/core/document/saved-highlight';
import { moveHighlight, readHighlights, saveHighlight } from '../../src/app/saved-highlight-store';
import { createDrawerTurns } from '../../src/app/drawer-turns';
import { FOLLOWING_STATE_MESSAGE, HIGHLIGHT_GROUPS_MESSAGE, PROBLEM_MESSAGE, SELECTION_MESSAGE, TAP_MESSAGE, readWebViewMessage } from '../../src/renderer/messages';
import { type Section, standInPage } from './stand-in-page';

/** The complete page program and installed epub.js CFI codec, manager.resize,
 * getContents and Rendition.onResized. DOM Range, Selection, layout, focus and
 * iframe replacement are doubles; this cannot establish WebKit painting,
 * keyboard/first-responder ownership or native handle interaction. */
const require = createRequire(import.meta.url);
const module = { exports: {} as {
  Contents: { prototype: { cfiFromNode(node: any): string; cfiFromRange(range: any): string; range(cfi: string): any } };
  Rendition: { prototype: { requireManager(name: string): { prototype: any }; onResized: (...args: any[]) => void } };
} };
const global: Record<string, unknown> = {
  module, exports: module.exports, require: () => function JSZip() {},
  navigator: { userAgent: '' }, document: {}, setTimeout, clearTimeout,
};
global.window = global;
global.self = global;
vm.runInNewContext(require('@epubjs-react-native/core/lib/commonjs/epubjs.js').default, global);
const codec = module.exports.Contents.prototype;
const renditionPrototype = module.exports.Rendition.prototype;
const managerPrototype = renditionPrototype.requireManager.call({}, 'continuous').prototype;

function rangeDocument(doc: any, measureText: boolean) {
  function offset(node: any, at: number) {
    let total = 0;
    let found = false;
    function walk(one: any) {
      if (found) return;
      if (one === node) {
        total += one.nodeType === 3 ? at : Array.from(one.childNodes).slice(0, at).reduce((n: number, child: any) => n + child.textContent.length, 0);
        found = true;
      } else if (one.nodeType === 3) total += one.textContent.length;
      else for (const child of Array.from(one.childNodes) as any[]) walk(child);
    }
    walk(doc.documentElement);
    return total;
  }
  for (const element of Array.from(doc.getElementsByTagName('*')) as any[]) {
    // The bundled CFI codec reads the DOM id property. xmldom only exposes the attribute.
    Object.defineProperty(element, 'id', { get: () => element.getAttribute('id') ?? '' });
    Object.defineProperty(element, 'children', { get: () => Array.from(element.childNodes).filter((child: any) => child.nodeType === 1) });
  }
  doc.createRange = () => {
    const range: any = {
      startContainer: doc, startOffset: 0, endContainer: doc, endOffset: 0,
      get collapsed() { return this.startContainer === this.endContainer && this.startOffset === this.endOffset; },
      get commonAncestorContainer() {
        const parents = new Set();
        for (let node = this.endContainer; node; node = node.parentNode) parents.add(node);
        for (let node = this.startContainer; node; node = node.parentNode) if (parents.has(node)) return node;
        return null;
      },
      setStart(node: any, at: number) { this.startContainer = node; this.startOffset = at; },
      setEnd(node: any, at: number) { this.endContainer = node; this.endOffset = at; },
      comparePoint(node: any, at: number) {
        const point = offset(node, at);
        if (point < offset(this.startContainer, this.startOffset)) return -1;
        if (point > offset(this.endContainer, this.endOffset)) return 1;
        return 0;
      },
      compareBoundaryPoints(how: number, other: any) {
        const side = how === 0 ? 'start' : 'end';
        return Math.sign(offset(this[side + 'Container'], this[side + 'Offset']) -
          offset(other[side + 'Container'], other[side + 'Offset']));
      },
      cloneRange() {
        const copy = doc.createRange();
        copy.setStart(this.startContainer, this.startOffset);
        copy.setEnd(this.endContainer, this.endOffset);
        return copy;
      },
      selectNode(node: any) { this.setStart(node, 0); this.setEnd(node, node.childNodes.length); },
      getClientRects() {
        if (!measureText) return [doc.selectionRect];
        const x = offset(this.startContainer, this.startOffset) - offset(doc.body, 0) + doc.selectionRect.left;
        const width = offset(this.endContainer, this.endOffset) - offset(this.startContainer, this.startOffset);
        return [{ ...doc.selectionRect, left: x, right: x + width, width }];
      },
      getBoundingClientRect: () => doc.selectionRect,
      toString() { return doc.documentElement.textContent.slice(offset(this.startContainer, this.startOffset), offset(this.endContainer, this.endOffset)); },
    };
    return range;
  };
  return offset;
}

const body = '<p>hope then hope <b>again</b> today.</p>';
function fixture(deferred = false, measureText = false, html = body, markdown = false) {
  const nativeEvents: (() => void)[] = [];
  const trace: string[] = [];
  const page = standInPage({ resize(width, height, target) {
    managerPrototype.resize.call(page.manager, width, height, target);
  } });
  const liveContents = page.rendition.getContents;
  Object.assign(page.manager, {
    _stageSize: { width: 400, height: 800 }, viewSettings: {},
    bounds: () => ({}), updateLayout() {},
    clear() {
      trace.push('clear');
      for (const content of liveContents()) {
        const frame = content.document.defaultView.frameElement;
        if (page.document.activeElement === frame) page.document.activeElement = page.document.body;
        frame.isConnected = false;
        content.document.defaultView = null;
      }
    },
    emit(event: string, size: object, target?: string) {
      if (event === 'resized') renditionPrototype.onResized.call(page.rendition, size, target);
    },
  });
  page.manager.stage.size = (width: number, height: number) => ({ width, height });
  page.manager.views.forEach = (fn: (view: object) => void) => liveContents().forEach((contents) => { fn({ contents }); });
  page.rendition.getContents = () => managerPrototype.getContents.call(page.manager);
  page.manager.scrolledLocation = () => page.rendition.getContents().map((c) => ({ index: c.sectionIndex, mapping: { start: 'viewport-anchor' } }));
  Object.assign(page.rendition, { located: (list: any[]) => list.length ? { start: { index: list[0].index, cfi: list[0].mapping.start } } : null });
  function notify(section: Section) {
    const fire = () => { for (const listener of section.listeners.get('selectionchange') ?? []) listener.fn({ currentTarget: section.document }); };
    if (deferred) nativeEvents.push(fire); else fire();
  }
  function add(index = 6) {
    const section = page.addSection(index, html);
    const doc = section.document;
    if (markdown) doc.body.setAttribute('data-or-markdown', '2');
    const offset = rangeDocument(doc, measureText);
    const createSvg = doc.createElementNS.bind(doc);
    doc.createElementNS = (namespace: string, tag: string) => Object.assign(createSvg(namespace, tag), {
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
    });
    doc.defaultView.ResizeObserver = class { observe() {} disconnect() {} };
    doc.removeEventListener = vi.fn();
    doc.fonts = { addEventListener() {}, removeEventListener() {} };
    doc.activeElement = doc.body;
    doc.visibilityState = 'visible';
    doc.selectionRect = { top: 100, bottom: 118, left: 20, right: 60, width: 40, height: 18 };
    const frame = Object.assign(doc.defaultView.frameElement, {
      tagName: 'IFRAME', ownerDocument: page.document, contentDocument: doc, isConnected: true,
      getBoundingClientRect: () => ({ top: 0, bottom: 800, left: 0, right: 400, width: 400, height: 800 }),
      getClientRects() { return this.isConnected ? [this.getBoundingClientRect()] : []; },
      focus: vi.fn((options: FocusOptions) => {
        trace.push('focus');
        page.document.activeElement = frame;
        // A missing preventScroll would have moved the fake Browsing page.
        if (!options?.preventScroll) page.stage.scrollTop = 0;
        page.document.dispatchEvent({ type: 'focusin', target: frame });
      }),
    });
    doc.hasFocus = () => !!doc.defaultView && page.document.activeElement === frame;
    let range: any = null;
    let backward = false;
    const selection = {
      get isCollapsed() { return !range || range.collapsed; },
      get rangeCount() { return range ? 1 : 0; },
      get anchorNode() { return backward ? range?.endContainer : range?.startContainer; },
      get anchorOffset() { return backward ? range?.endOffset : range?.startOffset; },
      get focusNode() { return backward ? range?.startContainer : range?.endContainer; },
      get focusOffset() { return backward ? range?.startOffset : range?.endOffset; },
      getRangeAt(index = 0) {
        if (index !== 0 || !range) throw new RangeError('Selection has no such range');
        return range;
      },
      toString: () => section.selected,
      removeAllRanges() { range = null; section.selected = ''; notify(section); },
      addRange(next: any) { range = next; backward = false; section.selected = range.toString(); notify(section); },
      setBaseAndExtent(anchor: any, a: number, focus: any, f: number) {
        trace.push('range');
        range = doc.createRange();
        backward = offset(anchor, a) > offset(focus, f);
        range.setStart(backward ? focus : anchor, backward ? f : a);
        range.setEnd(backward ? anchor : focus, backward ? a : f);
        section.selected = range.toString();
        notify(section);
      },
    };
    doc.getSelection = () => doc.defaultView ? selection : null;
    Object.assign(page.rendition.getContents().find((c) => c.document === doc), {
      cfiBase: '/6/' + (index + 1) * 2, cfiFromRange: codec.cfiFromRange, range: codec.range,
      locationOf: () => ({ top: 0, left: 0 }),
    });
    page.sweep();
    return { section, doc, frame, selection, text: doc.getElementsByTagName('p')[0].firstChild };
  }
  function flush() {
    for (const event of nativeEvents.splice(0)) event();
    page.flushTimers();
  }
  const first = add();
  page.send({ kind: 'lookup', enabled: true });
  function choose(one = first, start = 10, end = 14, backward = false, settle = true) {
    page.document.activeElement = one.frame;
    one.selection.setBaseAndExtent(one.text, backward ? end : start, one.text, backward ? start : end);
    for (const event of nativeEvents.splice(0)) event();
    if (settle) page.flushTimers();
  }
  function complete(index = 6, beforeFrame: (next: ReturnType<typeof add>) => void = () => {}) {
    const next = add(index);
    page.rendition.emit('displayed');
    beforeFrame(next);
    for (let i = 0; i < 5; i++) page.frame();
    flush();
    return next;
  }
  return {
    page, first, choose, complete, flush, add, trace,
    resize: (width = 700, height = 500) => page.manager.resize(width, height),
    messages: () => page.posted.filter((m) => m.type === SELECTION_MESSAGE),
    problems: () => page.posted.filter((m) => m.type === PROBLEM_MESSAGE),
  };
}

describe('lookup selection survives the iframe replacement on resize (#346)', () => {
  it.each(['none', 'before', 'after', 'already browsing', 'before then resume'])(
    'distinguishes a resize from paused Browsing on lookup close (movement %s, #762)', movement => {
      const f = fixture();
      if (movement === 'already browsing') f.page.send({ kind: 'browse' });
      f.choose();
      if (movement.startsWith('before')) f.page.stage.scrollTop += 100;
      f.resize();
      // The same visible passage is at a different pixel offset after reflow.
      f.page.stage.scrollTop = 4200;
      f.complete();
      if (movement === 'after') f.page.stage.scrollTop += 100;
      const resumeFollow = movement === 'before then resume';
      f.page.send({ kind: 'lookup', close: true, resumeFollow });
      const changes = f.page.posted.filter(m => m.type === FOLLOWING_STATE_MESSAGE).map(m => m.following);
      expect(changes).toEqual(movement === 'none' || resumeFollow ? [false, true] : [false]);
    },
  );

  it.each([false, true])('restores the exact repeated word without another selection message (deferred=%s)', (deferred) => {
    const f = fixture(deferred);
    f.choose();
    const before = f.messages();
    expect(before.map((m) => m.selecting)).toEqual([true, false]);
    f.resize();
    expect(f.first.doc.getSelection()).toBeNull();
    const next = f.complete();
    expect(next.selection.toString()).toBe('hope');
    expect(next.selection.getRangeAt(0).startOffset).toBe(10);
    expect(f.messages()).toEqual(before);
    expect(f.problems()).toEqual([]);
    f.page.send({ kind: 'lookup', close: true });
    expect(next.selection.rangeCount).toBe(0);
  });

  it('keeps the range direction and spans inline markup', () => {
    const f = fixture();
    const bold = f.first.doc.getElementsByTagName('b')[0].firstChild;
    f.first.selection.setBaseAndExtent(bold, 5, f.first.text, 10);
    f.flush();
    const before = f.messages();
    f.resize();
    const next = f.complete();
    expect(next.selection.toString()).toBe('hope again');
    expect(next.selection.anchorNode.parentNode.tagName).toBe('b');
    expect(next.selection.focusOffset).toBe(10);
    expect(f.messages()).toEqual(before);
    expect(f.problems()).toEqual([]);
  });

  it('also keeps the last reported range if WebKit clears selection before manager.resize', () => {
    const f = fixture();
    f.choose();
    f.first.selection.removeAllRanges();
    f.resize();
    expect(f.complete().selection.toString()).toBe('hope');
    expect(f.messages()).toHaveLength(2);
  });

  it('finishes the original release debounce while its old document is gone, only once', () => {
    const f = fixture(true);
    f.choose(f.first, 10, 14, false, false);
    expect(f.messages().map((m) => m.selecting)).toEqual([true]);
    f.resize();
    f.flush();
    expect(f.messages().map((m) => m.selecting)).toEqual([true, false]);
    expect(f.complete().selection.toString()).toBe('hope');
    expect(f.messages().map((m) => m.selecting)).toEqual([true, false]);
  });

  it('survives a second resize before any document has returned', () => {
    const f = fixture();
    f.choose();
    f.resize();
    f.resize(750, 600);
    expect(f.complete().selection.toString()).toBe('hope');
    expect(f.messages()).toHaveLength(2);
  });

  it('does not suppress a real new selection of the same word at a different offset', () => {
    const f = fixture();
    f.choose();
    f.resize();
    const next = f.complete();
    f.choose(next, 0, 4);
    expect(f.messages().map((m) => m.selecting)).toEqual([true, false, true, false]);
    f.resize(400, 800);
    expect(f.complete().selection.getRangeAt(0).startOffset).toBe(0);
  });

  it('a close during redisplay prevents resurrection', () => {
    const f = fixture();
    f.choose();
    f.resize();
    f.page.send({ kind: 'lookup', close: true });
    expect(f.complete().selection.rangeCount).toBe(0);
    expect(f.problems()).toEqual([]);
    expect(f.messages()).toHaveLength(2);
  });

  it('does not display an absent selection section instead of the Browsing passage', () => {
    const f = fixture();
    f.choose();
    f.resize();
    expect(f.complete(8).selection.rangeCount).toBe(0);
    expect(f.page.displays).toEqual(['viewport-anchor']);
    expect(f.messages()).toHaveLength(2);
    expect(f.problems()).toEqual([]);
  });
});

describe('lookup resize restores only originally owned iframe focus (#350, #355)', () => {
  it('restores focus after the exact range, with preventScroll and no extra lookup/Following message or redisplay', () => {
    const f = fixture();
    f.choose();
    const before = f.page.posted.filter((m) => m.type !== 'openreader:blocks');
    const top = f.page.stage.scrollTop;
    f.trace.length = 0;
    f.resize();
    const next = f.complete();
    expect(f.trace).toEqual(['clear', 'range', 'focus']);
    expect(next.frame.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    expect(next.doc.hasFocus()).toBe(true);
    expect(next.selection.toString()).toBe('hope');
    expect(codec.cfiFromRange.call(f.page.rendition.getContents()[0], next.selection.getRangeAt(0)))
      .toBe('epubcfi(/6/14!/4/2,/1:10,/1:14)');
    expect(f.page.stage.scrollTop).toBe(top);
    expect(f.page.displays).toEqual(['viewport-anchor']);
    expect(f.page.posted.filter((m) => m.type !== 'openreader:blocks')).toEqual(before);
  });

  it('transfers only that ownership through a subsequent resize and keeps a backward range', () => {
    const f = fixture();
    f.choose(f.first, 10, 14, true);
    f.resize();
    const next = f.complete();
    expect(next.frame.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    f.resize(400, 800);
    const current = f.complete();
    expect(current.frame.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    expect(current.selection.anchorOffset).toBe(14);
    expect(current.selection.focusOffset).toBe(10);
    expect(f.messages()).toHaveLength(2);
  });

  it('captures selection-owned focus before the OS resize blur, not only inside manager.resize', () => {
    const f = fixture();
    f.choose();
    f.page.document.activeElement = f.page.document.body; // OS resize blur; no new input/focus owner
    expect(f.first.doc.hasFocus()).toBe(false);
    f.resize();
    expect(f.complete().frame.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  });

  it('retains the original ownership across two resizes before replacement, but runs only the current callback', () => {
    const f = fixture();
    f.choose();
    f.resize();
    const stale = f.add();
    f.page.rendition.emit('displayed');
    f.resize(750, 600);
    const current = f.complete();
    expect(stale.frame.focus).not.toHaveBeenCalled();
    expect(current.frame.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    expect(f.messages()).toHaveLength(2);
  });

  it('does not acquire focus from a selection that never owned the iframe focus', () => {
    const f = fixture();
    f.page.document.activeElement = f.page.document.body;
    f.first.selection.setBaseAndExtent(f.first.text, 10, f.first.text, 14);
    f.flush();
    f.resize();
    expect(f.complete().frame.focus).not.toHaveBeenCalled();
  });

  it.each(['close', 'disable', 'hide', 'pagehide'])('%s cancels a queued focus repair permanently', (kind) => {
    const f = fixture();
    f.choose();
    f.resize();
    const next = f.complete(6, () => {
      if (kind === 'close') f.page.send({ kind: 'lookup', close: true });
      if (kind === 'disable') f.page.send({ kind: 'lookup', enabled: false });
      if (kind === 'hide') {
        f.page.document.visibilityState = 'hidden';
        f.page.document.dispatchEvent({ type: 'visibilitychange' });
        f.page.document.visibilityState = 'visible';
      }
      if (kind === 'pagehide') f.page.window.dispatchEvent({ type: 'pagehide' });
    });
    expect(next.frame.focus).not.toHaveBeenCalled();
    f.resize(400, 800);
    expect(f.complete().frame.focus).not.toHaveBeenCalled();
    expect(f.problems()).toEqual([]);
  });

  it.each(['input', 'other-frame', 'button'])('does not take focus back after an intervening %s, even if it blurs again', (kind) => {
    const f = fixture();
    f.choose();
    const target = { tagName: kind === 'input' ? 'INPUT' : kind === 'other-frame' ? 'IFRAME' : 'BUTTON' };
    f.page.document.activeElement = target;
    f.page.document.dispatchEvent({ type: 'focusin', target });
    f.page.document.activeElement = f.page.document.body;
    f.resize();
    expect(f.complete().frame.focus).not.toHaveBeenCalled();
    expect(f.messages()).toHaveLength(2);
  });

  it.each(['pointerdown', 'touchstart', 'wheel', 'keydown', 'beforeinput'])('an intervening %s cancels a pending focus repair', (type) => {
    const f = fixture();
    f.choose();
    f.resize();
    const next = f.complete(6, () => f.page.document.dispatchEvent({ type, target: f.page.document.body }));
    expect(next.frame.focus).not.toHaveBeenCalled();
    expect(next.selection.rangeCount).toBe(0);
  });

  it.each(['INPUT', 'TEXTAREA', 'SELECT', 'contenteditable'])('never captures focus from the original %s editor', (tag) => {
    const f = fixture();
    f.first.doc.activeElement = { tagName: tag, isContentEditable: tag === 'contenteditable' };
    f.choose();
    f.first.doc.activeElement = f.first.doc.body;
    f.resize();
    expect(f.complete().frame.focus).not.toHaveBeenCalled();
  });

  it.each(['focusin', 'pointerdown', 'touchstart', 'wheel', 'keydown', 'beforeinput'])('the section document also cancels focus on %s', (type) => {
    const f = fixture();
    f.choose();
    const target = { tagName: 'INPUT', ownerDocument: f.first.doc };
    for (const listener of f.first.section.listeners.get(type) ?? []) {
      listener.fn({ type, target, currentTarget: f.first.doc });
    }
    f.first.doc.activeElement = f.first.doc.body;
    f.resize();
    expect(f.complete().frame.focus).not.toHaveBeenCalled();
  });

  it('does not steal an editable field in the replacement document', () => {
    const f = fixture();
    f.choose();
    f.resize();
    const next = f.complete(6, (one) => {
      one.doc.activeElement = { tagName: 'DIV', isContentEditable: true };
      f.page.document.activeElement = one.frame;
    });
    expect(next.frame.focus).not.toHaveBeenCalled();
    expect(f.page.document.activeElement).toBe(next.frame);
    expect(next.doc.activeElement.isContentEditable).toBe(true);
    expect(next.selection.rangeCount).toBe(0);
  });

  it('does not focus when another DOM control remains active after redisplay', () => {
    const f = fixture();
    f.choose();
    f.resize();
    const target = { tagName: 'INPUT' };
    const next = f.complete(6, () => { f.page.document.activeElement = target; });
    expect(next.frame.focus).not.toHaveBeenCalled();
    expect(f.page.document.activeElement).toBe(target);
    expect(next.selection.rangeCount).toBe(0);
  });

  it.each(['detached', 'hidden', 'offscreen', 'offscreen-range', 'different-document'])('does not focus a %s target or display another section', (kind) => {
    const f = fixture();
    f.choose();
    f.resize();
    const next = f.complete(6, (one) => {
      if (kind === 'detached') one.frame.isConnected = false;
      if (kind === 'hidden') one.frame.getAttribute = (name: string) => name === 'style' ? 'visibility: hidden' : null;
      if (kind === 'offscreen') one.frame.getBoundingClientRect = () => ({ top: 900, bottom: 1700, left: 0, right: 400, width: 400, height: 800 });
      if (kind === 'offscreen-range') one.doc.selectionRect = { top: 1000, bottom: 1018, left: 20, right: 60, width: 40, height: 18 };
      if (kind === 'different-document') one.frame.contentDocument = {};
    });
    expect(next.frame.focus).not.toHaveBeenCalled();
    expect(f.page.displays).toEqual(['viewport-anchor']);
    expect(f.problems()).toEqual([]);
  });

  it.each([
    ['overlapping coverage', 50, 'normal', false],
    ['zero height', 40, 'normal', false],
    ['zero width', 30, 'zero', false],
    ['disjoint horizontal bounds', 30, 'disjoint', false],
    ['partially exposed range', 30, 'normal', true],
  ] as const)('requires positive clipped viewport area (%s)', (_name, bottomPx, horizontal, shouldFocus) => {
    const f = fixture();
    f.choose();
    const before = f.messages();
    const top = f.page.stage.scrollTop;
    f.resize();
    const next = f.complete(6, (one) => {
      const frameLeft = horizontal === 'disjoint' ? 60 : 0;
      f.page.stage.getBoundingClientRect = () => ({ top: 0, bottom: 100,
        left: horizontal === 'zero' ? 55 : 0, right: horizontal === 'zero' ? 55 : horizontal === 'disjoint' ? 50 : 400 });
      one.frame.getBoundingClientRect = () => ({ top: 0, bottom: 800, left: frameLeft, right: frameLeft + 400, width: 400, height: 800 });
      one.doc.selectionRect = { top: 45, bottom: 65, left: 45 - frameLeft, right: 65 - frameLeft, width: 20, height: 20 };
      f.page.send({ kind: 'bar', coveredPx: 60 });
      f.page.send({ kind: 'inset', bottomPx });
      // Keep the independent Browsing anchor at the bar's visible edge.
      f.page.rendition.getContents()[0].locationOf = () => ({ top: 60, left: 0 });
    });
    if (shouldFocus) expect(next.frame.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    else expect(next.frame.focus).not.toHaveBeenCalled();
    expect(next.selection.toString()).toBe('hope');
    expect(next.selection.getRangeAt(0).startOffset).toBe(10);
    expect(next.selection.getRangeAt(0).endOffset).toBe(14);
    expect(f.messages()).toEqual(before);
    expect(f.page.stage.scrollTop).toBe(top);
    expect(f.page.displays).toEqual(['viewport-anchor']);
    expect(f.problems()).toEqual([]);
  });

  it.each(['actions/rename', 'actions/debug-note', 'actions/move/create-folder'])('the existing drawer queue closes lookup before %s can own native input', (task) => {
    const f = fixture();
    const turns = createDrawerTurns();
    turns.ask('lookup', () => {
      // LookupDrawer.onClose -> useLookup.close -> ReaderBridge.closeLookup.
      f.page.send({ kind: 'lookup', close: true });
      turns.leave('lookup');
    });
    f.choose();
    f.resize();
    const next = f.complete(6, () => {
      turns.ask(task, () => turns.leave(task));
      expect(turns.isUp(task)).toBe(false);
      turns.gone('lookup');
      expect(turns.isUp(task)).toBe(true);
    });
    expect(next.frame.focus).not.toHaveBeenCalled();
    expect(next.selection.rangeCount).toBe(0);
    expect(f.problems()).toEqual([]);
  });

  it('does not focus another section when the selected one has been trimmed', () => {
    const f = fixture();
    f.choose();
    f.resize();
    expect(f.complete(8).frame.focus).not.toHaveBeenCalled();
    expect(f.page.displays).toEqual(['viewport-anchor']);
  });

  it('preserves a new selection and its backward direction instead of applying an old callback', () => {
    const f = fixture();
    f.choose();
    f.resize();
    const next = f.complete(6, (one) => f.choose(one, 0, 4, true));
    expect(next.frame.focus).not.toHaveBeenCalled();
    expect(next.selection.anchorOffset).toBe(4);
    expect(next.selection.focusOffset).toBe(0);
    expect(f.messages().map((m) => m.selecting)).toEqual([true, false, true, false]);
    f.resize(400, 800);
    const current = f.complete();
    expect(current.frame.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    expect(current.selection.anchorOffset).toBe(4);
    expect(current.selection.focusOffset).toBe(0);
    expect(f.messages()).toHaveLength(4);
  });
});

it('reports a lost expansion once without asking for another lookup after the chapter is trimmed (#1117)', () => {
  const f = fixture(true);
  f.choose(f.first, 5, 14);
  const whole = f.messages().at(-1)!.location.cfi;
  f.choose(f.first, 10, 14);
  const word = f.messages().at(-1)!;
  const count = f.messages().length;
  f.page.manager.clear();
  f.page.send({ kind: 'lookup', expand: { from: word.location.cfi, to: whole, request: 7 } });
  f.flush();
  expect(f.messages()).toHaveLength(count);
  expect(f.page.posted.filter(m => m.type === 'openreader:expansion-failed').map(readWebViewMessage))
    .toEqual([{ type: 'openreader:expansion-failed', request: 7 }]);
  expect(f.problems()).toEqual([]);
});

it('expands the handles to a saved passage, keeps its session during drags and releases it for a new word', () => {
  const f = fixture(true);
  f.choose(f.first, 5, 14);
  const whole = f.messages().at(-1)!.location.cfi;
  f.choose(f.first, 10, 14);
  const word = f.messages().at(-1)!;
  f.page.send({ kind: 'lookup', expand: { from: word.location.cfi, to: whole } });
  f.flush();
  expect(f.first.selection.anchorOffset).toBe(5);
  expect(f.first.selection.focusOffset).toBe(14);
  expect(f.messages().at(-1)).toMatchObject({ session: word.session, selecting: false, location: { cfi: whole } });
  f.choose(f.first, 5, 12);
  expect(f.messages().at(-1)?.session).toBe(word.session);
  f.choose(f.first, 0, 4);
  expect(f.messages().at(-1)?.session).not.toBe(word.session);
  f.page.send({ kind: 'lookup', expand: { from: word.location.cfi, to: whole } });
  expect(f.first.selection.toString()).toBe('hope');
});

it.each([
  { gesture: 'press on the suffix', x: 244, y: 193, continues: false },
  { gesture: 'press on the adjacent letter', x: 190, y: 193, continues: false },
  { gesture: 'grab of the end handle', x: 186, y: 213, continues: true },
])('distinguishes a $gesture when the new word shares the old start', ({ x, y, continues }) => {
  const f = fixture();
  const { doc, section } = f.first;
  doc.selectionRect = { left: 147, right: 184, top: 179, bottom: 207, width: 37, height: 28 };
  f.choose(f.first, 0, 2);
  const prefix = f.messages().at(-1)!.session;
  const touch = { identifier: 1, clientX: x, clientY: y };
  for (const listener of section.listeners.get('touchstart') ?? []) {
    listener.fn({ currentTarget: doc, touches: [touch] });
  }
  f.choose(f.first, 0, 4, false, false);
  for (const listener of section.listeners.get('touchend') ?? []) {
    listener.fn({ currentTarget: doc, touches: [], changedTouches: [touch] });
  }
  f.flush();
  expect(f.messages().at(-1)!.session === prefix).toBe(continues);
});

it.each([
  ['paragraphs', '<p>Red</p><p>fox</p>', 'Red\n\nfox'],
  ['line break', '<p>Red<br/>fox</p>', 'Red\nfox'],
  ['inline', '<p>Red <em>fox</em></p>', 'Red fox'],
])('saves and adjusts the visible excerpt across %s, then paints its original range (#404)', (name, html, visible) => {
  const f = fixture(true, true, html);
  const { doc, text, section, selection } = f.first;
  let last = doc.body;
  while (last.lastChild) last = last.lastChild;
  function select(end: number, plainText: string) {
    selection.setBaseAndExtent(text, 0, last, end);
    // WebKit Selection includes the rendered break. DOM Range has only text nodes.
    section.selected = plainText;
    f.flush();
    const message = readWebViewMessage(f.messages().at(-1));
    if (message?.type !== SELECTION_MESSAGE || !message.location || message.selecting) throw new Error('Missing settled passage');
    return message.location;
  }
  const whole = select(3, visible);
  const id = saveHighlight(name, whole, 'Six', 'six');
  expect(readHighlights(name)[0].text).toBe(visible);
  const adjusted = select(2, visible.slice(0, -1));
  moveHighlight(name, id, adjusted, 'Six', 'six');
  const [mark] = readHighlights(name);
  expect(mark).toMatchObject({ id, text: visible.slice(0, -1), cfi: adjusted.cfi });
  const paint = highlightPaintMark(mark);
  f.page.send({ kind: 'lookup', close: true });
  f.page.send({ kind: 'savedHighlights', marks: [paint] });
  f.resize();
  const reopened = f.complete();
  const rects = () => Array.from(reopened.doc.getElementsByTagName('rect') as ArrayLike<Element>);
  expect(rects().map(rect => rect.getAttribute('width'))).toEqual([String(text.length), '2']);
  // A mark whose CFI resolves to different words must still be refused.
  f.page.send({ kind: 'savedHighlights', marks: [{ ...paint, cfi: whole.cfi }] });
  expect(rects()).toHaveLength(0);
});

it('can save and recover the repeated value in the second cell of a silent table (#902)', () => {
  const f = fixture(false, true, '<p>Values.</p><div class="or-table-scroll" data-or-silent="true">' +
    '<table><tbody><tr><td>37</td><td>37</td></tr></tbody></table></div><p>End.</p>', true);
  const cell = f.first.doc.getElementsByTagName('td')[1].firstChild;
  f.first.selection.setBaseAndExtent(cell, 0, cell, 2);
  f.flush();
  const location = f.messages().at(-1)?.location;
  expect(location).toMatchObject({ text: '37', block: 0, endBlock: 0, offset: 9 });
  expect(f.page.blocks(f.first.section).map(b => b.text)).toEqual(['Values.', 'End.']);
  f.page.send({ kind: 'lookup', close: true });
  f.page.send({ kind: 'savedHighlights', marks: [{ ...location, id: 1, colour: 'green' }] });
  f.resize();
  const next = f.complete();
  const rects = next.doc.getElementsByTagName('rect');
  expect(rects).toHaveLength(1);
  expect(rects[0].getAttribute('x')).toBe('29');
  expect(f.problems()).toEqual([]);
});

it('orders Saved Highlights from successive silent tables before the first spoken paragraph (#981)', () => {
  const table = (value: string) => '<div class="or-table-scroll"><table data-or-silent="true">' +
    '<tbody><tr><td>Column</td><td>' + value + '</td></tr></tbody></table></div>';
  const f = fixture(false, true, table('First') + table('Second') + '<p>Later.</p>', true);
  const { doc, section, selection } = f.first;
  const cells = doc.getElementsByTagName('td');
  const name = 'leading tables #981';
  // Save in reverse so neither creation time nor a shared offset can stand in for order.
  for (const node of [doc.getElementsByTagName('p')[0], cells[3], cells[1]]) {
    const text = node.firstChild;
    selection.setBaseAndExtent(text, 0, text, text.length);
    f.flush();
    saveHighlight(name, f.messages().at(-1).location, 'Chapter', 'one');
  }
  expect(readHighlights(name).map(row => row.text)).toEqual(['First', 'Second', 'Later.']);
  expect(f.page.blocks(section).map(block => block.text)).toEqual(['Later.']);
});

it('keeps a silent reference before following prose without moving speech or tap offsets (#981)', () => {
  const f = fixture(false, true, '<p>Lee<sup data-or-silent="true">12</sup><b> reported.</b></p>', true);
  const { doc, section, selection } = f.first;
  const after = doc.getElementsByTagName('b')[0];
  f.page.click(section, after);
  const name = 'inline reference #981';
  for (const text of [after.firstChild, doc.getElementsByTagName('sup')[0].firstChild]) {
    selection.setBaseAndExtent(text, 1, text, text.length);
    f.flush();
    saveHighlight(name, f.messages().at(-1).location, 'Chapter', 'one');
  }
  expect(readHighlights(name).map(row => row.text)).toEqual(['2', 'reported.']);
  expect(f.page.blocks(section)[0].text).toBe('Lee reported.');
  expect(f.page.posted).toContainEqual({ type: TAP_MESSAGE, block: '6.0', offset: 4 });
});

it('moves and clips the Saved Highlight and Note fold with a sliding table (#902)', () => {
  const f = fixture(false, true, '<p>Grid</p><div class="or-table-scroll" data-or-silent="true">' +
    '<table><tbody><tr><td>1234567890</td></tr></tbody></table></div>', true);
  const { doc, section, selection } = f.first;
  const cell = doc.getElementsByTagName('td')[0].firstChild;
  const table = doc.getElementsByTagName('div')[0];
  table.getBoundingClientRect = () => ({ left: 20, right: 30, top: 100, bottom: 118 });
  selection.setBaseAndExtent(cell, 0, cell, 10);
  f.flush();
  const location = f.messages().at(-1)?.location;
  f.page.send({ kind: 'lookup', close: true });
  f.page.send({ kind: 'savedHighlights', marks: [{ ...location, id: 1, colour: 'green', hasNote: true }] });
  const rects = () => Array.from(doc.getElementsByTagName('rect') as ArrayLike<Element>, rect =>
    [rect.getAttribute('x'), rect.getAttribute('width')]);
  const scrollTo = (left: number) => {
    doc.selectionRect.left = 20 - left;
    for (const listener of section.listeners.get('scroll') ?? []) {
      if (listener.capture) listener.fn({ target: table, currentTarget: doc });
    }
    f.page.frame();
  };
  expect(rects()).toEqual([['24', '6']]);
  expect(doc.getElementsByTagName('path')).toHaveLength(0);
  scrollTo(4);
  expect(rects()).toEqual([['20', '10']]);
  expect(doc.getElementsByTagName('path')).toHaveLength(2);
  scrollTo(11);
  expect(rects()).toEqual([['20', '3']]);
  expect(doc.getElementsByTagName('path')[1].getAttribute('d')).toBe('M20 100l3 3h-3Z');
  scrollTo(40);
  expect(rects()).toEqual([]);
  expect(doc.getElementsByTagName('path')).toHaveLength(0);
  expect(f.problems()).toEqual([]);
});

it('captures the range of the second occurrence and repaints it when its chapter is recreated', () => {
  const f = fixture(false, true);
  f.choose();
  const location = f.messages().at(-1)?.location;
  expect(location).toMatchObject({ text: 'hope', section: 6, block: 0, offset: 10, endBlock: 0 });
  const mark = { ...location, id: 1, colour: 'green', hasNote: true, chapter: 'Six', chapterKey: 'six' };
  f.page.send({ kind: 'savedHighlights', marks: [mark] });
  const rects = (doc: typeof f.first.doc) => Array.from(doc.getElementsByTagName('rect')) as Element[];
  expect(rects(f.first.doc).map(rect => rect.getAttribute('width'))).toEqual(['4']);
  const originalX = rects(f.first.doc)[0].getAttribute('x');
  const folds = (doc: typeof f.first.doc) => Array.from(doc.getElementsByTagName('path') as ArrayLike<Element>)
    .filter(path => path.hasAttribute('data-note-fold'));
  expect(folds(f.first.doc)).toHaveLength(1);
  f.resize();
  const next = f.complete();
  expect(rects(next.doc).map(rect => rect.getAttribute('x'))).toEqual([originalX]);
  expect(folds(next.doc)).toHaveLength(1);
  f.page.send({ kind: 'savedHighlights', marks: [{ ...mark, hasNote: false }] });
  expect(folds(next.doc)).toHaveLength(0);
  expect(rects(next.doc)).toHaveLength(1);
  f.page.send({ kind: 'savedHighlights', marks: [] });
  expect(rects(next.doc)).toEqual([]);
});

it('keeps the saved passage and underlines just the part covered by the speech highlight', () => {
  const f = fixture(false, true);
  f.choose();
  const location = f.messages().at(-1)?.location;
  const mark = { ...location, id: 1, colour: 'purple', chapter: 'Six', chapterKey: 'six' };
  f.page.send({ kind: 'savedHighlights', marks: [mark] });
  f.page.send({ kind: 'lookup', close: true });
  const [block] = f.page.blocks(f.first.section);
  const highlights = f.first.doc.defaultView.CSS.highlights;
  const paint = () => Array.from(f.first.doc.getElementsByTagName('rect') as ArrayLike<Element>,
    rect => [rect.getAttribute('width'), rect.getAttribute('height')]);
  const speak = (start: number, end: number) => f.page.send({
    kind: 'speak', utterance: start, utteranceRanges: [{ block: block.id, start, end, text: block.text.slice(start, end) }],
    words: null, durationMs: 1000, reveal: false,
  });
  speak(0, 12);
  expect(paint()).toEqual([['2', '18'], ['2', '1']]);
  const line = f.first.doc.getElementsByTagName('rect')[1];
  expect(line.parentNode.parentNode.getAttribute('style')).toContain('mix-blend-mode:normal!important');
  expect(line.getAttribute('style')).toContain('fill:' + HIGHLIGHT_PALETTE.purple + '!important');
  speak(0, 4);
  expect(paint()).toEqual([['4', '18']]);
  expect([...highlights.keys()].filter(key => key.startsWith('or-saved'))).toEqual([]);
});

it('restores four saved marks inside a paused sentence and remeasures them after a layout change (#377)', () => {
  const f = fixture(false, true);
  const marks = [[0, 4], [5, 9], [10, 12], [12, 14]].map(([from, to], i) => {
    f.choose(f.first, from, to);
    return { ...f.messages().at(-1)!.location, id: i + 1, colour: 'yellow' };
  });
  f.page.send({ kind: 'lookup', close: true });
  f.page.send({ kind: 'savedHighlights', marks });
  const [block] = f.page.blocks(f.first.section);
  f.page.send({ kind: 'speak', utterance: 0, utteranceRanges: [{ block: block.id, start: 0, end: 14,
    text: block.text.slice(0, 14) }], words: null, durationMs: 0, reveal: false });
  f.page.send({ kind: 'hold', stop: true });
  const rects = () => Array.from(f.first.doc.getElementsByTagName('rect') as ArrayLike<Element>);
  expect(rects().map(r => [r.getAttribute('width'), r.getAttribute('height')])).toEqual([
    ['4', '1'], ['4', '1'], ['2', '1'], ['2', '1'],
  ]);
  const xs = rects().map(r => Number(r.getAttribute('x')));
  f.first.doc.selectionRect.left += 13;
  f.page.send({ kind: 'appearance', css: 'body { font-size: 24px; }' });
  expect(rects().map(r => Number(r.getAttribute('x')))).toEqual(xs.map(x => x + 13));
  expect([...f.first.doc.defaultView.CSS.highlights.keys()].filter(k => k.startsWith('or-saved'))).toEqual([]);
  expect(f.first.doc.body.getElementsByTagName('svg').length).toBe(0);
  f.page.send({ kind: 'clear' });
  expect(rects().map(r => r.getAttribute('height'))).toEqual(['18', '18', '18', '18']);
});

it('measures the full connected group, excluding a mark that only touches its edge', () => {
  const f = fixture(true, true, '<p>0123456789</p>');
  const location = (start: number, end: number) => {
    f.choose(f.first, start, end, true);
    return f.messages().at(-1)!.location;
  };
  const marks = [[0, 3], [2, 5], [4, 7], [7, 9]].map(([start, end], index) => ({
    ...location(start, end), id: index + 1, colour: 'green', hasNote: true,
  }));
  const selected = location(5, 6);
  f.page.send({ kind: 'measureHighlight', request: 42, passage: selected, marks });
  const answer = readWebViewMessage(f.page.posted.at(-1));
  expect(answer).toMatchObject({ type: HIGHLIGHT_GROUPS_MESSAGE, request: 42, groups: [{
    passage: { text: '0123456', offset: 0 }, members: marks.slice(0, 3).map(({ id, cfi }) => ({ id, cfi })),
  }] });
  f.flush();
  expect(f.first.selection.toString()).toBe('5');
  expect(f.first.selection.anchorOffset).toBe(6);
  f.page.send({ kind: 'savedHighlights', marks });
  expect(f.page.posted.filter(m => m.type === HIGHLIGHT_GROUPS_MESSAGE).at(-1)).toMatchObject({
    groups: [{ passage: { text: '0123456' }, members: marks.slice(0, 3).map(({ id, cfi }) => ({ id, cfi })) }],
  });
});

it.each([
  [false, false, 'other.xhtml'], [false, true, 'other.xhtml'], [true, false, 'other.xhtml'], [true, true, 'other.xhtml'],
  [true, false, 'https://example.org'], [false, true, 'mailto:paper@example.org'], [false, false, 'other.md'],
] as const)('a single tap on a marked link opens its full passage (Note=%s, Tap Lock=%s, %s)', (hasNote, locked, href) => {
  const markdown = href === 'other.md';
  const html = markdown ? '<span id="place" data-or-link="other.md">repeat twice</span>' : '<a id="place" href="' + href + '">repeat twice</a>';
  const f = fixture(false, true, '<p>' + html + '</p>', markdown);
  const { page, first } = f;
  if (markdown) page.send({ kind: 'markdownLinks', hrefs: [href] });
  const link = first.doc.getElementById('place');
  const range = first.doc.createRange();
  range.setStart(link.firstChild, 0);
  range.setEnd(link.firstChild, 6);
  const cfi = page.rendition.getContents().find(c => c.document === first.doc)!.cfiFromRange(range);
  first.doc.selectionRect = { left: 20, top: 0, right: 100, bottom: 20, width: 80, height: 20 };
  page.send({ kind: 'savedHighlights', marks: [{ section: 6, id: 4, cfi, text: 'repeat', colour: 'green', hasNote }] });
  page.send({ kind: 'tapLock', on: locked });
  page.send({ kind: 'doubleTap', on: true });
  page.contact(first.section, link, 0, 55);
  page.click(first.section, link);
  expect(f.messages().map(readWebViewMessage)).toEqual([expect.objectContaining({
    tappedMark: hasNote ? 'note' : 'highlight', text: 'repeat', location: expect.objectContaining({ cfi, inside: 4 }),
  })]);
  expect(page.followed).toEqual([]);
  expect(page.posted.some(m => m.type === 'openreader:document-link')).toBe(false);
  expect(page.posted.some(m => m.type === 'openreader:tap')).toBe(false);
});

it('keeps a Saved Highlight out of sentence choices when a single click follows two touches (#555)', () => {
  const f = fixture(false, true, '<p id="place">repeat twice</p>');
  const { page, first } = f;
  const text = first.doc.getElementById('place');
  const range = first.doc.createRange();
  range.setStart(text.firstChild, 0);
  range.setEnd(text.firstChild, 6);
  const cfi = page.rendition.getContents().find(c => c.document === first.doc)!.cfiFromRange(range);
  first.doc.selectionRect = { left: 20, top: 0, right: 100, bottom: 20, width: 80, height: 20 };
  page.send({ kind: 'savedHighlights', marks: [{ section: 6, id: 4, cfi, text: 'repeat', colour: 'green' }] });
  page.send({ kind: 'doubleTap', on: true });
  page.contact(first.section, text, 0, 66);
  page.contact(first.section, text, 66, 116);
  page.click(first.section, text);
  expect(f.messages().map(readWebViewMessage)).toEqual([expect.objectContaining({ tappedMark: 'highlight', text: 'repeat' })]);
  expect(page.posted.some(m => m.type === 'openreader:tap')).toBe(false);
});

it('returns to a trimmed chapter by section when the spine ID prevents CFI generation (#985)', () => {
  const page = standInPage();
  function chapter() {
    const section = page.addSection(6, '<p>First.</p><p>Second.</p>');
    rangeDocument(section.document, false);
    section.document.selectionRect = { top: 100, bottom: 118, left: 20, right: 60, width: 40, height: 18 };
    Object.assign(page.rendition.getContents()[0], { cfiBase: '/6/14[text/ch1]', cfiFromNode: codec.cfiFromNode });
    page.sweep();
    return section;
  }
  const section = chapter();
  const block = page.blocks(section)[1];
  expect(block.cfi).toBe('');
  page.send({ kind: 'speak', utterance: 1, durationMs: 0, words: null, reveal: true,
    utteranceRanges: [{ block: block.id, start: 0, end: block.text.length, text: block.text }] });
  page.send({ kind: 'browse' });
  page.destroy(section);
  expect(page.displays).toEqual([]);
  page.send({ kind: 'return' });
  expect(page.displays).toEqual([6]);
  const restored = chapter();
  const ranges = restored.document.defaultView.CSS.highlights.get('openreader-utterance');
  expect([...ranges].map(String)).toEqual(['Second.']);
  expect(page.posted.filter(message => message.type === PROBLEM_MESSAGE)).toEqual([]);
});

it.each(['plain', 'part:1', 'part!1', 'p,1', 'part/one'])('returns to the spoken paragraph after trimming its section under ID %s (#974)', id => {
  const page = standInPage();
  function chapter() {
    const section = page.addSection(6, '<div id="' + id + '"><p>Same words.</p><p>Same words.</p></div>');
    rangeDocument(section.document, false);
    section.document.selectionRect = { top: 100, bottom: 118, left: 20, right: 60, width: 40, height: 18 };
    const contents = page.rendition.getContents()[0];
    Object.assign(contents, { cfiBase: '/6/14', cfiFromNode: codec.cfiFromNode, range: codec.range });
    page.sweep();
    return { section, contents };
  }
  const { section } = chapter();
  const block = page.blocks(section)[1];
  expect(block.cfi).toBe('epubcfi(/6/14!/4/2[' + id + ']/4)');
  page.send({ kind: 'speak', utterance: 1, durationMs: 0, words: null, reveal: true,
    utteranceRanges: [{ block: block.id, start: 0, end: block.text.length, text: block.text }] });
  page.send({ kind: 'browse' });
  page.destroy(section);
  page.send({ kind: 'return' });
  const target = page.displays.at(-1);
  const { contents } = chapter();
  expect(contents.range(target).startContainer === contents.document.getElementsByTagName('p')[1]).toBe(true);
});

it.each(['p,1', 'part/1', 'a[1]', 'x[1]/2'])('recovers the second occurrence under ID %s across paint, measurement and resize (#607)', id => {
  const f = fixture(true, true, '<p id="' + id + '">hope then hope</p>');
  f.choose();
  const passage = f.messages().at(-1)!.location;
  expect(passage.cfi).toBe('epubcfi(/6/14!/4/2[' + id + '],/1:10,/1:14)');
  const mark = { ...passage, id: 1, colour: 'yellow', hasNote: true };
  const paint = (cfi: string) => f.page.send({ kind: 'savedHighlights', marks: [{ ...mark, cfi }] });
  paint(passage.cfi);
  const rects = (doc: typeof f.first.doc) => Array.from(doc.getElementsByTagName('rect') as ArrayLike<Element>);
  expect(rects(f.first.doc).map(rect => rect.getAttribute('x'))).toEqual(['30']);
  f.page.send({ kind: 'measureHighlight', request: 42, passage, marks: [mark] });
  expect(readWebViewMessage(f.page.posted.at(-1))).toMatchObject({
    type: HIGHLIGHT_GROUPS_MESSAGE, request: 42, groups: [{ passage: { cfi: passage.cfi, text: 'hope', offset: 10 } }],
  });
  f.resize();
  const next = f.complete();
  expect(next.selection.anchorOffset).toBe(10);
  expect(next.selection.focusOffset).toBe(14);
  expect(rects(next.doc).map(rect => rect.getAttribute('x'))).toEqual(['30']);
  paint(passage.cfi.replace(id, 'different/1'));
  expect(rects(next.doc)).toHaveLength(0);
});

it.each(['part:1', 'part!1'])('keeps a nested Saved Highlight off identical text in its parent %s (#607)', id => {
  const f = fixture(true, true, '<div id="' + id + '">hope then hope<p>hope then hope</p></div>');
  f.choose();
  const passage = f.messages().at(-1)!.location;
  expect(passage.cfi).toBe('epubcfi(/6/14!/4/2[' + id + ']/2,/1:10,/1:14)');
  const mark = { ...passage, id: 1, colour: 'yellow', hasNote: true };
  f.page.send({ kind: 'savedHighlights', marks: [mark] });
  // 20px left edge, 14 characters of parent text and 10 before the selected word.
  expect.soft(f.first.doc.getElementsByTagName('rect')[0]?.getAttribute('x')).toBe('44');
  f.page.send({ kind: 'measureHighlight', request: 42, passage, marks: [mark] });
  expect.soft(readWebViewMessage(f.page.posted.at(-1))).toMatchObject({
    type: HIGHLIGHT_GROUPS_MESSAGE, request: 42, groups: [{ passage: { cfi: passage.cfi, text: 'hope' } }],
  });
  f.resize();
  const next = f.complete();
  expect(next.selection.anchorNode === next.text).toBe(true);
  expect(next.selection.anchorOffset).toBe(10);
  expect(next.selection.focusOffset).toBe(14);
});

it('uses a resolvable selection when a shorter window needs to scroll to the second word (#607, #757)', () => {
  const f = fixture(true, true, '<p id="part/1">hope then hope</p>');
  f.choose();
  f.resize();
  const starts: number[] = [];
  f.complete(6, one => {
    f.page.stage.getBoundingClientRect = () => ({ top: 0, bottom: 200, left: 0, right: 400 });
    one.doc.selectionRect = { top: 300, bottom: 318, left: 20, right: 60, width: 40, height: 18 };
    const contents = f.page.rendition.getContents()[0];
    contents.locationOf = (cfi: string) => {
      if (cfi === 'viewport-anchor') return { top: 0, left: 0 };
      const range = codec.range.call(contents, cfi);
      starts.push(range?.startOffset);
      return { top: 300, left: 0 };
    };
  });
  expect(starts[0]).toBe(10);
});
