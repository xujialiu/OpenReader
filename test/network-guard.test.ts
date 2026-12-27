import { afterAll, beforeAll, expect, it, vi } from 'vitest';

// Even without the guard, a data URL can only be read in this process.
const local = 'data:text/plain,fixture';
const atImport = globalThis.fetch;
let atSetup: typeof fetch;
beforeAll(() => { atSetup = globalThis.fetch; });

async function expectBlocked(send: typeof fetch) {
  await expect(send(local)).rejects.toThrow('Tests must not reach the network');
}

it('blocks fetch captured by an import or suite setup (#849)', async () => {
  await expectBlocked(atImport);
  await expectBlocked(atSetup);
});

it('keeps request details out of the failure message', async () => {
  const request = new Request('data:text/plain,private-passage?key=private-token');
  await expect(fetch(request)).rejects.toThrow('pass a fake one');
  await expect(fetch(request)).rejects.not.toThrow(/private-passage|private-token/);
});

it('allows a temporary fetch double', async () => {
  globalThis.fetch = vi.fn(async () => new Response('mock'));
  expect(await (await fetch(local)).text()).toBe('mock');
});

afterAll(async () => { await expectBlocked(globalThis.fetch); });
