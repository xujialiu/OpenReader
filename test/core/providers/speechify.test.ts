import { describe, expect, it, vi } from 'vitest';
import {
  MAX_INPUT_CHARS,
  MODEL_ENGLISH,
  MODEL_OTHER,
  OUTPUT_FORMAT,
  SPEECHIFY_API,
  RequestQueue,
  createSpeechifyProvider,
  decodeSpeechifyVoice,
  isSpeakable,
  modelForLocale,
  speechifyVoices,
  splitForSpeechify,
  type SpeechifyConfig,
  type SpeechifyDeps,
} from '../../../src/core/providers/speechify';
import { pcm16ToWav } from '../../../src/core/wav';
import { PCM_SAMPLE_RATE } from '../../../src/core/providers/audio';

const cfg: SpeechifyConfig = { apiKey: 'sk_test' };

/** Every wait is skipped in the tests; `waits` keeps what was asked for. */
let waits: number[] = [];
function provider(fetchImpl: unknown, over: Partial<SpeechifyConfig> = {}, deps: Partial<SpeechifyDeps> = {}) {
  return createSpeechifyProvider({ ...cfg, ...over }, { fetch: fetchImpl as typeof fetch, wait: async (ms) => void waits.push(ms), queue: new RequestQueue(), ...deps });
}

const controller = new AbortController();
const GEORGE = { voice: 'en-US/george', signal: controller.signal };
const AKARI = { voice: 'ja-JP/akari', signal: controller.signal };

/** A voice as `GET /v1/voices` lists it (measured 2026-09-09). */
const voice = (id: string, locale: string, display_name = id[0].toUpperCase() + id.slice(1), gender = 'male', models = locale.startsWith('en') ? ['simba-3.0', 'simba-3.2'] : ['simba-3.0']) => ({
  id,
  type: 'shared',
  display_name,
  gender,
  locale,
  models: models.map((name) => ({ name, languages: [{ locale, preview_audio: null }] })),
  preview_audio: 'https://vms.cdn.speechify.com/previews/x.mp3',
  avatar_image: '',
  tags: [],
});

const page = (voices: unknown[], next_cursor: string | null = null) => Response.json({ voices, next_cursor, has_more: next_cursor !== null });

/** A refusal in Speechify's shape. */
const refusal = (status: number, code: string, message: string, headers: Record<string, string> = {}) =>
  Response.json({ error: { code, message }, request_id: 'req' }, { status, headers });

/** The chunk list of a reply: `[value, start, end, start_time, end_time]` — offsets and milliseconds, as the API answers. */
type Chunk = [string, number, number, number, number];
const marks = (chunks: Chunk[]) => ({
  type: 'sentence',
  start: 0,
  end: chunks.at(-1)?.[2] ?? 0,
  start_time: chunks[0]?.[3] ?? 0,
  end_time: chunks.at(-1)?.[4] ?? 0,
  value: chunks.map((c) => c[0]).join(' '),
  chunks: chunks.map(([value, start, end, start_time, end_time]) => ({ type: 'word', value, start, end, start_time, end_time })),
});

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0x04]);
/** 16-bit signed little-endian mono samples, which is what `pcm_24000` answers with. */
const pcm = (samples: number) => new Uint8Array(samples * 2).fill(1);
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
/** A reply as the API answers it: base64 audio beside the speech marks, and the format it says it sent. */
const reply = (chunks: Chunk[], audio: Uint8Array = pcm(4), audio_format = 'pcm') =>
  Response.json({ audio_data: b64(audio), audio_format, billable_characters_count: 10, speech_marks: marks(chunks) });

const call = (fetchImpl: any, index = 0): { url: string; init: RequestInit & { headers: Record<string, string> }; body: any } => {
  const [url, init] = fetchImpl.mock.calls[index];
  return { url, init, body: init?.body ? JSON.parse(init.body as string) : undefined };
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('the voice table', () => {
  it('files every voice under its own locale, names it after its display name with the gender, and keeps the locale in the id', () => {
    const voices = speechifyVoices([voice('george', 'en-US'), voice('akari', 'ja-JP', 'Akari', 'female'), voice('chi-wan', 'yue-CN', 'Chi-Wai')]);
    expect(voices).toEqual([
      { id: 'en-US/george', label: 'George (male)', locale: 'en-US' },
      { id: 'ja-JP/akari', label: 'Akari (female)', locale: 'ja-JP' },
      { id: 'yue-CN/chi-wan', label: 'Chi-Wai (male)', locale: 'yue-CN' },
    ]);
  });

  // Five display names are carried by two voices each (measured 2026-09-09: Cristiane, Dominic, Edmund, Geffen, Harper)
  it('appends the id where two voices share a display name and gender', () => {
    const voices = speechifyVoices([voice('dominic', 'en-US', 'Dominic'), voice('dominic_32', 'en-US', 'Dominic'), voice('harper', 'en-US', 'Harper', 'female'), voice('harper_m', 'en-GB', 'Harper', 'male')]);
    expect(voices.map((v) => v.label)).toEqual(['Dominic (male, dominic)', 'Dominic (male, dominic_32)', 'Harper (female)', 'Harper (male)']);
  });

  it('names a voice by its id without a display name, leaves the gender out when it is not given, and skips an entry without an id', () => {
    const voices = speechifyVoices([{ id: 'x1', locale: 'fr-FR' }, { id: 'x2', locale: 'fr-FR', display_name: 'Deux', gender: 'not_specified' }, { locale: 'fr-FR', display_name: 'Nobody' }, { id: '', locale: 'fr-FR' }]);
    expect(voices).toEqual([
      { id: 'fr-FR/x1', label: 'x1', locale: 'fr-FR' },
      { id: 'fr-FR/x2', label: 'Deux', locale: 'fr-FR' },
    ]);
  });

  it('files a voice without a locale under the multilingual group', () => {
    expect(speechifyVoices([{ id: 'x', display_name: 'X' }])).toEqual([{ id: 'mul/x', label: 'X', locale: 'mul' }]);
  });

  it('decodes a voice id into its locale and Speechify id, and nothing else', () => {
    expect(decodeSpeechifyVoice('en-US/george')).toEqual({ locale: 'en-US', id: 'george' });
    expect(decodeSpeechifyVoice('yue-CN/chi-wan')).toEqual({ locale: 'yue-CN', id: 'chi-wan' });
    expect(decodeSpeechifyVoice('mul/x')).toEqual({ locale: 'mul', id: 'x' });
    expect(decodeSpeechifyVoice('george')).toBeNull();
    expect(decodeSpeechifyVoice('en-US/')).toBeNull();
    expect(decodeSpeechifyVoice('/george')).toBeNull();
    expect(decodeSpeechifyVoice('not a locale/george')).toBeNull();
  });

  // The API's own recommendation: simba-3.2 for English, simba-3.0 for every other language (its models list, 2026-09-09)
  it('runs English voices on the English model and every other on the multilingual one', () => {
    expect(modelForLocale('en-US')).toBe(MODEL_ENGLISH);
    expect(modelForLocale('en-GB')).toBe(MODEL_ENGLISH);
    expect(modelForLocale('en')).toBe(MODEL_ENGLISH);
    expect(modelForLocale('ja-JP')).toBe(MODEL_OTHER);
    expect(modelForLocale('et-EE')).toBe(MODEL_OTHER);
    expect(modelForLocale('mul')).toBe(MODEL_OTHER);
  });
});

describe('what is sent', () => {
  it('knows text with no letter and no digit, which Speechify answers with a 502 after a minute', () => {
    expect(isSpeakable('* * *')).toBe(false);
    expect(isSpeakable('— · —')).toBe(false);
    expect(isSpeakable('   ')).toBe(false);
    expect(isSpeakable('')).toBe(false);
    expect(isSpeakable('1.')).toBe(true);
    expect(isSpeakable('§ 2')).toBe(true);
    expect(isSpeakable('文献')).toBe(true);
    expect(isSpeakable('Hi')).toBe(true);
  });

  it('splits an utterance over the cap at the last sentence end before it, else the last space, else the cap', () => {
    const sentence = 'A sentence that ends here. ';
    const text = sentence.repeat(100); // 2,700 characters
    const pieces = splitForSpeechify(text);
    expect(pieces.length).toBe(2);
    expect(pieces[0].offset).toBe(0);
    expect(pieces[0].text.length).toBeLessThanOrEqual(MAX_INPUT_CHARS);
    expect(pieces[0].text.endsWith('here. ')).toBe(true);
    expect(pieces[1].offset).toBe(pieces[0].text.length);
    expect(pieces[0].text + pieces[1].text).toBe(text);
    const words = 'word '.repeat(500); // 2,500 characters, no sentence end
    const byWords = splitForSpeechify(words);
    expect(byWords[0].text.length).toBeLessThanOrEqual(MAX_INPUT_CHARS);
    expect(byWords[0].text.endsWith('word ')).toBe(true);
    const solid = 'x'.repeat(2001);
    expect(splitForSpeechify(solid).map((p) => p.text.length)).toEqual([2000, 1]);
    expect(splitForSpeechify('short')).toEqual([{ text: 'short', offset: 0 }]);
    expect(splitForSpeechify('x'.repeat(2000))).toHaveLength(1);
  });

  it.each([
    ['e\u0301', 1], ['か\u3099', 1], ['한'.normalize('NFD'), 1], ['क्\u200dष', 2],
    ['👩‍💻', 2], ['🇭🇰', 2], ['。\ufe0f', 1], ['\r\n', 1],
  ] as const)('keeps %j whole across the Speechify limit (#521)', (character, inside) => {
    const prefix = '甲'.repeat(MAX_INPUT_CHARS - inside);
    expect(splitForSpeechify(prefix + character + '乙')).toEqual([
      { text: prefix, offset: 0 },
      { text: character + '乙', offset: prefix.length },
    ]);
  });

  it('does not split even a preferred break inside a grapheme (#521)', () => {
    expect(splitForSpeechify('a。\ufe0fb', 3).map(p => p.text)).toEqual(['a。\ufe0f', 'b']);
    expect(() => splitForSpeechify('e\u0301', 1)).toThrow(/cannot fit one character/);
  });
});

describe('createSpeechifyProvider', () => {
  it('declares that it produces word timestamps', () => {
    expect(provider(vi.fn()).capabilities.wordTimestamps).toBe(true);
    expect(provider(vi.fn()).id).toBe('speechify');
  });

  describe('listVoices', () => {
    it('skips undecodable locales before disambiguating names and keeps a missing locale (#1052)', async () => {
      const p = provider(async () => page([
        voice('other', 'en_US', 'George'), voice('george', 'en-US'), { id: 'unknown' },
      ]));
      await expect(p.listVoices()).resolves.toEqual([
        { id: 'en-US/george', label: 'George (male)', locale: 'en-US' },
        { id: 'mul/unknown', label: 'unknown', locale: 'mul' },
      ]);
    });

    it('returns no Voices if every locale would make synthesis fail (#1052)', async () => {
      await expect(provider(async () => page([voice('george', 'not a locale')])).listVoices()).resolves.toEqual([]);
    });

    it('keeps Voices next to a null row (#796)', async () => {
      const p = provider(async () => page([null, voice('george', 'en-US')]));
      await expect(p.listVoices()).resolves.toEqual([{ id: 'en-US/george', label: 'George (male)', locale: 'en-US' }]);
    });

    it('lists every page with the key, following the cursor until has_more is false', async () => {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(page([voice('aadi', 'hi-IN'), voice('george', 'en-US')], 'eyJ'))
        .mockResolvedValueOnce(page([voice('zoe', 'fr-FR', 'Zoé', 'female')]));
      const voices = await provider(fetchImpl).listVoices({ signal: controller.signal });
      expect(call(fetchImpl, 0).url).toBe(`${SPEECHIFY_API}/v1/voices?limit=200`);
      expect(call(fetchImpl, 0).init.headers.Authorization).toBe('Bearer sk_test');
      expect(call(fetchImpl, 0).init.signal).toBe(controller.signal);
      expect(call(fetchImpl, 1).url).toBe(`${SPEECHIFY_API}/v1/voices?limit=200&cursor=eyJ`);
      expect(voices.map((v) => v.id)).toEqual(['hi-IN/aadi', 'en-US/george', 'fr-FR/zoe']);
      expect(voices[2].label).toBe('Zoé (female)');
    });

    it('refuses before any request without a key', async () => {
      const fetchImpl = vi.fn();
      await expect(provider(fetchImpl, { apiKey: '' }).listVoices()).rejects.toMatchObject({ kind: 'no-key' });
      await expect(provider(fetchImpl, { apiKey: '  ' }).listVoices()).rejects.toMatchObject({ kind: 'no-key' });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('reports a 401 as auth, quoting the server', async () => {
      const fetchImpl = vi.fn(async () => refusal(401, 'unauthorized', 'Unauthorized'));
      await expect(provider(fetchImpl).listVoices()).rejects.toMatchObject({ kind: 'auth', message: /rejected the API key \(401\).*Unauthorized/ });
    });

    it('reports an unreachable server as network', async () => {
      const fetchImpl = vi.fn(async () => {
        throw new TypeError('NetworkError');
      });
      await expect(provider(fetchImpl).listVoices()).rejects.toMatchObject({ kind: 'network', message: /api\.speechify\.ai/ });
    });

    it('reports a reply that is not a voice list as an error, never as an empty catalog', async () => {
      await expect(provider(vi.fn(async () => new Response('<html>', { status: 200 }))).listVoices()).rejects.toMatchObject({ kind: 'unknown' });
      await expect(provider(vi.fn(async () => Response.json({ voices: 'x' }))).listVoices()).rejects.toMatchObject({ kind: 'unknown' });
      await expect(provider(vi.fn(async () => Response.json([]))).listVoices()).rejects.toMatchObject({ kind: 'unknown' });
    });

    // The list routes share the plan's one-request-at-a-time cap with synthesis (measured 2026-09-09)
    it('waits out a 429 on a page and asks again', async () => {
      waits = [];
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(refusal(429, 'concurrency_limit_reached', 'Concurrency limit exceeded', { 'Retry-After': '2' }))
        .mockResolvedValueOnce(page([voice('george', 'en-US')]));
      const voices = await provider(fetchImpl).listVoices();
      expect(voices).toHaveLength(1);
      expect(waits).toEqual([2000]);
    });
  });

  describe('synthesize', () => {
    it('posts the text with the English model, the voice\'s language and the PCM format, and takes the samples', async () => {
      const fetchImpl = vi.fn(async () => reply([['Hello', 0, 5, 43, 213], ['there', 6, 11, 299, 469]]));
      const result = await provider(fetchImpl).synthesize('Hello there', GEORGE);
      const { url, init, body } = call(fetchImpl);
      expect(url).toBe(`${SPEECHIFY_API}/v1/audio/speech`);
      expect(init.method).toBe('POST');
      expect(init.headers.Authorization).toBe('Bearer sk_test');
      expect(init.headers['Content-Type']).toBe('application/json');
      expect(init.signal).toBe(controller.signal);
      // PCM on the short path too, where the plugin asked for mp3_24000_64: the
      // bytes it saved were an encoder's padding at every sentence boundary
      expect(body).toEqual({ input: 'Hello there', voice_id: 'george', model: MODEL_ENGLISH, language: 'en-US', audio_format: 'pcm', output_format: OUTPUT_FORMAT });
      expect(OUTPUT_FORMAT).toBe('pcm_24000');
      expect(result).toMatchObject({ audio: 'pcm', samples: pcm(4), sampleRate: PCM_SAMPLE_RATE });
      expect(result.timestamps).toEqual([
        { start: 0.043, end: 0.213, charStart: 0, charEnd: 5 },
        { start: 0.299, end: 0.469, charStart: 6, charEnd: 11 },
      ]);
      // The debug line names the model: the proof of the routing in a live run
      expect(result.note).toBe(MODEL_ENGLISH);
    });

    it('keeps both times when the first decimal is fullwidth (#806)', async () => {
      const fetch = vi.fn(async () => reply([
        ['3.14', 0, 4, 0, 100], ['3.14', 5, 9, 100, 200],
      ], pcm(4800)));
      const clip = await provider(fetch).synthesize('３．１４ 3.14', GEORGE);
      expect(call(fetch).body.input).toBe('３．１４ 3.14');
      expect(clip.timestamps).toEqual([
        { start: 0, end: 0.1, charStart: 0, charEnd: 4 },
        { start: 0.1, end: 0.2, charStart: 5, charEnd: 9 },
      ]);
    });

    it('keeps the first do in don’t and the next do at its own time (#601)', async () => {
      const fetch = vi.fn(async () => reply([
        ['I', 0, 1, 0, 100], ['do', 2, 4, 100, 200], ["n't", 4, 7, 200, 300],
        ['do', 8, 10, 300, 400], ['that', 11, 15, 400, 500],
      ], pcm(12000)));
      const clip = await provider(fetch).synthesize('I don’t do that.', GEORGE);
      expect(clip.timestamps).toEqual([
        { start: 0, end: 0.1, charStart: 0, charEnd: 1 },
        { start: 0.1, end: 0.2, charStart: 2, charEnd: 4 },
        { start: 0.2, end: 0.3, charStart: 4, charEnd: 7 },
        { start: 0.3, end: 0.4, charStart: 8, charEnd: 10 },
        { start: 0.4, end: 0.5, charStart: 11, charEnd: 15 },
      ]);
    });

    it('runs a voice of another language on the multilingual model, with that language', async () => {
      const fetchImpl = vi.fn(async () => reply([['文献', 0, 2, 0, 400]]));
      const result = await provider(fetchImpl).synthesize('文献', AKARI);
      expect(call(fetchImpl).body).toMatchObject({ voice_id: 'akari', model: MODEL_OTHER, language: 'ja-JP' });
      expect(result.note).toBe(MODEL_OTHER);
    });

    it('sends no language for a voice in the multilingual group', async () => {
      const fetchImpl = vi.fn(async () => reply([]));
      await provider(fetchImpl).synthesize('Hi', { ...GEORGE, voice: 'mul/x' });
      expect(call(fetchImpl).body).not.toHaveProperty('language');
      expect(call(fetchImpl).body.model).toBe(MODEL_OTHER);
    });

    // Measured 2026-09-09: after every full-width punctuation mark the offsets are one further off, the values right
    it('aligns the words by their text, never by the offsets the reply claims', async () => {
      const text = '第一句话。第二句话，有逗号。';
      const fetchImpl = vi.fn(async () =>
        reply([
          ['第', 0, 1, 0, 213],
          ['一句', 1, 3, 213, 597],
          ['话', 3, 4, 597, 768],
          ['。', 4, 5, 768, 1024],
          ['第', 6, 7, 1024, 1195],
          ['二句话', 7, 10, 1195, 1664],
          ['，', 10, 11, 1664, 1877],
          ['有', 11, 12, 1877, 2048],
          ['逗号', 12, 14, 2048, 2347],
          ['。.', 14, 16, 2347, 2560],
        ]),
      );
      const result = await provider(fetchImpl).synthesize(text, AKARI);
      // A punctuation chunk extends the word before it (issue #86): the
      // pause after 话 is 话's, and "。." — the normalizer's, not the text's —
      // is 逗号's, never a span of its own
      expect(result.timestamps).toEqual([
        { start: 0, end: 0.213, charStart: 0, charEnd: 1 },
        { start: 0.213, end: 0.597, charStart: 1, charEnd: 3 },
        { start: 0.597, end: 1.024, charStart: 3, charEnd: 4 },
        { start: 1.024, end: 1.195, charStart: 5, charEnd: 6 },
        { start: 1.195, end: 1.877, charStart: 6, charEnd: 9 },
        { start: 1.877, end: 2.048, charStart: 10, charEnd: 11 },
        { start: 2.048, end: 2.56, charStart: 11, charEnd: 13 },
      ]);
    });

    it('places lowercase Greek words ending in final sigma on uppercase Speech Text (#490)', async () => {
      const fetchImpl = async () => reply([['οδος', 0, 4, 0, 200], ['ας', 5, 7, 200, 400]], pcm(12000));
      const result = await provider(fetchImpl).synthesize('ΟΔΟΣ ΑΣ', { ...GEORGE, voice: 'el-GR/fixture' });
      expect(result.timestamps).toEqual([
        { start: 0, end: 0.2, charStart: 0, charEnd: 4 },
        { start: 0.2, end: 0.4, charStart: 5, charEnd: 7 },
      ]);
    });

    it('matches the visible words while preserving soft hyphens in Speech Text (#493)', async () => {
      const text = 'co\u00adoperate co\u00adordinate';
      const fetchImpl = vi.fn(async () => reply([['cooperate', 0, 9, 0, 200], ['coordinate', 10, 20, 200, 400]], pcm(12000)));
      const result = await provider(fetchImpl).synthesize(text, GEORGE);
      expect(call(fetchImpl).body.input).toBe(text);
      expect(result.timestamps).toEqual([
        { start: 0, end: 0.2, charStart: 0, charEnd: 10 },
        { start: 0.2, end: 0.4, charStart: 11, charEnd: 22 },
      ]);
    });

    it('places composed Hangul words on their decomposed original syllables (#497)', async () => {
      const fetchImpl = async () => reply([['한글', 0, 2, 0, 200], ['문서', 3, 5, 200, 400]], pcm(12000));
      const result = await provider(fetchImpl).synthesize('한글 문서'.normalize('NFD'), { ...GEORGE, voice: 'ko-KR/fixture' });
      expect(result.timestamps).toEqual([
        { start: 0, end: 0.2, charStart: 0, charEnd: 6 },
        { start: 0.2, end: 0.4, charStart: 7, charEnd: 12 },
      ]);
    });

    it('omits the timestamps, with a note, when the reply carries no chunks — the English model given another language', async () => {
      const fetchImpl = vi.fn(async () => reply([]));
      const result = await provider(fetchImpl).synthesize('文献', GEORGE);
      expect('timestamps' in result).toBe(false);
      expect(result.note).toMatch(/simba-3\.2.*no word timings/);
    });

    it('takes a reply without speech marks at all, or with unusable chunks, the same way', async () => {
      const fetchImpl = vi.fn(async () => Response.json({ audio_data: b64(pcm(2)), audio_format: 'pcm' }));
      const result = await provider(fetchImpl).synthesize('Hi', GEORGE);
      expect('timestamps' in result).toBe(false);
      const odd = vi.fn(async () => Response.json({ audio_data: b64(pcm(2)), audio_format: 'pcm', speech_marks: { chunks: [{ value: 'Hi', start_time: 'x' }, { start_time: 0, end_time: 5 }] } }));
      expect('timestamps' in (await provider(odd).synthesize('Hi', GEORGE))).toBe(false);
    });

    it('recognizes a WAV declared as PCM and keeps its Word Timings (#1058)', async () => {
      const wav = pcm16ToWav(pcm(1600), 16000);
      const p = provider(async () => reply([['Hi', 0, 2, 0, 100]], wav));
      await expect(p.synthesize('Hi', GEORGE)).resolves.toMatchObject({
        audio: 'encoded', mediaType: 'audio/wav', bytes: wav,
        timestamps: [{ charStart: 0, charEnd: 2, start: 0, end: 0.1 }],
      });
    });

    it('rejects a header-only WAV even if declared as PCM (#1058)', async () => {
      const p = provider(async () => reply([], pcm16ToWav(pcm(0), 24000)));
      await expect(p.synthesize('Hi', GEORGE)).rejects.toMatchObject({ kind: 'decode-failed', retriable: false });
    });

    it('does not join an encoded first piece to raw samples (#1058)', async () => {
      const fetch = vi.fn().mockResolvedValueOnce(reply([], pcm16ToWav(pcm(1), 24000))).mockResolvedValueOnce(reply([]));
      await expect(provider(fetch).synthesize('a'.repeat(MAX_INPUT_CHARS + 1), GEORGE))
        .rejects.toMatchObject({ retriable: false, message: expect.stringContaining('audio/wav') });
      expect(fetch).toHaveBeenCalledOnce();
    });

    it('keeps raw PCM whose first sample resembles an MP3 frame (#1058)', async () => {
      const samples = Uint8Array.of(0xff, 0xfb, 0x90, 1);
      await expect(provider(async () => reply([], samples)).synthesize('Hi', GEORGE))
        .resolves.toMatchObject({ audio: 'pcm', samples });
    });

    it('hands on bytes of any other format the reply names, typed as that format', async () => {
      const ogg = vi.fn(async () => reply([], new Uint8Array([0x4f, 0x67, 0x67, 0x53]), 'ogg'));
      expect(await provider(ogg).synthesize('Hi', GEORGE)).toMatchObject({ audio: 'encoded', mediaType: 'audio/ogg' });
      const mp3 = vi.fn(async () => reply([], MP3, 'mp3'));
      expect(await provider(mp3).synthesize('Hi', GEORGE)).toMatchObject({ audio: 'encoded', mediaType: 'audio/mpeg', bytes: MP3 });
      // Speechify's own WAV declares 26 bytes of data whatever it holds
      // (measured 2026-09-09), which is the decoder's problem and core/wav.ts's,
      // not something to be guessed at here
      const wav = vi.fn(async () => reply([], new Uint8Array([0x52, 0x49, 0x46, 0x46]), 'wav'));
      expect(await provider(wav).synthesize('Hi', GEORGE)).toMatchObject({ audio: 'encoded', mediaType: 'audio/wav' });
      const unnamed = vi.fn(async () => reply([], MP3, ''));
      expect(await provider(unnamed).synthesize('Hi', GEORGE)).toMatchObject({ audio: 'encoded', mediaType: 'audio/mpeg' });
    });

    it('answers no samples at all for text with no letter and no digit, without a request: that plays as a pause', async () => {
      const fetchImpl = vi.fn();
      const result = await provider(fetchImpl).synthesize('* * *', GEORGE);
      expect(result).toEqual({ audio: 'pcm', samples: new Uint8Array(0), sampleRate: PCM_SAMPLE_RATE, note: 'no speakable text' });
      expect('timestamps' in result).toBe(false);
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('refuses a voice id it does not know before any request', async () => {
      const fetchImpl = vi.fn();
      await expect(provider(fetchImpl).synthesize('Hi', { ...GEORGE, voice: 'george' })).rejects.toMatchObject({ kind: 'unknown', message: /george/ });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('refuses without the key before any request', async () => {
      const fetchImpl = vi.fn();
      await expect(provider(fetchImpl, { apiKey: '' }).synthesize('Hi', GEORGE)).rejects.toMatchObject({ kind: 'no-key' });
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('quotes the server\'s reason on a refusal, and types the status', async () => {
      const bad = (status: number, code: string, message: string) => provider(vi.fn(async () => refusal(status, code, message))).synthesize('Hi', GEORGE);
      await expect(bad(400, 'validation_failed', 'validation failed:\nField input must not exceed 2000 characters')).rejects.toMatchObject({
        kind: 'unknown',
        message: /400.*must not exceed 2000 characters/,
      });
      await expect(bad(404, 'voice_not_found', 'Voice not found. List the voices available to your workspace with GET /v1/voices.')).rejects.toMatchObject({ kind: 'unknown', message: /404.*Voice not found/ });
      await expect(bad(401, 'unauthorized', 'Unauthorized')).rejects.toMatchObject({ kind: 'auth', message: /Speechify rejected the API key \(401\)/ });
      await expect(bad(403, 'forbidden', 'Forbidden')).rejects.toMatchObject({ kind: 'auth' });
      await expect(bad(402, 'payment_required', 'Payment required')).rejects.toMatchObject({ kind: 'quota' });
      // What the free plan's hard cap answers is not documented (2026-09-09): a code or message naming the allowance is read as quota
      await expect(bad(403, 'quota_exceeded', 'Monthly character allowance used up')).rejects.toMatchObject({ kind: 'quota', message: /allowance/ });
      await expect(bad(429, 'usage_limit_reached', 'Plan limit reached')).rejects.toMatchObject({ kind: 'quota' });
    });

    it('reports a refusal without a readable body by its status alone', async () => {
      await expect(provider(vi.fn(async () => new Response('<html>', { status: 503 }))).synthesize('Hi', GEORGE)).rejects.toMatchObject({ kind: 'unknown', message: /HTTP 503/ });
    });

    it('reports a reply without audio, one that is not JSON, or one whose audio is not base64 as an error', async () => {
      await expect(provider(vi.fn(async () => Response.json({ speech_marks: marks([]) }))).synthesize('Hi', GEORGE)).rejects.toMatchObject({ kind: 'unknown', message: /no audio/ });
      await expect(provider(vi.fn(async () => new Response('not json', { status: 200 }))).synthesize('Hi', GEORGE)).rejects.toMatchObject({ kind: 'unknown', message: /not JSON/ });
      await expect(provider(vi.fn(async () => Response.json({ audio_data: '@@@', audio_format: 'pcm' }))).synthesize('Hi', GEORGE)).rejects.toMatchObject({ kind: 'unknown', message: /base64/ });
    });

    it('reports an unreachable server as network', async () => {
      const fetchImpl = vi.fn(async () => {
        throw new TypeError('NetworkError');
      });
      await expect(provider(fetchImpl).synthesize('Hi', GEORGE)).rejects.toMatchObject({ kind: 'network' });
    });

    // The Free plan allows one request at a time and one per second; a 429 says how long to wait (measured 2026-09-09)
    it.each(['Monthly character allowance used up', 'Insufficient credits'])('stops after a 429 naming %s without a code (#921)', async message => {
      const fetch = vi.fn(async () => Response.json({ error: { message } }, { status: 429 }));
      await expect(provider(fetch).synthesize('Hi', GEORGE)).rejects.toMatchObject({ kind: 'quota', retriable: false });
      expect(fetch).toHaveBeenCalledOnce();
    });

    it.each([
      [undefined, 'Rate limit reached'], [undefined, 'Your plan allows 1 request per second'],
      ['rate_limited', 'Check your monthly character allowance'],
    ])('preserves a temporary 429 with code %s and message %s (#921)', async (code, message) => {
      const fetch = vi.fn().mockResolvedValueOnce(Response.json({ error: { code, message } }, { status: 429 }))
        .mockResolvedValueOnce(reply([]));
      await expect(provider(fetch).synthesize('Hi', GEORGE)).resolves.toMatchObject({ audio: 'pcm' });
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('waits what Retry-After says on a 429 and asks again, and the note counts the waits', async () => {
      waits = [];
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(refusal(429, 'concurrency_limit_reached', 'Concurrency limit exceeded', { 'Retry-After': '1' }))
        .mockResolvedValueOnce(refusal(429, 'rate_limited', 'Rate limit exceeded', { 'Retry-After': '3' }))
        .mockResolvedValueOnce(reply([['Hi', 0, 2, 0, 300]]));
      const result = await provider(fetchImpl).synthesize('Hi', GEORGE);
      expect(fetchImpl).toHaveBeenCalledTimes(3);
      expect(waits).toEqual([1000, 3000]);
      expect(result.note).toBe(`${MODEL_ENGLISH} after 2 rate-limit waits`);
    });

    it('waits a second without a Retry-After, never more than five with one, and gives up as rate-limit after three waits', async () => {
      waits = [];
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(refusal(429, 'rate_limited', 'Rate limit exceeded'))
        .mockResolvedValueOnce(refusal(429, 'rate_limited', 'Rate limit exceeded', { 'Retry-After': '60' }))
        .mockResolvedValueOnce(refusal(429, 'rate_limited', 'Rate limit exceeded', { 'Retry-After': '0' }))
        .mockResolvedValueOnce(refusal(429, 'rate_limited', 'Rate limit exceeded'));
      await expect(provider(fetchImpl).synthesize('Hi', GEORGE)).rejects.toMatchObject({ kind: 'rate-limit', message: /429.*Rate limit exceeded/ });
      expect(fetchImpl).toHaveBeenCalledTimes(4);
      expect(waits).toEqual([1000, 5000, 1000]);
    });

    it('retries a 5xx after the pause, and says so in the note', async () => {
      waits = [];
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(refusal(502, 'upstream_failure', 'Bad Gateway'))
        .mockResolvedValueOnce(reply([['Hi', 0, 2, 0, 300]]));
      const result = await provider(fetchImpl).synthesize('Hi', GEORGE);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(waits).toEqual([500]);
      expect(result.note).toBe(`${MODEL_ENGLISH} after a retry of HTTP 502`);
    });

    it('gives up after three tries in all, quoting the last refusal, and never retries a refusal below 500 (#237)', async () => {
      waits = [];
      const thrice = vi.fn()
        .mockResolvedValueOnce(refusal(502, 'upstream_failure', 'first'))
        .mockResolvedValueOnce(refusal(503, 'unavailable', 'second'))
        .mockResolvedValueOnce(refusal(500, 'internal', 'third'));
      await expect(provider(thrice).synthesize('Hi', GEORGE)).rejects.toMatchObject({ kind: 'unknown', retriable: false, message: /500.*third/ });
      expect(thrice).toHaveBeenCalledTimes(3);
      expect(waits).toEqual([500, 1000]);
      waits = [];
      const twice = vi.fn().mockResolvedValueOnce(refusal(502, 'upstream_failure', 'first')).mockResolvedValueOnce(refusal(503, 'unavailable', 'second')).mockResolvedValueOnce(reply([['Hi', 0, 2, 0, 300]]));
      expect((await provider(twice).synthesize('Hi', GEORGE)).note).toBe(`${MODEL_ENGLISH} after 2 retries of HTTP 502, 503`);
      const once = vi.fn(async () => refusal(400, 'validation_failed', 'bad'));
      await expect(provider(once).synthesize('Hi', GEORGE)).rejects.toMatchObject({ kind: 'unknown' });
      expect(once).toHaveBeenCalledTimes(1);
    });

    it('sends one request at a time: the second waits for the first reply, whoever asked first goes first', async () => {
      const first = deferred<Response>();
      const fetchImpl = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(reply([['Two', 0, 3, 0, 300]]));
      const p = provider(fetchImpl);
      const one = p.synthesize('One', GEORGE);
      const two = p.synthesize('Two', GEORGE);
      await new Promise((r) => setTimeout(r, 0));
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(call(fetchImpl, 0).body.input).toBe('One');
      first.resolve(reply([['One', 0, 3, 0, 300]]));
      await one;
      await two;
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(call(fetchImpl, 1).body.input).toBe('Two');
    });

    it.each(['speech', 'Voice list'])('holds the shared slot through the %s body read (#790)', async route => {
      const queue = new RequestQueue();
      const body = deferred<string>();
      const first = new Response();
      const read = vi.spyOn(first, 'text').mockReturnValue(body.promise);
      const fetch = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(reply([]));
      const abort = new AbortController();
      const firstProvider = provider(fetch, {}, { queue });
      const pending = route === 'speech'
        ? firstProvider.synthesize('One', { ...GEORGE, signal: abort.signal })
        : firstProvider.listVoices({ signal: abort.signal });
      const next = provider(fetch, {}, { queue }).synthesize('Two', GEORGE);
      await new Promise(resolve => setImmediate(resolve));
      expect(read).toHaveBeenCalledOnce();
      expect(fetch).toHaveBeenCalledOnce();
      if (route === 'speech') {
        body.resolve(await reply([]).text());
        await pending;
      } else {
        abort.abort();
        await expect(pending).rejects.toMatchObject({ retriable: false, message: /aborted/ });
      }
      await next;
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('shares the queue between instances, since a provider is built per call', async () => {
      const queue = new RequestQueue();
      const first = deferred<Response>();
      const fetchImpl = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(reply([]));
      const one = provider(fetchImpl, {}, { queue }).synthesize('One', GEORGE);
      const two = provider(fetchImpl, {}, { queue }).synthesize('Two', GEORGE);
      await new Promise((r) => setTimeout(r, 0));
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      first.resolve(reply([]));
      await Promise.all([one, two]);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    });

    it('sends as many at once as a download was allowed, and never more (#64)', async () => {
      const replies = [deferred<Response>(), deferred<Response>(), deferred<Response>()];
      const fetchImpl = vi.fn().mockReturnValueOnce(replies[0]!.promise).mockReturnValueOnce(replies[1]!.promise).mockReturnValueOnce(replies[2]!.promise);
      const p = provider(fetchImpl, { atOnce: 2 });
      const all = Promise.all(['One', 'Two', 'Three'].map((text) => p.synthesize(text, GEORGE)));
      await new Promise((r) => setTimeout(r, 0));
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      replies[0]!.resolve(reply([]));
      await new Promise((r) => setTimeout(r, 0));
      expect(fetchImpl).toHaveBeenCalledTimes(3);
      replies[1]!.resolve(reply([])); replies[2]!.resolve(reply([]));
      await all;
    });

    it('holds a reading\'s request, one at a time, until the download\'s are all back, and the download\'s behind it too (#64)', async () => {
      const queue = new RequestQueue();
      const replies = [deferred<Response>(), deferred<Response>()];
      const fetchImpl = vi.fn().mockReturnValueOnce(replies[0]!.promise).mockReturnValueOnce(replies[1]!.promise).mockImplementation(async () => reply([]));
      const download = provider(fetchImpl, { atOnce: 3, download: true }, { queue });
      const reading = provider(fetchImpl, {}, { queue });
      const first = [download.synthesize('D1', GEORGE), download.synthesize('D2', GEORGE)];
      const read = reading.synthesize('R', GEORGE);
      const later = download.synthesize('D3', GEORGE);
      await new Promise((r) => setTimeout(r, 0));
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      replies[0]!.resolve(reply([]));
      await new Promise((r) => setTimeout(r, 0));
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      replies[1]!.resolve(reply([]));
      await Promise.all([...first, read, later]);
      expect([2, 3].map((at) => call(fetchImpl, at).body.input)).toEqual(['R', 'D3']);
    });

    // A download at one sentence at a time has a reading's width, so the width cannot say which is which: the download says so.
    it('sends a reading\'s requests before the download\'s still waiting, in their own order, and never before one already out (#75)', async () => {
      const queue = new RequestQueue();
      const out = deferred<Response>();
      const fetchImpl = vi.fn().mockReturnValueOnce(out.promise).mockImplementation(async () => reply([]));
      const download = provider(fetchImpl, { atOnce: 1, download: true }, { queue });
      const reading = provider(fetchImpl, {}, { queue });
      const downloads = ['D1', 'D2', 'D3'].map((text) => download.synthesize(text, GEORGE));
      const reads = ['R1', 'R2'].map((text) => reading.synthesize(text, GEORGE));
      await new Promise((r) => setTimeout(r, 0));
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      out.resolve(reply([]));
      await Promise.all([...downloads, ...reads]);
      expect(fetchImpl.mock.calls.map((_, at) => call(fetchImpl, at).body.input)).toEqual(['D1', 'R1', 'R2', 'D2', 'D3']);
    });

    it.each(['headers', '503', '429'])('releases the active slot when cancelled during the %s wait (#914)', async phase => {
      const queue = new RequestQueue();
      const headers = deferred<Response>();
      const delay = deferred<void>();
      const wait = vi.fn(() => delay.promise);
      const fetch = vi.fn().mockReturnValueOnce(headers.promise).mockResolvedValueOnce(reply([]));
      const abort = new AbortController();
      const listing = provider(fetch, {}, { queue, wait }).listVoices({ signal: abort.signal }).catch(error => error);
      const reading = provider(fetch, {}, { queue }).synthesize('Read', GEORGE);
      if (phase !== 'headers') headers.resolve(new Response(null, { status: Number(phase) }));
      await new Promise(resolve => setImmediate(resolve));
      expect(wait).toHaveBeenCalledTimes(phase === 'headers' ? 0 : 1);
      expect(fetch).toHaveBeenCalledOnce();

      abort.abort();
      await new Promise(resolve => setImmediate(resolve));
      const started = fetch.mock.calls.length;
      if (phase === 'headers') headers.resolve(page([], 'next'));
      delay.resolve();
      await reading;
      expect(await listing).toMatchObject({ retriable: false, message: /aborted/ });
      expect(started).toBe(2);
      expect(call(fetch, 1).body.input).toBe('Read');
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('a cancelled Voice listing immediately releases a waiting Download slot (#798)', async () => {
      const queue = new RequestQueue();
      const first = deferred<Response>();
      const fetch = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(reply([]));
      const download = provider(fetch, { atOnce: 2, download: true }, { queue });
      const one = download.synthesize('One', GEORGE);
      const abort = new AbortController();
      const listing = provider(fetch, {}, { queue }).listVoices({ signal: abort.signal });
      const two = download.synthesize('Two', GEORGE);
      expect(fetch).toHaveBeenCalledOnce();
      abort.abort();
      const outcome = await Promise.race([listing.catch(error => error), new Promise(resolve => setImmediate(() => resolve('pending')))]);
      const started = fetch.mock.calls.length;
      first.resolve(reply([]));
      await Promise.all([one, two]);
      expect(outcome).toMatchObject({ retriable: false, message: /aborted/ });
      expect(started).toBe(2);
      expect(call(fetch, 1).body.input).toBe('Two');
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('drops a request whose signal was aborted while it waited, unsent, and goes on with the next', async () => {
      const first = deferred<Response>();
      const fetchImpl = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(reply([]));
      const p = provider(fetchImpl);
      const aborter = new AbortController();
      const one = p.synthesize('One', GEORGE);
      const two = p.synthesize('Two', { voice: GEORGE.voice, signal: aborter.signal });
      const three = p.synthesize('Three', GEORGE);
      aborter.abort();
      first.resolve(reply([]));
      await one;
      await expect(two).rejects.toMatchObject({ kind: 'unknown', message: /aborted/ });
      await three;
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(call(fetchImpl, 1).body.input).toBe('Three');
    });

    // The route takes 2,000 characters at most (400 "Field input must not exceed 2000 characters", 2026-09-09)
    it.each([
      [['AQ=='], 1],
      [['AQID'], 1],
      [['   ', 'AEA='], 1],
      [['AQ==', 'AEA='], 1],
      [['AQ==', 'Ag=='], 1],
      [['IAA=', 'AQ=='], 2],
    ] as const)('rejects incomplete PCM before joining %j (#515)', async (responses, requests) => {
      let index = 0;
      const fetch = vi.fn(async () => Response.json({ audio_format: 'pcm', audio_data: responses[index++] }));
      const text = responses.length === 1 ? 'a' : 'a'.repeat(MAX_INPUT_CHARS + 1);
      await expect(provider(fetch).synthesize(text, GEORGE)).rejects.toMatchObject({
        name: 'SynthesisError', retriable: false, message: expect.stringMatching(/no audio|incomplete PCM/i),
      });
      expect(fetch).toHaveBeenCalledTimes(requests);
    });

    it('reports no audio when a later piece is null (#793)', async () => {
      const fetch = vi.fn().mockResolvedValueOnce(reply([])).mockResolvedValueOnce(Response.json(null));
      await expect(provider(fetch).synthesize('a'.repeat(MAX_INPUT_CHARS + 1), GEORGE)).rejects.toMatchObject({
        name: 'SynthesisError', retriable: false, message: expect.stringContaining('no audio'),
      });
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('accepts complete PCM frames and odd-length encoded bytes (#515)', async () => {
      const fetch = vi.fn().mockResolvedValueOnce(reply([], Uint8Array.of(32, 0)))
        .mockResolvedValueOnce(reply([], Uint8Array.of(0, 64)));
      const result = await provider(fetch).synthesize('a'.repeat(MAX_INPUT_CHARS + 1), GEORGE);
      expect(result).toMatchObject({ audio: 'pcm', samples: Uint8Array.of(32, 0, 0, 64) });
      const bytes = Uint8Array.of(0x49, 0x44, 0x33, 4, 0);
      await expect(provider(async () => reply([], bytes, 'mp3')).synthesize('Hi', GEORGE))
        .resolves.toMatchObject({ audio: 'encoded', bytes });
    });

    it('sends no punctuation-only tail after a full request (#511)', async () => {
      const first = '甲'.repeat(MAX_INPUT_CHARS);
      const fetch = vi.fn(async (_url: string, init: RequestInit) => {
        const input = JSON.parse(String(init.body)).input;
        return input === first ? reply([]) : new Response(null, { status: 502 });
      });
      await expect(provider(fetch).synthesize(first + '。', AKARI)).resolves.toMatchObject({ audio: 'pcm', samples: pcm(4) });
      expect(fetch).toHaveBeenCalledOnce();
    });

    it('keeps character offsets but adds no audio for a punctuation-only piece (#511)', async () => {
      const separator = '_'.repeat(MAX_INPUT_CHARS);
      const first = '甲'.repeat(MAX_INPUT_CHARS);
      for (const prefix of ['', first]) {
        const fetch = vi.fn(async (_url: string, init: RequestInit) =>
          JSON.parse(String(init.body)).input === first ? reply([], pcm(24000)) : reply([['乙', 0, 1, 0, 100]], pcm(2400)));
        const result = await provider(fetch).synthesize(prefix + separator + '乙', AKARI);
        expect(fetch.mock.calls.map((_, i) => call(fetch, i).body.input)).toEqual(prefix ? [first, '乙'] : ['乙']);
        const start = prefix ? 1 : 0;
        const charStart = prefix.length + separator.length;
        expect(result.timestamps).toEqual([{ start, end: start + 0.1, charStart, charEnd: charStart + 1 }]);
      }
    });

    it('keeps a repeated word in the request that timed it when the first reply has no marks (#513)', async () => {
      const first = 'Go ' + '文'.repeat(MAX_INPUT_CHARS - 4) + ' ';
      const fetch = vi.fn().mockResolvedValueOnce(reply([], pcm(24000)))
        .mockResolvedValueOnce(reply([['Go', 0, 2, 100, 400]], pcm(12000)));
      const result = await provider(fetch).synthesize(first + 'Go.', GEORGE);
      expect(call(fetch, 1).body.input).toBe('Go.');
      expect(result.timestamps).toEqual([{ start: 1.1, end: 1.4, charStart: first.length, charEnd: first.length + 2 }]);
    });

    it('places both timed parts of a word split at the request limit (#513)', async () => {
      const first = 'a'.repeat(MAX_INPUT_CHARS);
      const fetch = vi.fn().mockResolvedValueOnce(reply([[first, 0, first.length, 0, 500]], pcm(24000)))
        .mockResolvedValueOnce(reply([['b', 0, 1, 100, 400]], pcm(12000)));
      const result = await provider(fetch).synthesize(first + 'b', GEORGE);
      expect(result.timestamps).toEqual([
        { start: 0, end: 0.5, charStart: 0, charEnd: first.length },
        { start: 1.1, end: 1.4, charStart: first.length, charEnd: first.length + 1 },
      ]);
    });

    it('splits an utterance over the cap, asks for PCM piece by piece, joins the samples and shifts the later words', async () => {
      const piece1 = 'First sentence. '.repeat(125); // 2,000 characters, the cap exactly
      const piece2 = 'Second sentence here.';
      const text = piece1 + piece2;
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(reply([['First', 0, 5, 0, 200]], pcm(24_000), 'pcm')) // one second of audio
        .mockResolvedValueOnce(reply([['Second', 0, 6, 100, 400]], pcm(12_000), 'pcm'));
      const result = await provider(fetchImpl).synthesize(text, GEORGE);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(call(fetchImpl, 0).body).toMatchObject({ input: piece1, audio_format: 'pcm', output_format: 'pcm_24000', model: MODEL_ENGLISH });
      expect(call(fetchImpl, 1).body).toMatchObject({ input: piece2 });
      // The pieces are carried as samples, not re-wrapped in a WAV: a result
      // that says its own rate needs no container, so the 26-byte `data` chunk
      // Speechify writes never has to be worked around
      expect(result).toMatchObject({ audio: 'pcm', sampleRate: 24_000 });
      expect(result.audio === 'pcm' && result.samples.length).toBe(72_000);
      expect(result.timestamps).toEqual([
        { start: 0, end: 0.2, charStart: 0, charEnd: 5 },
        { start: 1.1, end: 1.4, charStart: piece1.length, charEnd: piece1.length + 6 },
      ]);
      expect(result.note).toBe(`${MODEL_ENGLISH} in 2 pieces`);
    });

    // Two MP3s from two requests cannot be concatenated into one playable
    // stream, so this is the one place a format other than PCM is an error
    it('refuses a piece that did not come back as PCM instead of joining bytes of two kinds', async () => {
      const text = 'x '.repeat(1100);
      const fetchImpl = vi.fn(async () => reply([], MP3, 'mp3'));
      await expect(provider(fetchImpl).synthesize(text, GEORGE)).rejects.toMatchObject({ kind: 'unknown', message: /PCM/ });
    });
  });

  describe('checkSynthesis', () => {
    it('synthesizes two letters with the voice, through the same route, and discards the audio', async () => {
      const fetchImpl = vi.fn(async () => reply([['Hi', 0, 2, 0, 300]]));
      await expect(provider(fetchImpl).checkSynthesis!('hi-IN/aadi')).resolves.toBeUndefined();
      expect(call(fetchImpl).body).toMatchObject({ input: 'Hi', voice_id: 'aadi', model: MODEL_OTHER, language: 'hi-IN' });
    });

    it('rejects with the server\'s reason, so a connection check can show it', async () => {
      const fetchImpl = vi.fn(async () => refusal(402, 'payment_required', 'Payment required'));
      await expect(provider(fetchImpl).checkSynthesis!('en-US/george')).rejects.toMatchObject({ kind: 'quota' });
    });
  });
});

it('sends complete supplementary characters at the request limit (#440)', async () => {
  const prefix = '甲'.repeat(MAX_INPUT_CHARS - 1);
  const text = prefix + '𠮷乙。';
  const fetchImpl = vi.fn(async () => reply([]));
  await provider(fetchImpl).synthesize(text, AKARI);
  expect([call(fetchImpl, 0).body.input, call(fetchImpl, 1).body.input]).toEqual([prefix, '𠮷乙。']);
  expect(splitForSpeechify(text)[1].offset).toBe(prefix.length);
});

it('sends the final accent with its letter and keeps both code units in the timing (#521)', async () => {
  const prefix = '甲'.repeat(MAX_INPUT_CHARS - 1);
  const fetch = vi.fn().mockResolvedValueOnce(reply([], pcm(24000)))
    .mockResolvedValueOnce(reply([['é', 0, 1, 0, 100]], pcm(2400)));
  const result = await provider(fetch).synthesize(prefix + 'e\u0301', AKARI);
  expect(fetch.mock.calls.map((_, i) => call(fetch, i).body.input)).toEqual([prefix, 'e\u0301']);
  expect(result.timestamps).toEqual([{ start: 1, end: 1.1, charStart: prefix.length, charEnd: prefix.length + 2 }]);
});
