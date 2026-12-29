import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const sampler = readFileSync('test/manual-test/downloads/download-window-sampler.cjs', 'utf8');

async function fixture() {
  const rows: { state?: string; stopped?: true }[] = [];
  const sent: number[] = [];
  let tick!: () => Promise<void>;
  let socket!: Socket;
  class Socket extends EventEmitter {
    constructor() {
      super();
      socket = this;
      queueMicrotask(() => this.emit('open'));
    }
    send(text: string) { sent.push(JSON.parse(text).id); }
    close() {}
  }
  const files = {
    openSync() { return 1; }, closeSync() {},
    appendFileSync(_: number, line: string) { rows.push(JSON.parse(line)); },
  };
  await runInNewContext(sampler, {
    URL, console,
    require: (name: string) => name === 'ws' ? Socket : files,
    fetch: async () => ({ json: async () => [{ appId: 'top.xujialiu.openreader', webSocketDebuggerUrl: 'ws://fixture.invalid' }] }),
    process: { argv: ['node', 'sampler', 'out', 'doc', 'provider', 'voice'], env: {}, on() {}, exit: vi.fn() },
    setInterval(callback: typeof tick) { tick = callback; }, clearInterval() {}, setTimeout() {}, clearTimeout() {},
  });
  function reply(state: string | null) {
    const result = state === 'error' ? { error: 'no reply' } : { result: { result: { value: JSON.stringify({ state }) } } };
    socket.emit('message', JSON.stringify({ id: sent.shift(), ...result }));
  }
  async function sample(state: string | null) {
    const pending = tick();
    reply(state);
    await pending;
  }
  return { sample, tick, reply, sent, rows };
}

it.each(['downloading', 'error', null])('requires three consecutive settled samples after %s (#1014)', async interruption => {
  const { sample, rows } = await fixture();
  for (const state of ['done', 'done', 'done', 'downloading', 'paused', interruption, 'paused', interruption, 'paused', 'paused']) {
    await sample(state);
    expect(rows.at(-1)?.stopped).toBeUndefined();
  }
  await sample('paused');
  expect(rows.at(-1)?.stopped).toBe(true);
});

it('does not reorder the evidence when a reply takes longer than one tick', async () => {
  const { tick, reply, sent, rows } = await fixture();
  const first = tick();
  const next = tick();
  expect(sent).toEqual([1]);
  reply('downloading');
  await Promise.all([first, next]);
  expect(rows).toHaveLength(1);
});
