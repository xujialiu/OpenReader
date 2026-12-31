import { createElement, type ReactNode, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { SecretLookup } from '../../src/keys/store';
import { ProviderScreen } from '../../src/app/provider-screen';
import { SyncScreen } from '../../src/app/sync-screen';
import { serializePositionsFile, type PositionsItem } from '../../src/core/sync/positions-file';
import { WebDAVError } from '../../src/core/sync/webdav';
import { flushProviderEdits } from '../../src/app/provider-edits';
import type { ScreenProps, Shell } from '../../src/app/routes';
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import { readSettings, writeSettings } from '../../src/app/settings-storage';
import { OpenReader } from '../../src/app/shell';
import { purchases, NOTHING_TO_RESTORE } from '../../src/app/purchase';
import { UNLOCK_PRODUCT } from '../../src/purchase/products';
import type { StoreSnapshot, StoreTransaction } from '../../src/purchase/store';

// Exercise the settings exposed to screens by the real shell, through to the saved bytes.
const disk = vi.hoisted(() => ({
  text: null as string | null, unreadable: false, hidden: false, refuseListing: false, failWrite: false,
  purchase: null as string | null,
}));
vi.mock('expo-file-system', () => ({
  Paths: { document: { uri: 'file:///documents' } },
  Directory: class {
    uri = 'file:///support';
    exists = true;
    create() {}
    list() { return []; }
  },
  File: class {
    uri: string;
    constructor(base: string | { uri: string }, name?: string) {
      this.uri = typeof base === 'string' ? base : `${base.uri}/${name}`;
    }
    get name() { return this.uri.split('/').pop(); }
    get exists() { return this.name === 'purchase.json' ? disk.purchase !== null : !disk.hidden && disk.text !== null; }
    get parentDirectory() {
      return { list() {
        if (disk.refuseListing) throw new Error('Directory listing refused');
        return disk.text === null ? [] : [{ name: 'settings.json' }];
      } };
    }
    textSync() {
      if (this.name === 'purchase.json') return disk.purchase;
      if (disk.unreadable) throw new Error('Settings read refused');
      return disk.text;
    }
  },
}));
vi.mock('../../modules/open-reader-window', () => ({ WindowTraitsObserver: 'WindowTraitsObserver' }));
vi.mock('../../modules/open-reader-offline', () => ({
  offlineNative: { writeJson(uri: string, text: string) {
    if (uri === 'file:///support/purchase.json') { disk.purchase = text; return; }
    if (disk.failWrite) throw new Error('Settings write refused');
    disk.text = text;
  } },
}));

let shell: Shell;
let detail: 'provider' | 'sync' | 'handoff' | undefined;
const writeCredential = vi.hoisted(() => vi.fn(async () => ({ outcome: 'done' })));
const credentials = vi.hoisted(() => ({ read: vi.fn(async (): Promise<SecretLookup> => ({ outcome: 'found', secret: 'synthetic' })) }));
vi.mock('../../src/app/routes', () => ({
  useShell: () => shell,
  ShellContext: { Provider: ({ value, children }: { value: Shell; children: ReactNode }) => {
    shell = value;
    if (detail === 'handoff') return children;
    if (detail === 'sync') return createElement(SyncScreen);
    if (detail === 'provider') return createElement(ProviderScreen, {
      route: { params: { id: 'compatible' } }, navigation: { setOptions: vi.fn() },
    } as unknown as ScreenProps<'Provider'>);
    return null;
  } },
  navigationRef: { current: null, getRootState: () => null },
}));
const audioRoute = vi.hoisted(() => ({ subscribe: vi.fn() }));
vi.mock('react-native-audio-api', () => ({ AudioManager: { addSystemEventListener: audioRoute.subscribe } }));
const alert = vi.hoisted(() => vi.fn());
const handoffs = vi.hoisted(() => ({
  initial: vi.fn<() => Promise<string | null>>(async () => null),
  listeners: new Set<(event: { url: string }) => void>(),
  importFile: vi.fn(async (_library: Shell['library'], _file: { uri: string }, _options: { move: boolean }) => {}),
}));
vi.mock('react-native', () => ({
  Linking: {
    getInitialURL: handoffs.initial,
    addEventListener: (_name: string, listen: (event: { url: string }) => void) => {
      handoffs.listeners.add(listen);
      return { remove: () => handoffs.listeners.delete(listen) };
    },
  },
  Alert: { alert }, Appearance: { setColorScheme() {} }, AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  useColorScheme: () => 'light', useWindowDimensions: () => ({ fontScale: 1 }),
}));
vi.mock('@react-navigation/native', () => ({ useFocusEffect: () => {}, DarkTheme: { colors: {} }, DefaultTheme: { colors: {} }, NavigationContainer: 'Navigation' }));
vi.mock('@react-navigation/native-stack', () => ({ createNativeStackNavigator: () => ({ Navigator: 'Stack', Screen: 'Screen' }) }));
vi.mock('@epubjs-react-native/core', () => ({ ReaderProvider: 'ReaderProvider' }));
vi.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaProvider: 'SafeAreaProvider' }));
vi.mock('react-native-teleport', () => ({ PortalProvider: 'PortalProvider' }));
vi.mock('../../src/app/controls', () => ({
  ActionRow: 'ActionRow', FieldRow: 'FieldRow', SettingsGroup: 'SettingsGroup', SettingsPage: 'SettingsPage',
  Footnote: 'Footnote', SwitchRow: 'SwitchRow', HeaderButton: 'HeaderButton', ValueRow: 'ValueRow',
  AccentContext: { Provider: 'Accent' }, SchemeContext: { Provider: 'Scheme' },
  PALETTE: { dark: {}, light: {} }, SETTINGS_SURFACE: { dark: {}, light: {} },
}));
vi.mock('../../src/app/text-styles', () => ({ barTitle: () => ({}) }));
const dav = vi.hoisted(() => ({
  local: [] as PositionsItem[],
  download: vi.fn<() => Promise<string>>(),
  upload: vi.fn(async () => {}),
  adopt: vi.fn(() => []),
  mark: vi.fn(),
}));
vi.mock('../../src/app/use-library', () => ({ useLibrary() {
  const [folders] = useState(() => ({ getSnapshot: () => ({ tree: { current: null } }) }));
  return {
    loading: detail !== 'handoff' && detail !== 'sync', entries: [], folderSnapshot: { tree: {} }, folders,
    positionsItems: () => dav.local, adopt: dav.adopt, adoptedAt: {},
  };
} }));
vi.mock('../../src/app/use-sync', async importOriginal => {
  const { useSync } = await importOriginal<typeof import('../../src/app/use-sync')>();
  return { useSync: (settings: AppSettings, library: Shell['library']) => useSync(settings, library, {
    now: Date.now,
    pendingLegacyMerge: () => dav.mark,
    client: () => ({
      check: async () => { throw new WebDAVError('not-found', 'No folder', 404); },
      download: name => name === 'openreader-positions.json' ? dav.download() : Promise.resolve(serializePositionsFile([])),
      upload: dav.upload,
    }),
  }) };
});
vi.mock('../../src/app/use-voices', () => ({ voiceLists: { prefetch() {} } }));
vi.mock('../../src/app/consent-alert', () => ({ askWithAlert: vi.fn() }));
vi.mock('../../src/app/import-document', () => ({ importDocument: handoffs.importFile }));
vi.mock('../../src/app/markdown-selection', () => ({ MarkdownSelection: () => null }));
vi.mock('../../src/app/walkthrough-harness', () => ({ useHarnessCommands() {} }));
vi.mock('../../src/app/walkthrough-download', () => ({ walkthroughDownload() {} }));
vi.mock('../../src/keys/store', () => ({
  readProviderKey: credentials.read, saveProviderKey: writeCredential, forgetProviderKey: writeCredential,
  readGatewayHeaders: credentials.read, saveGatewayHeaders: writeCredential, forgetGatewayHeaders: writeCredential,
  readSyncPassword: credentials.read, saveSyncPassword: writeCredential, forgetSyncPassword: writeCredential,
}));
const store = vi.hoisted(() => ({
  formal: false,
  addListener: vi.fn((_name: string, _listener: (event: StoreTransaction) => void) => ({ remove: vi.fn() })),
  snapshot: vi.fn<() => Promise<StoreSnapshot>>(),
  startDownloads: vi.fn(),
}));
vi.mock('../../src/purchase/mode', () => ({ get PURCHASE_LOCK() { return store.formal; } }));
vi.mock('../../modules/open-reader-store', () => ({ storeNative: {
  addListener: store.addListener, snapshot: store.snapshot, sync: async () => 'restored', products: async () => [],
} }));
vi.mock('../../src/app/purchase-ui', () => ({ purchaseScreen: () => null }));
vi.mock('../../src/offline/runtime', () => ({ configureDownloads() {}, nameDocuments() {}, startDownloads: store.startDownloads }));
vi.mock('../../src/offline/indexer', () => ({ DownloadIndexer: 'DownloadIndexer' }));
vi.mock('../../src/app/reading-host', () => ({ ReadingHost: 'ReadingHost', useHeldReading: () => ({ current: null }) }));
vi.mock('../../src/app/reader-screen', () => ({ ReaderScreen: 'Reader' }));
vi.mock('../../src/app/library-screen', () => ({ LibraryScreen: 'Library' }));
vi.mock('../../src/app/settings-screen', () => ({ SettingsScreen: 'Settings' }));
vi.mock('../../src/app/general-screen', () => ({ GeneralScreen: 'General' }));
vi.mock('../../src/app/translation-screen', () => ({ TranslationScreen: 'Translation' }));
vi.mock('../../src/app/providers-screen', () => ({ ProvidersScreen: 'Providers' }));
vi.mock('../../src/app/acknowledgements-screen', () => ({
  AcknowledgementScreen: 'Acknowledgement', AcknowledgementsScreen: 'Acknowledgements',
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const saved: AppSettings = {
  ...DEFAULT_SETTINGS, theme: 'dark', drawerHeight: 80, enabledProviders: ['fish'],
  fish: { ...DEFAULT_SETTINGS.fish, includeManual: true, voices: 'my voice' },
  sync: { enabled: true, url: 'https://dav.example/reading', username: 'reader' },
  appearance: { ...DEFAULT_SETTINGS.appearance, font: 'georgia', highlight: {
    sentence: { color: '#123456', opacity: 45 }, word: { color: '#654321', opacity: 55 },
  } },
};
let tree: ReactTestRenderer | undefined;
async function launch() {
  await act(async () => { tree = create(createElement(OpenReader)); });
}
beforeEach(() => {
  detail = undefined;
  handoffs.initial.mockReset();
  handoffs.importFile.mockReset();
  credentials.read.mockClear();
  writeCredential.mockClear();
  dav.local = [];
  dav.download.mockReset().mockResolvedValue(serializePositionsFile([]));
  dav.adopt.mockClear();
  dav.upload.mockClear();
  dav.mark.mockClear();
  alert.mockReset();
  store.formal = false;
  store.addListener.mockClear();
  store.snapshot.mockReset();
  store.startDownloads.mockClear();
  disk.purchase = null;
  disk.unreadable = true;
  disk.hidden = false;
  disk.refuseListing = false;
  disk.failWrite = false;
  writeSettings(saved);
});
afterEach(async () => { await act(async () => tree?.unmount()); tree = undefined; });

it('forwards audio route changes before playback starts and releases the listener (#922)', async () => {
  await launch();
  const remove = vi.fn();
  audioRoute.subscribe.mockReturnValueOnce({ remove });
  const onRoute = vi.fn();
  const stop = shell.watchAudioRoute!(onRoute);
  expect(audioRoute.subscribe).toHaveBeenCalledWith('routeChange', expect.any(Function));
  audioRoute.subscribe.mock.calls[0][1]({ reason: 'OldDeviceUnavailable' });
  expect(onRoute).toHaveBeenCalledWith('OldDeviceUnavailable');
  stop();
  expect(remove).toHaveBeenCalledOnce();
});

it.each([
  { enabled: false, recovery: 'retry' },
  { enabled: true, recovery: 'retry' },
  { enabled: true, recovery: 'edit' },
  { enabled: false, recovery: 'upgrade' },
])('keeps sharing marks and saving paused choices off until $recovery restores $enabled (#1104)', async ({ enabled, recovery }) => {
  const choices = { shareHighlights: enabled, savePositionWhilePaused: enabled };
  const setup: AppSettings = { ...saved, ...choices, enabledProviders: ['compatible'] };
  writeSettings(setup);
  if (recovery === 'upgrade') {
    disk.unreadable = false;
    disk.text = JSON.stringify({ version: 1, settings: { ...setup, openai: { model: 'tts-1' } } });
    credentials.read.mockRejectedValueOnce(new Error('Unavailable'));
  }
  const before = disk.text;
  await launch();
  expect(shell.settings).toMatchObject({ shareHighlights: false, savePositionWhilePaused: false });
  expect(disk.text).toBe(before);
  expect(alert).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(/Share.*notes.*paused/i));
  disk.unreadable = false;
  if (recovery === 'edit') await act(async () => shell.setSettings(was => ({ ...was, theme: 'light' })));
  else await act(async () => shell.retrySettingsRead!());
  expect(shell.settings).toMatchObject(choices);
  expect(readSettings()).toEqual(shell.settings);
  if (recovery === 'retry') expect(disk.text).toBe(before);
});

it('applies the drawer edit to the recovered settings, including when choosing the displayed default', async () => {
  await launch();
  expect(shell.settings).toEqual({ ...DEFAULT_SETTINGS, shareHighlights: false, savePositionWhilePaused: false });
  expect(alert).toHaveBeenCalledWith('Settings could not be loaded', expect.any(String));
  disk.unreadable = false;
  expect(readSettings()).toEqual(saved);
  await act(async () => shell.setSettings((previous) => ({ ...previous, drawerHeight: 50 })));
  expect(readSettings()).toEqual({ ...saved, drawerHeight: 50 });
  expect(shell.settings).toEqual(readSettings());
});

it('preserves nested preferences across two object edits from the same fallback render', async () => {
  await launch();
  const { settings, setSettings } = shell;
  disk.unreadable = false;
  await act(async () => {
    setSettings({ ...settings, enabledProviders: [...settings.enabledProviders], drawerHeight: 70 });
    setSettings({ ...settings, appearance: { ...settings.appearance, highlight: {
      ...settings.appearance.highlight, word: { ...settings.appearance.highlight.word, opacity: 85 },
    } } });
  });
  expect(readSettings()).toEqual({ ...saved, drawerHeight: 70, appearance: { ...saved.appearance, highlight: {
    ...saved.appearance.highlight, word: { ...saved.appearance.highlight.word, opacity: 85 },
  } } });
  expect(shell.settings).toEqual(readSettings());
});

it.each(['read refused', 'invalid JSON', 'lost read access', 'directory listing refused'])('leaves the original bytes available after %s', async (fault) => {
  if (fault === 'invalid JSON') {
    disk.unreadable = false;
    disk.text = '{"version":1,"settings":';
  }
  disk.refuseListing = fault === 'directory listing refused';
  disk.hidden = fault === 'lost read access' || disk.refuseListing;
  const before = disk.text;
  await launch();
  const fallback = shell.settings;
  const edit = vi.fn((previous: AppSettings) => ({ ...previous, theme: 'light' as const }));
  await act(async () => shell.setSettings(edit));
  await act(async () => shell.setSettings({ ...fallback, drawerHeight: 40 }));
  expect(disk.text).toBe(before);
  expect(edit).not.toHaveBeenCalled();
  expect(shell.settings).toBe(fallback);
  expect(alert).toHaveBeenCalledWith('Settings could not be saved', expect.any(String));

  // A later, successful read must still precede the edit.
  disk.hidden = false;
  disk.refuseListing = false;
  disk.unreadable = false;
  if (fault === 'invalid JSON') writeSettings(saved);
  await act(async () => shell.setSettings(edit));
  expect(readSettings()).toEqual({ ...saved, theme: 'light' });
});

it.each([
  { version: 2, settings: saved },
  { version: 2, settings: { ...saved, openai: { model: 'tts-1' } } },
  { version: 1, settings: null },
  { version: 1, settings: [] },
  { version: 1 },
  [],
])('keeps an unsupported file untouched before upgrade and on edit, case %# (#619)', async value => {
  disk.unreadable = false;
  const original = JSON.stringify(value);
  disk.text = original;
  await launch();
  expect(credentials.read).not.toHaveBeenCalled();
  expect(writeCredential).not.toHaveBeenCalled();
  expect(disk.text).toBe(original);
  const edit = (previous: AppSettings) => ({ ...previous, theme: 'light' as const });
  await act(async () => shell.setSettings(edit));
  expect(disk.text).toBe(original);
  expect(alert).toHaveBeenCalledWith('Settings could not be saved', expect.any(String));

  writeSettings(saved);
  await act(async () => shell.setSettings(edit));
  expect(readSettings()).toEqual({ ...saved, theme: 'light' });
});

it('still reads unversioned preferences with Providers disabled (#619)', async () => {
  disk.unreadable = false;
  disk.text = JSON.stringify(saved);
  await launch();
  expect(shell.settings).toMatchObject({ theme: 'dark', drawerHeight: 80, enabledProviders: [] });
  expect(alert).not.toHaveBeenCalled();
});

it('retries recovery after a refused write without publishing or replaying the failed edit', async () => {
  await launch();
  const before = disk.text;
  disk.unreadable = false;
  disk.failWrite = true;
  await act(async () => shell.setSettings((previous) => ({ ...previous, drawerHeight: 40 })));
  expect(disk.text).toBe(before);
  expect(shell.settings).toEqual({ ...DEFAULT_SETTINGS, shareHighlights: false, savePositionWhilePaused: false });
  disk.failWrite = false;
  await act(async () => shell.setSettings((previous) => ({ ...previous, theme: 'light' })));
  expect(readSettings()).toEqual({ ...saved, theme: 'light' });
  expect(shell.settings).toEqual(readSettings());
});

it('allows the first settings change when the file is absent', async () => {
  disk.text = null;
  await launch();
  expect(shell.settings).toMatchObject({ shareHighlights: true, savePositionWhilePaused: true });
  expect(alert).not.toHaveBeenCalled();
  disk.unreadable = false;
  await act(async () => shell.setSettings({ ...shell.settings, theme: 'light' }));
  expect(readSettings()).toEqual({ ...DEFAULT_SETTINGS, theme: 'light' });
});

it.each(['off', 'refused', 'unrelated'])('settles the current download against the saved change before rendering: %s (#1138)', async change => {
  disk.unreadable = false;
  detail = 'sync';
  dav.local = [{
    id: 'sha256:' + 'a'.repeat(64), format: 'epub', publicationId: null, locator: 'epubcfi(/6/2!/4/2)',
    anchor: { exact: 'Local.', prefix: '', suffix: '' }, stamp: { at: 1, device: 'phone' },
  }];
  const reply = Promise.withResolvers<string>();
  dav.download.mockReturnValueOnce(reply.promise);
  await launch();
  expect(dav.download).toHaveBeenCalledOnce();
  const control = () => tree!.root.find(node => String(node.type) === 'SwitchRow').props;
  const staysOn = change !== 'off';
  disk.failWrite = change === 'refused';
  await act(async () => {
    if (change === 'unrelated') shell.setSettings(previous => ({ ...previous, theme: 'light' }));
    else control().onChange(false);
    expect(readSettings().sync.enabled).toBe(staysOn);
    reply.resolve(serializePositionsFile([]));
    // Let the download finish before React commits the Settings update.
    await new Promise(resolve => setImmediate(resolve));
  });
  expect(control().value).toBe(staysOn);
  for (const action of [dav.adopt, dav.upload, dav.mark]) expect(action).toHaveBeenCalledTimes(staysOn ? 1 : 0);
  expect(shell.syncLast?.result).toBe(staysOn ? 'ok' : undefined);
  if (!staysOn) {
    await act(async () => { control().onChange(true); });
    expect(dav.download).toHaveBeenCalledTimes(2);
    expect(dav.upload).toHaveBeenCalledOnce();
    expect(shell.syncLast?.result).toBe('ok');
  }
});

it('discards the missing Sync Folder notice if enabling could not be saved (#1137)', async () => {
  disk.unreadable = false;
  writeSettings({ ...saved, sync: { ...saved.sync, enabled: false } });
  detail = 'sync';
  await launch();
  const control = () => tree!.root.find(node => String(node.type) === 'SwitchRow').props;
  const notice = () => tree!.root.find(node => String(node.type) === 'SettingsGroup' && !node.props.title).props.footer;
  disk.failWrite = true;
  await act(async () => { control().onChange(true); });
  expect(alert).toHaveBeenCalledWith('Settings could not be saved', expect.anything());
  expect(control().value).toBe(false);
  expect(readSettings().sync.enabled).toBe(false);
  expect(notice()).toBeUndefined();

  disk.failWrite = false;
  const address = tree!.root.find(node => String(node.type) === 'FieldRow' && node.props.label === 'Address');
  await act(async () => { address.props.onChangeText('https://dav.example/other'); });
  expect(readSettings().sync.url).toBe('https://dav.example/other');
  expect(notice()).toBeUndefined();
  const reply = Promise.withResolvers<string>();
  dav.download.mockReturnValueOnce(reply.promise);
  await act(async () => { control().onChange(true); });
  expect(readSettings().sync.enabled).toBe(true);
  expect(notice().props.children).toContain('first upload');
  await act(async () => { reply.resolve(serializePositionsFile([])); });
});

it.each(['provider', 'sync'] as const)('protects locked %s credentials during a refused settings read and on recovery (#558)', async page => {
  disk.unreadable = false;
  writeSettings({ ...saved, enabledProviders: ['compatible'] });
  const original = disk.text;
  disk.unreadable = true;
  await launch();
  async function visit(target?: typeof page) {
    detail = target;
    await act(async () => { tree!.update(createElement(OpenReader)); });
  }
  const fields = () => tree!.root.findAll(node => String(node.type) === 'FieldRow'
    && ['API key', 'Extra headers', 'Password'].includes(node.props.label));
  async function tryClear() {
    expect(fields()).toHaveLength(page === 'provider' ? 2 : 1);
    await act(async () => {
      for (const field of fields()) if (field.props.editable) field.props.onChangeText('');
      await flushProviderEdits('compatible');
    });
  }
  await visit(page);
  await tryClear();
  expect(writeCredential).not.toHaveBeenCalled();
  expect(tree!.root.find(node => String(node.type) === 'SwitchRow').props.disabled).toBe(true);

  await visit();
  disk.unreadable = false;
  await visit(page);
  expect(shell.settings.enabledProviders).toEqual(['compatible']);
  expect(shell.settings.sync.enabled).toBe(true);
  expect(disk.text).toBe(original);
  await tryClear();
  expect(writeCredential).not.toHaveBeenCalled();

  await act(async () => shell.setSettings(previous => ({
    ...previous, enabledProviders: [], sync: { ...previous.sync, enabled: false },
  })));
  await tryClear();
  expect(writeCredential).toHaveBeenCalledTimes(fields().length);
});

it.each(['paste', 'reopen'])('keeps the migrated Address locked through a pending key edit on %s (#843)', async visit => {
  disk.unreadable = false;
  const compatible = { baseURL: 'https://api.openai.com', model: 'tts-1', migratedOpenAI: true } as const;
  writeSettings({ ...DEFAULT_SETTINGS, compatible });
  let held = visit === 'reopen';
  credentials.read.mockImplementation(async () => held ? { outcome: 'found', secret: 'synthetic' } : { outcome: 'absent' });
  const save = Promise.withResolvers<void>();
  writeCredential.mockImplementationOnce(async () => {
    held = false; // The Keychain wrapper deletes the entry before replacing it.
    await save.promise;
    held = true;
    return { outcome: 'done' };
  });
  const field = (label: string) => tree!.root.find(node => String(node.type) === 'FieldRow' && node.props.label === label);
  try {
    detail = 'provider';
    await launch();
    expect(field('Address').props.editable).toBe(!held);
    const earlierAddressEdit = field('Address').props.onChangeText;
    await act(async () => field('API key').props.onChangeText('replacement'));
    expect(writeCredential).toHaveBeenCalledTimes(1);
    if (visit === 'reopen') {
      detail = undefined;
      await act(async () => tree!.update(createElement(OpenReader)));
      detail = 'provider';
      await act(async () => tree!.update(createElement(OpenReader)));
    }
    expect.soft(field('Address').props.editable).toBe(false);
    await act(async () => field('Address').props.onChangeText('https://other.invalid'));
    expect.soft(readSettings().compatible).toEqual(compatible);
    if (visit === 'paste') {
      await act(async () => earlierAddressEdit('https://queued.invalid'));
      expect.soft(readSettings().compatible).toEqual(compatible);
    }
    await act(async () => { save.resolve(); await flushProviderEdits('compatible'); });
    expect(field('Address').props.editable).toBe(false);
    writeCredential.mockImplementationOnce(async () => { held = false; return { outcome: 'done' }; });
    await act(async () => { field('API key').props.onChangeText(''); await flushProviderEdits('compatible'); });
    expect(field('Address').props.editable).toBe(true);
    await act(async () => field('Address').props.onChangeText('https://other.invalid'));
    expect(readSettings().compatible.baseURL).toBe('https://other.invalid');
  } finally {
    await act(async () => { save.resolve(); await flushProviderEdits('compatible'); });
    credentials.read.mockReset();
    writeCredential.mockReset();
  }
});

it('starts Purchase before Downloads and releases pending verification on full unmount (#1118)', async () => {
  disk.unreadable = false;
  store.formal = true;
  const checking = Promise.withResolvers<StoreSnapshot>();
  store.snapshot.mockReturnValue(checking.promise);
  await launch();
  expect(store.addListener).toHaveBeenCalledBefore(store.snapshot);
  expect(store.snapshot).toHaveBeenCalledBefore(store.startDownloads);
  const source = { environment: 'production', appTransactionId: 'owner' } as const;
  store.addListener.mock.calls[0][1]({ source, productId: UNLOCK_PRODUCT, purchaseDate: 1000, transactionId: '1', revoked: false });
  await act(async () => tree!.unmount());
  tree = undefined;
  expect(store.addListener.mock.results[0].value.remove).toHaveBeenCalledOnce();
  checking.resolve({ source, owned: [], revoked: [] });
  await new Promise(resolve => setImmediate(resolve));
  expect(disk.purchase).toBeNull();
  expect(purchases.access()).toBeNull();
});

it.each(['approval', 'refund', 'other source', 'upgrade at launch'])(
  'keeps Purchase ahead of Downloads across a Provider upgrade with %s (#1118)', async scenario => {
    const source = { environment: 'production', appTransactionId: 'owner' } as const;
    const verified = scenario === 'other source' ? { ...source, appTransactionId: 'other' } : source;
    const revoked = scenario === 'refund';
    const owns = !revoked && scenario !== 'other source';
    const checking = Promise.withResolvers<StoreSnapshot>();
    const upgrading = Promise.withResolvers<void>();
    store.formal = true;
    store.snapshot.mockReturnValue(checking.promise);
    if (revoked) disk.purchase = JSON.stringify({ version: 2, records: [
      { version: 2, source, record: { unlocked: true, trialStartedAt: null } },
    ] });
    const original = disk.purchase;
    disk.unreadable = scenario !== 'upgrade at launch';
    disk.text = JSON.stringify({ version: 1, settings: { ...saved, enabledProviders: ['compatible'], openai: { model: 'tts-1' } } });
    credentials.read.mockImplementationOnce(async () => { await upgrading.promise; return { outcome: 'absent' }; });
    alert.mockImplementation((_title, _message, buttons) => buttons?.[0].onPress());
    try {
      await launch();
      if (scenario === 'upgrade at launch') expect(store.startDownloads).not.toHaveBeenCalled();
      else expect(store.startDownloads).toHaveBeenCalledOnce();
      expect(store.addListener).toHaveBeenCalledOnce();
      const [, deliver] = store.addListener.mock.calls[0];
      const { remove } = store.addListener.mock.results[0].value;
      deliver({ source, productId: UNLOCK_PRODUCT, purchaseDate: 1000, transactionId: '1', revoked });
      if (scenario !== 'upgrade at launch') {
        disk.unreadable = false;
        await act(async () => shell.retrySettingsRead!());
      }
      expect.soft(remove).not.toHaveBeenCalled();
      expect(purchases.canStartSpeech()).toBe(false);
      expect(disk.purchase).toBe(original);
      await act(async () => upgrading.resolve());
      expect(store.startDownloads).toHaveBeenCalledTimes(scenario === 'upgrade at launch' ? 1 : 2);
      expect(store.addListener).toHaveBeenCalledBefore(store.snapshot);
      expect(store.snapshot).toHaveBeenCalledBefore(store.startDownloads);
      expect.soft(store.addListener).toHaveBeenCalledOnce();
      checking.resolve({ source: verified, owned: [], revoked: [] });
      await purchases.ready();
      expect.soft(purchases.canStartSpeech()).toBe(owns);
      expect.soft(await purchases.restore()).toBe(owns);
      expect.soft(alert.mock.calls.some(([title]) => title === NOTHING_TO_RESTORE.title)).toBe(!owns);
      expect.soft(JSON.parse(disk.purchase!).records).toEqual([
        { version: 2, source: verified, record: { unlocked: owns, trialStartedAt: null } },
      ]);
      expect(remove).not.toHaveBeenCalled();
    } finally {
      checking.resolve({ source: verified, owned: [], revoked: [] });
      await act(async () => upgrading.resolve());
    }
  },
);

it.each(['launch', 'retry'] as const)('delivers Files handoffs once across a Provider upgrade at %s (#1083)', async when => {
  const first = 'file:///documents/Inbox/first.epub';
  const second = 'file:///other/second.pdf';
  const third = 'file:///documents/Inbox/third.md';
  const arrive = (url: string) => act(async () => { for (const listen of handoffs.listeners) listen({ url }); });
  const ready = () => act(async () => tree!.root.find(node => String(node.type) === 'Navigation').props.onReady());
  const imported = () => handoffs.importFile.mock.calls.map(([, file, options]) => [file.uri, options.move]);
  const upgrading = Promise.withResolvers<void>();
  const importing = Promise.withResolvers<void>();
  detail = 'handoff';
  disk.text = JSON.stringify({ version: 1, settings: { ...saved, enabledProviders: ['compatible'], openai: { model: 'tts-1' } } });
  disk.unreadable = when === 'retry';
  handoffs.initial.mockResolvedValue(first);
  handoffs.importFile.mockImplementationOnce(() => importing.promise);
  credentials.read.mockImplementationOnce(async () => { await upgrading.promise; return { outcome: 'absent' }; });
  try {
    await launch();
    if (when === 'retry') {
      await ready();
      await arrive(second);
      expect(imported()).toEqual([[first, true]]);
      disk.unreadable = false;
      await act(async () => shell.retrySettingsRead!());
    } else {
      await arrive(second);
    }
    await arrive(third);
    await act(async () => upgrading.resolve());
    expect(imported()).toHaveLength(when === 'retry' ? 1 : 0);
    await ready();
    expect.soft(imported()).toEqual([[first, true]]);
    await act(async () => importing.resolve());
    expect(imported()).toEqual([[first, true], [second, false], [third, true]]);
    expect(handoffs.initial).toHaveBeenCalledOnce();
    for (const [library] of handoffs.importFile.mock.calls) expect(library.folders).toBe(shell.library.folders);
    await arrive(second);
    expect(imported().at(-1)).toEqual([second, false]);
    expect(imported()).toHaveLength(4);
  } finally {
    await act(async () => { upgrading.resolve(); importing.resolve(); });
  }
});

it('finishes the legacy Provider upgrade before the shell publishes settings (#588)', async () => {
  disk.unreadable = false;
  disk.text = JSON.stringify({ version: 1, settings: { ...saved, provider: 'openai-official', voice: 'nova',
    openai: { model: 'tts-1' }, enabledProviders: ['compatible', 'openai-official'],
    compatible: { baseURL: 'https://server.example', model: 'm' } } });
  await launch();
  expect(writeCredential).toHaveBeenCalledTimes(1);
  expect(writeCredential).toHaveBeenCalledWith('openai-official');
  expect(shell.settings).toMatchObject({ enabledProviders: ['compatible'], provider: 'compatible', voice: '',
    compatible: { baseURL: 'https://server.example', model: 'm' } });
  expect(shell.settings).toEqual(readSettings());
  expect(shell.settings).not.toHaveProperty('openai');
});
