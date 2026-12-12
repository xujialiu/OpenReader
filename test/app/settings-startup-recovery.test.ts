import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { Shell } from '../../src/app/routes';
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import { readSettings, writeSettings } from '../../src/app/settings-storage';
import { OpenReader } from '../../src/app/shell';

// Exercise the settings exposed to screens by the real shell, through to the saved bytes.
const disk = vi.hoisted(() => ({ text: null as string | null, unreadable: false, hidden: false, refuseListing: false, failWrite: false }));
vi.mock('expo-file-system', () => ({
  Paths: { document: 'file:///documents' },
  File: class {
    uri = 'file:///documents/settings.json';
    name = 'settings.json';
    get exists() { return !disk.hidden && disk.text !== null; }
    get parentDirectory() {
      return { list() {
        if (disk.refuseListing) throw new Error('Directory listing refused');
        return disk.text === null ? [] : [{ name: 'settings.json' }];
      } };
    }
    textSync() {
      if (disk.unreadable) throw new Error('Settings read refused');
      return disk.text;
    }
  },
}));
vi.mock('../../modules/open-reader-offline', () => ({
  offlineNative: { writeJson(_uri: string, text: string) {
    if (disk.failWrite) throw new Error('Settings write refused');
    disk.text = text;
  } },
}));

let shell: Shell;
vi.mock('../../src/app/routes', () => ({
  ShellContext: { Provider: ({ value }: { value: Shell }) => { shell = value; return null; } },
  navigationRef: {},
}));
const alert = vi.hoisted(() => vi.fn());
vi.mock('react-native', () => ({
  Alert: { alert }, Appearance: { setColorScheme() {} }, AppState: { addEventListener: () => ({ remove() {} }) },
  useColorScheme: () => 'light', useWindowDimensions: () => ({ fontScale: 1 }),
}));
vi.mock('@react-navigation/native', () => ({ DarkTheme: { colors: {} }, DefaultTheme: { colors: {} }, NavigationContainer: 'Navigation' }));
vi.mock('@react-navigation/native-stack', () => ({ createNativeStackNavigator: () => ({ Navigator: 'Stack', Screen: 'Screen' }) }));
vi.mock('@epubjs-react-native/core', () => ({ ReaderProvider: 'ReaderProvider' }));
vi.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar' }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaProvider: 'SafeAreaProvider' }));
vi.mock('react-native-teleport', () => ({ PortalProvider: 'PortalProvider' }));
vi.mock('../../src/app/controls', () => ({
  AccentContext: { Provider: 'Accent' }, SchemeContext: { Provider: 'Scheme' },
  PALETTE: { dark: {}, light: {} }, SETTINGS_SURFACE: { dark: {}, light: {} },
}));
vi.mock('../../src/app/text-styles', () => ({ barTitle: () => ({}) }));
vi.mock('../../src/app/use-library', () => ({ useLibrary: () => ({
  loading: true, entries: [], folderSnapshot: { tree: {} }, folders: { getSnapshot: () => ({ tree: { current: null } }) },
}) }));
vi.mock('../../src/app/use-sync', () => ({ useSync: () => ({ sync: {} }) }));
vi.mock('../../src/app/use-voices', () => ({ voiceLists: { prefetch() {} } }));
vi.mock('../../src/app/consent-alert', () => ({ askWithAlert: vi.fn() }));
vi.mock('../../src/app/opened-document', () => ({ useHandedOverDocuments() {} }));
vi.mock('../../src/app/import-document', () => ({ importDocument: vi.fn() }));
vi.mock('../../src/app/walkthrough-harness', () => ({ useHarnessCommands() {} }));
vi.mock('../../src/keys/store', () => ({ readProviderKey: vi.fn(), saveProviderKey: vi.fn() }));
vi.mock('../../src/app/purchase-setup', () => ({ startPurchases() {} }));
vi.mock('../../src/app/purchase-ui', () => ({ purchaseScreen: () => null }));
vi.mock('../../src/offline/runtime', () => ({ configureDownloads() {}, nameDocuments() {}, startDownloads() {} }));
vi.mock('../../src/offline/indexer', () => ({ DownloadIndexer: 'DownloadIndexer' }));
vi.mock('../../src/app/reading-host', () => ({ ReadingHost: 'ReadingHost' }));
vi.mock('../../src/app/reader-screen', () => ({ ReaderScreen: 'Reader' }));
vi.mock('../../src/app/library-screen', () => ({ LibraryScreen: 'Library' }));
vi.mock('../../src/app/settings-screen', () => ({ SettingsScreen: 'Settings' }));
vi.mock('../../src/app/general-screen', () => ({ GeneralScreen: 'General' }));
vi.mock('../../src/app/translation-screen', () => ({ TranslationScreen: 'Translation' }));
vi.mock('../../src/app/sync-screen', () => ({ SyncScreen: 'Sync' }));
vi.mock('../../src/app/provider-screen', () => ({ ProviderScreen: 'Provider' }));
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
  alert.mockClear();
  disk.unreadable = true;
  disk.hidden = false;
  disk.refuseListing = false;
  disk.failWrite = false;
  writeSettings(saved);
});
afterEach(async () => { await act(async () => tree?.unmount()); tree = undefined; });

it('applies the drawer edit to the recovered settings, including when choosing the displayed default', async () => {
  await launch();
  expect(shell.settings).toEqual(DEFAULT_SETTINGS);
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

it('retries recovery after a refused write without publishing or replaying the failed edit', async () => {
  await launch();
  const before = disk.text;
  disk.unreadable = false;
  disk.failWrite = true;
  await act(async () => shell.setSettings((previous) => ({ ...previous, drawerHeight: 40 })));
  expect(disk.text).toBe(before);
  expect(shell.settings).toEqual(DEFAULT_SETTINGS);
  disk.failWrite = false;
  await act(async () => shell.setSettings((previous) => ({ ...previous, theme: 'light' })));
  expect(readSettings()).toEqual({ ...saved, theme: 'light' });
  expect(shell.settings).toEqual(readSettings());
});

it('allows the first settings change when the file is absent', async () => {
  disk.text = null;
  await launch();
  expect(alert).not.toHaveBeenCalled();
  disk.unreadable = false;
  await act(async () => shell.setSettings({ ...shell.settings, theme: 'light' }));
  expect(readSettings()).toEqual({ ...DEFAULT_SETTINGS, theme: 'light' });
});
