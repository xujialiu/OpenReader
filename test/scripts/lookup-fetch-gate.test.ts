import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const gateRun = createRequire(import.meta.url)('../manual-test/library-and-reader/lookup-gate-run.cjs') as
  () => (action: 'install' | 'state' | 'release' | 'restore') => string;
const directory = new URL('../manual-test/library-and-reader/', import.meta.url);
const source = readFileSync(new URL('lookup-fetch-gate-install.js', directory), 'utf8');
const url = 'https://api.dictionaryapi.dev/api/v2/entries/en/hope';
type RecordState = { url: string; state: string; startedAt: number; heldAt: number | null; releasedAt: number | null; abortedAt: number | null };
type Gate = { count: number; waiting: boolean; aborted: boolean; requests: RecordState[]; release(): number; restore(): void };
function setup() {
  const response = { ok: true };
  const original = vi.fn(async () => response);
  const runtime: { fetch: (input: string, init?: { signal: AbortSignal }) => Promise<typeof response>; __hopeGate?: Gate } = { fetch: original };
  runInNewContext(source, runtime);
  const gate = runtime.__hopeGate;
  if (!gate) throw new Error('Gate was not installed');
  return { response, original, runtime, gate };
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };

describe('the pending-lookup diagnostic does not misdate aborts or pretend to release them (#346)', () => {
  it('calls the real fetch once, withholds delivery, then releases exactly that response', async () => {
    const { runtime, original, response, gate } = setup();
    const controller = new AbortController();
    let delivered = false;
    const pending = runtime.fetch(url, { signal: controller.signal }).then(value => { delivered = true; return value; });
    await flush();
    expect(original).toHaveBeenCalledTimes(1);
    expect(delivered).toBe(false);
    expect(gate).toMatchObject({ count: 1, waiting: true, aborted: false });
    expect(gate.requests[0]).toMatchObject({ state: 'held', heldAt: expect.any(Number), abortedAt: null });
    expect(gate.release()).toBe(1);
    expect(await pending).toBe(response);
    expect(gate.release()).toBe(0);
    // A later cleanup of the app's completed request is not a pending-fold abort.
    controller.abort();
    expect(gate.aborted).toBe(false);
    expect(gate.requests[0]).toMatchObject({ state: 'released', releasedAt: expect.any(Number), abortedAt: null });
    gate.restore();
    expect(runtime.fetch).toBe(original);
    expect(runtime.__hopeGate).toBeUndefined();
  });

  it('records a pending abort at its actual time and refuses to report it as released', async () => {
    const { runtime, gate } = setup();
    const controller = new AbortController();
    const pending = runtime.fetch(url, { signal: controller.signal });
    await flush();
    controller.abort();
    await expect(pending).rejects.toThrow('Aborted');
    expect(gate).toMatchObject({ waiting: false, aborted: true });
    expect(gate.requests[0]).toMatchObject({ state: 'aborted', abortedAt: expect.any(Number), releasedAt: null });
    expect(gate.release()).toBe(0);
    gate.restore();
  });

  it('counts another selected word and any unexpected changed-word request, not only hope', async () => {
    const { runtime, gate, response } = setup();
    const even = url.replace('/hope', '/even');
    const first = runtime.fetch(even);
    await flush();
    expect(gate).toMatchObject({ count: 1, waiting: true, aborted: false });
    expect(gate.requests[0]).toMatchObject({ url: even, state: 'held' });
    const second = runtime.fetch(url);
    await flush();
    expect(gate.count).toBe(2);
    expect(gate.requests.map(request => request.url)).toEqual([even, url]);
    gate.restore();
    expect(await Promise.all([first, second])).toEqual([response, response]);
  });

  it('passes unrelated URLs through and restores a held response without leaking a pending promise', async () => {
    const { runtime, original, response, gate } = setup();
    expect(await runtime.fetch('https://example.test/unrelated')).toBe(response);
    expect(gate.count).toBe(0);
    const pending = runtime.fetch(url);
    await flush();
    gate.restore();
    expect(await pending).toBe(response);
    expect(runtime.fetch).toBe(original);
    expect(original).toHaveBeenCalledTimes(2);
  });
});

describe('pending-lookup teardown belongs to one probe (#877)', () => {
  it('only the installing run can release or clean up, including after losing the install reply', async () => {
    const original = vi.fn(async () => 'answer');
    let timer: () => void = () => { throw Error('Missing expiry'); };
    let now = 100;
    const runtime = { fetch: original as (input: string) => Promise<string>, Date: { now: () => now },
      setTimeout: (callback: () => void, ms: number) => { expect(ms).toBe(240000); timer = callback; return 1; },
      clearTimeout: vi.fn() };
    const first = gateRun(), second = gateRun();
    runInNewContext(first('install'), runtime);
    const held = runtime.fetch(url);
    await flush();
    expect(() => runInNewContext(second('release'), runtime)).toThrow(/another run/);
    expect(() => runInNewContext(second('restore'), runtime)).toThrow(/another run/);
    expect(runInNewContext(first('state'), runtime).waiting).toBe(true);
    timer();
    expect(await held).toBe('answer');
    expect(runtime.fetch).toBe(original);

    runInNewContext(second('install'), runtime);
    expect(() => runInNewContext(first('restore'), runtime)).toThrow(/another run/);
    now += 240000; // Suspended timer, first request after resumption.
    const fresh = runtime.fetch(url);
    expect(runtime.fetch).toBe(original);
    expect(await fresh).toBe('answer');
    expect(original).toHaveBeenCalledTimes(2);
  });

  it('cannot leave a restored gate withholding traffic through a newer observer', async () => {
    const { runtime, original, response, gate } = setup();
    const wrapped = runtime.fetch;
    const newer = (input: string) => wrapped(input);
    runtime.fetch = newer;
    gate.restore();
    expect(runtime.fetch).toBe(newer);
    const result = runtime.fetch(url);
    await flush();
    expect(gate.count).toBe(0);
    expect(await result).toBe(response);
    expect(original).toHaveBeenCalledTimes(1);
  });

  it('cannot clear another gate when repeating an old restore', () => {
    const { runtime, gate } = setup();
    gate.restore();
    runInNewContext(source, runtime);
    const successor = runtime.__hopeGate;
    expect(successor).toBeDefined();
    gate.restore();
    expect(runtime.__hopeGate).toBe(successor);
    successor?.restore();
  });

  it('refuses to stack over a traffic counter even if it appeared after preflight', () => {
    const runtime = { fetch: vi.fn(), __duoAcceptanceLookupTraffic: { installed: true } };
    expect(() => runInNewContext(source, runtime)).toThrow(/observer/);
  });
});
