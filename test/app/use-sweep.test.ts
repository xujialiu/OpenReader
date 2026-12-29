import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { View, type LayoutChangeEvent } from 'react-native';
import { useRowSweep, type SelectableRows } from '../../src/app/use-sweep';

const handlers = vi.hoisted(() => ({ start: (_event: { y: number }) => {}, update: (_event: { y: number }) => {}, end: () => {} }));
const nativeConfig = vi.hoisted(() => ({ runOnJS: vi.fn(), waitFor: vi.fn() }));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('react-native-gesture-handler', () => ({ Gesture: { Native: () => {
  const native = {
    runOnJS: (enabled: boolean) => { nativeConfig.runOnJS(enabled); return native; },
    requireExternalGestureToFail: (gesture: unknown) => { nativeConfig.waitFor(gesture); return native; },
  };
  return native;
}, Pan: () => {
  const gesture = {
    minPointers: vi.fn(() => gesture), minDistance: vi.fn(() => gesture), runOnJS: vi.fn(() => gesture),
    onStart: (fn: typeof handlers.start) => { handlers.start = fn; return gesture; },
    onUpdate: (fn: typeof handlers.update) => { handlers.update = fn; return gesture; },
    onFinalize: (fn: typeof handlers.end) => { handlers.end = fn; return gesture; },
  };
  return gesture;
} } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(() => vi.useRealTimers());
const ids = ['folder:a', 'document:b', 'document:c', 'folder:d'];
function layout(y: number, height: number): LayoutChangeEvent {
  return { nativeEvent: { layout: { x: 0, y, width: 300, height } } } as LayoutChangeEvent;
}
async function mount(initial: Partial<SelectableRows> = {}, measured = ids.length) {
  let rows: SelectableRows = { ids, values: ids.map((id) => [id]), selected: new Set(), scope: 'root', ...initial };
  let sweep!: ReturnType<typeof useRowSweep<string>>;
  const select = vi.fn();
  let renderer!: ReactTestRenderer;
  function Probe() {
    sweep = useRowSweep<string>(rows, select);
    const Cell = sweep.list.CellRendererComponent;
    return createElement('List', null, ...ids.map((id, index) => {
      const props = { cellKey: id, item: id, index, onLayout: () => {}, style: {}, children: null };
      return createElement(Cell, { ...props, key: id });
    }));
  }
  await act(async () => { renderer = create(createElement(Probe)); });
  const measure = (count = ids.length) => renderer.root.findAllByType(View).slice(0, count)
    .forEach((view, index) => view.props.onLayout(layout(index * 60, 60)));
  await act(async () => measure(measured));
  return {
    select, get sweep() { return sweep; },
    update: async (patch: Partial<SelectableRows>) => { rows = { ...rows, ...patch }; await act(async () => { renderer.update(createElement(Probe)); }); },
    measure, close: async () => { await act(async () => renderer.unmount()); },
    /** A finger coming down on row `index`, as the touch bubbles through its cell. */
    touch: (index: number) => renderer.root.findAllByType(View)[index].props.onTouchStart(),
  };
}
it('routes native gestures on JS while retaining two-finger sweep priority', async () => {
  nativeConfig.runOnJS.mockClear(); nativeConfig.waitFor.mockClear();
  const h = await mount();
  expect(nativeConfig.runOnJS).toHaveBeenCalledExactlyOnceWith(true);
  expect(nativeConfig.waitFor).toHaveBeenCalledExactlyOnceWith(h.sweep.gesture);
  await h.close();
});
it('selects, retracts and deselects mixed Library ranges with the real sweep controller', async () => {
  const h = await mount();
  handlers.start({ y: 70 }); handlers.update({ y: 190 });
  expect([...h.select.mock.lastCall![0]]).toEqual(ids.slice(1));
  handlers.update({ y: 125 });
  expect([...h.select.mock.lastCall![0]]).toEqual(ids.slice(1, 3));
  handlers.end();
  await h.update({ selected: new Set(ids) });
  handlers.start({ y: 70 }); handlers.update({ y: 130 });
  expect([...h.select.mock.lastCall![0]]).toEqual([ids[0], ids[3]]);
  handlers.update({ y: 70 });
  expect([...h.select.mock.lastCall![0]]).toEqual([ids[0], ids[2], ids[3]]);
  await h.close();
});
it.each([
  { action: 'Clear', next: [] }, { action: 'Select all', next: ids }, { action: 'another pair', next: ids.slice(2) },
])('ends a sweep when a later action replaces its selection with $action (#855)', async ({ next }) => {
  vi.useFakeTimers();
  const h = await mount();
  try {
    const scrollToOffset = vi.fn();
    h.sweep.list.ref({ scrollToOffset });
    h.sweep.list.onLayout(layout(0, 120));
    h.sweep.list.onContentSizeChange(300, 240);
    handlers.start({ y: 10 });
    // Library reconstructs selectedKeys from the visible rows on every render.
    await h.update({ selected: new Set([ids[0]]) });
    handlers.update({ y: 115 });
    expect([...h.select.mock.lastCall![0]]).toEqual(ids.slice(0, 2));
    await h.update({ selected: new Set(ids.slice(0, 2)) });
    const replacement = new Set(next);
    await h.update({ selected: replacement });
    h.select.mockClear();
    vi.advanceTimersByTime(160);
    handlers.update({ y: 20 });
    handlers.end();
    expect(h.select).not.toHaveBeenCalled();
    expect(scrollToOffset).not.toHaveBeenCalled();
    handlers.start({ y: 10 });
    expect([...h.select.mock.lastCall![0]]).toEqual(replacement.has(ids[0]) ? ids.slice(1) : [...next, ids[0]]);
  } finally { await h.close(); }
});

it('ends an active sweep when disabled or when the row order changes', async () => {
  vi.useFakeTimers();
  const h = await mount();
  handlers.start({ y: 10 });
  expect(vi.getTimerCount()).toBe(1);
  await h.update({ enabled: false });
  expect(vi.getTimerCount()).toBe(0);
  h.select.mockClear();
  handlers.start({ y: 10 }); handlers.update({ y: 190 });
  expect(h.select).not.toHaveBeenCalled();
  await h.update({ enabled: true });
  handlers.start({ y: 10 });
  await h.update({ ids: [...ids].reverse(), values: [...ids].reverse().map((id) => [id]) });
  expect(vi.getTimerCount()).toBe(0);
  await h.close();
});
it.each([true, false])('tracks the attached list across a ref change, replacement=%s (#1093)', async replacement => {
  vi.useFakeTimers();
  const h = await mount();
  const first = { scrollToOffset: vi.fn() };
  const next = replacement ? { scrollToOffset: vi.fn() } : first;
  const { list } = h.sweep;
  try {
    list.ref(first);
    h.measure();
    list.onLayout(layout(0, 120));
    list.onContentSizeChange(300, 240);
    list.onScroll({ nativeEvent: { contentOffset: { y: 120 } } } as Parameters<typeof list.onScroll>[0]);
    handlers.start({ y: 10 });
    expect([...h.select.mock.lastCall![0]]).toEqual([ids[2]]);
    h.select.mockClear();

    // A late page measurement replaces the Download list. A normal update
    // also detaches the inline ref, then attaches the same list again.
    list.ref(null);
    list.ref(next);
    if (replacement) {
      list.onLayout(layout(0, 120));
      list.onContentSizeChange(300, 240);
      h.measure();
    }
    vi.advanceTimersByTime(32);
    handlers.update({ y: 110 });
    expect.soft(next.scrollToOffset.mock.calls.length > 0).toBe(!replacement);
    expect.soft(h.select.mock.calls.length > 0).toBe(!replacement);
    handlers.end();
    handlers.start({ y: 45 });
    expect([...h.select.mock.lastCall![0]]).toEqual([ids[replacement ? 0 : 2]]);
  } finally { await h.close(); }
});

it.each(['select', 'deselect', 'release'])('follows a late final row at the scroll limit on %s (#1100)', async mode => {
  vi.useFakeTimers();
  const h = await mount({ selected: new Set(mode === 'deselect' ? ids : []) }, 3);
  const scrollToOffset = vi.fn();
  try {
    h.sweep.list.ref({ scrollToOffset });
    h.sweep.list.onLayout(layout(0, 120));
    h.sweep.list.onContentSizeChange(300, 240);
    handlers.start({ y: 30 });
    handlers.update({ y: 115 });
    vi.advanceTimersByTime(160);
    expect(scrollToOffset).toHaveBeenLastCalledWith({ offset: 120, animated: false });
    expect([...h.select.mock.lastCall![0]]).toEqual(mode === 'deselect' ? ids.slice(3) : ids.slice(0, 3));
    if (mode === 'release') handlers.end();
    h.select.mockClear();
    scrollToOffset.mockClear();
    h.measure();
    vi.advanceTimersByTime(160);
    expect(scrollToOffset).not.toHaveBeenCalled();
    if (mode === 'release') expect(h.select).not.toHaveBeenCalled();
    else expect(h.select).toHaveBeenCalledExactlyOnceWith(new Set(mode === 'deselect' ? [] : ids));
  } finally { await h.close(); }
});

it('starts edge scrolling above floating actions and releases its timer on unmount', async () => {
  vi.useFakeTimers();
  const h = await mount({ bottomInset: 80 });
  const scrollToOffset = vi.fn();
  // The real controller needs only the scroll command; the rest of FlatList is irrelevant to this probe.
  h.sweep.list.ref({ scrollToOffset });
  h.sweep.list.onLayout(layout(0, 300));
  h.sweep.list.onContentSizeChange(300, 900);
  handlers.start({ y: 205 });
  vi.advanceTimersByTime(32);
  expect(scrollToOffset).toHaveBeenCalledWith(expect.objectContaining({ animated: false, offset: expect.any(Number) }));
  expect(scrollToOffset.mock.lastCall![0].offset).toBeGreaterThan(0);
  await h.close();
  expect(vi.getTimerCount()).toBe(0);
});
it('keeps the list\'s own height when an empty line\'s layout reaches it, so a sweep mid-list does not scroll by itself (#342)', async () => {
  vi.useFakeTimers();
  const h = await mount();
  const scrollToOffset = vi.fn();
  const scroll = {}; const empty = {};
  h.sweep.list.ref({ scrollToOffset, getNativeScrollRef: () => scroll } as never);
  const from = (target: object, y: number, height: number) => ({ ...layout(y, height), currentTarget: target }) as unknown as LayoutChangeEvent;
  // Rows; then a query with no results, whose empty line VirtualizedList hands the list's onLayout
  // (`_onLayoutEmpty`); then rows again, which change no frame and send no layout of the list's own.
  h.sweep.list.onLayout(from(scroll, 0, 300));
  h.sweep.list.onContentSizeChange(300, 900);
  h.sweep.list.onLayout(from(empty, 12, 72));
  handlers.start({ y: 150 }); handlers.update({ y: 170 });
  vi.advanceTimersByTime(160);
  expect(scrollToOffset).not.toHaveBeenCalled();
  handlers.end();
  // The list's own frame still counts: a later height of its own moves the bottom band.
  h.sweep.list.onLayout(from(scroll, 0, 180));
  handlers.start({ y: 150 }); handlers.update({ y: 170 });
  vi.advanceTimersByTime(32);
  expect(scrollToOffset).toHaveBeenCalled();
  handlers.end();
  await h.close();
});
it('drops the press that ends a sweep\'s own touch, before or after the pan finalizes and however late (#335)', async () => {
  vi.useFakeTimers();
  const h = await mount();
  const press = vi.fn();
  const row = h.sweep.guard(press);
  // Row 0 to row 1, lifted inside row 0's press retention: its press reaches JavaScript before the pan finalizes...
  h.touch(0); handlers.start({ y: 10 }); handlers.update({ y: 70 });
  row();
  handlers.end();
  expect([...h.select.mock.lastCall![0]]).toEqual(ids.slice(0, 2));
  // ...or after it, however long a busy JavaScript thread takes to deliver it.
  h.touch(0); handlers.start({ y: 10 }); handlers.update({ y: 70 }); handlers.end();
  vi.advanceTimersByTime(1000);
  row();
  expect(press).not.toHaveBeenCalled();
  await h.close();
});
it('lets a tap through at once after a sweep, and the press of any touch no sweep began in (#335)', async () => {
  const h = await mount();
  const press = vi.fn();
  const row = h.sweep.guard(press);
  h.touch(2); row('a tap before any sweep');
  h.touch(0); handlers.start({ y: 10 }); handlers.update({ y: 70 }); handlers.end();
  h.touch(3); row('a tap straight after', 3);
  expect(press.mock.calls).toEqual([['a tap before any sweep'], ['a tap straight after', 3]]);
  await h.close();
});
it('counts a finger that comes down while a sweep runs as part of that sweep (#335)', async () => {
  const h = await mount();
  const press = vi.fn();
  // The pan's start reached JavaScript before the touch's own start did.
  handlers.start({ y: 10 }); h.touch(0); handlers.update({ y: 70 }); handlers.end();
  h.sweep.guard(press)();
  expect(press).not.toHaveBeenCalled();
  await h.close();
});
it('keeps the press when two fingers began no sweep, as while sweeps are off (#335)', async () => {
  const h = await mount({ enabled: false });
  const press = vi.fn();
  h.touch(0); handlers.start({ y: 10 }); handlers.end();
  h.sweep.guard(press)();
  expect(press).toHaveBeenCalledOnce();
  await h.close();
});
