import { createElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { createOpenAICompatibleProvider } from '../../src/core/providers/openai-compatible';
import { COMPATIBLE_DEFAULT_VOICES } from '../../src/core/providers/compatible';
import { FISH_API } from '../../src/core/providers/fish';
import { loadOpenRouterModels, openRouterVoiceId } from '../../src/core/providers/openrouter';
import { API, model, MODELS, PRICES } from '../core/providers/openrouter-fixture';
import { testProviderConnection } from '../../src/app/provider-connection';
import { useProviderConnection } from '../../src/app/use-provider-connection';
import { DEFAULT_SETTINGS, providerDeps, type AppSettings } from '../../src/app/settings';
import { VoiceSheet } from '../../src/app/voice-sheet';
import { useVoiceLists, voiceLists, type VoiceLists } from '../../src/app/use-voices';

// Doubled: the disk, the Keychain and the network. Everything else is the app's own.
vi.mock('../../src/app/drawer', () => ({
  Drawer: ({ children }: { children: ReactNode }) => children,
  DrawerScroll: 'ScrollView', DrawerFooter: 'DrawerFooter', DrawerMenuRow: 'DrawerMenuRow',
  DrawerRow: 'DrawerRow', DrawerRowText: 'DrawerRowText',
}));
const disk = vi.hoisted(() => new Map<string, string>());
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: null }));
vi.mock('expo-file-system', () => ({ Paths: { document: 'test' }, File: class {
  constructor(_directory: string, private name: string) {}
  get exists() { return disk.has(this.name); }
  textSync() { return disk.get(this.name); }
  writeSync(value: string) { disk.set(this.name, value); }
} }));
const keys = vi.hoisted(() => ({
  readProviderKey: vi.fn(async (): Promise<{ outcome: string; secret?: string }> => ({ outcome: 'absent' })),
  readGatewayHeaders: vi.fn(async (): Promise<{ outcome: string; secret?: string }> => ({ outcome: 'absent' })),
}));
vi.mock('../../src/keys/store', () => keys);
let current: AppSettings;
vi.mock('../../src/app/routes', () => ({ useShell: () => ({
  settings: current, setSettings: (edit: (settings: AppSettings) => AppSettings) => { current = edit(current); },
}) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const answering = (reply: () => Response): typeof fetch => (async () => reply()) as unknown as typeof fetch;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

it('offers the speakers from the refreshed OpenRouter Model after startup prefetch (#954)', async () => {
  const id = 'elevenlabs/refreshed';
  const settings: AppSettings = { ...DEFAULT_SETTINGS, enabledProviders: ['openrouter'], provider: 'openrouter',
    voice: openRouterVoiceId(id, 'previous'), openrouter: { model: id, activeModel: id, sources: {} } };
  const choose = vi.fn();
  function Host() {
    const lists = useVoiceLists(settings);
    return createElement(VoiceSheet, { visible: true, onClose() {}, settings, lists, onChoose: choose });
  }
  const previous = globalThis.fetch;
  const calls: string[] = [];
  keys.readProviderKey.mockClear();
  let speaker = 'previous';
  globalThis.fetch = async input => {
    calls.push(String(input));
    if (String(input) === MODELS) return Response.json({ data: [model(id, [speaker])] });
    if (String(input) === PRICES) return Response.json({ data: [] });
    throw new Error('Unexpected request');
  };
  let tree!: ReactTestRenderer;
  try {
    voiceLists.prefetch(settings);
    expect(await voiceLists.load(settings, 'openrouter')).toMatchObject([{ label: 'previous' }]);
    speaker = 'current';
    await act(async () => { tree = create(createElement(Host)); });
    expect(calls).toEqual([MODELS, MODELS, PRICES]);
    const row = tree.root.find(n => String(n.type) === 'DrawerMenuRow' && n.props.label === 'Voice');
    expect(row.props.choices).toEqual([{ value: openRouterVoiceId(id, 'current'), label: 'current' }]);
    expect(choose).not.toHaveBeenCalled();
    expect(keys.readProviderKey).not.toHaveBeenCalled();
  } finally {
    globalThis.fetch = previous;
    await act(async () => tree?.unmount());
  }
});

it('sends the OpenRouter key only for validation and lists a manual Fish Voice anonymously (#899)', async () => {
  const id = 'a'.repeat(32), variant = 'fish-audio/s2-pro:free';
  const calls: { url: string; method?: string; authorization: string | null }[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method, authorization: new Headers(init?.headers).get('Authorization') });
    if (url === API + '/key') return Response.json({ data: { label: 'fixture' } });
    if (url === MODELS) return Response.json({ data: [model(variant, [])] });
    if (url === PRICES) return Response.json({ data: [] });
    if (url === FISH_API + '/model/' + id) return Response.json({ _id: id, title: 'Manual', languages: ['en'], type: 'tts', state: 'trained' });
    throw new Error('Unexpected request');
  };
  keys.readProviderKey.mockClear().mockResolvedValueOnce({ outcome: 'found', secret: 'fixture' });
  await expect(testProviderConnection(DEFAULT_SETTINGS, 'openrouter')).resolves.toEqual([]);
  expect(calls).toEqual([{ url: API + '/key', method: 'GET', authorization: 'Bearer fixture' }]);
  expect(await loadOpenRouterModels(providerDeps.fetch)).toMatchObject([{ id: variant }]);
  const selected: AppSettings = { ...DEFAULT_SETTINGS, enabledProviders: ['openrouter'], openrouter: {
    model: variant, activeModel: '', sources: { [variant]: {
      includeOfficial: false, includeManual: true, voices: 'https://fish.audio/m/' + id,
    } },
  } };
  expect(await voiceLists.load(selected, 'openrouter')).toEqual([{ id: openRouterVoiceId(variant, id), label: 'Manual', locale: 'en' }]);
  expect(keys.readProviderKey).toHaveBeenCalledExactlyOnceWith('openrouter');
  expect(calls.slice(1).map(call => call.url).sort()).toEqual([MODELS, PRICES, FISH_API + '/model/' + id].sort());
  expect(calls.slice(1).every(call => !call.authorization && call.method !== 'POST')).toBe(true);
});

describe('the provider: a gateway error is not "this server publishes no voices"', () => {
  const make = (status: number) =>
    createOpenAICompatibleProvider(
      { id: 'compatible', label: 'OpenAI Compatible', apiKey: '', baseURL: 'https://tts.home.example', model: 'm', keyRequired: false, route: 'speech', defaultVoices: COMPATIBLE_DEFAULT_VOICES },
      { fetch: answering(() => new Response('bad gateway', { status })) },
    );
  for (const status of [500, 502, 503, 504, 530, 429]) {
    it(`listVoices rejects on ${status}`, async () => {
      await expect(make(status).listVoices()).rejects.toMatchObject({ kind: status === 429 ? 'rate-limit' : 'network', retriable: true });
    });
  }
  it('404 still falls back (control)', async () => {
    expect((await make(404).listVoices()).length).toBe(COMPATIBLE_DEFAULT_VOICES.length);
  });
});

describe('the app: the start-up listing, then the Voice list opened once the server is back', () => {
  const SERVER = { voices: ['Emily.wav', 'Olivia.wav'] };
  const settingsFor = (host: string) => ({ ...DEFAULT_SETTINGS, provider: 'compatible' as const, voice: 'Emily.wav',
    enabledProviders: ['compatible'] as const, compatible: { baseURL: `https://${host}.example`, model: 'chatterbox' } });

  it('withdraws a startup listing before it can use new Extra headers at a disabled Address (#837)', async () => {
    const old = settingsFor('previous');
    current = old;
    const key = Promise.withResolvers<{ outcome: string }>();
    keys.readProviderKey.mockReturnValueOnce(key.promise);
    const sent: { host: string; gateway: boolean }[] = [];
    const previous = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      sent.push({ host: new URL(String(input)).host, gateway: new Headers(init?.headers).has('X-Gateway') });
      return Response.json(SERVER);
    };
    let connection!: ReturnType<typeof useProviderConnection>;
    function Probe() { connection = useProviderConnection('compatible'); return null; }
    let tree!: ReactTestRenderer;
    try {
      await act(async () => { tree = create(createElement(Probe)); });
      voiceLists.prefetch(old);
      const pending = voiceLists.load(old, 'compatible').catch(() => null);
      await act(async () => connection.toggle());
      expect(current.enabledProviders).toEqual([]);
      keys.readGatewayHeaders.mockResolvedValue({ outcome: 'found', secret: 'X-Gateway: fixture' });
      current = { ...current, compatible: settingsFor('current').compatible };
      key.resolve({ outcome: 'absent' });
      await pending;
      expect(sent).toEqual([]);
      expect(keys.readGatewayHeaders).not.toHaveBeenCalled();
      await act(async () => tree.update(createElement(Probe)));
      await act(async () => { connection.toggle(); await settle(); });
      expect(current.enabledProviders).toEqual(['compatible']);
      expect(sent).toContainEqual({ host: 'current.example', gateway: true });
      expect(sent.every(call => call.host === 'current.example')).toBe(true);
    } finally {
      globalThis.fetch = previous;
      keys.readGatewayHeaders.mockReset();
      await act(async () => tree.unmount());
    }
  });

  /** The real hook, and the check the Voice Drawer makes as it opens (src/app/voice-sheet.tsx:118-119). */
  async function openVoiceList(settings: ReturnType<typeof settingsFor>) {
    let lists!: VoiceLists;
    function Probe() { lists = useVoiceLists(settings); return null; }
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(createElement(Probe)); });
    let asked = false;
    await act(async () => {
      if (lists.enabled.includes('compatible') && !lists.voicesOf('compatible')) { asked = true; lists.ask('compatible'); }
      await settle();
    });
    const result = { asked, shown: lists.voicesOf('compatible')?.map((voice) => voice.id) ?? null, note: lists.noteOf('compatible') };
    await act(async () => { tree.unmount(); });
    return result;
  }

  /** shell.tsx:144 at start with `atStart` as the network, then the server back, then the list opened. */
  async function startThenOpen(host: string, atStart: typeof fetch) {
    const settings = settingsFor(host);
    globalThis.fetch = atStart;
    voiceLists.prefetch(settings);
    await settle();
    globalThis.fetch = answering(() => Response.json(SERVER));
    return openVoiceList(settings);
  }

  for (const status of [500, 502, 503, 504, 530, 429]) {
    it(`asks again and lists the server's Voices after a ${status} at start`, async () => {
      expect(await startThenOpen(`gateway-${status}`, answering(() => new Response('bad gateway', { status }))))
        .toEqual({ asked: true, shown: SERVER.voices, note: null });
    });
  }
  it('asks again after a 200 whose body was lost, rather than treating it as an unusable complete list', async () => {
    const cut = answering(() => new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('connection lost')); } })));
    expect(await startThenOpen('body-lost', cut)).toEqual({ asked: true, shown: SERVER.voices, note: null });
  });
  it('does so after a refused connection at start (control)', async () => {
    const refused = (async () => { throw new TypeError('Network request failed'); }) as unknown as typeof fetch;
    expect(await startThenOpen('down', refused)).toEqual({ asked: true, shown: SERVER.voices, note: null });
  });
  it('keeps the documented names after a 404 at start (control)', async () => {
    const opened = await startThenOpen('no-list', answering(() => new Response('', { status: 404 })));
    expect(opened).toEqual({ asked: false, shown: [...COMPATIBLE_DEFAULT_VOICES], note: null });
  });
});

it('reports a Fish Audio Voice refusal before Test connection expires on a stalled source (#1064)', async () => {
  vi.useFakeTimers();
  const previous = globalThis.fetch;
  try {
    keys.readProviderKey.mockResolvedValueOnce({ outcome: 'found', secret: 'fixture-refused-source' });
    globalThis.fetch = async input => {
      const url = String(input);
      if (url.endsWith('page_size=1')) {
        await new Promise(resolve => setTimeout(resolve, 5000));
        return Response.json({ items: [] });
      }
      if (url.includes('author_id=')) return new Promise<Response>(() => {});
      return new Response('no permission', { status: 401 });
    };
    const settings = { ...DEFAULT_SETTINGS, fish: { ...DEFAULT_SETTINGS.fish, includeOwn: true } };
    const result = testProviderConnection(settings, 'fish').catch(error => error);
    await vi.advanceTimersByTimeAsync(16000);
    expect(await result).toMatchObject({ kind: 'auth', message: expect.stringContaining('401') });
  } finally {
    globalThis.fetch = previous;
    vi.useRealTimers();
  }
});
