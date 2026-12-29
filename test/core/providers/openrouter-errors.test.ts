import { expect, it, vi } from 'vitest';
import { requestSpeech } from '../../../src/offline/synthesis';
import { fixture, model, MODELS, mp3, options, SPEECH } from './openrouter-fixture';

it.each([
  [400, 'unknown'], [401, 'auth'], [403, 'auth'], [402, 'quota'], [404, 'unknown'], [429, 'rate-limit'],
])('reports HTTP %i without leaking the key or Speech Text and never tries a different route', async (status, kind) => {
  const { provider, posts } = fixture([model()], () => Response.json({ error: { message: 'test-key secret text' } }, { status }));
  const result = provider().synthesize('secret text', options());
  await expect(result).rejects.toMatchObject({ kind, retriable: status === 429, message: expect.stringContaining(String(status)) });
  await expect(result).rejects.not.toThrow(/test-key|secret text/);
  expect(posts()).toHaveLength(1);
});

it.each(['openrouter_workspace_budget', 'openrouter_guardrail_budget', 'openrouter_key_limit'])(
  'recognizes a 403 from %s without quoting upstream details (#929)', async limit_source => {
    const { provider, posts } = fixture([model()], () => Response.json({
      error: { message: 'test-key secret text', metadata: { limit_source } },
    }, { status: 403 }));
    const result = provider().synthesize('secret text', options());
    await expect(result).rejects.toMatchObject({ kind: 'quota', retriable: false, message: expect.stringMatching(/budget.*403/) });
    await expect(result).rejects.not.toThrow(/test-key|secret text|rejected the API key/);
    expect(posts()).toHaveLength(1);
  },
);

it.each(['not JSON', 'null', '{"error":{"metadata":{"limit_source":"other"}}}'])(
  'retains the 403 credential refusal without a recognized budget in %s (#929)', async body => {
    const { provider } = fixture([model()], () => new Response(body, { status: 403 }));
    await expect(provider().synthesize('Read', options())).rejects.toMatchObject({ kind: 'auth', retriable: false });
  },
);

it.each(['false', 'true', undefined])('honors X-Should-Retry %s on an OpenRouter 429 (#927)', async retry => {
  const { provider, posts } = fixture([model()], () => new Response(null, {
    status: 429, headers: retry ? { 'X-Should-Retry': retry } : undefined,
  }));
  await expect(provider().synthesize('Read', options())).rejects.toMatchObject({
    retriable: retry !== 'false', message: expect.stringContaining('429'),
  });
  expect(posts()).toHaveLength(1);
});

it.each(['discovery', 'speech'])('keeps a no-retry 429 when the %s error body stalls (#927)', async phase => {
  vi.useFakeTimers();
  try {
    const cancel = vi.fn();
    const stalled = () => new Response(new ReadableStream({ cancel }), {
      status: 429, headers: { 'X-Should-Retry': 'false' },
    });
    const { provider, fetch, posts } = fixture([model()], stalled);
    if (phase === 'discovery') fetch.mockResolvedValueOnce(stalled());
    const controller = new AbortController();
    const outcome = requestSpeech('Read', { pdf: false, fishDownload: false, controller },
      text => provider().synthesize(text, { ...options(), signal: controller.signal })).catch(error => error);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await outcome).toMatchObject({ retriable: false, message: expect.stringContaining('429') });
    expect(cancel).toHaveBeenCalledOnce();
    expect(posts()).toHaveLength(phase === 'discovery' ? 0 : 1);
  } finally {
    vi.useRealTimers();
  }
});

it('recovers a cold OpenRouter route before sending speech once (#911)', async () => {
  const { provider, fetch, wait, posts } = fixture();
  fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
  const clip = await provider().synthesize('Read', options());
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([MODELS, MODELS, SPEECH]);
  expect(wait.mock.calls).toEqual([[500]]);
  expect(posts()).toHaveLength(1);
  expect(clip.note).toContain('retry of HTTP 503');
});

it.each([true, false])('bounds synthesis to three tries when discovery recovers midway (%s, #911)', async recovers => {
  const { provider, fetch, wait } = fixture([model()], () => new Response(null, { status: 502 }));
  fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
  if (!recovers) fetch.mockImplementation(async () => new Response(null, { status: 502 }));
  await expect(provider().synthesize('Read', options())).rejects.toMatchObject({ retriable: false, status: 502 });
  expect(wait.mock.calls).toEqual([[500], [1000]]);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(recovers ? [MODELS, MODELS, SPEECH, SPEECH] : [MODELS, MODELS, MODELS]);
});

it('stops before the next Model request after cancellation during a discovery retry (#911)', async () => {
  const stop = new AbortController();
  const { provider, fetch, wait } = fixture();
  fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
  wait.mockImplementation(async () => stop.abort());
  await expect(provider().synthesize('Read', { ...options(), signal: stop.signal })).rejects.toThrow(/aborted/);
  expect(fetch).toHaveBeenCalledOnce();
});

it('retries only server errors with the identical Model, speaker and timing request', async () => {
  const statuses = [502, 503, 200];
  const { provider, posts, wait } = fixture([model(undefined, undefined, undefined, true)], () => {
    const status = statuses.shift();
    return status === 200 ? mp3() : new Response(null, { status });
  });
  const clip = await provider().synthesize('Read', options());
  const [initial, ...retries] = posts();
  expect(initial.timestamp_granularities).toEqual(['word']);
  expect(retries).toEqual([initial, initial]);
  expect(wait.mock.calls).toEqual([[500], [1000]]);
  expect(clip.note).toContain('2 retries of HTTP 502, 503');
});

it('leaves the final 5xx non-retriable and does not repeat speech after a transport failure', async () => {
  const failures = fixture([model()], () => new Response(null, { status: 500 }));
  await expect(failures.provider().synthesize('Read', options())).rejects.toMatchObject({ retriable: false });
  expect(failures.posts()).toHaveLength(3);
  const lost = fixture([model()], () => { throw new TypeError('test-key'); });
  const result = lost.provider().synthesize('Read', options());
  await expect(result).rejects.toMatchObject({ kind: 'network', retriable: true });
  await expect(result).rejects.not.toThrow(/test-key/);
  expect(lost.posts()).toHaveLength(1);
});

it.each([
  [200, 'application/json', 'network'], [200, 'audio/mpeg', 'network'], [401, 'application/json', 'auth'],
])('reports a failed transfer after HTTP %s headers (%s) as %s', async (status, type, kind) => {
  const { provider, posts } = fixture([model()], () => new Response(new ReadableStream({
    start(controller) { controller.error(new TypeError('transfer lost')); },
  }), { status, headers: { 'Content-Type': type } }));
  await expect(provider().synthesize('Read', options())).rejects.toMatchObject({ kind });
  expect(posts()).toHaveLength(1);
});

it('checks for cancellation before discovery, after a late refusal and before retrying a 5xx', async () => {
  const controller = new AbortController();
  controller.abort();
  const cancelled = { ...options(), signal: controller.signal };
  const skipped = fixture();
  await expect(skipped.provider().synthesize('Read', cancelled)).rejects.toThrow(/aborted/);
  await expect(skipped.provider().listVoices(cancelled)).rejects.toThrow(/aborted/);
  await expect(skipped.provider().checkConnection!(cancelled)).rejects.toThrow(/aborted/);
  expect(skipped.fetch).not.toHaveBeenCalled();

  for (const status of [401, 503]) {
    const stop = new AbortController();
    const { provider, posts, wait } = fixture([model()], () => {
      if (status === 401) stop.abort();
      return new Response(null, { status });
    });
    wait.mockImplementation(async () => stop.abort());
    await expect(provider().synthesize('Read', { ...options(), signal: stop.signal })).rejects.toMatchObject({
      retriable: false, message: expect.stringMatching(/aborted/),
    });
    expect(posts()).toHaveLength(1);
  }
});

it('a cancelled caller can leave shared discovery without cancelling another caller or sending its POST', async () => {
  const { fetch, provider, posts } = fixture();
  const stop = new AbortController();
  const held = Promise.withResolvers<Response>();
  fetch.mockImplementationOnce(() => held.promise);
  const cancelled = provider().synthesize('Cancelled', { ...options(), signal: stop.signal });
  const live = provider().synthesize('Live', options());
  stop.abort();
  await expect(cancelled).rejects.toMatchObject({ retriable: false });
  held.resolve(Response.json({ data: [model()] }));
  await live;
  expect(posts().map(post => post.input)).toEqual(['Live']);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('cancellation ends a stalled speech transfer even if the transport ignores the signal', async () => {
  const started = Promise.withResolvers<void>();
  const stop = new AbortController();
  const reply = mp3();
  vi.spyOn(reply, 'arrayBuffer').mockImplementation(() => {
    started.resolve();
    return new Promise<never>(() => {});
  });
  const { provider, fetch } = fixture([model()], () => reply);
  const result = provider().synthesize('Read', { ...options(), signal: stop.signal });
  await started.promise;
  stop.abort();
  await expect(result).rejects.toMatchObject({ retriable: false, message: expect.stringMatching(/aborted/) });
  expect(fetch.mock.calls[1]).toEqual([SPEECH, expect.objectContaining({ signal: stop.signal })]);
});
