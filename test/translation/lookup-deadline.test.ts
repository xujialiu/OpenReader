import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { lookup, type LookupRequest } from '../../src/translation/services';
import { DEFAULT_LOOKUP } from '../../src/translation/settings';

const request: LookupRequest = { ...DEFAULT_LOOKUP, mode: 'translation', text: 'hope' };
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('does not send an already cancelled selection', async () => {
  const controller = new AbortController();
  controller.abort();
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ errorCode: 0, translation: ['too late'] }));
  const pending = lookup(request, { fetch: fetcher, signal: controller.signal });
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetcher).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['headers', 'body'] as const)('stops waiting for %s when a selection changes, even without an abort acknowledgement', async (stage) => {
  const controller = new AbortController();
  const added = vi.spyOn(controller.signal, 'addEventListener');
  const removed = vi.spyOn(controller.signal, 'removeEventListener');
  const response = new Response(new ReadableStream());
  let deliver!: (response: Response) => void;
  const fetcher = vi.fn<typeof fetch>(() => new Promise<Response>(resolve => { deliver = resolve; }));
  const failure = vi.fn();
  const pending = lookup(request, { fetch: fetcher, signal: controller.signal }).catch(failure);
  if (stage === 'body') deliver(response);
  await vi.advanceTimersByTimeAsync(10);
  expect(response.bodyUsed).toBe(stage === 'body');
  controller.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(failure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'AbortError' }));
  expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0][1]);
  expect(vi.getTimerCount()).toBe(0);
  if (stage === 'headers') deliver(response);
  await pending;
  expect(response.bodyUsed).toBe(stage === 'body');
});

it.each([
  request,
  { ...request, mode: 'dictionary', direction: 'en-zh' },
] satisfies LookupRequest[])('bounds the $mode body read by the original deadline (#568)', async (query) => {
  const response = new Response(new ReadableStream());
  const fetcher = vi.fn<typeof fetch>(() => new Promise(resolve => setTimeout(() => resolve(response), 14000)));
  const failure = vi.fn();
  void lookup(query, { fetch: fetcher }).catch(failure);
  await vi.advanceTimersByTimeAsync(14999);
  expect(response.bodyUsed).toBe(true);
  expect(failure).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(failure).toHaveBeenCalledExactlyOnceWith(new Error('The service took too long. Try again.'));
  expect(fetcher).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
