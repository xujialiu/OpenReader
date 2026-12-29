import { describe, expect, it, vi } from 'vitest';
import { createOpenRouterProvider, openRouterVoiceId } from '../../../src/core/providers/openrouter';
import { API, endpoint, fixture, MODEL, MODELS, model, mp3, options, SETTINGS, SPEECH } from './openrouter-fixture';

describe('OpenRouter key check', () => {
  it('requires only the key and never discovers Models or synthesizes', async () => {
    const { provider, fetch } = fixture([], () => Response.json({ data: { label: 'ok', limit_remaining: 0 } }));
    const p = provider({ model: '', includeOfficial: false, includeManual: false });
    await p.checkConnection!();
    expect(fetch).toHaveBeenCalledExactlyOnceWith(API + '/key', expect.objectContaining({
      method: 'GET', headers: { Authorization: 'Bearer test-key' }, credentials: 'omit', redirect: 'error',
    }));
  });

  it('refuses a missing key locally and malformed successful replies remotely', async () => {
    const { provider, fetch } = fixture([], () => Response.json({ error: { message: 'fixture' } }));
    const missing = provider({ apiKey: '  ' });
    await expect(missing.checkConnection!()).rejects.toMatchObject({ kind: 'no-key' });
    await expect(missing.synthesize('Read', options())).rejects.toMatchObject({ kind: 'no-key' });
    expect(fetch).not.toHaveBeenCalled();
    await expect(provider().checkConnection!()).rejects.toThrow(/key information/);
  });

  it.each([
    ['missing', {}],
    ['empty', { label: '' }],
    ['whitespace-only', { label: '  \t ' }],
    ['numeric', { label: 42 }],
    ['array', { label: ['test-key'] }],
  ])('rejects a successful key response without echoing credentials when the label is %s', async (_reason, data) => {
    const { provider, fetch } = fixture([], () => Response.json({ data }));
    await expect(provider().checkConnection!()).rejects.toMatchObject({
      kind: 'unknown', message: 'OpenRouter did not return API key information.',
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(API + '/key', expect.objectContaining({ method: 'GET' }));
  });
});

describe('OpenRouter speech', () => {
  it('resolves a cold saved choice independent of settings, using only a route that can return the words', async () => {
    const saved = MODEL + ':free';
    const { fetch, provider, posts, deps } = fixture([
      model(), {
        ...model(saved, [], ['mp3', 'wav']),
        endpoints: [
          endpoint('one/eu', ['sarah'], ['mp3']), endpoint('two/us', ['sarah'], ['wav'], true),
          endpoint('three/us', ['eve'], ['mp3'], true),
        ],
      },
    ]);
    const p = provider({ model: '' });
    const clip = await p.synthesize('Hello!', options(saved));
    expect(posts()).toEqual([{
      voice: 'sarah', model: saved, input: 'Hello!', response_format: 'wav',
      provider: { only: ['two/us'] }, timestamp_granularities: ['word'],
    }]);
    expect(clip).toEqual({ audio: 'encoded', bytes: new Uint8Array([0xff, 0xfb, 0x90, 1]), mediaType: 'audio/mpeg' });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([MODELS, SPEECH]);
    expect(fetch.mock.calls[1][1]).toMatchObject({
      headers: { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' }, credentials: 'omit', redirect: 'error',
    });

    // A new Utterance has its own transport and cancellation guard.
    const send = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => mp3());
    const next = createOpenRouterProvider({ ...SETTINGS, apiKey: 'other' }, { ...deps, fetch: send });
    await next.synthesize('Next', options());
    expect(send).toHaveBeenCalledExactlyOnceWith(SPEECH, expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer other' }) }));
    expect(JSON.parse(String(send.mock.calls[0][1]?.body))).toEqual({ model: MODEL, voice: 'sarah', input: 'Next', response_format: 'mp3' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('never substitutes a paid Model, a named Voice or an omitted default for an unavailable selection', async () => {
    const { provider, posts } = fixture([model(), model('speechify/simba', [])]);
    const p = provider();
    for (const voice of ['sarah', openRouterVoiceId(MODEL + ':free', 'sarah'), openRouterVoiceId(MODEL, ''),
      openRouterVoiceId('speechify/simba', 'sarah'), openRouterVoiceId(MODEL, 'Sarah')]) {
      await expect(p.synthesize('Read', { ...options(), voice })).rejects.toMatchObject({ retriable: false });
    }
    expect(posts()).toEqual([]);
  });

  it('excludes incompatible regions that a base provider slug would also admit', async () => {
    const { provider, posts } = fixture([{
      ...model(), endpoints: [
        endpoint('vendor', ['sarah'], ['mp3'], true), endpoint('vendor/us', ['eve'], ['mp3'], true),
        endpoint('vendor/eu', ['sarah'], ['mp3']), endpoint('other', ['sarah'], ['flac'], true),
      ],
    }]);
    await provider().synthesize('Read', options());
    expect(posts()[0].provider).toEqual({ only: ['vendor'], ignore: ['vendor/us', 'vendor/eu'] });
  });

  it('maps returned seconds to the exact UTF-16 spans of Speech Text, including repeated words and punctuation', async () => {
    const { provider, posts } = fixture([model(MODEL, ['sarah'], ['mp3'], true)], () => Response.json({
      audio: 'AQIDBA==', media_type: 'audio/mpeg',
      words: [
        { text: 'Hi', start: 0, end: 0.163 }, { text: 'hi!', start: 0.221, end: 0.697 },
        { text: '你好', start: 1, end: 1.25 },
      ],
    }));
    const text = '📖 Hi, hi! 你好';
    const clip = await provider().synthesize(text, options());
    expect(posts()).toEqual([{ model: MODEL, voice: 'sarah', input: text, response_format: 'mp3', timestamp_granularities: ['word'] }]);
    expect(clip).toEqual({
      audio: 'encoded', mediaType: 'audio/mpeg', bytes: new Uint8Array([1, 2, 3, 4]),
      timestamps: [
        { charStart: 3, charEnd: 5, start: 0, end: 0.163 },
        { charStart: 7, charEnd: 9, start: 0.221, end: 0.697 },
        { charStart: 11, charEnd: 13, start: 1, end: 1.25 },
      ],
    });
  });

  it.each([
    ['missing', undefined], ['empty', []], ['invalid', [null, { text: 'Read', start: -1, end: 0.2 }, { text: 'Read', start: '0', end: 1 }]],
    ['unrelated', [{ text: 'Other', start: 0, end: 1 }]],
    ['out of order', [{ text: 'Read', start: 2, end: 3 }, { text: 'this', start: 1, end: 2 }]],
  ])('keeps audio and does not ask again when the words are %s', async (_case, words) => {
    const { provider, posts } = fixture([model(MODEL, ['sarah'], ['mp3'], true)], () => Response.json({
      audio: 'AQIDBA==', media_type: 'audio/mpeg', words,
    }));
    const clip = await provider().synthesize('Read this.', options());
    expect(clip).toEqual({ audio: 'encoded', mediaType: 'audio/mpeg', bytes: new Uint8Array([1, 2, 3, 4]) });
    expect(posts()).toHaveLength(1);
  });

  it.each([
    ['audio/pcm', 44100], ['audio/pcm;rate=32000;channels=1', 32000], ['application/octet-stream', 44100],
    ['application/octet-stream;rate=48000', 48000],
  ])('plays HeyGen PCM at its published rate unless %s specifies one', async (mediaType, sampleRate) => {
    const id = 'heygen/heygen-voice-1-turbo:free';
    const { provider, posts } = fixture([model(id, ['nadine'], ['pcm'], true)], () => Response.json({
      audio: 'AQIDBA==', media_type: mediaType, words: [{ text: 'Read', start: 0, end: 0.1 }],
    }));
    const clip = await provider().synthesize('Read', options(id, 'nadine'));
    expect(posts()).toEqual([{ model: id, voice: 'nadine', input: 'Read', response_format: 'pcm', timestamp_granularities: ['word'] }]);
    expect(clip).toEqual({ audio: 'pcm', samples: new Uint8Array([1, 2, 3, 4]), sampleRate,
      timestamps: [{ charStart: 0, charEnd: 4, start: 0, end: 0.1 }] });
  });

  it('requires a complete rate for unexpected PCM and falls back to the HeyGen rate on its PCM route (#941)', async () => {
    const id = 'heygen/heygen-voice-1';
    const { provider } = fixture([model(), model(id, ['sarah'], ['pcm'])], () =>
      new Response(Uint8Array.of(0, 1), { headers: { 'Content-Type': 'audio/pcm;rate=44.1kHz' } }));
    await expect(provider().synthesize('Read', options())).rejects.toMatchObject({ kind: 'decode-failed' });
    await expect(provider().synthesize('Read', options(id))).resolves.toMatchObject({ audio: 'pcm', sampleRate: 44_100 });
  });

  it('accepts raw audio in place of timing JSON, honours signatures and keeps an undeclared MP3 encoded', async () => {
    const { provider, posts } = fixture([model(MODEL, ['sarah'], ['mp3'], true)], () =>
      new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'application/octet-stream' } }));
    expect(await provider().synthesize('Raw', options())).toMatchObject({ audio: 'encoded', mediaType: 'audio/mpeg' });
    expect(posts()).toHaveLength(1);
    const id = 'heygen/heygen-voice-1';
    const heygen = fixture([model(id, ['sarah'], ['pcm'])], () =>
      new Response(new Uint8Array([73, 68, 51, 4]), { headers: { 'Content-Type': 'audio/pcm' } }));
    expect(await heygen.provider().synthesize('Raw', options(id))).toMatchObject({ audio: 'encoded', mediaType: 'audio/mpeg' });
  });

  it('refuses error envelopes, bad audio, unrequested signed URLs and unlabelled surprise PCM without retrying', async () => {
    for (const reply of [
      new Response(null), new Response('<html>'), new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'audio/pcm' } }),
      Response.json({ error: { message: 'bad' } }), Response.json({ audio: 'not base64%' }),
      Response.json({ audio: '', media_type: 'audio/mpeg' }), Response.json({ url: 'https://other.example/file' }),
      Response.json({ audio: 'AA==', media_type: 'audio/pcm;rate=44100' }),
    ]) {
      const { provider, fetch } = fixture([model()], () => reply);
      await expect(provider().synthesize('Read', options())).rejects.toMatchObject({ kind: 'decode-failed', retriable: false });
      expect(fetch).toHaveBeenCalledTimes(2);
    }
  });
});
