import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeOpenRouterVoice, loadOpenRouterModels, OPENROUTER_URL, openRouterVoiceId } from '../../../src/core/providers/openrouter';
import { endpoint, fixture, MODEL, MODELS, model, options, PRICES } from './openrouter-fixture';

afterEach(() => vi.useRealTimers());

describe('public OpenRouter Model discovery', () => {
  it('only admits routable speech, including new Models, with no prompt-driven exceptions', async () => {
    const rows = [
      model('bytedance-seed/seed-audio-1-0'), model('bytedance-seed/seed-audio-1-5'), model('qwen/qwen-audio-3.1-tts-next'),
      model('qwen/qwen-audio-3.1-tts-next:free'), model('vendor/new-tts'), model('vendor/new-tts'),
      model('unknown/no-speakers', []), model('vendor/no-rate', ['a'], ['pcm']), model('vendor/invalid', ['a'], ['aac']),
      model('fish-audio/s3-pro', []), model('assemblyai/assemblyai-tts-1', []), model('heygen/heygen-voice-1', [], ['pcm']),
      model('not a model'), null, {}, { id: 'vendor/empty', endpoints: [null] },
      { ...model('vendor/image'), input_modalities: [{ type: 'image' }] },
      { ...model('vendor/music'), output_modalities: [{ type: 'music' }] },
      { ...model('vendor/phantom'), endpoints: [endpoint('other', [], ['mp3'])] },
      { ...model('fish-audio/other', []), endpoints: [endpoint('speechify', [])] },
    ];
    const { fetch } = fixture(rows, () => Response.json({ data: [] }));
    expect(OPENROUTER_URL).toBe('https://openrouter.ai');
    expect((await loadOpenRouterModels(fetch)).map(item => item.id)).toEqual([
      'assemblyai/assemblyai-tts-1', 'fish-audio/s3-pro', 'heygen/heygen-voice-1', 'vendor/new-tts',
    ]);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([MODELS, PRICES]);
    for (const [, init] of fetch.mock.calls) {
      expect(init).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'error', headers: {} });
    }
  });

  it('uses exact variant prices, puts free first and never infers free from a name or partial rates', async () => {
    const rows = [
      { ...model('a/one'), name: 'Alpha' }, { ...model('a/one:free'), name: 'Alpha Free (free)' },
      { ...model('b/two'), name: 'Bravo' }, model('c/three:free'), model('d/four'), model('e/five'),
      { ...model('f/six'), name: 'Free speech' }, model('g/seven'), model('h/eight'),
    ];
    const prices = [
      { id: 'a/one', pricing: { prompt: '0', completion: '0.09' } },
      { id: 'b/two', pricing: { prompt: 0, completion: '0.0', discount: 0.2 } },
      { id: 'd/four', pricing: { prompt: 0 } },
      { id: 'e/five', pricing: { prompt: -1, completion: 0 } },
      { id: 'f/six', pricing: { prompt: ' ', completion: '0' } },
      { id: 'g/seven', pricing: { prompt: 0, completion: 0, audio: '1' } },
      { id: 'h/eight:free', pricing: { prompt: 0, completion: 0 } },
    ];
    const { fetch } = fixture(rows, () => Response.json({ data: prices }));
    expect(await loadOpenRouterModels(fetch)).toEqual([
      { id: 'a/one:free', label: 'Alpha:free' }, { id: 'b/two', label: 'Bravo — free' },
      { id: 'c/three:free', label: 'c/three:free' }, { id: 'a/one', label: 'Alpha — paid' },
      { id: 'd/four', label: 'd/four' }, { id: 'e/five', label: 'e/five' },
      { id: 'f/six', label: 'Free speech' }, { id: 'g/seven', label: 'g/seven — paid' },
      { id: 'h/eight', label: 'h/eight' },
    ]);
  });

  it('bounds both body reads, releases the failed load, and keeps a list with unavailable pricing', async () => {
    vi.useFakeTimers();
    const stalled = () => new Response(new ReadableStream());
    const { fetch } = fixture([model('a/tts'), model('z/tts:free')], stalled);
    fetch.mockResolvedValueOnce(stalled());
    const failure = expect(loadOpenRouterModels(fetch)).rejects.toMatchObject({ kind: 'network', message: expect.stringMatching(/timed out/) });
    await vi.advanceTimersByTimeAsync(8000);
    await failure;
    expect(fetch.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
    const retry = loadOpenRouterModels(fetch);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await retry).toEqual([{ id: 'z/tts:free', label: 'z/tts:free' }, { id: 'a/tts', label: 'a/tts' }]);
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('refuses an empty catalogue, unreadable JSON and failed discovery without poisoning a retry', async () => {
    for (const response of [Response.json({ data: [] }), Response.json({}), new Response('<html>'), new Response(null, { status: 503 })]) {
      const { fetch } = fixture([model()], () => new Response(null, { status: 503 }));
      fetch.mockResolvedValueOnce(response);
      await expect(loadOpenRouterModels(fetch)).rejects.toMatchObject({ name: 'SynthesisError' });
      await expect(loadOpenRouterModels(fetch)).resolves.toEqual([{ id: MODEL, label: MODEL }]);
    }
  });
});

describe('one OpenRouter Model at a time', () => {
  it('round trips a collision-free Model and speaker, including the omitted voice and a literal default', () => {
    for (const voice of ['sarah', '', 'default', 'speaker/"A"#1: B', '南风']) {
      const id = openRouterVoiceId('vendor/speech:free', voice);
      expect(id).toBe(JSON.stringify(['vendor/speech:free', voice]));
      expect(decodeOpenRouterVoice(id)).toEqual({ model: 'vendor/speech:free', voice });
    }
    for (const id of ['', 'sarah', 'null', '{}', '["x/y"]', '["x/y",null]', '["","voice"]', '["x/y","z",0]', '["bad","v"]']) {
      expect(decodeOpenRouterVoice(id)).toBeNull();
    }
  });

  it('does no work with no configured Model and offers only the exact chosen variant', async () => {
    const { provider, fetch } = fixture([model('x/y:free', ['sarah', 'sarah']), model('x/y', ['eve'])]);
    expect(await provider({ model: '' }).listVoices()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expect(await provider({ model: 'x/y:free', apiKey: '' }).listVoices()).toEqual([
      { id: openRouterVoiceId('x/y:free', 'sarah'), label: 'sarah', locale: 'mul' },
    ]);
    expect(fetch).toHaveBeenCalledOnce();
    await expect(provider({ model: 'x/missing' }).listVoices()).rejects.toThrow(/no longer lists/);
  });

  it('uses published language hints and preserves the advertised speaker IDs', async () => {
    const cases = [
      ['microsoft/mai-voice-2.1', 'pt-BR-Luana:MAI-Voice-2.1', 'pt-BR'],
      ['hexgrad/kokoro-82m', 'pf_dora', 'pt-BR'], ['deepgram/aura-2', 'aura-2-agathe-fr', 'fr'],
      ['mistralai/voxtral-mini-tts-2603', 'gb_jane_neutral', 'en-GB'],
      ['qwen/qwen-audio-3.1-tts-flash', 'qwen-audio-3.1-tts-flash-aurora_pt_br', 'pt-BR'],
      ['minimax/speech-2.8-hd', 'English_expressive_narrator', 'en'],
      ['other/new', 'plain', 'mul'], ['other/single', 'one', 'en-CA'],
    ];
    const { provider } = fixture(cases.map(([id, speaker]) => ({
      id, ...endpoint('test', [speaker], ['mp3'], false, speaker === 'one' ? ['en-CA'] : ['fr', 'es']),
    })));
    for (const [id, speaker, locale] of cases) {
      expect(await provider({ model: id }).listVoices()).toEqual([{ id: openRouterVoiceId(id, speaker), label: speaker, locale }]);
    }
  });

  it('keeps Default voice separate and restricts an omitted speaker to a documented adapter', async () => {
    const { provider, posts } = fixture([{
      ...model(MODEL, []),
      endpoints: [endpoint('unexpected', ['default']), endpoint('speechify', [])],
    }]);
    const p = provider();
    expect((await p.listVoices()).map(item => item.label)).toEqual(['default', 'Default voice']);
    for (const speaker of ['default', '']) await p.synthesize('Read', options(MODEL, speaker));
    expect(posts()).toEqual([
      { model: MODEL, input: 'Read', response_format: 'mp3', voice: 'default', provider: { only: ['unexpected'] } },
      { model: MODEL, input: 'Read', response_format: 'mp3', provider: { only: ['speechify'] } },
    ]);
  });
});
