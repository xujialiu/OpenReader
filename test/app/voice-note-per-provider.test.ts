import { createElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import { useVoiceLists, voiceLists } from '../../src/app/use-voices';
import { rememberVoices } from '../../src/app/voice-catalog';
import { VoiceSheet } from '../../src/app/voice-sheet';

/**
 * #205. The real `useVoiceLists` and `VoiceSheet`, the hook held above the
 * Drawer as `ReadingView` holds it. Doubled: the Provider factory (Kokoro's
 * listing fails while its server is off), the Keychain, the file system, and the
 * Drawer's parts and React Native's. Like the installed BottomSheet, the Drawer
 * double mounts its content only while it is up.
 */
const disk = vi.hoisted(() => new Map<string, string>());
vi.mock('../../src/app/use-fish-models', () => ({ useFishModels: () => ({ choices: [], failed: false }) }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: null }));
vi.mock('expo-file-system', () => ({ Paths: { document: 'test' }, File: class {
  constructor(_d: string, private name: string) {}
  get exists() { return disk.has(this.name); }
  textSync() { return disk.get(this.name); }
  writeSync(v: string) { disk.set(this.name, v); }
} }));
vi.mock('../../src/app/routes', () => ({ useShell: () => ({ secretsWritten: 0 }) }));
vi.mock('../../src/keys/store', () => ({
  readProviderKey: async () => ({ outcome: 'found', secret: 'k' }),
  readGatewayHeaders: async () => ({ outcome: 'missing' }),
}));
const server = vi.hoisted(() => ({ off: true, empty: false, requests: 0 }));
const DOWN = 'Cannot reach Kokoro at http://mac.local:8880. Is the server running?';
vi.mock('../../src/core/providers/factory', () => ({
  createProvider: (id: string) => ({
    listVoices: async () => {
      if (id === 'local') {
        server.requests++;
        if (server.off) throw new Error(DOWN);
        if (server.empty) return [];
      }
      return [{ id: `${id}/v`, label: `${id} voice`, locale: 'en' }];
    },
  }),
}));
vi.mock('../../src/app/drawer', () => ({
  Drawer: ({ visible, children }: { visible: boolean; children: ReactNode }) => (visible ? children : null),
  DrawerScroll: 'ScrollView', DrawerFooter: 'DrawerFooter', DrawerMenuRow: 'DrawerMenuRow',
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const settings: AppSettings = { ...DEFAULT_SETTINGS, provider: 'fish', voice: 'fish/v', enabledProviders: ['fish', 'local'] };

function Host({ visible, at = settings }: { visible: boolean; at?: AppSettings }) {
  const lists = useVoiceLists(at);
  return createElement(VoiceSheet, { visible, onClose() {}, settings: at, lists, onChoose() {} });
}

function drawn(tree: ReactTestRenderer) {
  const row = tree.root.findAll((node) => (node.type as unknown) === 'DrawerMenuRow' && node.props.label === 'Provider')[0]!;
  const voice = tree.root.findAll((node) => (node.type as unknown) === 'DrawerMenuRow' && node.props.label === 'Voice')[0];
  return {
    choose: row.props.onChoose as (id: string) => void,
    provider: row.props.chosen as string,
    voices: ((voice?.props.choices ?? []) as { value: string }[]).map((choice) => choice.value),
    notes: tree.root.findAll((node) => (node.type as unknown) === 'DrawerFooter' && node.props.attention === true)
      .map((node) => [node.props.children].flat().join('')),
  };
}

async function open(at = settings): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Host, { visible: true, at })); });
  return tree;
}

beforeEach(() => { server.off = true; server.empty = false; server.requests = 0; disk.clear(); });

it('explains an empty startup list and recovers on reselect without polling (#554)', async () => {
  const at = { ...settings, provider: 'local' as const, local: { ...settings.local, baseURL: 'https://empty.invalid' } };
  server.off = false;
  server.empty = true;
  voiceLists.prefetch({ ...at, enabledProviders: ['local'] });
  expect(await voiceLists.load(at, 'local')).toEqual([]);
  const tree = await open(at);
  try {
    expect(drawn(tree).notes).toEqual(['Kokoro FastAPI answered, and published no Voices.']);
    expect(server.requests).toBe(2);
    server.empty = false;
    await act(async () => { drawn(tree).choose('local'); });
    expect(drawn(tree)).toMatchObject({ voices: ['local/v'], notes: [] });
    await act(async () => { drawn(tree).choose('local'); });
    expect(server.requests).toBe(3);
  } finally { await act(async () => { tree.unmount(); }); }
});

it('shows a failed Voice listing only under the Provider it is about', async () => {
  const tree = await open();
  await act(async () => { drawn(tree).choose('local'); });
  expect(drawn(tree).notes).toEqual([DOWN]);

  await act(async () => { drawn(tree).choose('fish'); });
  expect(drawn(tree)).toMatchObject({ provider: 'fish', voices: ['fish/v'], notes: [] });

  // Closed, and opened again on the Provider in use.
  await act(async () => { tree.update(createElement(Host, { visible: false })); });
  await act(async () => { tree.update(createElement(Host, { visible: true })); });
  expect(drawn(tree)).toMatchObject({ provider: 'fish', notes: [] });

  // Kokoro's own sentence is still under Kokoro until it is asked again.
  await act(async () => { drawn(tree).choose('local'); });
  expect(drawn(tree).notes).toEqual([DOWN]);
  server.off = false;
  await act(async () => { tree.update(createElement(Host, { visible: false })); });
  await act(async () => { tree.update(createElement(Host, { visible: true })); });
  await act(async () => { drawn(tree).choose('local'); });
  expect(drawn(tree)).toMatchObject({ provider: 'local', voices: ['local/v'], notes: [] });
  await act(async () => { tree.unmount(); });
});

it('drops a Provider\'s sentence once its Voices are held, as after a Test connection in Settings', async () => {
  // Another Kokoro Address, whose Voices the first test has not left held.
  const at = { ...settings, local: { ...settings.local, baseURL: 'http://other.local:8880' } };
  const tree = await open(at);
  await act(async () => { drawn(tree).choose('local'); });
  expect(drawn(tree).notes).toEqual([DOWN]);

  await act(async () => { rememberVoices(at, 'local', [{ id: 'local/v', label: 'local voice', locale: 'en' }]); });
  expect(drawn(tree)).toMatchObject({ provider: 'local', voices: ['local/v'], notes: [] });
  await act(async () => { tree.unmount(); });
});
