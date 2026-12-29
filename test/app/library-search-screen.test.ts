import { createElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { columnFrame } from './safe-width';
import { reportCover, scanCover, slideCover } from './cover-files';
import { Alert } from 'react-native';
import { File } from 'expo-file-system';
import { utf8, zip } from '../core/document/zip-fixture';
import { sdtFixture } from './pdf-sdt-fixture';
import * as progress from '../../src/app/document-progress';
import { forgetPdf } from '../../src/app/pdf';
import { removeDownloads, requestInventory } from '../../src/offline/runtime';
import { discardEpubPublication } from '../../src/app/epub-publication';
import { AccentContext, DocumentRow, SchemeContext } from '../../src/app/controls';
import { Icon } from '../../src/app/icon';
import { LibraryScreen } from '../../src/app/library-screen';
import type { ScreenProps } from '../../src/app/routes';
import { ReadingHost, useHeldReading, type ReadingHandle } from '../../src/app/reading-host';
import { asDocumentId, createLocator, readingPositionAt, type LibraryEntry } from '../../src/core/document';
import { createFolderStore, type FolderTree } from '../../src/core/folders';

const shell = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const playback = vi.hoisted(() => ({ report: null as null | ((playing: boolean, buffering: boolean) => void) }));
const pdf = vi.hoisted(() => ({ extractCached: vi.fn(), readSdt: vi.fn() }));
const disk = vi.hoisted(() => ({ files: new Map<string, string>(), folders: new Set<string>(), cover: vi.fn() }));
const files = vi.hoisted(() => ({ forgetExtraction: vi.fn(), remove: vi.fn(), documentFile: vi.fn((id: string, format?: string) => ({ exists: format !== 'zip', uri: 'file:///' + id })) }));
const sweeping = vi.hoisted(() => ({ enabled: false, refuse: false }));
const insets = vi.hoisted(() => ({ top: 0, bottom: 0, left: 0, right: 0 }));
const hosts = vi.hoisted(() => async (...names: string[]) => {
  const { createElement: element } = await import('react');
  return Object.fromEntries(names.map((name) => [name, ({ children, ...props }: Record<string, unknown> & { children?: ReactNode }) => element(name, props, children)]));
});
vi.mock('react-native', async () => {
  const { createElement: element } = await import('react');
  return {
    ...await hosts('View', 'Text'), Image: 'Image', Pressable: 'Pressable',
    useWindowDimensions: () => ({ fontScale: 1 }), DynamicColorIOS: ({ light }: { light: string }) => light, Platform: { OS: 'ios' }, StyleSheet: { create: (styles: unknown) => styles }, Alert: { alert: vi.fn() },
    FlatList: ({ data, renderItem, ListHeaderComponent, ListEmptyComponent, ...props }: {
      data: unknown[]; renderItem(value: { item: unknown }): ReactNode; ListHeaderComponent: ReactNode; ListEmptyComponent: ReactNode;
    }) => element('FlatList', props, ListHeaderComponent, data.length
      ? data.map((item, index) => element('Row', { key: index }, renderItem({ item }))) : ListEmptyComponent),
  };
});
vi.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => insets }));
vi.mock('react-native-gesture-handler', () => hosts('GestureDetector'));
vi.mock('../../src/app/routes', () => ({ useShell: () => shell.current }));
vi.mock('@expo/ui/swift-ui', () => ({}));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({}));
vi.mock('../../src/app/controls', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/app/controls')>(),
  ...await hosts('FolderRow', 'HeaderButton', 'Note'),
}));
vi.mock('expo-file-system', async () => (await import('./cover-files')).fileSystem(disk));
vi.mock('expo', () => ({
  requireNativeModule: () => ({ ...pdf, cover: disk.cover, forgetExtraction: files.forgetExtraction }),
  requireOptionalNativeModule: () => null,
}));
vi.mock('../../src/app/epub-publication', () => ({ discardEpubPublication: vi.fn() }));
vi.mock('../../src/app/document', () => ({
  pickDocument: vi.fn(),
  openDocument: async ({ id, format, title }: LibraryEntry) => ({ identity: { id, format }, title }),
}));
vi.mock('../../src/app/import-document', () => ({ importDocument: vi.fn() }));
vi.mock('../../src/app/library', () => ({ documentFile: files.documentFile }));
vi.mock('../../src/app/drawer', async () => {
  const { createElement: element } = await import('react');
  return { ...await hosts('DrawerScroll', 'DrawerRow', 'DrawerRowText', 'DrawerFooter', 'DrawerChevron'),
    Drawer: ({ children, ...props }: Record<string, unknown> & { children?: ReactNode }) => element('Drawer', props, props.visible ? children : null) };
});
vi.mock('../../src/app/rename-alert', () => hosts('RenameAlert'));
vi.mock('../../src/app/reader-actions', () => hosts('ReaderActions'));
vi.mock('../../src/app/library-selection-actions', () => hosts('LibrarySelectionAction'));
vi.mock('../../src/app/library-search-field', () => hosts('LibrarySearchField'));
vi.mock('../../modules/open-reader-library-keys', () => hosts('LibraryKeys'));
vi.mock('../../src/app/reading-button', async () => ({ ...await hosts('ReadingButton'), READING_BUTTON_PLACE: { bottom: 12 } }));
vi.mock('react-native-teleport', () => hosts('Portal'));
vi.mock('../../src/app/use-provider-secrets', () => ({ useProviderKey: () => ({ presence: { state: 'held' } }) }));
vi.mock('../../src/app/reading-view', () => ({
  ReadingView: ({ onState }: { onState: typeof playback.report }) => { playback.report = onState; return null; },
}));
vi.mock('../../src/app/settings', () => ({ NO_PROVIDER_SENTENCE: 'No provider is enabled.' }));
vi.mock('../../src/offline/runtime', () => ({ formatBytes: vi.fn(), occupied: vi.fn(), removeDownloads: vi.fn(), requestInventory: vi.fn(),
  prioritizeRecheck: vi.fn(), setReadingPlays: vi.fn() }));
vi.mock('../../src/app/use-sweep', () => ({ useRowSweep: (rows: { enabled: boolean }) => {
  sweeping.enabled = rows.enabled;
  return { gesture: {}, nativeGesture: {}, list: { ref: vi.fn(), onScroll: vi.fn(), onContentSizeChange: vi.fn() }, guard: <A extends unknown[]>(press: (...args: A) => void) => (...args: A) => { if (!sweeping.refuse) press(...args); } };
} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const entry = (digit: string, title: string): LibraryEntry => ({
  id: asDocumentId(`sha256:${digit.repeat(64)}`)!, title, format: 'epub', publicationId: null,
  publicationIdSource: 'none', position: null, stamp: { at: Number(digit), device: 'phone' },
});
let entries: LibraryEntry[];
let tree: FolderTree;
beforeEach(() => {
  disk.files.clear();
  disk.folders.clear();
  disk.cover.mockReset();
  playback.report = null;
  sweeping.refuse = false;
  Object.assign(insets, { top: 0, bottom: 0, left: 0, right: 0 });
  vi.stubGlobal('requestAnimationFrame', () => 1); vi.stubGlobal('cancelAnimationFrame', vi.fn());
  entries = [entry('3', 'Three Body Problem'), entry('2', '三体'), entry('1', 'Three Body Problem')];
  tree = { version: 1, current: 'inner', folders: [
    { id: 'outer', name: 'Fiction', parent: null }, { id: 'inner', name: 'Chinese', parent: 'outer' },
  ], documents: { [entries[1].id]: 'inner', [entries[2].id]: 'outer' } };
});
afterEach(() => vi.unstubAllGlobals());

type NativeItem = { type: string; label: string; icon?: { type: string; name: string }; disabled?: boolean; onPress(): void };

async function open(at: string | null = 'inner', assertWritable = () => {}) {
  let options: Record<string, unknown> = {};
  const visit = vi.fn();
  const moveEntries = vi.fn();
  const blurListeners = new Set<() => void>();
  let top: { key: string; name: string; params?: { id: string } } = { key: 'folder', name: at === null ? 'Library' : 'Folder' };
  const leave = (name: string, params?: { id: string }) => {
    top = { key: 'next', name, params };
    for (const listener of blurListeners) listener();
  };
  const navigation = {
    setOptions: (next: Record<string, unknown>) => { options = { ...options, ...next }; },
    isFocused: () => top.key === 'folder', getState: () => ({ index: 0, routes: [top] }),
    addListener: (event: string, listener: () => void) => {
      if (event === 'blur') blurListeners.add(listener);
      return () => blurListeners.delete(listener);
    },
    navigate: vi.fn(leave), push: vi.fn(leave),
  };
  const props = { navigation, route: at === null ? { key: 'folder', name: 'Library' } : { key: 'folder', name: 'Folder', params: { id: at } } } as unknown as ScreenProps<'Library' | 'Folder'>;
  const store = createFolderStore({ read: () => JSON.stringify(tree), write() {}, id: () => 'new' });
  const folders = { ...store, getSnapshot: () => ({ ...store.getSnapshot(), tree }), visit, moveEntries };
  const beginOperation = () => vi.fn();
  const report = vi.fn();
  const populate = () => {
    shell.current = { settings: { enabledProviders: [] }, secretRevisions: {}, sync: { poke: vi.fn() }, library: {
      adoptedAt: {}, heard: vi.fn(),
      assertWritable, entries, folderSnapshot: { tree, busy: false, problem: null }, loading: false, note: null,
      current: (id: string) => entries.find((one) => one.id === id), remove: files.remove,
      folders, beginOperation, report,
    } };
  };
  populate();
  let view!: ReactTestRenderer;
  let reading!: ReadingHandle;
  function Page() {
    reading = useHeldReading();
    const accent = { reading: '#345678', onMark: '#345678', following: '#345678' };
    return createElement(SchemeContext.Provider, { value: 'light' },
      createElement(AccentContext.Provider, { value: accent }, createElement(LibraryScreen, props)));
  }
  const screen = () => createElement(ReadingHost, null, createElement(Page));
  await act(async () => { view = create(screen()); });
  const nodes = (type: string) => view.root.findAll((node) =>
    node.type === (type === 'DocumentRow' ? DocumentRow : type === 'Icon' ? Icon : type));
  const drawer = (title = 'Library actions') => nodes('Drawer').find((node) => node.props.title === title)!;
  const row = (text: string) => nodes('DrawerRow').find((node) => node.findAll((child) => String(child.type) === 'DrawerRowText' && child.props.children === text).length)!;
  /** The field while search is open. It stays drawn, closed, while it fades out (#341). */
  const field = () => nodes('LibrarySearchField').find((node) => node.props.open) as ReturnType<typeof nodes>[number] | undefined;
  const keys = () => nodes('LibraryKeys')[0];
  /** The bar's native items, which iOS draws in place of `headerLeft`/`headerRight` (#339). */
  const items = (side: 'left' | 'right') => (options[side === 'left' ? 'unstable_headerLeftItems' : 'unstable_headerRightItems'] as
    (() => NativeItem[]) | undefined)?.() ?? [];
  return {
    navigation, leave, visit, moveEntries, nodes, drawer, row, field, keys, items, store, report,
    back: () => { top = { key: 'folder', name: props.route.name }; },
    reading: () => reading,
    options: () => options,
    async menu() {
      await act(async () => items('right')[0].onPress());
    },
    /** The Library actions' Search, after the drawer's native dismissal. */
    async search() {
      await this.menu();
      await act(async () => this.row('Search').props.onPress());
      await act(async () => this.drawer().props.onDismiss());
    },
    async select() {
      await this.menu();
      await act(async () => this.row('Select').props.onPress());
    },
    type: (text: string) => act(async () => field()!.props.onChangeText(text)),
    key: (key: 'find' | 'escape') => act(async () => keys().props.onKey({ nativeEvent: { key } })),
    update: () => act(async () => { populate(); view.update(screen()); }),
    close: () => act(async () => view.unmount()),
  };
}

it.each(['epub', 'pdf', 'txt', 'md', 'mobi', 'azw', 'azw3'] as const)(
  'shows the original %s format even when the Library name suggests another format (#625)', async format => {
    entries[1] = { ...entries[1], title: 'Renamed.book', format };
    const page = await open();
    try {
      expect(page.nodes('DocumentRow')[0].props.progress).toBe(`Not started · ${format.toUpperCase()}`);
    } finally { await page.close(); }
  },
);

it('distinguishes illustrated Markdown even when Keep Both only changes the hidden title suffix (#903)', async () => {
  const title = 'An article with a long title '.repeat(5).trim();
  const stamp = { at: new Date(2026, 10, 24, 9, 5).getTime(), device: 'desktop' };
  const position = readingPositionAt(createLocator('md', 'epubcfi(/6/2!/4/2)'), 'Read.', 0, 5, stamp);
  entries[1] = { ...entries[1], title, format: 'md' };
  entries[2] = { ...entries[2], title: title + ' 2', format: 'md' };
  tree.documents = { ...tree.documents, [entries[2].id]: 'inner' };
  const original = files.documentFile.getMockImplementation()!;
  files.documentFile.mockImplementation((id, format) => ({ exists: format !== 'zip' || id === entries[1].id, uri: 'file:///' + id }));
  const percentage = vi.spyOn(progress, 'useReadingPercentage').mockReturnValue(null);
  const page = await open();
  try {
    const rows = () => page.nodes('DocumentRow').map(row => row.props.progress);
    expect(rows()).toEqual(['Not started · MD · Images', 'Not started · MD']);
    entries[1] = { ...entries[1], position };
    percentage.mockReturnValue(38);
    await page.update();
    expect(rows()[0]).toBe('38% · 2026/11/24 09:05 · MD · Images');
  } finally {
    percentage.mockRestore();
    files.documentFile.mockImplementation(original);
    await page.close();
  }
});

it('keeps the missing-file recovery message instead of showing reading details (#625)', async () => {
  files.documentFile.mockReturnValue({ exists: false, uri: '' });
  const page = await open();
  try {
    expect(page.nodes('DocumentRow')[0].props.progress).toBe(
      'The file for this book is not on this device any more. The place it was left is kept; add the book again to read it.');
  } finally {
    files.documentFile.mockImplementation(id => ({ exists: true, uri: 'file:///' + id }));
    await page.close();
  }
});

it('loads the declared Cover when reimport restores a missing EPUB in the same row (#826)', async () => {
  const book = entry('5', 'Restored');
  entries = [book];
  tree.documents = { [book.id]: 'inner' };
  const file = new File('file:///restored.epub');
  files.documentFile.mockReturnValue(file);
  const page = await open();
  const row = async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    return page.nodes('DocumentRow')[0].props;
  };
  try {
    expect((await row()).cover).toBeNull();
    file.writeSync(zip([
      { name: 'META-INF/container.xml', data: utf8('<container><rootfile full-path="book.opf"/></container>') },
      { name: 'book.opf', data: utf8('<package><manifest><item href="p.jpg" properties="cover-image" media-type="image/jpeg"/></manifest></package>') },
      { name: 'p.jpg', data: reportCover.bytes },
    ]));
    entries = [...entries];
    await page.update();
    const restored = await row();
    expect(restored.progress).toBe('Not started · EPUB');
    expect(disk.files.get(restored.cover)).toBe(reportCover.stored);
  } finally {
    files.documentFile.mockImplementation(id => ({ exists: true, uri: 'file:///' + id }));
    await page.close();
  }
});

it('shows the adopted position’s time while its text is counted and omits an unknown legacy date', async () => {
  const stamp = { at: new Date(2026, 10, 24, 9, 5).getTime(), device: 'desktop' };
  const position = readingPositionAt(createLocator('epub', 'epubcfi(/6/2!/4/2)'), 'Read.', 0, 5, stamp);
  entries[1] = { ...entries[1], format: 'azw3', position };
  const percentage = vi.spyOn(progress, 'useReadingPercentage').mockReturnValue(null);
  const page = await open();
  try {
    const subtitle = () => page.nodes('DocumentRow')[0].props.progress;
    expect(subtitle()).toBe('2026/11/24 09:05 · AZW3');
    percentage.mockReturnValue(8);
    await page.update();
    expect(subtitle()).toBe('8% · 2026/11/24 09:05 · AZW3');
    percentage.mockReturnValue(37);
    entries[1] = { ...entries[1], position: { ...position, stamp: { ...stamp, at: new Date(2026, 10, 25, 14, 8).getTime() } } };
    await page.update();
    expect(subtitle()).toBe('37% · 2026/11/25 14:08 · AZW3');
    entries[1] = { ...entries[1], position: { ...position, stamp: { at: 0, device: '' } } };
    await page.update();
    expect(subtitle()).toBe('37% · AZW3');
    percentage.mockReturnValue(null);
    await page.update();
    expect(subtitle()).toBe('AZW3');
  } finally { await page.close(); percentage.mockRestore(); }
});

it.each(['Library', 'Document'] as const)('opens a book and closes the %s actions Drawer in one tap (#415)', async (source) => {
  const page = await open(null);
  try {
    const book = page.nodes('DocumentRow')[0];
    const drawerOpen = () => source === 'Library' ? page.drawer().props.visible : page.nodes('ReaderActions').length > 0;
    if (source === 'Library') await page.menu();
    else await act(async () => book.props.onActions());
    expect(drawerOpen()).toBe(true);
    await act(async () => book.props.onPress());
    expect(page.navigation.navigate).toHaveBeenCalledExactlyOnceWith('Reader', { id: entries[0].id });
    expect(drawerOpen()).toBe(false);
  } finally { await page.close(); }
});

it('closes Folder actions when opening a child Folder behind them (#420)', async () => {
  const page = await open('outer');
  try {
    const folder = page.nodes('FolderRow')[0];
    await act(async () => folder.props.onActions());
    expect(page.drawer('Chinese').props.visible).toBe(true);
    await act(async () => folder.props.onPress());
    expect(page.navigation.push).toHaveBeenCalledExactlyOnceWith('Folder', { id: 'inner' });
    expect(page.drawer('Chinese')).toBeUndefined();
  } finally { await page.close(); }
});

it('keeps the corner and list inset clear throughout a paused return to a Folder (#582)', async () => {
  const page = await open();
  const { id } = entries[1];
  const bottom = () => page.nodes('FlatList')[0].props.contentContainerStyle.paddingBottom;
  try {
    const normal = bottom();
    await act(async () => page.reading().show(id));
    await act(async () => playback.report!(true, false));
    expect(page.nodes('ReadingButton')).toHaveLength(1);
    expect(bottom()).toBeGreaterThan(normal);
    await act(async () => playback.report!(false, false));
    // The native pop exposes this Folder before the Reader's unmount calls left.
    expect(page.reading().current).toMatchObject({ id, playing: false });
    expect(page.nodes('ReadingButton')).toHaveLength(0);
    expect(bottom()).toBe(normal);
    await act(async () => page.reading().left(id));
    expect(page.nodes('ReadingButton')).toHaveLength(0);
    expect(bottom()).toBe(normal);
  } finally { await page.close(); }
});

it('keeps the return button after a remote pause and closes Document actions on return (#420, #582)', async () => {
  const page = await open(null);
  try {
    await act(async () => page.reading().show(entries[1].id));
    await act(async () => playback.report!(true, false));
    await act(async () => page.reading().left(entries[1].id));
    expect(page.nodes('ReadingButton')[0].props.playing).toBe(true);
    await act(async () => playback.report!(false, false));
    expect(page.nodes('ReadingButton')[0].props.playing).toBe(false);
    await act(async () => page.nodes('DocumentRow')[0].props.onActions());
    expect(page.nodes('ReaderActions')).toHaveLength(1);
    await act(async () => page.nodes('ReadingButton')[0].props.onPress());
    expect(page.navigation.navigate).toHaveBeenCalledExactlyOnceWith('Reader', { id: entries[1].id });
    expect(page.nodes('ReaderActions')).toHaveLength(0);
  } finally { await page.close(); }
});

it('releases Library actions when another screen takes focus from outside the Library (#420)', async () => {
  const page = await open(null);
  try {
    await page.menu();
    expect(page.drawer().props.visible).toBe(true);
    await act(async () => page.leave('Reader'));
    expect(page.drawer().props.visible).toBe(false);
  } finally { await page.close(); }
});

it('uses portrait width on the first layout after Back from a sideways PDF (#759)', async () => {
  entries = [{ ...entries[0], format: 'pdf' }];
  const page = await open(null);
  try {
    const list = page.nodes('FlatList')[0];
    expect(columnFrame(list, 402, 0, 0)).toEqual({ x: 0, width: 402 });
    await act(async () => page.nodes('DocumentRow')[0].props.onPress());
    expect(page.navigation.navigate).toHaveBeenCalledWith('Reader', { id: entries[0].id });
    await act(async () => page.reading().show(entries[0].id));
    Object.assign(insets, { left: 62, right: 62, bottom: 21 });
    await page.update();
    page.back();
    await act(async () => page.reading().left(entries[0].id));
    await page.update();
    expect(columnFrame(list, 874, 62, 62)).toEqual({ x: 62, width: 750 });
    // Native bounds are upright. React still holds 62 pt on both sides.
    expect(columnFrame(list, 402, 0, 0)).toEqual({ x: 0, width: 402 });
    Object.assign(insets, { left: 0, right: 0, bottom: 34 });
    await page.update();
    expect(page.nodes('FlatList')[0]).toBe(list);
    expect(columnFrame(list, 874, 62, 62)).toEqual({ x: 62, width: 750 });
    expect(columnFrame(list, 1180, 0, 0)).toEqual({ x: 190, width: 800 });
  } finally { await page.close(); }
});

describe('Library Search through the real page and actions Drawer (#332, #339)', () => {
  it('keeps the list, search and selected actions inside live horizontal safe areas (#346)', async () => {
    const page = await open();
    try {
      await page.search();
      await page.type('body');
      await page.select();
      // Retain the same mounted search/selection through inset-only changes.
      for (const [left, right] of [[0, 84], [84, 0], [20, 44], [0, 0]]) {
        Object.assign(insets, { left, right });
        await page.update();
        const style = (value: unknown) => Object.assign({}, ...[value].flat(Infinity));
        const frame = { x: left, width: 466 - left - right };
        expect(columnFrame(page.nodes('FlatList')[0], 466, left, right)).toEqual(frame);
        expect(columnFrame(page.field()!, 466, left, right)).toEqual(frame);
        expect(page.nodes('SafeAreaView')[0].props).toMatchObject({ mode: 'margin', edges: ['left', 'right'] });
        const action = page.nodes('LibrarySelectionAction')[0];
        expect(columnFrame(action, 466, left, right)).toEqual(frame);
        const ancestors = [];
        for (let node = action.parent; node; node = node.parent) ancestors.push(style(node.props.style));
        expect(ancestors).toContainEqual(expect.objectContaining({ position: 'absolute', left: 0, right: 0 }));
        expect(page.field()!.props.query).toBe('body');
        expect(page.items('right')).toMatchObject([{ label: 'Cancel' }]);
      }
    } finally { await page.close(); }
  });
  it('draws `…` as a native bar item, so pressing it never reaches the list\'s scroll-to-top', async () => {
    const page = await open();
    // A Folder page: the phone's back arrow on the left, `…` on the right.
    expect(page.items('left')).toEqual([]);
    expect(page.items('right')).toMatchObject([{ type: 'button', label: 'Library actions', icon: { type: 'sfSymbol', name: 'ellipsis' }, disabled: false }]);
    await page.select();
    expect(page.items('left')).toMatchObject([{ label: 'Select all' }]);
    expect(page.items('right')).toMatchObject([{ label: 'Cancel' }]);
    await page.close();
  });
  it('opens Settings with one native bar tap and closes the Library actions (#420)', async () => {
    const page = await open(null);
    await page.menu();
    expect(page.drawer().props.visible).toBe(true);
    const [settings] = page.items('left');
    expect(settings).toMatchObject({ type: 'button', label: 'Settings', icon: { type: 'sfSymbol', name: 'slider.horizontal.3' } });
    await act(async () => settings.onPress());
    expect(page.navigation.navigate).toHaveBeenCalledExactlyOnceWith('Settings');
    expect(page.drawer().props.visible).toBe(false);
    await page.close();
  });
  it('takes no inset from UIKit, so a restored position can reach the bottom a finger reaches', async () => {
    const page = await open();
    const list = page.nodes('FlatList')[0];
    expect(list.props.contentInsetAdjustmentBehavior).toBe('never');
    expect(list.props.scrollIndicatorInsets).toEqual({ bottom: 0 });
    await page.close();
  });
  it('shows no field and sets nothing on the title bar until Search is chosen', async () => {
    const page = await open();
    expect(page.field()).toBeUndefined();
    expect(page.options().headerSearchBarOptions).toBeUndefined();
    expect(page.nodes('DocumentRow')).toHaveLength(1);
    await page.close();
  });
  it('the ordinary nested Folder has only its own Documents; search reveals namesakes from every level with paths', async () => {
    const page = await open();
    expect(page.nodes('DocumentRow').map((node) => node.props.title)).toEqual(['三体']);
    await page.search();
    await page.type('body');
    expect(page.field()!.props).toMatchObject({ query: 'body', locked: false });
    expect(page.nodes('DocumentRow').map((node) => node.props.progress)).toEqual(['Library', 'Library → Fiction']);
    expect(page.nodes('FolderRow')).toHaveLength(0);
    expect(page.visit).not.toHaveBeenCalled(); // search does not change the browsing/import destination
    await page.close();
  });
  it('waits for native Drawer dismissal before showing the field, and shows it only once', async () => {
    const page = await open();
    await page.menu();
    expect(page.nodes('DrawerRowText').map((node) => node.props.children)).toEqual(['Import file', 'Create folder', 'Search', 'Select']);
    await act(async () => page.row('Search').props.onPress());
    expect(page.drawer().props.visible).toBe(false);
    expect(page.field()).toBeUndefined();
    await act(async () => page.drawer().props.onDismiss());
    expect(page.nodes('LibrarySearchField')).toHaveLength(1);
    await act(async () => page.drawer().props.onDismiss());
    expect(page.nodes('LibrarySearchField')).toHaveLength(1);
    await page.close();
  });
  it('the close control ends search and takes the field away', async () => {
    const page = await open();
    await page.search(); await page.type('body');
    await act(async () => page.field()!.props.onClose());
    expect(page.field()).toBeUndefined();
    expect(page.nodes('DocumentRow').map((node) => node.props.title)).toEqual(['三体']);
    await page.close();
  });
  it('closing hands the field its fade while the page is in front, and takes it away at once when it is not (#341)', async () => {
    const page = await open();
    await page.search(); await page.type('body');
    await act(async () => page.field()!.props.onClose());
    expect(page.nodes('LibrarySearchField').map((node) => node.props)).toMatchObject([{ open: false, animate: true, query: '' }]);
    await page.key('find');
    expect(page.field()!.props).toMatchObject({ open: true, query: '' });
    page.navigation.isFocused = () => false;
    await page.key('escape');
    expect(page.nodes('LibrarySearchField').map((node) => node.props)).toMatchObject([{ open: false, animate: false }]);
    await page.close();
  });
  it('no matches shows only the no-results state, while clearing the query restores the original list', async () => {
    const page = await open();
    await page.search();
    await page.type('missing');
    expect(page.nodes('DocumentRow')).toHaveLength(0);
    expect(page.nodes('Text').map((node) => node.props.children)).toContain('No documents found');
    expect(page.nodes('Note')).toHaveLength(0); // not an empty-Library provider prompt
    await page.type('');
    expect(page.nodes('DocumentRow').map((node) => node.props.title)).toEqual(['三体']);
    expect(page.field()).toBeDefined();
    await page.close();
  });
  it('puts the keyboard away when a drawer opens over search, from the bar or from a result', async () => {
    const page = await open();
    await page.search(); await page.type('body');
    const blur = vi.fn();
    page.field()!.props.field.current = { blur, focus: vi.fn() };
    await act(async () => page.nodes('DocumentRow')[0].props.onActions());
    expect(blur).toHaveBeenCalledTimes(1);
    await act(async () => page.nodes('ReaderActions')[0].props.onClose());
    await page.menu();
    expect(blur).toHaveBeenCalledTimes(2);
    expect(page.field()!.props).toMatchObject({ query: 'body', locked: false }); // search stays open
    await page.close();
  });
  it('offers every selection entry over results: the actions\' Select, a result\'s own Select and the two-finger sweep', async () => {
    const page = await open();
    await page.search(); await page.type('body');
    expect(sweeping.enabled).toBe(true);
    await act(async () => page.nodes('DocumentRow')[0].props.onActions());
    expect(page.nodes('ReaderActions')[0].props).toMatchObject({ document: entries[0].id, movable: true });
    expect(page.nodes('ReaderActions')[0].props.onSelect).toBeTypeOf('function');
    await act(async () => page.nodes('ReaderActions')[0].props.onSelect());
    expect(page.nodes('DocumentRow').map((node) => node.props.selected)).toEqual([true, false]);
    expect(page.options().title).toBe('1 selected');
    await page.close();
  });
  it('selecting results locks the field, Select all takes every result, and Move opens where search began', async () => {
    const page = await open();
    await page.search(); await page.type('body');
    await page.select();
    expect(page.field()!.props).toMatchObject({ query: 'body', locked: true });
    await act(async () => page.items('left')[0].onPress());
    expect(page.options().title).toBe('2 selected');
    const move = page.nodes('LibrarySelectionAction').find((node) => node.props.action === 'Move')!;
    await act(async () => move.props.onPress());
    const sheet = page.drawer('Move to…');
    expect(sheet.props.visible).toBe(true);
    // Opened at the Folder search began in, which holds neither result, so Move can act there.
    expect(page.nodes('DrawerFooter').map((node) => node.props.children)).toContain('Library → Fiction → Chinese');
    expect(sheet.props.action.disabled).toBe(false);
    await act(async () => sheet.props.action.onPress());
    expect(page.moveEntries).toHaveBeenCalledWith(
      [{ kind: 'document', id: entries[0].id }, { kind: 'document', id: entries[2].id }],
      entries.map((one) => one.id), 'inner', expect.any(Object), 'results');
    // Selection ends; search, its query and its results stay.
    expect(page.options().title).toBe('Chinese');
    expect(page.field()!.props).toMatchObject({ query: 'body', locked: false });
    expect(page.nodes('DocumentRow')).toHaveLength(2);
    await page.close();
  });
  it('a selection made from an empty field is of the Folder\'s own rows, and locks the field all the same', async () => {
    const page = await open();
    await page.search();
    await page.select();
    await act(async () => page.items('left')[0].onPress());
    expect(page.options().title).toBe('1 selected');
    expect(page.field()!.props.locked).toBe(true);
    await page.close();
  });
  it('Command-F opens search and Escape ends selection before it closes search', async () => {
    const page = await open();
    expect(page.keys().props).toMatchObject({ find: true, escape: false });
    await page.key('find');
    expect(page.field()).toBeDefined();
    expect(page.keys().props).toMatchObject({ find: true, escape: true });
    await page.type('body');
    await page.select();
    expect(page.keys().props).toMatchObject({ find: false, escape: true });
    await page.key('find'); // nothing while selecting
    expect(page.options().title).toBe('0 selected');
    await page.key('escape');
    expect(page.options().title).toBe('Chinese');
    expect(page.field()!.props).toMatchObject({ query: 'body', locked: false });
    await page.key('escape');
    expect(page.field()).toBeUndefined();
    expect(page.keys().props).toMatchObject({ find: true, escape: false });
    await page.close();
  });
  it('offers no key while the Library actions are open', async () => {
    const page = await open();
    await page.menu();
    expect(page.keys().props).toMatchObject({ find: false, escape: false });
    await page.close();
  });
  it('results respond to renamed, moved and deleted Documents, while actions still address their identity', async () => {
    const page = await open(); await page.search(); await page.type('body');
    entries = [{ ...entries[0], title: 'Changed' }, entries[1], entries[2]];
    tree = { ...tree, documents: { ...tree.documents, [entries[2].id]: 'inner' } };
    await page.update();
    expect(page.nodes('DocumentRow').map((node) => node.props.progress)).toEqual(['Library → Fiction → Chinese']);
    await act(async () => page.nodes('DocumentRow')[0].props.onPress());
    expect(page.navigation.navigate).toHaveBeenLastCalledWith('Reader', { id: entries[2].id });
    entries = entries.slice(0, 2); await page.update();
    expect(page.nodes('DocumentRow')).toHaveLength(0);
    await page.close();
  });
  it('sends a row\'s press through the sweep, which drops the lift of a sweep begun on it (#335)', async () => {
    const page = await open();
    sweeping.refuse = true;
    await act(async () => page.nodes('DocumentRow')[0].props.onPress());
    expect(page.navigation.navigate).not.toHaveBeenCalled();
    sweeping.refuse = false;
    await act(async () => page.nodes('DocumentRow')[0].props.onPress());
    expect(page.navigation.navigate).toHaveBeenLastCalledWith('Reader', { id: entries[1].id });
    await page.close();
  });
});

it('does not repeat a refused Folder visit on an unrelated Library render (#445)', async () => {
  const page = await open();
  try {
    tree = { ...tree, current: null };
    page.visit.mockImplementation(() => { throw new Error('Disk full'); });
    await page.update();
    await page.update();
    expect(page.visit).toHaveBeenCalledExactlyOnceWith('inner');
  } finally { await page.close(); }
});

it('shows a PDF as present and forgets its layout on deletion without touching EPUB storage (#624)', async () => {
  entries = [{ ...entries[0], format: 'pdf' }];
  const { id } = entries[0];
  files.documentFile.mockClear();
  files.remove.mockImplementationOnce((id: string) => { entries = entries.filter(entry => entry.id !== id); });
  vi.mocked(discardEpubPublication).mockClear();
  const page = await open(null);
  try {
    expect(page.nodes('DocumentRow')[0].props.progress).toBe('Not started · PDF');
    expect(files.documentFile).toHaveBeenCalledWith(id, 'pdf');
    expect(files.documentFile).not.toHaveBeenCalledWith(id, 'epub');
    vi.mocked(requestInventory).mockResolvedValue(undefined);
    await act(async () => page.nodes('DocumentRow')[0].props.onActions());
    await act(async () => page.nodes('ReaderActions')[0].props.onDelete());
    const buttons = vi.mocked(Alert.alert).mock.lastCall![2]!;
    await act(async () => buttons.find((button) => button.text === 'Delete')!.onPress!());
    await vi.waitFor(() => expect(files.forgetExtraction).toHaveBeenCalledExactlyOnceWith(id));
    expect(files.remove).toHaveBeenCalledWith(id);
    expect(discardEpubPublication).not.toHaveBeenCalled();
  } finally { await page.close(); }
});

it.each(['switch', 'close', 'leave'])('drops a delayed Delete prompt after %s (#778)', async action => {
  tree = { ...tree, documents: {}, current: null };
  const page = await open(null);
  try {
    let finish!: () => void;
    vi.mocked(requestInventory).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    vi.mocked(Alert.alert).mockClear();
    await act(async () => page.nodes('DocumentRow')[0].props.onActions());
    await act(async () => page.nodes('ReaderActions')[0].props.onDelete());
    if (action === 'leave') await act(async () => page.leave('Settings'));
    else if (action === 'close') await act(async () => page.nodes('ReaderActions')[0].props.onClose());
    else {
      await act(async () => page.nodes('DocumentRow')[1].props.onActions());
      expect(page.nodes('ReaderActions')[0].props.document).toBe(entries[1].id);
    }
    await act(async () => finish());
    expect(Alert.alert).not.toHaveBeenCalled();
  } finally { await page.close(); }
});

it('ignores a superseded confirmation and honours the current Delete once (#778)', async () => {
  const page = await open(null);
  try {
    vi.mocked(requestInventory).mockResolvedValue(undefined);
    vi.mocked(removeDownloads).mockClear();
    files.remove.mockClear();
    await act(async () => page.nodes('DocumentRow')[0].props.onActions());
    const confirm = async () => {
      await act(async () => page.nodes('ReaderActions')[0].props.onDelete());
      return vi.mocked(Alert.alert).mock.lastCall![2]!.find(button => button.text === 'Delete')!.onPress!;
    };
    const first = await confirm();
    const latest = await confirm();
    await act(async () => first());
    expect(removeDownloads).not.toHaveBeenCalled();
    await act(async () => latest());
    expect(files.remove).toHaveBeenCalledExactlyOnceWith(entries[0].id);
  } finally { await page.close(); }
});

it.each(['success', 'failure'])('locks a single search result through Delete and unlocks on %s (#781)', async outcome => {
  const page = await open(null);
  try {
    await page.search();
    await page.type('三体');
    const { id } = entries[1];
    vi.mocked(requestInventory).mockResolvedValue(undefined);
    files.remove.mockClear();
    const answer = async (choice: string) => {
      await act(async () => page.nodes('DocumentRow')[0].props.onActions());
      await act(async () => page.nodes('ReaderActions')[0].props.onDelete());
      const buttons = vi.mocked(Alert.alert).mock.lastCall![2]!;
      await act(async () => buttons.find(button => button.text === choice)!.onPress?.());
    };
    await answer('Cancel');
    expect(page.store.getSnapshot().busy).toBe(false);
    let finish!: () => void;
    vi.mocked(removeDownloads).mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      finish = () => outcome === 'success' ? resolve() : reject(new Error('Cleanup failed'));
    }));
    await answer('Delete');
    expect(() => page.store.place(id, 'outer')).toThrow();
    expect(page.store.getSnapshot().busy).toBe(true);
    await act(async () => finish());
    expect(page.store.getSnapshot().busy).toBe(false);
    if (outcome === 'failure') {
      expect(files.remove).not.toHaveBeenCalled();
      expect(page.report).toHaveBeenCalledWith('Cleanup failed', 'delete');
      await answer('Delete');
    }
    expect(files.remove).toHaveBeenCalledExactlyOnceWith(id);
    expect(page.store.getSnapshot().busy).toBe(false);
  } finally { await page.close(); }
});

it('keeps the audio and publication when a confirmed deletion hits the Library protection (#443)', async () => {
  const page = await open(null, () => { throw new Error('Protected Library'); });
  try {
    vi.mocked(requestInventory).mockResolvedValue(undefined);
    vi.mocked(removeDownloads).mockClear();
    vi.mocked(discardEpubPublication).mockClear();
    await act(async () => page.nodes('DocumentRow')[0].props.onActions());
    await act(async () => page.nodes('ReaderActions')[0].props.onDelete());
    const buttons = vi.mocked(Alert.alert).mock.lastCall![2]!;
    await act(async () => buttons.find((button) => button.text === 'Delete')!.onPress!());
    expect(removeDownloads).not.toHaveBeenCalled();
    expect(discardEpubPublication).not.toHaveBeenCalled();
  } finally { await page.close(); }
});

it('keeps a selected Library Search result paired with its own Cover when the previous Folder row finishes late (#739)', async () => {
  entries = entries.map(one => ({ ...one, format: 'pdf' }));
  let finish!: (page: Uint8Array) => void;
  const delayed = new Promise<Uint8Array>(resolve => { finish = resolve; });
  disk.cover.mockImplementation(async (uri: string) => {
    if (uri === 'file:///' + entries[1].id) return delayed;
    return uri === 'file:///' + entries[0].id ? slideCover.bytes : reportCover.bytes;
  });
  const page = await open();
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  const rows = () => page.nodes('DocumentRow').map(({ props }) => [props.title, disk.files.get(props.cover)]);
  try {
    await settle();
    expect(rows()).toEqual([['三体', undefined]]);
    await page.search();
    await page.type('body');
    await settle();
    await page.select();
    await act(async () => page.nodes('DocumentRow')[0].props.onPress());
    const expected = [['Three Body Problem', slideCover.stored], ['Three Body Problem', reportCover.stored]];
    expect(rows()).toEqual(expected);
    await act(async () => { finish(scanCover.bytes); });
    expect(rows()).toEqual(expected);
  } finally { await page.close(); }
});

it('reuses an existing PDF Cover offline after a rename and move, and rebuilds after eviction (#739)', async () => {
  entries = [{ ...entries[1], format: 'pdf' }];
  disk.cover.mockResolvedValueOnce(scanCover.bytes)
    .mockRejectedValue(new Error('Renderer unavailable'));
  async function picture(at: string | null) {
    const page = await open(at);
    try {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      const row = page.nodes('DocumentRow')[0].props;
      return [row.title, disk.files.get(row.cover)];
    } finally { await page.close(); }
  }
  expect(await picture('inner')).toEqual(['三体', scanCover.stored]);
  entries = [{ ...entries[0], title: 'Report' }];
  tree = { ...tree, documents: {} };
  expect(await picture(null)).toEqual(['Report', scanCover.stored]);
  disk.files.clear();
  disk.cover.mockResolvedValueOnce(slideCover.bytes);
  expect(await picture(null)).toEqual(['Report', slideCover.stored]);
});

it('shows the book placeholder when a saved original disappears and retries when restored in place (#739)', async () => {
  entries = [{ ...entries[1], format: 'pdf' }];
  disk.cover.mockResolvedValue(scanCover.bytes);
  const page = await open();
  const image = async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    return page.nodes('DocumentRow')[0].props.cover;
  };
  try {
    expect(disk.files.get(await image())).toBe(scanCover.stored);
    files.documentFile.mockReturnValue({ exists: false, uri: '' });
    entries = [...entries];
    await page.update();
    expect(await image()).toBeNull();
    files.documentFile.mockImplementation(id => ({ exists: true, uri: 'file:///' + id }));
    entries = [...entries];
    await page.update();
    expect(disk.files.get(await image())).toBe(scanCover.stored);
  } finally {
    files.documentFile.mockImplementation(id => ({ exists: true, uri: 'file:///' + id }));
    await page.close();
  }
});

it.each(['empty data', 'a delayed failure'])('keeps the book icon for %s, then fits the recovered PDF into the row (#739)', async failure => {
  entries = [{ ...entries[1], format: 'pdf' }];
  let fail!: (error: Error) => void;
  const pending = new Promise<Uint8Array>((_, reject) => { fail = reject; });
  disk.cover.mockResolvedValueOnce(failure === 'empty data' ? new Uint8Array() : pending)
    .mockResolvedValueOnce(reportCover.bytes);
  const first = await open();
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    if (failure === 'a delayed failure') {
      expect(first.nodes('Icon').map(icon => icon.props.name)).toContain('book');
      await act(async () => { fail(new Error('Page unavailable')); });
    }
    expect(first.nodes('Icon').map(icon => icon.props.name)).toContain('book');
    expect(first.nodes('Image')).toHaveLength(0);
  } finally { await first.close(); }
  const second = await open();
  try {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const image = second.nodes('Image')[0];
    expect(image.props.resizeMode).toBe('contain');
    // A 5:7 page fills this entire slot. A rounded mask would cut off the corners.
    const frame = Object.assign({}, ...[image.parent!.props.style].flat());
    expect(frame).toMatchObject({ width: 40, height: 56 });
    expect(frame.overflow === 'hidden' ? frame.borderRadius ?? 0 : 0).toBe(0);
    expect(disk.files.get(image.props.source.uri)).toBe(reportCover.stored);
  } finally { await second.close(); }
});

it('shows both verified PDF percentages as Back reveals the Library under another EPUB and on a fresh mount (#761)', async () => {
  const stamp = { at: new Date(2026, 10, 24, 9, 5).getTime(), device: 'phone' };
  const epub = { ...entry('4', 'Book'), position: readingPositionAt(createLocator('epub', 'epubcfi(/6/2[a]!/4/4)'), 'Read.', 0, 5, stamp) };
  const file = new File('file:///book.epub');
  file.writeSync(zip([
    { name: 'META-INF/container.xml', data: utf8('<container><rootfile full-path="book.opf"/></container>') },
    { name: 'book.opf', data: utf8('<package><manifest><item id="a" href="a.xhtml"/></manifest><spine><itemref idref="a"/></spine></package>') },
    { name: 'a.xhtml', data: utf8('<html><head/><body><p>Book.</p><p>Read.</p></body></html>') },
  ]));
  files.documentFile.mockImplementation(id => id === epub.id ? file : { exists: true, uri: id });
  const pages = ['A.', 'b'.repeat(55) + '.', 'c'.repeat(41) + '.'].map((text, i) => ({
    label: String(i + 1), text, width: 400, height: 600,
    lines: [{ start: 0, end: text.length, x: 30, y: 160, width: 300, height: 12 }],
  }));
  pdf.extractCached.mockResolvedValue(JSON.stringify({ pages, outline: [] }));
  pdf.readSdt.mockResolvedValue(sdtFixture({ pages, outline: [] }));
  const saved = (page: number) => readingPositionAt(createLocator('pdf', `pdf:1:${page}:0`), pages[page].text, 0, pages[page].text.length, stamp);
  entries = [epub, { ...entry('5', 'Later'), format: 'pdf', position: saved(2) },
    { ...entry('6', 'Earlier'), format: 'pdf', position: saved(1) }, { ...entry('7', 'Unread'), format: 'pdf' }];
  const focus = vi.spyOn(await import('@react-navigation/native'), 'useIsFocused');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let page = await open(null);
  const rows = () => page.nodes('DocumentRow').map(row => row.props.progress);
  const expected = ['50% · 2026/11/24 09:05 · EPUB', '58% · 2026/11/24 09:05 · PDF', '2% · 2026/11/24 09:05 · PDF', 'Not started · PDF'];
  const settle = () => act(async () => { await vi.runAllTimersAsync(); await vi.dynamicImportSettled(); });
  try {
    await settle();
    expect(rows()).toEqual(expected);
    await act(async () => page.nodes('DocumentRow')[0].props.onPress());
    expect(page.navigation.navigate).toHaveBeenCalledWith('Reader', { id: epub.id });
    focus.mockReturnValue(false);
    await page.update();
    // Native Back reveals the existing rows before Library receives focus.
    expect.soft(rows()).toEqual(expected);
    focus.mockReturnValue(true);
    await page.update();
    expect(rows()).toEqual(expected);
    await page.close();
    page = await open(null);
    expect(rows().slice(1)).toEqual(expected.slice(1));
    expect(pdf.extractCached).toHaveBeenCalledTimes(2);

    // A new position while away must neither inherit 58% nor start PDF work until focus.
    focus.mockReturnValue(false);
    entries = entries.map((book, index) => index === 1 ? { ...book, position: saved(0) } : book);
    await page.update();
    await settle();
    expect(rows()).toEqual([expected[0], '2026/11/24 09:05 · PDF', expected[2], expected[3]]);
    expect(pdf.extractCached).toHaveBeenCalledTimes(2);
    focus.mockReturnValue(true);
    await page.update();
    await settle();
    expect(rows()).toEqual([expected[0], '0% · 2026/11/24 09:05 · PDF', expected[2], expected[3]]);
  } finally {
    await page.close();
    vi.useRealTimers();
    focus.mockRestore();
    await forgetPdf(entries[1].id);
    await forgetPdf(entries[2].id);
    files.documentFile.mockImplementation(id => ({ exists: true, uri: 'file:///' + id }));
  }
});
