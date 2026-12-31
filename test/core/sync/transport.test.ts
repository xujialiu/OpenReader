import { describe, expect, it, vi } from 'vitest';

import { parsePositionsFile, serializePositionsFile, type PositionsItem } from '../../../src/core/sync/positions-file';
import { createPositionsTransport, SYNC_RETRY_MS, type SyncClient, type SyncOutcome } from '../../../src/core/sync/transport';
import { createWebDAVClient, WebDAVError, WEBDAV_TIMEOUT_MS } from '../../../src/core/sync/webdav';

/**
 * Download, merge, adopt, conditional upload — the plugin's transport shape on
 * this side of the contract. The tests are about the four things that can go
 * wrong on a server the app does not control: no file yet, a broken file, a
 * file from the future, and a server that is down.
 */

const A = 'sha256:' + 'a'.repeat(64);
const B = 'sha256:' + 'b'.repeat(64);

const item = (id: string, at: number, device = 'phone'): PositionsItem => ({
  id,
  format: 'epub',
  publicationId: null,
  locator: 'epubcfi(/6/2!/4/4)',
  anchor: { exact: `sentence ${at}`, prefix: '', suffix: '' },
  stamp: { at, device },
});

/** A server holding one file, or none. */
function server(initial: string | null) {
  const state = { text: initial, uploads: [] as string[], downloads: 0 };
  const client: SyncClient = {
    async download() {
      state.downloads++;
      if (state.text === null) throw new WebDAVError('not-found', 'no file', 404);
      return state.text;
    },
    async upload(_name, text) {
      state.uploads.push(text);
      state.text = text;
    },
  };
  return { state, client };
}

function harness(remote: string | null, local: PositionsItem[] = [], options: { enabled?: boolean; client?: SyncClient; pendingMerge?: () => (() => void) | undefined } = {}) {
  const srv = server(remote);
  let now = 1_000_000;
  const adopted: PositionsItem[][] = [];
  const reports: string[] = [];
  const outcomes: SyncOutcome[] = [];
  const transport = createPositionsTransport({
    enabled: () => options.enabled ?? true,
    client: async () => ({ ...(options.client ?? srv.client), completeLegacyMerge: options.pendingMerge?.() }),
    local: () => local,
    adopt: (items) => {
      adopted.push([...items]);
      return items.filter((one) => !local.some((mine) => mine.id === one.id && mine.stamp.at >= one.stamp.at)).map((one) => one.id);
    },
    now: () => now,
    report: (problem) => reports.push(problem),
    onSynced: (outcome) => outcomes.push(outcome),
  });
  return { transport, srv, adopted, reports, outcomes, advance: (ms: number) => { now += ms; } };
}

describe('a first sync against an empty folder', () => {
  it('uploads what this device holds and adopts nothing', async () => {
    const h = harness(null, [item(A, 5)]);
    const outcome = await h.transport.flush('launch');
    expect(outcome).toMatchObject({ result: 'ok', remote: 0, adopted: [], uploaded: true });
    expect(h.srv.state.uploads).toHaveLength(1);
    expect(parsePositionsFile(h.srv.state.uploads[0])).toMatchObject({ ok: true });
  });

  it('uploads nothing when it holds nothing', async () => {
    const h = harness(null, []);
    const outcome = await h.transport.flush('launch');
    expect(outcome).toMatchObject({ result: 'ok', uploaded: false });
    expect(h.srv.state.uploads).toHaveLength(0);
  });
});

describe('an ordinary sync', () => {
  it('adopts the newer remote item, keeps the newer local one, and uploads the union', async () => {
    const remote = serializePositionsFile([item(A, 9, 'desk'), item(B, 1, 'desk')]);
    const h = harness(remote, [item(A, 5), item(B, 2)]);
    const outcome = await h.transport.flush('open');
    expect(outcome).toMatchObject({ result: 'ok', remote: 2, adopted: [A], uploaded: true });
    const uploaded = parsePositionsFile(h.srv.state.uploads[0]);
    if (!uploaded.ok) throw new Error('bad upload');
    expect(uploaded.items.map((one) => one.stamp?.at)).toEqual([9, 2]);
  });

  it('reports the remote place already adopted when the first upload fails (#238)', async () => {
    const remote = serializePositionsFile([item(A, 9, 'desk')]);
    const h = harness(null, [item(B, 5)], { client: {
      download: async () => remote,
      upload: async () => { throw new WebDAVError('http', 'Write refused', 403); },
    } });
    expect(await h.transport.flush('play')).toMatchObject({ result: 'error', remote: 1, adopted: [A], uploaded: false });
  });

  it('does not upload when the merged text equals what came down', async () => {
    const remote = serializePositionsFile([item(A, 9, 'desk')]);
    const h = harness(remote, [item(A, 5)]);
    const outcome = await h.transport.flush('foreground');
    expect(outcome).toMatchObject({ result: 'ok', adopted: [A], uploaded: false });
    expect(h.srv.state.uploads).toHaveLength(0);
  });

  it('skips a run when sync is off, and flush answers null', async () => {
    const h = harness(null, [item(A, 5)], { enabled: false });
    expect(await h.transport.flush('launch')).toBeNull();
    expect(h.srv.state.downloads).toBe(0);
  });
});

describe('a file this build must not touch', () => {
  it('leaves a newer version alone: no adoption, no upload, said once', async () => {
    const remote = JSON.stringify({ format: 'xujialiu-positions', version: 2, items: [] });
    const h = harness(remote, [item(A, 5)]);
    const outcome = await h.transport.flush('launch');
    expect(outcome).toMatchObject({ result: 'frozen', uploaded: false, adopted: [] });
    expect(h.adopted).toHaveLength(0);
    expect(h.srv.state.uploads).toHaveLength(0);
    expect(h.reports).toHaveLength(1);
    expect(h.reports[0]).toMatch(/version 2/);
  });

  it('treats a malformed file as absent and replaces it', async () => {
    const h = harness('{not json', [item(A, 5)]);
    const outcome = await h.transport.flush('launch');
    expect(outcome).toMatchObject({ result: 'ok', uploaded: true, remote: 0 });
    expect(h.reports[0]).toMatch(/could not be read/);
    expect(parsePositionsFile(h.srv.state.text!)).toMatchObject({ ok: true });
  });
});

describe('a server that is down', () => {
  it('records the failure, reports once per window, and does not retry inside it unless forced', async () => {
    const down: SyncClient = {
      download: async () => { throw new WebDAVError('network', 'Cannot reach it'); },
      upload: async () => {},
    };
    const h = harness(null, [item(A, 5)], { client: down });
    const first = await h.transport.flush('launch');
    expect(first).toMatchObject({ result: 'error', error: 'Cannot reach it' });
    expect(h.reports).toEqual(['Cannot reach it']);

    // Inside the window a poke does nothing at all: no run, no second report.
    h.transport.poke('open');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.outcomes).toHaveLength(1);
    expect(h.reports).toHaveLength(1);

    // A flush is forced through and is still reported only once in the window.
    await h.transport.flush('play');
    expect(h.outcomes).toHaveLength(2);
    expect(h.reports).toHaveLength(1);

    h.advance(SYNC_RETRY_MS);
    h.transport.poke('foreground');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.outcomes).toHaveLength(3);
    expect(h.reports).toHaveLength(2);
  });

  it('starts a fresh retry window when the clock moves behind a failure (#951)', async () => {
    let requests = 0;
    const h = harness(null, [], { client: {
      download: async () => { throw new WebDAVError('network', 'failure ' + ++requests); },
      upload: async () => {},
    } });
    h.advance(3_600_000);
    await h.transport.flush('launch');
    h.advance(-3_600_000);
    h.transport.poke('foreground');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(h.transport.last()).toMatchObject({ trigger: 'foreground', result: 'error' });
    expect(h.reports).toEqual(['failure 1', 'failure 2']);

    h.advance(SYNC_RETRY_MS - 1);
    h.transport.poke('open');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(requests).toBe(2);
    h.advance(1);
    h.transport.poke('pause');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(h.reports).toEqual(['failure 1', 'failure 2', 'failure 3']);
  });

  it('turns an unusable address into an error rather than a hang', async () => {
    const h = harness(null, [item(A, 5)], {
      client: { download: async () => { throw new WebDAVError('config', 'Set the WebDAV URL first.'); }, upload: async () => {} },
    });
    const outcome = await h.transport.flush('launch');
    expect(outcome).toMatchObject({ result: 'error', error: 'Set the WebDAV URL first.' });
  });
});

describe('waking during a positions sync (#294)', () => {
  it.each(['foreground first', 'timeout first', 'server stays offline'])('%s', async (order) => {
    vi.useFakeTimers();
    try {
      const requests: string[] = [];
      let awake = false;
      const client = createWebDAVClient({ url: 'https://dav.example/', username: '', password: '' }, {
        fetch: async (_url, init) => {
          requests.push(String(init?.method));
          if (!awake) return new Promise<Response>(() => {});
          if (order === 'server stays offline') throw new Error('offline');
          return new Response(null, { status: init?.method === 'GET' ? 404 : 201 });
        },
      });
      const h = harness(null, [item(A, 5)], { client });
      h.transport.poke('pause');
      await vi.advanceTimersByTimeAsync(0);
      expect(requests).toEqual(['GET']);
      h.transport.poke('background');
      h.advance(3 * 3_600_000);
      awake = true;
      if (order !== 'timeout first') h.transport.poke('foreground');
      await vi.advanceTimersByTimeAsync(WEBDAV_TIMEOUT_MS);
      if (order === 'timeout first') h.transport.poke('foreground');
      await vi.advanceTimersByTimeAsync(0);
      if (order === 'server stays offline') {
        expect(h.transport.last()).toMatchObject({ trigger: 'foreground', result: 'error', error: expect.stringContaining('offline') });
        h.transport.poke('open');
        h.transport.poke('foreground');
        await vi.advanceTimersByTimeAsync(0);
        expect(requests).toEqual(['GET', 'GET']);
      } else {
        expect(h.transport.last()).toMatchObject({ trigger: 'foreground', result: 'ok', uploaded: true });
        expect(requests).toEqual(['GET', 'GET', 'PUT']);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a fresh request after a network change (#1130)', () => {
  it.each(['wake', 'reconnect', 'elapsed'] as const)('counts failures sent after %s, including folder creation and retry', async event => {
    const methods = ['GET', 'PUT', 'MKCOL', 'PUT'];
    for (const failure of [1, 2, 3]) {
      const requests: string[] = [];
      const client = createWebDAVClient({ url: 'https://dav.example/', username: '', password: '' }, {
        fetch: async (_url, init) => {
          const index = requests.length;
          requests.push(String(init?.method));
          if (index === failure) throw new Error('offline');
          if (index === failure - 1) {
            if (event === 'wake') {
              h.transport.poke('background');
              h.transport.poke('foreground');
            } else if (event === 'reconnect') h.transport.reconnected();
            else h.advance(3_600_000);
          }
          return new Response(null, { status: [404, 409, 201][index] ?? 204 });
        },
      });
      const h = harness(null, [item(A, 5)], { client });
      expect(await h.transport.flush('pause')).toMatchObject({ result: 'error', error: expect.stringContaining('offline') });
      const failedAt = event === 'elapsed' ? 4_600_000 : 1_000_000;
      expect(h.transport.unreachableAt()).toBe(failedAt);
      h.transport.poke('foreground');
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(requests).toEqual(methods.slice(0, failure + 1));
      expect(h.outcomes).toHaveLength(1);
    }
  });
});

describe('whether the server could be reached, for Play to decide whether to wait (#304)', () => {
  /** A client whose download fails with `problem`, or answers with no file while `problem` is null. */
  function switchable() {
    const state = { problem: null as Error | null, hold: null as Promise<void> | null };
    const client: SyncClient = {
      async download() {
        if (state.hold) await state.hold;
        if (state.problem) throw state.problem;
        throw new WebDAVError('not-found', 'no file', 404);
      },
      async upload() {},
    };
    return { state, client };
  }
  const NO_REPLY = new WebDAVError('network', 'No reply from https://dav.example/or/ within 15 s.');

  it('remembers when a run could not reach the server, and forgets it at the next run that does', async () => {
    const remote = switchable();
    const h = harness(null, [], { client: remote.client });
    expect(h.transport.unreachableAt()).toBeNull();
    remote.state.problem = NO_REPLY;
    await h.transport.flush('foreground');
    expect(h.transport.unreachableAt()).toBe(1_000_000);
    h.advance(5_000);
    remote.state.problem = null;
    await h.transport.flush('play');
    expect(h.transport.unreachableAt()).toBeNull();
  });

  it('counts only a server that could not be reached: a refused password or an error status is a server that answered', async () => {
    const remote = switchable();
    const h = harness(null, [], { client: remote.client });
    remote.state.problem = NO_REPLY;
    await h.transport.flush('foreground');
    remote.state.problem = new WebDAVError('auth', 'The server rejected the username or password (HTTP 401).', 401);
    await h.transport.flush('play');
    expect(h.transport.unreachableAt()).toBeNull();
    remote.state.problem = new WebDAVError('network', 'Cannot reach https://dav.example/or/: offline');
    await h.transport.flush('play');
    expect(h.transport.unreachableAt()).toBe(1_000_000);
    remote.state.problem = new WebDAVError('http', 'Download failed: HTTP 502.', 502);
    await h.transport.flush('play');
    expect(h.transport.unreachableAt()).toBeNull();
  });

  it('forgets it when the network comes back', async () => {
    const remote = switchable();
    const h = harness(null, [], { client: remote.client });
    remote.state.problem = NO_REPLY;
    await h.transport.flush('foreground');
    h.transport.reconnected();
    expect(h.transport.unreachableAt()).toBeNull();
  });

  it.each(['during download', 'during upload'])('counts only failures sent on the new path after reconnecting %s (#1074)', async when => {
    const download = vi.fn(async () => {
      if (when === 'during download') h.transport.reconnected();
      return serializePositionsFile([]);
    });
    const h = harness(null, [item(A, 5)], { client: {
      download,
      upload: async () => {
        if (when === 'during upload') h.transport.reconnected();
        throw NO_REPLY;
      },
    } });
    expect(await h.transport.flush('pause')).toMatchObject({ result: 'error', error: NO_REPLY.message });
    expect(h.transport.unreachableAt()).toBe(when === 'during upload' ? null : 1_000_000);
    h.transport.poke('open');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(download).toHaveBeenCalledOnce();
  });

  it('says since when the run in flight has been out at the server', async () => {
    const remote = switchable();
    let release!: () => void;
    remote.state.hold = new Promise<void>((resolve) => { release = resolve; });
    const h = harness(null, [], { client: remote.client });
    expect(h.transport.runningSince()).toBeNull();
    const run = h.transport.flush('foreground');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.transport.runningSince()).toBe(1_000_000);
    release();
    await run;
    expect(h.transport.runningSince()).toBeNull();
  });
});

describe('single flight', () => {
  it('folds a burst of pokes into one run and one trailing run', async () => {
    const downloads: (() => void)[] = [];
    const slow: SyncClient = {
      download: async () => { await new Promise<void>((resolve) => downloads.push(resolve)); throw new WebDAVError('not-found', 'no', 404); },
      upload: async () => {},
    };
    const spy = vi.fn(async () => slow);
    const transport = createPositionsTransport({
      enabled: () => true, client: spy, local: () => [item(A, 5)], adopt: () => [], now: () => 0, report: () => {},
    });
    const settle = async (until: () => boolean) => {
      for (let i = 0; i < 50 && !until(); i++) await new Promise((resolve) => setTimeout(resolve, 0));
      expect(until()).toBe(true);
    };
    transport.poke('a');
    transport.poke('b');
    transport.poke('c');
    expect(transport.running()).toBe(true);
    await settle(() => downloads.length === 1);
    downloads[0]();
    // The trailing run starts when the first ends, and it is one run for b and c.
    await settle(() => downloads.length === 2);
    downloads[1]();
    await settle(() => !transport.running());
    expect(spy).toHaveBeenCalledTimes(2);
    expect(transport.last()?.trigger).toBe('c');
  });

  it("answers a flush with what its own run adopted, though a poke queued another run meanwhile (#54)", async () => {
    // Play waits on `flush('play')`, and the app coming to the front pokes
    // `'foreground'` while it runs — Control Centre closing, the phone unlocked
    // after a lock-screen Play. Measured on 2026-09-24: the flush answered null,
    // which Play reads as "sync is off", although its run had adopted the
    // desktop's newer place.
    const gates: (() => void)[] = [];
    const client: SyncClient = {
      // Each download waits for its own gate, so the queued run is still on the network when the first answers.
      async download() {
        await new Promise<void>((resolve) => gates.push(resolve));
        return serializePositionsFile([item(A, 9, 'desk')]);
      },
      async upload() {},
    };
    let held = item(A, 5);
    const transport = createPositionsTransport({
      enabled: () => true,
      client: async () => client,
      local: () => [held],
      // The Library's rule: take what is strictly newer, and say which.
      adopt: (items) => items.filter((one) => one.id === A && one.stamp.at > held.stamp.at).map((one) => {
        held = one;
        return one.id;
      }),
      now: () => 0,
      report: () => {},
    });
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 50 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 0));
      expect(done()).toBe(true);
    };

    const flushed = transport.flush('play');
    transport.poke('foreground');
    await until(() => gates.length === 1);
    for (const release of gates.splice(0)) release();
    expect(await flushed).toMatchObject({ trigger: 'play', result: 'ok', adopted: [A] });
    // The queued run started meanwhile, found nothing newer, and answers for itself.
    await until(() => gates.length === 1);
    for (const release of gates.splice(0)) release();
    await until(() => !transport.running());
    expect(transport.last()).toMatchObject({ trigger: 'foreground', adopted: [] });
  });
});

describe('WebDAV filename transition', () => {
  const current = 'openreader-positions.json';
  const legacy = 'xujialiu-positions.json';

  const folder = { url: 'https://dav.example/', username: '', password: '' };

  it.each([
    [current, 202], [current, 204], [current, 206], [current, 207], [legacy, 206],
  ] as const)('does not merge or replace %s after GET %i (#597)', async (name, status) => {
    const bytes = serializePositionsFile([item(A, 10)]);
    const complete = vi.fn();
    const puts: string[] = [];
    const client = createWebDAVClient(folder, { fetch: async (url, init) => {
      if (init?.method === 'PUT') {
        puts.push(String(url));
        return new Response(null, { status: 201 });
      }
      if (!String(url).endsWith(name)) return new Response(bytes);
      const body = status === 206 ? bytes.slice(0, -1) : status === 207 ? '<multistatus/>' : null;
      return new Response(body, { status });
    } });
    const h = harness(null, [item(B, 5)], { client, pendingMerge: () => complete });
    expect(await h.transport.flush('open')).toMatchObject({ result: 'error', uploaded: false });
    expect(h.adopted).toEqual([]);
    expect(puts).toEqual([]);
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([current, legacy])('keeps both files after a partial byte range from %s with HTTP 200 (#1129)', async name => {
    const a = item(A, 10), b = item(B, 20);
    const complete = vi.fn();
    const requests: string[] = [];
    let stored = serializePositionsFile([a]);
    let partial = true;
    const client = createWebDAVClient(folder, { fetch: async (url, init) => {
      if (init?.method === 'PUT') {
        stored = String(init.body);
        return new Response(null, { status: 204 });
      }
      const file = String(url).endsWith(current) ? current : legacy;
      requests.push(file);
      const bytes = file === current ? stored : serializePositionsFile([b]);
      if (!partial || file !== name) return new Response(bytes);
      return new Response(bytes.slice(0, -1), {
        headers: { 'Content-Range': `bytes 0-${bytes.length - 2}/${bytes.length}` },
      });
    } });
    const h = harness(null, [], { client, pendingMerge: () => complete });
    expect(await h.transport.flush('launch')).toMatchObject({ result: 'error', uploaded: false });
    expect(stored).toBe(serializePositionsFile([a]));
    expect(h.adopted).toEqual([]);
    expect(complete).not.toHaveBeenCalled();

    partial = false;
    expect(await h.transport.flush('retry')).toMatchObject({ result: 'ok', uploaded: true });
    expect(requests).toEqual([current, legacy, current, legacy]);
    expect(stored).toBe(serializePositionsFile([a, b]));
    expect(complete).toHaveBeenCalledOnce();
  });

  const html = 'text/html; charset=utf-8';
  const page = '<html>Sign in</html>';
  it.each([
    [current, 200, page, html], [legacy, 200, page, html], ['PUT', 200, page, html],
    [current, 404, page, html], [legacy, 404, page, html], ['PUT', 404, page, html],
    ['both', 404, null, undefined], [current, 404, null, undefined], [legacy, 404, null, undefined],
    [current, 404, null, 'application/json'], [legacy, 404, null, 'text/plain'],
    [current, 200, null, undefined], [legacy, 200, page, 'application/octet-stream'],
    [current, 200, '{incomplete', html], [legacy, 200, '{"error":"pending"}', 'application/json'],
    ['PUT', 404, null, undefined], ['PUT', 409, null, undefined],
    ['PUT', 200, null, undefined], ['PUT', 200, '{"error":"pending"}', 'application/json'],
  ] as const)('keeps the merge pending when %s redirects to HTTP %i with body %j and type %s (#1079, #1127, #1141)',
    async (redirect, status, body, type) => {
      const a = item(A, 10), b = item(B, 20);
      const pdf = { ...item('sha256:' + 'c'.repeat(64), 30), format: 'openreader-pdf-v1', locator: 'pdf:page:2' };
      const local = redirect === 'both' ? [pdf] : [];
      const complete = vi.fn();
      let stored = serializePositionsFile([a]);
      let fault = true;
      const requests: string[] = [];
      const client = createWebDAVClient(folder, { fetch: async (url, init) => {
        const operation = init?.method === 'GET' ? (String(url).endsWith(current) ? current : legacy) : String(init?.method);
        requests.push(operation);
        if (fault && (operation === redirect || (redirect === 'both' && init?.method === 'GET'))) {
          const response = new Response(body, { status, headers: type ? { 'Content-Type': type } : {} });
          return Object.defineProperties(response, {
            redirected: { value: true }, url: { value: 'https://dav.example/login' },
          });
        }
        if (operation === 'PUT') {
          stored = String(init?.body);
          return new Response(null, { status: 204 });
        }
        return new Response(operation === current ? stored : serializePositionsFile([b]));
      } });
      const h = harness(null, local, { client, pendingMerge: () => complete });
      expect(await h.transport.flush('launch')).toMatchObject({ result: 'error', uploaded: false });
      expect(complete).not.toHaveBeenCalled();
      expect(stored).toBe(serializePositionsFile([a]));
      if (redirect === 'PUT') {
        const verify = status === 200 && type !== html;
        expect(requests).toEqual(verify ? [current, legacy, 'PUT', current] : [current, legacy, 'PUT']);
      } else {
        expect(requests).toEqual([current, legacy]);
        expect(h.adopted).toEqual([]);
      }
      fault = false;
      requests.length = 0;
      b.stamp.at++;
      expect(await h.transport.flush('retry')).toMatchObject({ result: 'ok', uploaded: true });
      expect(requests).toEqual([current, legacy, 'PUT']);
      expect(stored).toBe(serializePositionsFile([a, b, ...local]));
      expect(complete).toHaveBeenCalledOnce();
    });

  it.each(['PUT', 'verification'] as const)('retires a late redirected %s without marking the migration (#1141)', async stage => {
    const controller = new AbortController();
    const complete = vi.fn();
    const stored = serializePositionsFile([item(A, 10)]);
    const requests: string[] = [];
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const client = createWebDAVClient(folder, { signal: controller.signal, fetch: async (url, init) => {
      const method = String(init?.method);
      requests.push(method);
      if (method === 'GET' && requests.length <= 2) {
        return new Response(String(url).endsWith(current) ? stored : serializePositionsFile([item(B, 20)]));
      }
      if (method === stage || method === 'GET') {
        held.resolve();
        await release.promise;
      }
      if (method === 'GET') return new Response(serializePositionsFile([item(A, 10), item(B, 20)]));
      return Object.defineProperties(new Response(null), {
        redirected: { value: true }, url: { value: 'https://dav.example/alias' },
      });
    } });
    const onSynced = vi.fn();
    const transport = createPositionsTransport({
      enabled: () => true, signal: () => controller.signal, client: async () => ({ ...client, completeLegacyMerge: complete }),
      local: () => [], adopt: () => [], now: () => 10, report: vi.fn(), onSynced,
    });
    const pending = transport.flush('launch');
    await held.promise;
    controller.abort();
    release.resolve();
    expect(await pending).toBeNull();
    expect(requests).toEqual(stage === 'PUT' ? ['GET', 'GET', 'PUT'] : ['GET', 'GET', 'PUT', 'GET']);
    expect(complete).not.toHaveBeenCalled();
    expect(onSynced).not.toHaveBeenCalled();
  });

  it.each([1, 2])('still recognizes a redirected Positions File version %i (#1141)', async version => {
    const original = serializePositionsFile([item(A, 10)]);
    const text = original.replace('"version":1', '"version":' + version);
    const client = createWebDAVClient(folder, { fetch: async () => Object.defineProperties(new Response(text), {
      redirected: { value: true }, url: { value: 'https://dav.example/object' },
    }) });
    const h = harness(null, [], { client });
    expect(await h.transport.flush('open')).toMatchObject({ result: version === 1 ? 'ok' : 'frozen', uploaded: false });
    expect(h.adopted).toHaveLength(version === 1 ? 1 : 0);
  });

  it.each([202, 207])('keeps both names eligible for retry after PUT %i (#597)', async status => {
    const complete = vi.fn();
    const puts: string[] = [];
    let bytes = serializePositionsFile([item(A, 10)]);
    const client = createWebDAVClient(folder, { fetch: async (url, init) => {
      if (String(url).endsWith(legacy)) return new Response(bytes);
      if (init?.method === 'GET') return new Response(null, { status: 404 });
      puts.push(String(init?.body));
      return new Response(null, { status: puts.length === 1 ? status : 204 });
    } });
    const h = harness(null, [], { client, pendingMerge: () => complete });
    expect(await h.transport.flush('open')).toMatchObject({ result: 'error', uploaded: false });
    expect(complete).not.toHaveBeenCalled();
    bytes = serializePositionsFile([item(A, 20)]);
    expect(await h.transport.flush('retry')).toMatchObject({ result: 'ok', uploaded: true });
    expect(puts[1]).toBe(bytes);
    expect(complete).toHaveBeenCalledOnce();
  });

  it.each([
    [current, ''], [legacy, ''], [current, '\uFEFF'], [legacy, '\uFEFF'],
  ])('freezes both copies when %s uses a newer layout with prefix %j (#392)', async (future, prefix) => {
    const upload = vi.fn();
    const complete = vi.fn();
    const h = harness(null, [item(A, 10)], { client: {
      download: async name => name === future
        ? prefix + JSON.stringify({ format: 'xujialiu-positions', version: 2, items: { remoteOnly: {} } })
        : serializePositionsFile([item(B, 20)]),
      upload,
    }, pendingMerge: () => complete });
    expect(await h.transport.flush('foreground')).toMatchObject({ result: 'frozen', uploaded: false });
    expect(h.adopted).toEqual([]);
    expect(upload).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([current, legacy])('merges all positions from %s with a leading byte-order mark (#392)', async name => {
    const upload = vi.fn();
    const complete = vi.fn();
    const local = item(A, 10);
    const remote = item(B, 20);
    remote.anchor.exact = 'The\uFEFF sentence.';
    const h = harness(null, [local], { client: {
      download: async file => file === name ? '\uFEFF' + serializePositionsFile([remote]) : serializePositionsFile([]),
      upload,
    }, pendingMerge: () => complete });
    expect(await h.transport.flush('launch')).toMatchObject({ result: 'ok', adopted: [B], remote: 1, warning: null });
    expect(upload).toHaveBeenCalledExactlyOnceWith(current, serializePositionsFile([local, remote]), expect.any(Function));
    expect(complete).toHaveBeenCalledOnce();
  });

  it('prefers local then current-name items on equal stamps and carries unknown formats through the final merge', async () => {
    const a = item(A, 5, 'local'), b = item(B, 7, 'current');
    const carried = { ...item('other-publication', 4), format: 'future-format' };
    const currentBytes = serializePositionsFile([item(A, 5, 'current'), b]);
    const legacyBytes = serializePositionsFile([item(A, 5, 'legacy'), item(B, 7, 'legacy'), carried]);
    const upload = vi.fn();
    const h = harness(null, [a], { pendingMerge: () => vi.fn(), client: {
      download: async name => name === current ? currentBytes : legacyBytes,
      upload,
    } });
    expect(await h.transport.flush('open')).toMatchObject({ completedLegacyMerge: true, uploaded: true });
    expect(upload).toHaveBeenCalledExactlyOnceWith(current, serializePositionsFile([a, b, carried]), expect.any(Function));
  });

  it.each(['upload', 'reply', 'marker'])('retries a failed %s from fresh reads then ignores later old-client writes', async (failure) => {
    const first = item(A, 10);
    const older = item(B, 20);
    const latest = item(B, 30);
    const legacyBytes = serializePositionsFile([latest]);
    const files = new Map([[current, serializePositionsFile([first, older])], [legacy, legacyBytes]]);
    const reads: string[] = [];
    const puts: string[] = [];
    let fail = true;
    let complete = false;
    const client = {
      download: async (name: string) => { reads.push(name); return files.get(name)!; },
      upload: async (name: string, text: string) => {
        puts.push(name);
        if (fail && failure === 'upload') throw new Error('upload refused');
        files.set(name, text);
        if (fail && failure === 'reply') throw new Error('upload reply lost');
      },
    };
    const pendingMerge = () => complete ? undefined : () => {
      if (fail && failure === 'marker') throw new Error('marker write failed');
      complete = true;
    };
    const h = harness(null, [], { client, pendingMerge });
    expect(await h.transport.flush('interrupted')).toMatchObject({ result: 'error', remote: 2, adopted: [A, B] });
    expect(complete).toBe(false);
    expect(files.get(legacy)).toBe(legacyBytes);
    const newer = item(B, 41);
    files.set(legacy, serializePositionsFile([newer]));
    fail = false;
    expect(await h.transport.flush('retry')).toMatchObject({ result: 'ok', completedLegacyMerge: true, uploaded: true });
    expect(files.get(current)).toBe(serializePositionsFile([first, newer]));
    files.set(legacy, serializePositionsFile([item(B, 90)]));
    const reopened = harness(null, [], { client, pendingMerge });
    expect(await reopened.transport.flush('reopen')).toMatchObject({ result: 'ok', uploaded: false });
    expect(files.get(current)).toBe(serializePositionsFile([first, newer]));
    expect(reads).toEqual([current, legacy, current, legacy, current]);
    expect(puts).toEqual([current, current]);
  });

  it.each(['legacy only', 'current already matches', 'neither file exists'])('completes the final merge when %s', async (setup) => {
    const bytes = serializePositionsFile([item(A, 15)]);
    const upload = vi.fn();
    const complete = vi.fn();
    const h = harness(null, [], { pendingMerge: () => complete, client: {
      download: async (name) => {
        if (setup === 'neither file exists' || (setup === 'legacy only' && name === current)) throw new WebDAVError('not-found', 'absent', 404);
        return bytes;
      },
      upload,
    } });
    expect(await h.transport.flush('open')).toMatchObject({ result: 'ok', uploaded: setup === 'legacy only', completedLegacyMerge: true });
    if (setup === 'legacy only') expect(upload).toHaveBeenCalledWith(current, bytes, expect.any(Function));
    else expect(upload).not.toHaveBeenCalled();
    expect(complete).toHaveBeenCalledOnce();
  });

  it('does not write either name if one download fails', async () => {
    const uploads: string[] = [];
    const client = {
      download: async (name: string) => {
        if (name === legacy) throw new WebDAVError('network', 'timeout');
        return serializePositionsFile([item(A, 10)]);
      },
      upload: async (name: string) => { uploads.push(name); },
    };
    const complete = vi.fn();
    const h = harness(null, [], { client, pendingMerge: () => complete });
    expect((await h.transport.flush('network-error'))?.result).toBe('error');
    expect(uploads).toEqual([]);
    expect(complete).not.toHaveBeenCalled();
  });
});
