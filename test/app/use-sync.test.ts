import { createElement, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { readSyncPassword } from '../../src/keys/store';
import { serializePositionsFile, type PositionsItem } from '../../src/core/sync/positions-file';
import { createWebDAVClient, WebDAVError } from '../../src/core/sync/webdav';
import { createDebugLog, setDebugLogWriter } from '../../src/debug/debug-log';
import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import type { Library } from '../../src/app/use-library';
import { noWaitReason, pendingLegacyMerge, useSync, WAIT_MS, type SyncDeps, type SyncHandle } from '../../src/app/use-sync';

/**
 * The two defects the simulator found on 2026-09-21, as the real hook mounted
 * with a null component (the shape of `voice-lifetime.test.ts`): a switch that
 * never ran its first sync, and a sync that ran itself in a loop. Both were
 * about **when** a run happens, which nothing below the hook can see.
 */

vi.mock('../../src/keys/store', () => ({ readSyncPassword: vi.fn(async () => ({ outcome: 'absent' })) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** A folder with no file in it, counting every time a run reaches it. */
function folder() {
  const counts = { clients: 0, downloads: 0, checks: 0 };
  const deps: SyncDeps = {
    client: () => {
      counts.clients++;
      return {
        check: async () => { counts.checks++; },
        download: async () => { counts.downloads++; throw new WebDAVError('not-found', 'no file', 404); },
        upload: async () => {},
      };
    },
    now: () => 1_000,
  };
  return { counts, deps };
}

const library = { positionsItems: (): PositionsItem[] => [], adopt: () => [] } as unknown as Library;

const settingsWith = (enabled: boolean): AppSettings => ({ ...DEFAULT_SETTINGS, sync: { url: 'https://dav.example/or', username: 'ann', enabled } });

/** Let every queued microtask and macrotask of a run finish, inside act so the state it sets is drawn. */
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setTimeout(resolve, 0)); });

it('remembers the final merge across hook remounts for each normalized folder and account (#379)', async () => {
  const markers = new Map<string, string>();
  const storage = { getItemSync: (key: string) => markers.get(key) ?? null, setItemSync: (key: string, value: string) => { markers.set(key, value); } };
  const names: string[] = [];
  const deps: SyncDeps = {
    client: () => ({
      check: async () => {}, upload: async () => {},
      download: async (name) => { names.push(name); throw new WebDAVError('not-found', 'absent', 404); },
    }),
    now: Date.now,
    pendingLegacyMerge: (folder) => pendingLegacyMerge(folder, storage),
  };
  async function open(url: string, username: string) {
    const settings = { ...DEFAULT_SETTINGS, sync: { enabled: true, url, username } };
    let handle!: SyncHandle;
    function Probe() { handle = useSync(settings, library, deps).sync; return null; }
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(createElement(Probe)); });
    try { await act(async () => { await handle.wait('launch'); }); }
    finally { await act(async () => { tree.unmount(); }); }
    return names.splice(0);
  }
  const current = 'openreader-positions.json', legacy = 'xujialiu-positions.json';
  expect(await open('https://DAV.example:443/reading', 'ann')).toEqual([current, legacy]);
  expect(await open('https://dav.example/reading/', 'ann')).toEqual([current]);
  expect(await open('https://dav.example/reading', 'ben')).toEqual([current, legacy]);
  expect(await open('https://dav.example/second', 'ann')).toEqual([current, legacy]);
  expect(await open('https://dav.example/reading', 'ann')).toEqual([current]);
  expect(markers.size).toBe(3);
});

describe('a Sync Folder disabled while a run is in flight (#485)', () => {
  const position: PositionsItem = {
    id: 'sha256:' + 'a'.repeat(64), format: 'epub', publicationId: null,
    locator: 'epubcfi(/6/2!/4/2)', anchor: { exact: 'Local.', prefix: '', suffix: '' },
    stamp: { at: 1, device: 'test' },
  };

  async function mount(deps: SyncDeps) {
    const adopt = vi.fn(() => []);
    const shelf = { positionsItems: () => [position], adopt } as unknown as Library;
    let current!: ReturnType<typeof useSync>;
    function Probe({ settings }: { settings: AppSettings }) {
      current = useSync(settings, shelf, deps);
      return null;
    }
    const render = (settings: AppSettings) => createElement(Probe, { settings });
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(render(settingsWith(true))); });
    await act(async () => { current.sync.poke('launch'); });
    return {
      adopt,
      sync: current.sync,
      last: () => current.last,
      change: (settings: AppSettings) => act(async () => { tree.update(render(settings)); }),
      close: () => act(async () => { tree.unmount(); }),
    };
  }

  it('skips the Play wait when MKCOL was sent and failed on the new network path (#1130)', async () => {
    let pathChanged!: (connected: boolean) => void;
    const requests: string[] = [];
    const pending = Promise.withResolvers<Response>();
    const phone = await mount({
      now: () => 1000,
      onConnectivity(listener) { pathChanged = listener; return () => {}; },
      client: ({ url, username }, password, signal) => createWebDAVClient({ url, username, password }, {
        signal,
        fetch: async (_url, init) => {
          requests.push(String(init?.method));
          if (requests.length === 1) return new Response(null, { status: 404 });
          if (requests.length === 2) {
            pathChanged(true);
            return new Response(null, { status: 409 });
          }
          if (requests.length === 3) throw new Error('offline');
          return pending.promise;
        },
      }),
    });
    try {
      expect(phone.last()).toMatchObject({ result: 'error' });
      const answered = vi.fn();
      await act(async () => { void phone.sync.wait('play').then(answered); });
      expect(requests).toEqual(['GET', 'PUT', 'MKCOL', 'GET']);
      expect(answered).toHaveBeenCalledWith('late');
    } finally {
      await phone.close();
      pending.resolve(new Response(null, { status: 404 }));
    }
  });

  it.each(['stalled body', 'network failure'])('gives the new folder its own requests and Play wait after a %s (#771)', async failure => {
    const old = Promise.withResolvers<string>();
    const fresh = Promise.withResolvers<void>();
    const requests: string[] = [];
    const settings = settingsWith(true);
    settings.sync.url += '2';
    const bytes = serializePositionsFile([position]);
    let now = 0;
    const phone = await mount({
      now: () => now,
      client: ({ url, username }, password, signal) => createWebDAVClient({ url, username, password }, {
        signal,
        fetch: async () => {
          requests.push(url);
          if (url !== settings.sync.url) {
            if (failure === 'network failure') throw new Error('offline');
            return { status: 200, ok: true, text: () => old.promise } as Response;
          }
          await fresh.promise;
          return new Response(bytes);
        },
      }),
    });
    try {
      const previous = settingsWith(true).sync.url;
      if (failure === 'stalled body') phone.sync.poke('foreground');
      now += WAIT_MS + 1;
      await phone.change(settingsWith(false));
      await phone.change(settings);
      const answered = vi.fn();
      await act(async () => { void phone.sync.wait('play').then(answered); });
      expect(requests).toEqual([previous, settings.sync.url]);
      expect(answered).not.toHaveBeenCalled();
      await act(async () => { fresh.resolve(); });
      expect(answered).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'play', result: 'ok' }));
      await act(async () => { old.resolve(bytes); });
      expect(requests).toEqual([previous, settings.sync.url, settings.sync.url]);
      expect(phone.adopt).toHaveBeenCalledTimes(2);
      expect(phone.last()?.trigger).toBe('play');
    } finally {
      await phone.close();
      old.resolve(bytes);
      fresh.resolve();
    }
  });

  it.each(['unchanged', 'off', 're-enabled', 'other folder', 'late failure'])('discards superseded replies — %s', async action => {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const uploads: string[] = [], completed: string[] = [];
    let clients = 0;
    const phone = await mount({
      now: Date.now,
      pendingLegacyMerge: ({ url }) => () => { completed.push(url); },
      client({ url }) {
        const first = ++clients === 1;
        return {
          check: async () => {},
          download: async () => first ? promise : serializePositionsFile([]),
          upload: async () => { uploads.push(url); },
        };
      },
    });
    try {
      const settings = settingsWith(true);
      if (action !== 'unchanged') await phone.change(settingsWith(false));
      if (action === 'other folder') settings.sync.url += '2';
      const reactivated = action === 're-enabled' || action === 'other folder';
      if (reactivated || action === 'unchanged') await phone.change(settings);
      await act(async () => {
        if (action === 'late failure') reject(new WebDAVError('network', 'late'));
        else resolve(serializePositionsFile([{ ...position, id: 'sha256:' + 'b'.repeat(64) }]));
      });
      const expected = reactivated || action === 'unchanged' ? [settings.sync.url] : [];
      expect(uploads).toEqual(expected);
      expect(completed).toEqual(expected);
      expect(phone.adopt).toHaveBeenCalledTimes(expected.length);
      if (reactivated) expect(phone.adopt).toHaveBeenCalledWith([position]);
      expect(phone.last()?.trigger).toBe(reactivated ? 'switch-on' : action === 'unchanged' ? 'launch' : undefined);
    } finally { await phone.close(); }
  });

  it('does not send a request when the password arrives after switch-off', async () => {
    const lookup = Promise.withResolvers<{ outcome: 'absent' }>();
    vi.mocked(readSyncPassword).mockReturnValueOnce(lookup.promise);
    const { counts, deps } = folder();
    const phone = await mount(deps);
    try {
      await phone.change(settingsWith(false));
      await act(async () => { lookup.resolve({ outcome: 'absent' }); });
      expect(counts.clients).toBe(0);
      expect(phone.last()).toBeNull();
    } finally { await phone.close(); }
  });

  it.each([['PUT', 409], ['PUT', 201], ['MKCOL', 201]] as const)(
    'does not retry or finish an upload after switch-off during %s (HTTP %i)', async (step, status) => {
      const reply = Promise.withResolvers<Response>();
      const requests: string[] = [];
      const completed = vi.fn();
      const phone = await mount({
        now: Date.now, pendingLegacyMerge: () => completed,
        client: ({ url, username }, password, signal) => createWebDAVClient({ url, username, password }, {
          signal,
          fetch: async (_url, init) => {
            const method = init!.method!;
            requests.push(method);
            if (method === step) return reply.promise;
            return new Response(null, { status: method === 'GET' ? 404 : method === 'PUT' ? 409 : 201 });
          },
        }),
      });
      try {
        expect(requests.at(-1)).toBe(step);
        const sent = [...requests];
        await phone.change(settingsWith(false));
        await act(async () => { reply.resolve(new Response(null, { status })); });
        expect(requests).toEqual(sent);
        expect(completed).not.toHaveBeenCalled();
        expect(phone.last()).toBeNull();
      } finally { await phone.close(); }
    },
  );
});

it('gives Play its usual wait if the clock moved behind the last failure (#951)', () => {
  const transport = { unreachableAt: () => 3_600_000, runningSince: () => null };
  expect(noWaitReason(transport, 0)).toBeNull();
  expect(noWaitReason(transport, 3_600_000)).not.toBeNull();
  expect(noWaitReason(transport, 3_660_000)).toBeNull();
});

it.each([
  { changes: [true], waits: true, beforeFailure: false },
  { changes: [true], waits: true, beforeFailure: true },
  { changes: [false, true], waits: true, beforeFailure: true },
  { changes: [false], waits: false, beforeFailure: true },
  { changes: [false, true], waits: true, beforeFailure: false },
  { changes: [false], waits: false, beforeFailure: false },
  { changes: [], waits: false, beforeFailure: false },
])('decides whether Play waits after path updates $changes around a network failure (early $beforeFailure, #945, #1074)', async ({ changes, waits, beforeFailure }) => {
  const old = Promise.withResolvers<Response>();
  const reply = Promise.withResolvers<Response>();
  let pathChanged!: (connected: boolean) => void;
  let requests = 0;
  const deps: SyncDeps = {
    now: () => 1000,
    onConnectivity(listener) { pathChanged = listener; return () => {}; },
    client: ({ url, username }, password, signal) => createWebDAVClient({ url, username, password }, {
      signal,
      fetch: async () => {
        if (++requests === 1) return old.promise;
        return reply.promise;
      },
    }),
  };
  let sync!: SyncHandle;
  function Probe() { sync = useSync(settingsWith(true), library, deps).sync; return null; }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Probe)); });
  try {
    pathChanged(true);
    let launching!: ReturnType<SyncHandle['wait']>;
    await act(async () => { launching = sync.wait('launch'); });
    expect(requests).toBe(1);
    if (beforeFailure) for (const connected of changes) pathChanged(connected);
    await act(async () => {
      old.reject(new Error('offline'));
      expect(await launching).toMatchObject({ result: 'error' });
    });
    if (!beforeFailure) for (const connected of changes) pathChanged(connected);
    const answered = vi.fn();
    await act(async () => { void sync.wait('play').then(answered); });
    expect(requests).toBe(2);
    if (waits) expect(answered).not.toHaveBeenCalled();
    else expect(answered).toHaveBeenCalledWith('late');
    await act(async () => { reply.resolve(new Response(null, { status: 404 })); });
    if (waits) expect(answered).toHaveBeenCalledWith(expect.objectContaining({ trigger: 'play', result: 'ok' }));
  } finally {
    reply.resolve(new Response(null, { status: 404 }));
    await act(async () => { tree.unmount(); });
  }
});

describe('turning the switch on runs the first sync (defect 1)', () => {
  it('pokes once the enabled settings are in force, from the hook and not from the screen', async () => {
    const { counts, deps } = folder();
    let handle: { sync: SyncHandle; last: unknown } | undefined;
    function Probe({ settings }: { settings: AppSettings }) { handle = useSync(settings, library, deps); return null; }
    let tree: ReactTestRenderer;
    await act(async () => { tree = create(createElement(Probe, { settings: settingsWith(false) })); });
    await settle();
    // Off: nothing has reached the folder.
    expect(counts.clients).toBe(0);

    await act(async () => { tree.update(createElement(Probe, { settings: settingsWith(true) })); });
    await settle();
    // On: exactly one run, which saw `enabled` as true and went to the folder.
    expect(counts.clients).toBe(1);
    expect(counts.downloads).toBe(1);
    expect(handle!.last).toMatchObject({ trigger: 'switch-on', result: 'ok' });

    // Staying on is not a moment; a re-render with the same switch pokes nothing.
    await act(async () => { tree.update(createElement(Probe, { settings: settingsWith(true) })); });
    await settle();
    expect(counts.clients).toBe(1);
    await act(async () => { tree.unmount(); });
  });
});

describe('switch-on after a failed sync (#177)', () => {
  it.each([25_000, 61_000])('syncs after correction %i ms after failure, without lifting ordinary backoff', async (elapsed) => {
    let clock = 1_000_000;
    let corrected = false;
    const downloads: boolean[] = [];
    const deps: SyncDeps = {
      client: () => ({
        check: async () => {},
        download: async () => {
          downloads.push(corrected);
          if (!corrected) throw new WebDAVError('auth', 'Rejected credentials', 401);
          throw new WebDAVError('not-found', 'no file', 404);
        },
        upload: async () => {},
      }),
      now: () => clock,
    };
    let handle: ReturnType<typeof useSync> | undefined;
    function Probe({ settings }: { settings: AppSettings }) { handle = useSync(settings, library, deps); return null; }
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(createElement(Probe, { settings: settingsWith(true) })); });
    try {
      await act(async () => { await handle!.sync.wait('play'); });
      expect(handle!.last).toMatchObject({ result: 'error' });
      clock += 25_000;
      corrected = true;
      await act(async () => { handle!.sync.poke('foreground'); });
      await settle();
      expect(downloads).toEqual([false]);
      expect(handle!.last).toMatchObject({ result: 'error' });

      clock += elapsed - 25_000;
      await act(async () => { tree.update(createElement(Probe, { settings: settingsWith(false) })); });
      expect(await handle!.sync.check('https://dav.example/or', 'ann', 'corrected')).toEqual({ ok: true, folderMissing: false });
      await act(async () => { tree.update(createElement(Probe, { settings: settingsWith(true) })); });
      await settle();
      expect(downloads).toEqual([false, true]);
      expect(handle!.last).toMatchObject({ trigger: 'switch-on', result: 'ok' });
      await act(async () => { tree.update(createElement(Probe, { settings: settingsWith(true) })); });
      await settle();
      expect(downloads).toEqual([false, true]);
    } finally {
      await act(async () => { tree.unmount(); });
    }
  });
});

describe('a completed run never pokes the next one (defect 2)', () => {
  it('keeps the handle stable across completed runs, so an effect depending on it runs once', async () => {
    const { counts, deps } = folder();
    const handles: SyncHandle[] = [];
    function Probe() {
      const { sync } = useSync(settingsWith(true), library, deps);
      handles.push(sync);
      // The shell's launch effect, exactly: depends on the handle and pokes.
      useEffect(() => { sync.poke('launch'); }, [sync]);
      return null;
    }
    let tree: ReactTestRenderer;
    await act(async () => { tree = create(createElement(Probe)); });
    await settle();
    await settle();
    await settle();
    // One trigger, one run — however many times the outcome re-rendered the hook.
    expect(counts.downloads).toBe(1);
    expect(handles.length).toBeGreaterThan(1);
    expect(new Set(handles).size).toBe(1);
    await act(async () => { tree.unmount(); });
  });

  it('returns the last outcome beside the handle, not on it', async () => {
    const { deps } = folder();
    let result: ReturnType<typeof useSync> | undefined;
    function Probe() { result = useSync(settingsWith(true), library, deps); return null; }
    let tree: ReactTestRenderer;
    await act(async () => { tree = create(createElement(Probe)); });
    // Mounted with the switch already on is not the edge: the shell's launch poke covers that.
    await settle();
    expect(result!.last).toBeNull();
    await act(async () => { result!.sync.poke('launch'); });
    await settle();
    expect(Object.keys(result!.sync).sort()).toEqual(['check', 'poke', 'wait']);
    expect(result!.last).toMatchObject({ trigger: 'launch', result: 'ok' });
    await act(async () => { tree.unmount(); });
  });
});

describe('check', () => {
  it('passes on a missing folder and fails on anything else, in the server\'s words', async () => {
    const missing: SyncDeps = {
      client: () => ({ check: async () => { throw new WebDAVError('not-found', 'no folder', 404); }, download: async () => '', upload: async () => {} }),
      now: () => 0,
    };
    const refused: SyncDeps = {
      client: () => ({ check: async () => { throw new WebDAVError('auth', 'The server rejected the username or password (HTTP 401).', 401); }, download: async () => '', upload: async () => {} }),
      now: () => 0,
    };
    let handle: SyncHandle | undefined;
    function Probe({ deps }: { deps: SyncDeps }) { handle = useSync(settingsWith(false), library, deps).sync; return null; }
    let tree: ReactTestRenderer;
    await act(async () => { tree = create(createElement(Probe, { deps: missing })); });
    expect(await handle!.check('https://dav.example/or', 'ann', 'pw')).toEqual({ ok: true, folderMissing: true });
    await act(async () => { tree.update(createElement(Probe, { deps: refused })); });
    expect(await handle!.check('https://dav.example/or', 'ann', 'pw')).toEqual({ ok: false, reason: 'The server rejected the username or password (HTTP 401).' });
    await act(async () => { tree.unmount(); });
  });

  it('of an address typed with a password that has "@" in it writes no part of the password to the Debug Log, though the WebDAV error quotes the address whole (#314)', async () => {
    // The real WebDAV client, failing as a phone with no route to the server does.
    const unreachable: SyncDeps = {
      client: ({ url, username }, password) =>
        createWebDAVClient({ url, username, password }, { fetch: async () => { throw new TypeError('Network request failed'); } }),
      now: () => 0,
    };
    const written: string[] = [];
    const log = createDebugLog({ files: { list: () => [], size: () => 0, append: (_name, text) => void written.push(text), remove: () => {} }, now: () => 0 });
    let handle: SyncHandle | undefined;
    function Probe() { handle = useSync(settingsWith(false), library, unreachable).sync; return null; }
    let tree: ReactTestRenderer;
    await act(async () => { tree = create(createElement(Probe)); });
    setDebugLogWriter(log);
    try {
      for (const [password, tail] of [['p@ssw0rd', 'ssw0rd'], ['p@ss@w0rd', 'w0rd']]) {
        const url = `https://alice:${password}@dav.example.com/dav`;
        const result = await handle!.check(url, '', '');
        // The Sync screen shows the owner the address he typed, password and all.
        expect(result).toEqual({ ok: false, reason: `Cannot reach ${url}/: Network request failed` });
        log.flush();
        const line = written.join('');
        expect(line).toContain('check of https://dav.example.com/dav failed: Cannot reach https://[credential]@dav.example.com/dav/: Network request failed');
        expect(line).not.toContain(tail);
        written.length = 0;
      }
    } finally {
      setDebugLogWriter(null);
      await act(async () => { tree!.unmount(); });
    }
  });
});
