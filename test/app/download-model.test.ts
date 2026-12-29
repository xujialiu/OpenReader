import { createElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { CompactSelection } from '../../src/app/selection-button';
import { DownloadContent } from '../../src/app/download-sheet';
import type { ReadingSpineItem } from '../../src/core/document/contents';
import { openRouterVoiceId } from '../../src/core/providers/openrouter';
import type { Chapter, DownloadTask, OfflineVoice } from '../../src/offline/model';
import { tapChapter } from '../../src/offline/pausing';
import { narrationIdentity } from '../../src/offline/narration-voice';

const mock = vi.hoisted(() => ({
  deleteDownloaded: vi.fn<() => Promise<boolean>>(), startDownload: vi.fn<() => Promise<boolean>>(),
  model: 'drama-3', alert: vi.fn(), requestProgress: vi.fn(), releaseProgress: vi.fn(),
  /** What `occupied` answers for the whole Document, and for one Voice. */
  document: 30, voice: 10,
  /** What `savedVoices` answers, when a test sets it. */
  saved: null as OfflineVoice[] | null,
  chapters: [] as Chapter[],
  tasks: [] as DownloadTask[],
  progress: new Map<string, { count: number; complete: boolean }>(),
  toggleChapter: vi.fn((task: DownloadTask, id: string) => tapChapter(task, id, new Set())),
  planAvailable: true, requestPlan: vi.fn(), removeDownloads: vi.fn(async () => {}),
  removeOtherVoiceDownloads: vi.fn(async () => {}),
}));
const hosts = vi.hoisted(() => async (...names: string[]) => {
  const { createElement } = await import('react');
  return Object.fromEntries(names.map((name) => [name, ({ children, ...props }: Record<string, unknown> & { children?: ReactNode }) => createElement(name, props, children)]));
});
vi.mock('react-native', async () => ({ ...await hosts('View', 'Text', 'Pressable', 'ActivityIndicator', 'ScrollView'),
  Animated: { Value: class { interpolate() { return '0deg'; } }, View: 'AnimatedView' },
  useWindowDimensions: () => ({ fontScale: 1 }), StyleSheet: { create: (styles: unknown) => styles }, Alert: { alert: mock.alert },
}));
vi.mock('react-native-gesture-handler', () => hosts('GestureDetector'));
vi.mock('../../src/app/controls', async () => ({ ...await hosts('ChoiceMenu'), INK: {}, useAccent: () => ({}), useBorders: () => ({}) }));
vi.mock('../../src/app/drawer', async () => ({
  ...await hosts('DrawerRowText'),
  DrawerRow: ({ children, accessory, ...props }: { children: ReactNode; accessory?: ReactNode }) =>
    createElement('DrawerRow', props, children, accessory),
  DRAWER: { row: {} },
  DrawerList: ({ data, renderItem, ListHeaderComponent }: { data: Chapter[]; renderItem(row: { item: Chapter }): ReactNode; ListHeaderComponent?: ReactNode }) =>
    createElement('List', null, ListHeaderComponent, data.map((item) => createElement('Chapter', { key: item.id, id: item.id }, renderItem({ item })))),
}));
vi.mock('react-native-svg', () => ({ default: 'Svg', Circle: 'Circle', Rect: 'Rect', Path: 'Path' }));
vi.mock('../../src/app/icon', () => hosts('Icon'));
vi.mock('../../src/app/use-sweep', () => ({ useSweep: () => ({ list: {}, gesture: {}, guard: (press: () => void) => press }) }));
vi.mock('../../src/app/routes', () => ({ useShell: () => ({ settings: { enabledProviders: [], fish: { model: mock.model } } }) }));
vi.mock('../../src/app/settings', () => ({ PROVIDER_LABELS: { fish: 'Fish Audio', azure: 'Azure', openrouter: 'OpenRouter' } }));
vi.mock('../../src/offline/runtime', () => ({
  deleteDownloaded: mock.deleteDownloaded, startDownload: mock.startDownload,
  goesOn: () => true, toggleChapter: mock.toggleChapter,
  useDownloads: () => {}, requestPlan: mock.requestPlan, downloadTasks: () => mock.tasks, indexingState: () => null,
  requestProgress: mock.requestProgress, releaseProgress: mock.releaseProgress,
  planOf: () => mock.planAvailable ? { version: 2, chapters: mock.chapters } : null, chapterProgress: () => mock.progress,
  sameVoice: (a: OfflineVoice, b: OfflineVoice) => narrationIdentity(a) === narrationIdentity(b),
  savedVoices: () => mock.saved ?? [
    { provider: 'fish', voice: 'old', label: 'Hidden old-model Voice' },
    { provider: 'fish', model: 'drama-3', voice: 'other', label: 'Current-model Voice' },
    { provider: 'azure', voice: 'azure', label: 'Azure Voice' },
  ],
  occupied: (_document: string, voice?: OfflineVoice) => voice ? mock.voice : mock.document,
  removeOtherVoiceDownloads: mock.removeOtherVoiceDownloads, removeDownloads: mock.removeDownloads,
  formatBytes: (n: number) => `${n} bytes`, downloadError: () => null, downloadsReady: () => true, inventoryReady: () => true,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** Switch voice's menu (#329), or undefined where it is not offered. */
const switchVoice = (view: ReactTestRenderer) => view.root.findAll((node) => String(node.type) === 'ChoiceMenu' && node.props.label === 'Switch voice')[0];

/** The button whose words are `label`. */
const pressable = (view: ReactTestRenderer, label: string) => view.root.findAll((node) => String(node.type) === 'Pressable')
  .find((node) => node.findAll((child) => String(child.type) === 'DrawerRowText' && child.props.children === label).length)!;

it('opens at the visible fragment on a late page reply and keeps the selection (#574)', async () => {
  const voice: OfflineVoice = { provider: 'azure', voice: 'v', label: 'Voice' };
  mock.chapters = ['First', 'Second', 'Third'].map((title, at) => ({
    id: title, title, parent: null, depth: 0, texts: [title], section: at < 2 ? 0 : 1, fragment: title,
  }));
  let reply!: (place: ReadingSpineItem | null) => void;
  const samplePage = vi.fn((receive: typeof reply) => { reply = receive; });
  let tree!: ReactTestRenderer;
  const render = (place: ReadingSpineItem | null) => createElement(DownloadContent, {
    document: 'book', title: 'Book', voice, place, samplePage, manage: false, onManage: vi.fn(), onSelectAll: vi.fn(),
  });
  const list = () => tree.root.find(node => node.props.openAt !== undefined);
  const row = (name: string) => tree.root.findByProps({ id: name }).findByProps({ accessibilityRole: 'checkbox' });
  try {
    await act(async () => { tree = create(render(null)); });
    const before = list();
    expect(before.props.openAt).toBeNull();
    expect(samplePage).toHaveBeenCalledTimes(1);
    await act(async () => { row('First').props.onPress(); });
    await act(async () => { reply({
      sectionIndex: 0, block: 4, anchorsBySection: new Map([[0, new Map([['First', 0], ['Second', 4]])]]),
    }); });
    expect(row('Second').props.accessibilityLabel).toContain('being read');
    expect(row('First').props.accessibilityState.checked).toBe(true);
    const measured = list();
    expect(measured.props.openAt).toBe(1);
    expect(measured).not.toBe(before);
    await act(async () => tree.update(render({ sectionIndex: 1, block: 0 })));
    expect(row('Third').props.accessibilityLabel).toContain('being read');
    expect(list()).toBe(measured);
    expect(samplePage).toHaveBeenCalledTimes(1);
  } finally {
    if (tree) await act(async () => tree.unmount());
    mock.chapters = [];
  }
});

it('finishing Delete all audio leaves a newly opened Library menu alone (#585)', async () => {
  const onManage = vi.fn();
  let finish!: () => void;
  mock.removeDownloads.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(createElement(DownloadContent, {
      document: 'book', title: 'Book', voice: { provider: 'azure', voice: 'v', label: 'Voice' },
      place: null, manage: true, onManage, onSelectAll: vi.fn(),
    }));
  });
  mock.requestPlan.mockClear();
  await act(async () => pressable(view, 'Delete all audio').props.onPress());
  const buttons = mock.alert.mock.lastCall?.[2] as { text: string; onPress?(): void }[];
  await act(async () => buttons.find((button) => button.text === 'Delete')!.onPress!());
  // Another row's … keeps ReaderActions mounted but replaces DownloadContent with its menu.
  await act(async () => view.unmount());
  await act(async () => finish());
  expect(onManage).not.toHaveBeenCalled();
  expect(mock.requestPlan).not.toHaveBeenCalled();
});

it.each([false, true])('reopens Download after a deletion error only if the plan was removed, committed=%s (#486)', async (committed) => {
  const onManage = vi.fn();
  mock.removeDownloads.mockImplementationOnce(async () => {
    mock.planAvailable = !committed;
    throw new Error('Removal failed');
  });
  let view!: ReactTestRenderer;
  await act(async () => {
    view = create(createElement(DownloadContent, {
      document: 'book', title: 'Book', voice: { provider: 'azure', voice: 'v', label: 'Voice' },
      place: null, manage: true, onManage, onSelectAll: vi.fn(),
    }));
  });
  try {
    mock.requestPlan.mockClear();
    await act(async () => pressable(view, 'Delete all audio').props.onPress());
    const buttons = mock.alert.mock.lastCall?.[2] as { text: string; onPress?(): void }[];
    await act(async () => buttons.find((button) => button.text === 'Delete')!.onPress!());
    expect(mock.alert).toHaveBeenLastCalledWith('Could not delete audio', expect.stringContaining('Removal failed'));
    if (committed) {
      expect(mock.requestPlan).toHaveBeenCalledExactlyOnceWith('book', 'Book');
      expect(onManage).toHaveBeenCalledExactlyOnceWith(false);
    } else {
      expect(mock.requestPlan).not.toHaveBeenCalled();
      expect(onManage).not.toHaveBeenCalled();
    }
  } finally {
    mock.planAvailable = true;
    await act(async () => view.unmount());
  }
});

it('counts downloaded and failed PDF pages while omitting silent pages', async () => {
  const voice: OfflineVoice = { provider: 'azure', voice: 'v', label: 'Voice' };
  mock.chapters = [0, 1, 2, 3].map(i => ({
    id: `pdf:p${i}`, title: `Page ${i + 1}`, depth: 0, parent: null, section: 0, fragment: `p${i}`,
    texts: [], textCount: i === 1 ? 0 : 1, prepared: true,
  }));
  mock.tasks = [{ id: 'task', document: 'paper', voice, chapters: ['pdf:p3'], failed: ['pdf:p3'], state: 'done', error: null }];
  mock.progress = new Map(mock.chapters.map(({ id }) => {
    const complete = id === 'pdf:p0' || id === 'pdf:p2';
    return [id, { count: Number(complete), complete }];
  }));
  let tree!: ReactTestRenderer;
  try {
    await act(async () => { tree = create(createElement(DownloadContent, {
      document: 'paper', title: 'Report', voice, place: null, manage: false, onManage: vi.fn(), onSelectAll: vi.fn(),
    })); });
    const text = JSON.stringify(tree.toJSON());
    expect(text).toContain('2 pages downloaded');
    expect(text).toContain('1 page failed');
    expect(text).toContain('Page 3, downloaded');
    expect(text).not.toContain('Page 2');
  } finally {
    if (tree) await act(async () => tree.unmount());
    mock.chapters = [];
    mock.tasks = [];
    mock.progress.clear();
  }
});

it.each([false, true])('exposes chapter progress and independent volume controls with manage=%s', async (manage) => {
  const voice: OfflineVoice = { provider: 'azure', voice: 'v', label: 'Voice' };
  mock.chapters = [
    { id: 'volume', title: 'Volume', depth: 0, parent: null, texts: [] },
    { id: 'failed', title: 'First', depth: 1, parent: 'volume', texts: [], textCount: 8 },
    { id: 'partial', title: 'Second', depth: 1, parent: 'volume', texts: [], textCount: 12 },
  ];
  mock.tasks = [{ id: 'task', document: 'book', voice, chapters: ['failed'], failed: ['failed'], state: 'done', error: null }];
  mock.progress = new Map([['failed', { count: 2, complete: false }], ['partial', { count: 3, complete: false }]]);
  let tree!: ReactTestRenderer;
  const rows = (label: string) => tree.root.findAll(n => String(n.type) === 'DrawerRow' && n.props.accessibilityLabel === label);
  const arrow = (label: string) => tree.root.find(n => String(n.type) === 'Pressable' && n.props.accessibilityLabel === label);
  try {
    await act(async () => { tree = create(createElement(DownloadContent, {
      document: 'book', title: 'Book', voice, place: null, manage, onManage: vi.fn(), onSelectAll: vi.fn(),
    })); });
    expect(rows('First, failed, 2 of 8 saved')).toHaveLength(1);
    expect(rows('Second, 3 of 12 saved')).toHaveLength(1);
    const volume = () => rows('Volume')[0];
    expect(volume().findAll(n => n.props.accessibilityLabel === 'Collapse Volume')).toHaveLength(0);
    await act(async () => volume().props.onPress());
    await act(async () => arrow('Collapse Volume').props.onPress());
    expect(volume().props.accessibilityState.checked).toBe(true);
    expect(rows('First, failed, 2 of 8 saved')).toHaveLength(0);
    await act(async () => arrow('Expand Volume').props.onPress());
    expect(rows('First, failed, 2 of 8 saved')[0].props.accessibilityState.checked).toBe(true);
  } finally {
    if (tree) await act(async () => tree.unmount());
    mock.chapters = [];
    mock.tasks = [];
    mock.progress.clear();
  }
});

it.each([
  { manage: false, selectable: false }, { manage: false, selectable: true }, { manage: true, selectable: false },
])('pauses and resumes just the introduction and folds it independently, Manage=$manage selectable=$selectable (#465, #920)', async ({ manage, selectable }) => {
  const voice: OfflineVoice = { provider: 'azure', voice: 'v', label: 'Voice' };
  mock.chapters = [
    { id: 'intro', title: 'Introduction', depth: 0, parent: null, texts: ['Introduction.'] },
    { id: 'child', title: 'Child', depth: 1, parent: 'intro', texts: ['A chapter.'] },
  ];
  if (selectable) mock.chapters.push({ id: 'extra', title: 'Extra', depth: 1, parent: 'intro', texts: ['Another chapter.'] });
  const task: DownloadTask = { id: 't', document: 'book', voice, chapters: ['intro', 'child'], writing: ['intro', 'child'],
    state: 'downloading', error: null, failed: [] };
  mock.tasks = [task];
  mock.toggleChapter.mockClear();
  let tree!: ReactTestRenderer;
  const render = () => createElement(DownloadContent, {
    document: 'book', title: 'Book', voice, place: null, manage, onManage: vi.fn(), onSelectAll: vi.fn(),
  });
  const chapter = (id: string) => tree.root.findByProps({ id });
  const button = (id: string, label: string) => chapter(id).find(n =>
    String(n.type) === 'Pressable' && n.props.accessibilityLabel === label && n.props.accessibilityRole === 'button');
  try {
    await act(async () => { tree = create(render()); });
    const pause = button('intro', 'Pause download');
    await act(async () => { pause.props.onPress(); tree.update(render()); });
    expect(task.paused).toEqual(['intro']);
    expect(button('child', 'Pause download')).toBeDefined();
    await act(async () => button('intro', 'Collapse Introduction').props.onPress());
    expect(tree.root.findAllByProps({ id: 'child' })).toHaveLength(0);
    await act(async () => { button('intro', 'Resume download').props.onPress(); tree.update(render()); });
    expect(task.paused).toEqual([]);
    expect(button('intro', 'Pause download')).toBeDefined();
    await act(async () => button('intro', 'Expand Introduction').props.onPress());
    expect(button('child', 'Pause download')).toBeDefined();
    expect(mock.toggleChapter.mock.calls.map(([, id]) => id)).toEqual(['intro', 'intro']);
    if (selectable) {
      const checkbox = chapter('intro').findByProps({ accessibilityRole: 'checkbox' });
      expect(checkbox.findAll(n => n.props.accessibilityRole === 'button')).toHaveLength(0);
      await act(async () => checkbox.props.onPress());
      expect(chapter('extra').findByProps({ accessibilityRole: 'checkbox' }).props.accessibilityState.checked).toBe(true);
    }
  } finally {
    if (tree) await act(async () => tree.unmount());
    mock.chapters = [];
    mock.tasks = [];
  }
});

it('shows Provider and Model on their own row, filters saved Fish Voices, and keeps delete-all document-wide', async () => {
  let view!: ReactTestRenderer;
  const onVoice = vi.fn();
  const render = (manage: boolean) => createElement(DownloadContent, {
    document: 'book', title: 'Book', voice: { provider: 'fish', voice: 'A', label: 'A very long narrator name that needs its own row' },
    place: null, manage, onManage: vi.fn(), onSelectAll: vi.fn(), onVoice,
  });
  const words = (type: string) => view.root.findAll((node) => String(node.type) === type).map((node) => [node.props.children].flat().join(''));
  /** What Switch voice's menu lists (#329). */
  const entries = () => (switchVoice(view)?.props.choices as { label: string }[]).map((c) => c.label);
  await act(async () => { view = create(render(false)); });
  try {
    expect(words('Text')).toContain('Model · Fish Audio · drama-3');
    expect(words('Text')).toContain('Voice · A very long narrator name that needs its own row');
    expect(entries()).toEqual(['Azure Voice', 'Current-model Voice']);
    expect(mock.requestProgress).toHaveBeenLastCalledWith('book', expect.objectContaining({ model: 'drama-3' }));
    await act(async () => { view.update(render(true)); });
    expect(words('Text')).toContain('Model · Fish Audio · drama-3');
    await act(async () => { pressable(view, 'Delete all audio').props.onPress(); });
    expect(mock.alert).toHaveBeenLastCalledWith('Delete all audio?',
      expect.stringContaining('across all providers, models and voices'), expect.any(Array));
    expect(mock.alert.mock.lastCall?.[1]).toContain('30 bytes');
    mock.model = 's2.1-pro-free';
    await act(async () => { view.update(render(false)); });
    expect(words('Text')).toContain('Model · Fish Audio · s2.1-pro-free');
    expect(entries()).toEqual(['Azure Voice', 'Hidden old-model Voice']);
    expect(onVoice).not.toHaveBeenCalled(); // displaying a Model never selects one
  } finally { await act(async () => view.unmount()); }
});

const otherAudio = 'Delete all other voices audio';

it('switches saved OpenRouter pairs with the Provider disabled and keeps Manage local (#899)', async () => {
  const pair = (model: string, id: string, label: string): OfflineVoice => ({
    provider: 'openrouter', voice: openRouterVoiceId(model, id), label,
  });
  const free = pair('elevenlabs/multilingual-v2:free', 'sarah', 'Sarah');
  const paid = pair('elevenlabs/multilingual-v2', 'sarah', 'Sarah');
  const unnamed = pair('openai/tts-1', 'nova', '');
  const defaultVoice = pair('speechify/simba', '', '');
  mock.saved = [free, paid, { ...unnamed, label: unnamed.voice }, defaultVoice];
  mock.removeOtherVoiceDownloads.mockClear();
  const onVoice = vi.fn();
  const render = (manage: boolean) => createElement(DownloadContent, {
    document: 'book', title: 'Book', voice: { ...free, label: '' }, place: null,
    manage, onManage: vi.fn(), onSelectAll: vi.fn(), onVoice,
  });
  let view!: ReactTestRenderer;
  const words = () => view.root.findAll(node => String(node.type) === 'Text').map(node => [node.props.children].flat().join(''));
  try {
    await act(async () => { view = create(render(false)); });
    const choices = switchVoice(view).props.choices as { value: string; label: string }[];
    expect(choices.map(c => c.label)).toEqual(expect.arrayContaining([
      'Sarah (OpenRouter · elevenlabs/multilingual-v2:free)', 'Sarah (OpenRouter · elevenlabs/multilingual-v2)',
      'nova (OpenRouter · openai/tts-1)', 'Default voice (OpenRouter · speechify/simba)',
    ]));
    expect(words()).toContain('Voice · Sarah');
    expect(words()).toContain('Model · OpenRouter · elevenlabs/multilingual-v2:free');
    expect(words()).toContain('Only saved audio is available for this voice.');
    expect(switchVoice(view).props.chosen).toBe('openrouter/' + free.voice);
    await act(async () => switchVoice(view).props.onChoose('openrouter/' + paid.voice));
    expect(onVoice).toHaveBeenCalledExactlyOnceWith(paid);
    await act(async () => view.update(render(true)));
    await act(async () => switchVoice(view).props.onChoose('openrouter/' + paid.voice));
    expect(switchVoice(view).props.chosen).toBe('openrouter/' + paid.voice);
    expect(words()).toContain('Model · OpenRouter · elevenlabs/multilingual-v2');
    expect(mock.requestProgress).toHaveBeenLastCalledWith('book', expect.objectContaining(paid));
    await act(async () => pressable(view, otherAudio).props.onPress());
    expect(mock.alert.mock.lastCall?.[1]).toContain('Keep Sarah (OpenRouter · elevenlabs/multilingual-v2).');
    const buttons = mock.alert.mock.lastCall?.[2] as { text: string; onPress?(): void }[];
    await act(async () => buttons.find(b => b.text === 'Delete')!.onPress!());
    expect(mock.removeOtherVoiceDownloads).toHaveBeenCalledExactlyOnceWith('book', paid);
    expect(onVoice).toHaveBeenCalledOnce();
  } finally {
    mock.saved = null;
    await act(async () => view.unmount());
  }
});

it('keeps the Voice selected in Manage, warns about the playing Voice and clears selection (#586)', async () => {
  mock.model = 'drama-3';
  mock.removeOtherVoiceDownloads.mockClear();
  const voice: OfflineVoice = { provider: 'fish', voice: 'A', label: 'Aarav' };
  const keep = { ...voice, voice: 'B', model: mock.model, label: 'Grant' };
  mock.saved = [keep];
  mock.chapters = [{ id: 'a', title: 'First', depth: 0, parent: null, texts: ['Hi'] }];
  mock.progress.set('a', { count: 1, complete: true });
  const onManage = vi.fn();
  const onVoice = vi.fn();
  let view!: ReactTestRenderer;
  const render = (playing: boolean) => createElement(DownloadContent, {
    document: 'book', title: 'Book', voice, playing, place: null, manage: true, onManage, onVoice, onSelectAll: vi.fn(),
  });
  const press = () => act(async () => pressable(view, otherAudio).props.onPress());
  const buttons = () => mock.alert.mock.lastCall?.[2] as { text: string; onPress?(): void }[];
  const checkbox = () => view.root.findByProps({ accessibilityRole: 'checkbox' });
  try {
    await act(async () => { view = create(render(true)); });
    const row = view.root.findAll((node) => String(node.type) === 'DrawerRow').find((node) => node.findAll((child) => child.props.children === 'Delete all audio').length)!;
    expect(row.findAll((node) => String(node.type) === 'DrawerRowText').map((node) => node.props.children)).toEqual(['Delete all audio', otherAudio]);
    await press();
    expect(mock.alert.mock.lastCall?.[1]).not.toContain('charges');
    expect(buttons()[0].text).toBe('Cancel');
    expect(mock.removeOtherVoiceDownloads).not.toHaveBeenCalled();
    await act(async () => switchVoice(view).props.onChoose('fish/B'));
    await act(async () => checkbox().props.onPress());
    expect(checkbox().props.accessibilityState.checked).toBe(true);
    await act(async () => view.update(render(false)));
    await press();
    const message = 'Keep Grant (Fish Audio · drama-3). Delete all other saved audio for this document and stop all other downloads for it, freeing 20 bytes.';
    expect(mock.alert).toHaveBeenLastCalledWith(otherAudio + '?', message, expect.any(Array));
    await act(async () => view.update(render(true)));
    await press();
    expect(mock.alert.mock.lastCall?.[1]).toBe(message + ' Playback will continue. New speech requests may use the network and incur charges.');
    await act(async () => buttons().find((b) => b.text === 'Delete')!.onPress!());
    expect(mock.removeOtherVoiceDownloads).toHaveBeenCalledExactlyOnceWith('book', keep);
    expect(onVoice).not.toHaveBeenCalled();
    expect(onManage).not.toHaveBeenCalled();
    expect(checkbox().props.accessibilityState.checked).toBe(false);
    expect(switchVoice(view)).toBeUndefined();
    expect(view.root.findAll((node) => String(node.type) === 'Text').map((node) => [node.props.children].flat().join(''))).toContain('Voice · Grant');
  } finally {
    mock.saved = null;
    mock.chapters = [];
    mock.progress.clear();
    await act(async () => view.unmount());
  }
});

it('requires something to keep and other saved audio, including audio outside the menu (#586)', async () => {
  const voice: OfflineVoice = { provider: 'azure', voice: 'v', label: 'Voice' };
  const render = () => createElement(DownloadContent, {
    document: 'book', title: 'Book', voice, place: null, manage: true, onManage: vi.fn(), onSelectAll: vi.fn(),
  });
  let view!: ReactTestRenderer;
  mock.saved = [];
  mock.voice = 0;
  try {
    await act(async () => { view = create(render()); });
    expect(pressable(view, 'Delete all audio')).toBeDefined();
    expect(pressable(view, otherAudio)).toBeUndefined();
    mock.tasks = [{ document: 'book', id: 'v', voice, state: 'queued', error: null, chapters: ['a'], failed: [] }];
    await act(async () => view.update(render()));
    expect(pressable(view, otherAudio)).toBeDefined();
    await act(async () => pressable(view, otherAudio).props.onPress());
    expect(mock.alert.mock.lastCall?.[1]).toContain('Keep Voice (Azure).');
    expect(mock.alert.mock.lastCall?.[1]).toContain('30 bytes');
    mock.tasks[0].state = 'done';
    await act(async () => view.update(render()));
    expect(pressable(view, otherAudio)).toBeUndefined();
    mock.voice = mock.document;
    mock.tasks[0] = { ...mock.tasks[0], state: 'paused', voice: { ...voice, voice: 'other' } };
    await act(async () => view.update(render()));
    expect(pressable(view, otherAudio)).toBeUndefined();
    mock.voice = 10;
    await act(async () => view.update(render()));
    expect(pressable(view, otherAudio)).toBeDefined();
  } finally {
    mock.tasks = [];
    mock.saved = null;
    mock.voice = 10;
    await act(async () => view.unmount());
  }
});

it('Switch voice lists the saved Voices by name in the Voice menu\'s order, checks the one shown, and chooses on Download or Manage (#329)', async () => {
  mock.model = 'drama-3';
  mock.saved = [
    { provider: 'fish', model: 'drama-3', voice: 'A', label: 'Aarav' },
    { provider: 'azure', voice: 'x', label: 'Gregory' },
    { provider: 'fish', model: 'drama-3', voice: 'g', label: 'Gregory' },
    { provider: 'fish', model: 'drama-3', voice: 'z', label: '晓晓' },
  ];
  let view!: ReactTestRenderer;
  const onVoice = vi.fn();
  const render = (manage: boolean) => createElement(DownloadContent, {
    document: 'book', title: 'Book', voice: { provider: 'fish', voice: 'A', label: 'Aarav' },
    place: null, manage, onManage: vi.fn(), onSelectAll: vi.fn(), onVoice,
  });
  const menu = () => switchVoice(view);
  const voiceLine = () => view.root.findAll((node) => String(node.type) === 'Text').map((node) => [node.props.children].flat().join('')).find((words) => words.startsWith('Voice · '));
  await act(async () => { view = create(render(false)); });
  try {
    // Han first by pinyin, then A to Z; a shared name carries its Provider; no row per Voice under the list.
    expect((menu().props.choices as { label: string }[]).map((c) => c.label)).toEqual(['晓晓', 'Aarav', 'Gregory (Azure)', 'Gregory (Fish Audio)']);
    expect(menu().props.chosen).toBe('fish/A');
    expect(view.root.findAll((node) => String(node.type) === 'DrawerRowText')).toHaveLength(0);
    // The checked entry changes nothing; another becomes the one Voice.
    await act(async () => { menu().props.onChoose('fish/A'); });
    expect(onVoice).not.toHaveBeenCalled();
    await act(async () => { menu().props.onChoose('azure/x'); });
    expect(onVoice).toHaveBeenLastCalledWith({ provider: 'azure', voice: 'x', label: 'Gregory' });
    // On Manage only the Voice managed changes.
    onVoice.mockClear();
    await act(async () => { view.update(render(true)); });
    await act(async () => { menu().props.onChoose('fish/g'); });
    expect(onVoice).not.toHaveBeenCalled();
    expect(voiceLine()).toBe('Voice · Gregory');
    expect(menu().props.chosen).toBe('fish/g');
    // Offered only when the menu holds a Voice other than the one shown.
    await act(async () => { view.update(render(false)); });
    mock.saved = [{ provider: 'fish', model: 'drama-3', voice: 'A', label: 'Aarav' }];
    await act(async () => { view.update(render(false)); });
    expect(menu()).toBeUndefined();
    mock.saved = [];
    await act(async () => { view.update(render(false)); });
    expect(menu()).toBeUndefined();
    mock.saved = [{ provider: 'azure', voice: 'x', label: 'Gregory' }];
    await act(async () => { view.update(render(false)); });
    expect((menu().props.choices as { label: string }[]).map((c) => c.label)).toEqual(['Gregory']);
    expect(menu().props.chosen).toBe('fish/A');
  } finally {
    mock.saved = null;
    await act(async () => view.unmount());
  }
});

it('scrolls details with the same chapter list when Manage runs out of height (#752)', async () => {
  mock.chapters = [{ id: '1', title: 'Chapter', parent: null, depth: 0, texts: ['chapter'], section: 0 }];
  mock.progress.set('1', { count: 1, complete: true });
  let tree!: ReactTestRenderer;
  try {
    await act(async () => {
      tree = create(createElement(DownloadContent, {
        document: 'book', title: 'Book', voice: { provider: 'fish', voice: 'v', label: 'Voice' },
        place: null, manage: true, onManage: vi.fn(), onSelectAll: vi.fn(),
      }));
    });
    const list = () => tree.root.find(node => node.props.openAt !== undefined);
    const original = list();
    const chapter = () => tree.root.findByProps({ id: '1' }).findByProps({ accessibilityRole: 'checkbox' });
    await act(async () => chapter().props.onPress());
    const [, page, details, bulk] = tree.root.findAll(node => String(node.type) === 'View' && !!node.props.onLayout);
    await act(async () => {
      details.props.onLayout({ nativeEvent: { layout: { height: 68 } } });
      bulk.props.onLayout({ nativeEvent: { layout: { height: 52 } } });
    });
    for (const height of [320, 105, 70, 320]) {
      await act(async () => page.props.onLayout({ nativeEvent: { layout: { height } } }));
      const deletes = list().findAll(node => String(node.type) === 'DrawerRowText' && node.props.children === 'Delete all audio');
      expect(deletes).toHaveLength(height < 68 + 52 + 52 ? 1 : 0);
      expect(tree.root.findAll(node => String(node.type) === 'DrawerRowText' && node.props.children === 'Delete all audio')).toHaveLength(1);
      expect(list()).toBe(original);
      expect(chapter().props.accessibilityState.checked).toBe(true);
    }
  } finally {
    if (tree) await act(async () => tree.unmount());
    mock.chapters = [];
    mock.progress.clear();
  }
});

it('allows Manage downloads to wrap below the count in a narrow window (#752)', async () => {
  let tree!: ReactTestRenderer;
  try {
    await act(async () => {
      tree = create(createElement(DownloadContent, {
        document: 'book', title: 'Book', voice: { provider: 'fish', voice: 'v', label: 'Voice' },
        place: null, manage: false, onManage: vi.fn(), onSelectAll: vi.fn(),
      }));
    });
    const link = tree.root.find(node => String(node.type) === 'Pressable' &&
      node.findAll(child => String(child.type) === 'Text' && child.props.children === 'Manage downloads').length > 0);
    expect(link.props.style.maxWidth).toBe('100%');
    expect(link.parent!.parent!.props.style.flexWrap).toBe('wrap');
  } finally { if (tree) await act(async () => tree.unmount()); }
});

it.each([false, true])('keeps the opening chapter clear of the summary and action in a short wide sheet (Manage %s, #752)', async manage => {
  const chapter = { id: 'c', title: 'River Crossing', parent: null, depth: 0, texts: ['Text'], section: 0 };
  mock.chapters = [chapter];
  mock.progress.set('c', { count: manage ? 1 : 0, complete: manage });
  mock.document = manage ? 30 : 0;
  let tree!: ReactTestRenderer;
  const render = (compact: boolean) => createElement(CompactSelection.Provider, { value: compact },
    createElement(DownloadContent, {
      document: 'book', title: 'Book', voice: { provider: 'azure', voice: 'v', label: 'Bella' },
      place: null, manage, onManage: vi.fn(), onSelectAll: vi.fn(),
    }));
  try {
    await act(async () => { tree = create(render(true)); });
    const list = tree.root.find(node => node.props.openAt !== undefined);
    const checkbox = () => list.findByProps({ accessibilityRole: 'checkbox' });
    let selected = false;
    for (const [width, height, compact, sideBySide] of [
      [540, 121, true, true], [402, 320, false, false], [540, 121, true, true],
      [540, 80, true, true], [390, 190, true, false], [540, 280, false, false],
    ] as const) {
      await act(async () => tree.update(render(compact)));
      const body = tree.root.findAll(node => String(node.type) === 'View')[0];
      await act(async () => body.props.onLayout({ nativeEvent: { layout: { width, height } } }));
      expect(tree.root.find(node => node.props.openAt !== undefined)).toBe(list);
      const style = Object.assign({}, ...[body.props.style].flat());
      expect(style.flexDirection === 'row').toBe(sideBySide);
      if (sideBySide) {
        // At the measured opening the full 121 pt below the title belong to
        // the list. Its first 52 pt chapter has no metadata above or footer over it.
        expect(list.props.ListHeaderComponent).toBeUndefined();
        const summary = body.find(node => String(node.type) === 'ScrollView');
        expect(summary.findAll(node => String(node.type) === 'Text' && node.props.children === (manage ? '10 bytes saved' : '0 chapters downloaded'))).toHaveLength(1);
        const column = summary.parent!.parent!;
        expect(column.findAll(node => node === list)).toHaveLength(0);
        expect(column.findAll(node => String(node.type) === 'Pressable' &&
          node.props.accessibilityLabel === `${manage ? 'Delete' : 'Download'} selected (${Number(selected)})`)).toHaveLength(1);
      }
      expect(checkbox().props.accessibilityState.checked).toBe(selected);
      await act(async () => checkbox().props.onPress());
      selected = !selected;
      expect(checkbox().props.accessibilityState.checked).toBe(selected);
    }
  } finally {
    if (tree) await act(async () => tree.unmount());
    mock.chapters = [];
    mock.progress.clear();
    mock.document = 30;
  }
});

it.each(['Download', 'Manage', 'refused', 'managed Voice'])('keeps selections with the Voice shown during handover, %s (#893)', async mode => {
  const manage = mode === 'Manage' || mode === 'managed Voice';
  const first: OfflineVoice = { provider: 'azure', voice: 'a', label: 'First' };
  const next: OfflineVoice = { ...first, voice: 'b', label: 'Next' };
  const local: OfflineVoice = { ...first, voice: 'c', label: 'Local' };
  const chosen = vi.fn();
  mock.saved = [first, next, local];
  mock.chapters = ['One', 'Two'].map(id => ({ id, title: id, parent: null, depth: 0, texts: [id] }));
  mock.progress = new Map(mock.chapters.map(c => [c.id, { count: Number(manage), complete: manage }]));
  const action = manage ? mock.deleteDownloaded : mock.startDownload;
  const pending = Promise.withResolvers<boolean>();
  action.mockReset().mockResolvedValue(true);
  if (mode === 'refused') action.mockReturnValueOnce(pending.promise);
  let tree!: ReactTestRenderer;
  const render = (voice: OfflineVoice, managing = manage) => createElement(DownloadContent, {
    document: 'book', title: 'Book', voice, playing: true, place: null, manage: managing,
    onManage: vi.fn(), onSelectAll: vi.fn(), onVoice: chosen,
  });
  const row = (id: string) => tree.root.findByProps({ id }).findByProps({ accessibilityRole: 'checkbox' });
  const submit = async () => {
    await act(async () => tree.root.find(node => String(node.type) === 'Pressable' &&
      node.props.accessibilityLabel?.startsWith(manage ? 'Delete selected' : 'Download selected')).props.onPress());
    if (manage) await act(async () => mock.alert.mock.lastCall![2][1].onPress());
  };
  try {
    await act(async () => { tree = create(render(first, false)); });
    await act(async () => switchVoice(tree).props.onChoose('azure/b'));
    expect(chosen).toHaveBeenCalledWith(next);
    if (manage) await act(async () => tree.update(render(first)));
    if (mode === 'managed Voice') await act(async () => switchVoice(tree).props.onChoose('azure/c'));
    await act(async () => row('One').props.onPress());
    await act(async () => tree.update(render({ ...first, label: 'Name refreshed' })));
    expect(row('One').props.accessibilityState.checked).toBe(true);
    if (mode === 'refused') await submit();
    await act(async () => tree.update(render(next)));
    await act(async () => pending.resolve(false));
    await act(async () => row('Two').props.onPress());
    await submit();
    if (mode === 'managed Voice') expect(action).toHaveBeenLastCalledWith('book', local, ['One', 'Two']);
    else expect(action).toHaveBeenLastCalledWith('book', next, ['Two']);
  } finally {
    pending.resolve(false);
    if (tree) await act(async () => tree.unmount());
    mock.saved = null;
    mock.chapters = [];
    mock.progress.clear();
  }
});

it.each([
  { manage: false, result: 'success' }, { manage: true, result: 'success' },
  { manage: false, result: 'refused' }, { manage: true, result: 'failed' },
  { manage: true, result: 'switched' },
])('keeps the right selection after a delayed $result, Manage=$manage (#820)', async ({ manage, result }) => {
  const pending = Promise.withResolvers<boolean>();
  const action = manage ? mock.deleteDownloaded : mock.startDownload;
  action.mockReset().mockReturnValueOnce(pending.promise);
  const voice: OfflineVoice = { provider: 'azure', voice: 'v', label: 'Voice' };
  mock.chapters = ['First', 'Second'].map(title => ({ id: title, title, parent: null, depth: 0, texts: [title] }));
  mock.progress = new Map(mock.chapters.map(c => [c.id, { count: Number(manage), complete: manage }]));
  let tree!: ReactTestRenderer;
  const render = (page: boolean) => createElement(DownloadContent, {
    document: 'book', title: 'Book', voice, place: null, manage: page, onManage: vi.fn(), onSelectAll: vi.fn(),
  });
  const row = (id: string) => tree.root.findByProps({ id }).findByProps({ accessibilityRole: 'checkbox' });
  const button = () => tree.root.find(node => String(node.type) === 'Pressable' &&
    node.props.accessibilityLabel === (manage ? 'Delete selected (1)' : 'Download selected (1)'));
  try {
    await act(async () => { tree = create(render(manage)); });
    await act(async () => row('First').props.onPress());
    await act(async () => button().props.onPress());
    if (manage) await act(async () => mock.alert.mock.lastCall![2][1].onPress());
    expect(action).toHaveBeenCalledExactlyOnceWith('book', expect.objectContaining(voice), ['First']);
    if (result === 'switched') {
      mock.progress = new Map(mock.chapters.map(c => [c.id, { count: 0, complete: false }]));
      await act(async () => tree.update(render(false)));
      await act(async () => row('First').props.onPress());
    }
    if (result === 'success') await act(async () => row('Second').props.onPress());
    await act(async () => {
      if (result === 'failed') pending.reject(new Error('Refused'));
      else pending.resolve(result !== 'refused');
    });
    expect(row('Second').props.accessibilityState.checked).toBe(result === 'success');
    expect(row('First').props.accessibilityState.checked).toBe(result !== 'success');
  } finally {
    pending.resolve(true);
    if (tree) await act(async () => tree.unmount());
    mock.chapters = [];
    mock.progress.clear();
  }
});
