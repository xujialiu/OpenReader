import { expect, it, vi } from 'vitest';
import { keepWarm, providerDepsFor } from '../../src/app/settings';
import { setDebugLogWriter } from '../../src/debug/debug-log';

vi.mock('../../src/debug/mode', () => ({ DEBUG_MODE: true }));

it('times each warm GET separately from the Provider POST (#206)', async () => {
  vi.useFakeTimers();
  const lines: string[] = [];
  setDebugLogWriter({ write: (category, message) => void lines.push(`${category}: ${message}`), flush: () => {} });
  const origin = 'https://fixture.invalid';
  const transport = vi.fn<typeof fetch>(async (input, init) => {
    const duration = input === origin + '/' ? 7_100 : init?.method === 'POST' ? 1_200 : 100;
    await new Promise(resolve => setTimeout(resolve, duration));
    return new Response(null, { status: input === origin + '/' ? 404 : 200 });
  });
  globalThis.fetch = transport;
  try {
    const send = providerDepsFor('compatible').fetch;
    const listing = send(origin + '/voices?private=fixture');
    await vi.advanceTimersByTimeAsync(100);
    await listing;
    await vi.advanceTimersByTimeAsync(31_000);
    const speech = send(origin + '/speech', { method: 'POST' });
    await vi.advanceTimersByTimeAsync(8_300);
    await speech;
    await vi.advanceTimersByTimeAsync(21_000);
    keepWarm(origin);
    await vi.advanceTimersByTimeAsync(7_100);
    expect(transport).toHaveBeenCalledTimes(4);
    expect(lines).toEqual([
      `provider: compatible GET ${origin}/voices -> 200 in 100 ms`,
      `provider: warm-up GET ${origin}/ -> 404 in 7100 ms`,
      `provider: compatible POST ${origin}/speech -> 200 in 1200 ms`,
      `provider: keep-warm GET ${origin}/ -> 404 in 7100 ms`,
    ]);
  } finally {
    setDebugLogWriter(null);
    vi.useRealTimers();
  }
});
