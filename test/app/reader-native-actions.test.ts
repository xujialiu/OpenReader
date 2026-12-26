import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { documentSafeEdges } from '../../src/app/layout-widths';
import { ReaderScreen } from '../../src/app/reader-screen';

const held = vi.hoisted(() => ({ current: { id: 'book', chrome: true, opened: true, note: null as string | null, samplePage: vi.fn() }, show: vi.fn(), left: vi.fn(), setBarHeight: vi.fn(), landscapeEdge: null as 'left' | 'right' | null, showVoice: vi.fn() }));
const theme = vi.hoisted(() => ({ colors: { background: '#111114' } }));
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true, useTheme: () => theme }));
vi.mock('../../modules/open-reader-window', () => ({ WindowTraitsObserver: 'WindowTraitsObserver' }));
vi.mock('react-native', () => ({ ScrollView: 'ScrollView', StyleSheet: { create: (styles: unknown) => styles }, Text: 'Text', View: 'View' }));
vi.mock('@react-navigation/elements', () => ({ useHeaderHeight: () => 82 }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 84 }) }));
vi.mock('react-native-teleport', () => ({ PortalHost: 'PortalHost' }));
vi.mock('../../src/app/routes', () => ({ useShell: () => ({
  settings: {}, setSettings: vi.fn(), library: { entries: [{ id: 'book', title: 'A Document' }, { id: 'other', title: 'Another Document' }] },
}) }));
vi.mock('../../src/app/reading-host', () => ({ useHeldReading: () => held, readerSlot: (id: string) => id }));
vi.mock('../../src/app/appearance-sheet', () => ({ AppearanceSheet: 'AppearanceSheet' }));
vi.mock('../../src/app/reader-actions', () => ({ ReaderActions: 'ReaderActions' }));
vi.mock('../../src/app/reader-title', () => ({ ReaderTitle: 'ReaderTitle' }));
vi.mock('../../src/app/controls', () => ({ HeaderButton: 'HeaderButton', LandscapeHeaderButton: 'LandscapeHeaderButton', Note: 'Note', INK: {} }));
vi.mock('../../src/app/walkthrough-harness', () => ({ useHarnessCommands: () => {} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const ofType = (name: string) => (node: ReactTestInstance) => String(node.type) === name;

describe('the horizontal title hides document lettering within the existing bar (#366)', () => {
  it('paints the current page colour while keeping the same floating reader slot across theme and controls changes', async () => {
    const setOptions = vi.fn();
    const props = { route: { params: { id: 'book' } }, navigation: { setOptions } };
    let view!: ReactTestRenderer;
    theme.colors.background = '#111114';
    held.current.chrome = true;
    await act(async () => { view = create(createElement(ReaderScreen, props as never)); });
    try {
      // Navigator defaults and setOptions are shallow-merged: an explicit
      // undefined would discard the page-coloured default, not inherit it.
      const options = () => Object.assign(
        { headerStyle: { backgroundColor: theme.colors.background } },
        ...setOptions.mock.calls.map(([value]) => value),
      );
      const slot = view.root.find(ofType('PortalHost'));
      const slotStyle = slot.props.style;
      for (const page of ['#111114', '#ffffff']) {
        theme.colors.background = page;
        await act(async () => { view.update(createElement(ReaderScreen, props as never)); });
        for (const chrome of [true, false, true]) {
          held.current.chrome = chrome;
          await act(async () => { view.update(createElement(ReaderScreen, props as never)); });
          expect(options()).toMatchObject({
            headerTransparent: true, headerShown: chrome,
            headerStyle: { backgroundColor: page },
          });
          // Paint only: no extra height, padding, fade or replacement page.
          expect(Object.keys(options().headerStyle)).toEqual(['backgroundColor']);
          expect(view.root.find(ofType('PortalHost'))).toBe(slot);
          expect(slot.props.style).toBe(slotStyle);
          expect(view.root.findAllByProps({ testID: 'ReaderTitleOverlay' })).toHaveLength(0);
        }
      }
    } finally {
      theme.colors.background = '#111114';
      held.current.chrome = true;
      await act(async () => view.unmount());
    }
  });
});

describe('More actions participates in the native bar arrangement (#362)', () => {
  it('registers a native ellipsis item and opens the same actions Drawer', async () => {
    const setOptions = vi.fn();
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(createElement(ReaderScreen, {
        route: { params: { id: 'book' } }, navigation: { setOptions },
      } as never));
    });
    try {
      const options = setOptions.mock.calls.map(([value]) => value).find((value) => value.title === 'A Document');
      expect(options.unstable_headerRightItems).toBeTypeOf('function');
      const items = options.unstable_headerRightItems({});
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        type: 'button', label: 'More actions', accessibilityLabel: 'More actions',
        icon: { type: 'sfSymbol', name: 'ellipsis' },
      });
      expect(view.root.findAll(ofType('ReaderActions'))).toHaveLength(0);
      await act(async () => items[0].onPress());
      expect(view.root.findAll(ofType('ReaderActions'))).toHaveLength(1);
      await act(async () => view.root.find(ofType('ReaderActions')).props.onClose());
      expect(view.root.findAll(ofType('ReaderActions'))).toHaveLength(0);
      // The non-iOS fallback remains wired to that same action.
      expect(options.headerRight().props.accessibilityLabel ?? options.headerRight().props.label).toBe('More actions');
    } finally {
      await act(async () => view.unmount());
    }
  });

  it('drops More actions and its page measurement when opening another Document (#421, #574)', async () => {
    const navigation = { setOptions: vi.fn() };
    const screen = (id: string) => createElement(ReaderScreen, { route: { params: { id } }, navigation } as never);
    const more = () => Object.assign({}, ...navigation.setOptions.mock.calls.map(([options]) => options))
      .unstable_headerRightItems()[0].onPress();
    let view!: ReactTestRenderer;
    await act(async () => { view = create(screen('book')); });
    try {
      await act(async () => more());
      await act(async () => view.update(screen('book')));
      expect(view.root.find(ofType('ReaderActions')).props.document).toBe('book');
      expect(view.root.find(ofType('ReaderActions')).props.samplePage).toBe(held.current.samplePage);
      await act(async () => view.update(screen('other')));
      expect(view.root.findAll(ofType('ReaderActions'))).toHaveLength(0);
      await act(async () => more());
      expect(view.root.find(ofType('ReaderActions')).props.document).toBe('other');
      expect(view.root.find(ofType('ReaderActions')).props.samplePage).toBeUndefined();
      await act(async () => view.update(screen('book')));
      expect(view.root.findAll(ofType('ReaderActions'))).toHaveLength(0);
    } finally { await act(async () => view.unmount()); }
  });

  it('uses a measured top title only for the reported native vertical bar, without resizing the reader slot', async () => {
    const setOptions = vi.fn();
    const props = { route: { params: { id: 'book' } }, navigation: { setOptions } };
    let view!: ReactTestRenderer;
    held.current.chrome = true;
    await act(async () => { view = create(createElement(ReaderScreen, props as never)); });
    try {
      const header = () => setOptions.mock.calls.map(([value]) => value).filter((value) => value.title === 'A Document').at(-1);
      expect(header().headerTitle()).toMatchObject({ type: 'ReaderTitle' });
      const slot = view.root.find(ofType('PortalHost'));
      const observer = view.root.find(ofType('WindowTraitsObserver'));
      await act(async () => observer.props.onVerticalBarChange({ nativeEvent: { edge: 'trailing' } }));
      expect(header().headerTitle).toBe('');
      expect(header().headerStyle).toEqual({ backgroundColor: 'transparent' });
      const overlay = view.root.findByProps({ testID: 'ReaderTitleOverlay' });
      expect(Object.assign({}, ...overlay.props.style)).toMatchObject({ top: 0, left: 0, right: 84, paddingVertical: 8, opacity: 1 });
      expect(overlay.find(ofType('ReaderTitle')).props.reserveButtons).toBe(false);
      await act(async () => overlay.props.onLayout({ nativeEvent: { layout: { height: 37 } } }));
      expect(held.setBarHeight).toHaveBeenLastCalledWith(37);
      held.current.chrome = false;
      await act(async () => view.update(createElement(ReaderScreen, props as never)));
      expect(Object.assign({}, ...view.root.findByProps({ testID: 'ReaderTitleOverlay' }).props.style).opacity).toBe(0);
      expect(view.root.find(ofType('PortalHost'))).toBe(slot);
      expect(held.setBarHeight).toHaveBeenLastCalledWith(37);
      await act(async () => observer.props.onVerticalBarChange({ nativeEvent: { edge: 'none' } }));
      expect(header().headerTitle()).toMatchObject({ type: 'ReaderTitle' });
      expect(view.root.findAllByProps({ testID: 'ReaderTitleOverlay' })).toHaveLength(0);
      expect(header().headerStyle).toEqual({ backgroundColor: theme.colors.background });
      expect(view.root.find(ofType('PortalHost'))).toBe(slot);
    } finally {
      held.current.chrome = true;
      await act(async () => view.unmount());
    }
  });
});

describe('ordinary iPhone landscape reading (#748)', () => {
  it.each(['left', 'right'] as const)('floats only the two glass controls over the full-height viewport with the camera on the %s', async edge => {
    const navigation = { setOptions: vi.fn(), goBack: vi.fn() };
    const screen = () => createElement(ReaderScreen, { navigation, route: { params: { id: 'book' } } } as never);
    let view!: ReactTestRenderer;
    held.setBarHeight.mockClear();
    held.landscapeEdge = edge;
    held.current.chrome = true;
    await act(async () => { view = create(screen()); });
    try {
      const options = () => Object.assign({}, ...navigation.setOptions.mock.calls.map(([value]) => value));
      expect(options()).toMatchObject({ headerTitle: '', headerTransparent: true, headerShown: false,
        headerStyle: { backgroundColor: 'transparent' } });
      const row = view.root.findByProps({ testID: 'LandscapeReaderButtons' });
      const slot = view.root.find(ofType('PortalHost')).parent!;
      expect(row.parent).toBe(slot.parent);
      expect(row.parent!.children.indexOf(row)).toBeGreaterThan(row.parent!.children.indexOf(slot));
      expect(row.props.pointerEvents).toBe('box-none');
      expect(Object.assign({}, ...row.props.style)).toMatchObject({ position: 'absolute', left: 0, right: 0, top: 0 });
      expect(Object.assign({}, ...row.props.style).backgroundColor).toBeUndefined();
      expect(Object.assign({}, ...slot.parent!.props.style).paddingTop).toBe(0);
      expect(row.props.style[0]).toMatchObject({ flexDirection: 'row', justifyContent: 'space-between' });
      expect(row.findAll(ofType('LandscapeHeaderButton')).map(b => b.props.systemImage)).toEqual(['chevron.backward', 'ellipsis']);
      await act(async () => row.findByProps({ label: 'Back' }).props.onPress());
      expect(navigation.goBack).toHaveBeenCalledOnce();
      expect(held.setBarHeight).not.toHaveBeenCalled();
      await act(async () => row.findByProps({ label: 'More actions' }).props.onPress());
      const actions = view.root.find(ofType('ReaderActions'));
      await act(async () => actions.props.onOpenVoice());
      expect(held.showVoice).toHaveBeenCalledWith('book');
      held.current.chrome = false;
      await act(async () => view.update(screen()));
      expect(view.root.findAllByProps({ testID: 'LandscapeReaderButtons' })).toHaveLength(0);
      expect(view.root.find(ofType('PortalHost')).parent).toBe(slot);
      expect(navigation.setOptions.mock.calls.filter(([option]) => 'headerShown' in option).at(-1)?.[0].headerShown).toBe(false);
    } finally {
      held.landscapeEdge = null;
      held.current.chrome = true;
      await act(async () => view.unmount());
    }
  });
});

it('lets the Document reach the original bottom edge on either side of a landscape phone', () => {
  expect(documentSafeEdges('left')).toEqual(['left']);
  expect(documentSafeEdges('right')).toEqual(['right']);
  expect(documentSafeEdges(null)).toEqual(['left', 'right']);
});

it('lets a long file-open message scroll clear of the Reader controls after a turn (#756)', async () => {
  const navigation = { setOptions: vi.fn() };
  const screen = (id: string) => createElement(ReaderScreen, { navigation, route: { params: { id } } } as never);
  let view!: ReactTestRenderer;
  held.current.opened = false;
  held.landscapeEdge = 'left';
  try {
    await act(async () => { view = create(screen('book')); });
    const slot = view.root.find(ofType('PortalHost'));
    const status = () => view.root.find(ofType('ScrollView'));
    expect(status().find(ofType('Text')).props.children).toBe('Reading A Document…');
    held.current.note = 'A Document is in the Library but its file is not on this device any more. The entry is kept. Add the book again to read it.';
    for (const side of ['left', 'right', null] as const) {
      held.landscapeEdge = side;
      await act(async () => view.update(screen('book')));
      expect(view.root.find(ofType('PortalHost'))).toBe(slot);
      expect(status().find(ofType('Note')).props.children).toBe(held.current.note);
      expect(status().find(ofType('Text')).props.numberOfLines).toBeUndefined();
      const content = Object.assign({}, ...[status().props.contentContainerStyle].flat());
      expect(content).toMatchObject({ flexGrow: 1, justifyContent: 'center' });
      expect(content.paddingVertical).toBeGreaterThanOrEqual(side ? 48 : 82);
      expect(Object.assign({}, ...status().props.style)).toMatchObject({ marginLeft: 0, marginRight: 84 });
    }
    await act(async () => view.update(screen('missing')));
    expect(status().find(ofType('Note')).props.children).toContain('not in the Library');
    held.current.opened = true;
    held.current.note = null;
    await act(async () => view.update(screen('book')));
    expect(view.root.findAll(ofType('ScrollView'))).toHaveLength(0);
  } finally {
    held.current.opened = true;
    held.current.note = null;
    held.landscapeEdge = null;
    await act(async () => view.unmount());
  }
});
