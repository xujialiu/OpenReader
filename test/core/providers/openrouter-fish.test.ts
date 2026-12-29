import { expect, it } from 'vitest';
import { FISH_API, OFFICIAL_AUTHOR_ID } from '../../../src/core/providers/fish';
import { openRouterVoiceId } from '../../../src/core/providers/openrouter';
import { endpoint, fixture, MODELS, model, mp3, options, SPEECH } from './openrouter-fixture';

const paid = 'fish-audio/s3-pro';
const free = paid + ':free';
const first = 'a'.repeat(32);
const second = 'b'.repeat(32);
const manual = 'c'.repeat(32);
const source = { model: free, includeManual: true, voices: first + ', https://fish.audio/m/' + manual + '/ ' + manual.toUpperCase() };
const info = (_id: string, title: string) => ({ _id, title, languages: ['zh'], type: 'tts', state: 'trained' });

it('uses only anonymous Official and Manual lookups, deduplicates pages and links, and keeps the Model on each Voice', async () => {
  const { fetch, provider } = fixture([model(free, []), model(paid, [])], url => {
    if (url.endsWith('page_number=1')) {
      return Response.json({ items: [info(first, 'First'), { ...info(second, 'Withdrawn'), dmca_taken_down: true }], has_more: true, total: 102 });
    }
    if (url.endsWith('page_number=2')) return Response.json({ items: [info(first, 'Duplicate'), info(second, 'Second')] });
    if (url.endsWith('/model/' + manual)) return Response.json({ ...info(manual, 'Manual'), languages: ['en-GB'] });
    throw new Error('Unexpected request');
  });
  expect(await provider(source).listVoices()).toEqual([
    { id: openRouterVoiceId(free, first), label: 'First', locale: 'zh' },
    { id: openRouterVoiceId(free, second), label: 'Second', locale: 'zh' },
    { id: openRouterVoiceId(free, manual), label: 'Manual', locale: 'en-GB' },
  ]);
  expect((await provider({ model: paid }).listVoices()).map(v => v.id)).toEqual([
    openRouterVoiceId(paid, first), openRouterVoiceId(paid, second),
  ]);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    MODELS, ...[1, 2].map(page => FISH_API + '/model?author_id=' + OFFICIAL_AUTHOR_ID + '&page_size=100&page_number=' + page),
    FISH_API + '/model/' + manual,
  ]);
  for (const [, init] of fetch.mock.calls) {
    expect(init).toMatchObject({ credentials: 'omit', headers: {}, redirect: 'error' });
    expect(init?.body).toBeUndefined();
  }
});

it('leaves the Voice menu empty without requests when no Fish source can contribute', async () => {
  const { fetch, provider } = fixture([model(free, ['default'])]);
  for (const changes of [{ includeManual: false }, { voices: 'no IDs' }]) {
    const p = provider({ ...source, includeOfficial: false, ...changes });
    expect(await p.listVoices()).toEqual([]);
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('does not list a manual ID under another speaker when the public lookup returns the wrong ID', async () => {
  const { provider } = fixture([model(free, [])], () => Response.json(info(second, 'Wrong')));
  const p = provider({ ...source, includeOfficial: false, voices: manual });
  await expect(p.listVoices()).rejects.toThrow(/different Voice/);
});

it('does not attribute an anonymous Fish refusal to the OpenRouter key', async () => {
  const { provider } = fixture([model(free, [])], () => new Response(null, { status: 403 }));
  await expect(provider({ model: free }).listVoices()).rejects.toMatchObject({
    kind: 'unknown', message: expect.stringMatching(/public Voices/),
  });
});

it('keeps anonymous manual discovery retryable after a transport failure and never asks for personal Voices', async () => {
  let offline = true;
  const { provider, fetch } = fixture([model(free, [])], () => {
    if (offline) throw new Error('Offline');
    return Response.json(info(manual, 'Pasted'));
  });
  const p = provider({ ...source, apiKey: '', includeOfficial: false, voices: manual });
  await expect(p.listVoices()).rejects.toMatchObject({ kind: 'network' });
  offline = false;
  expect(await p.listVoices()).toEqual([{ id: openRouterVoiceId(free, manual), label: 'Pasted', locale: 'zh' }]);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([MODELS, FISH_API + '/model/' + manual, FISH_API + '/model/' + manual]);
});

it('speaks the exact saved reference after a cold start, with both sources off and another Model configured', async () => {
  const { provider, fetch, posts } = fixture([model(paid, []), {
    ...model(free, []),
    endpoints: [endpoint('speechify', [], ['mp3'], true), endpoint('fish-audio/region', [], ['wav'], true)],
  }], () => mp3());
  const p = provider({ model: paid, includeOfficial: false, includeManual: false, voices: '' });
  await p.synthesize('Read me.', options(free, manual));
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([MODELS, SPEECH]);
  expect(posts()).toEqual([{
    model: free, voice: manual, input: 'Read me.', response_format: 'wav',
    provider: { only: ['fish-audio/region'] }, timestamp_granularities: ['word'],
  }]);
  expect(fetch.mock.calls[1][1]?.headers).toMatchObject({ Authorization: 'Bearer test-key' });
});

it('offers no Fish default or personal selection, even when the summary publishes a named default', async () => {
  const { provider, posts } = fixture([model(free, ['default'])], () => Response.json({ items: [] }));
  const p = provider({ model: free });
  expect(await p.listVoices()).toEqual([]);
  for (const voice of ['', 'default', 'en/' + manual, 'not-a-reference']) {
    await expect(p.synthesize('Read', options(free, voice))).rejects.toMatchObject({ retriable: false });
  }
  expect(posts()).toEqual([]);
});

it('recovers empty Official voices when a Manual voices lookup keeps failing (#1045)', async () => {
  let pages = 0;
  const { provider } = fixture([model(free, [])], url => url.includes('author_id=')
    ? Response.json({ items: ++pages === 1 ? [] : [info(first, 'Recovered')] })
    : new Response(null, { status: 503 }));
  const p = provider({ ...source, voices: manual });
  await expect(p.listVoices()).rejects.toThrow(/503/);
  await expect(p.listVoices()).resolves.toEqual([{ id: openRouterVoiceId(free, first), label: 'Recovered', locale: 'zh' }]);
  expect(pages).toBe(2);
});
