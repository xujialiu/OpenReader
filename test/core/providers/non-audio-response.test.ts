import { describe, expect, it } from 'vitest';
import { createOpenAICompatibleProvider } from '../../../src/core/providers/openai-compatible';
import { kokoroAdapter } from '../../../src/core/providers/local/kokoro';
import { createMimoProvider } from '../../../src/core/providers/mimo';
import { createSpeechifyProvider } from '../../../src/core/providers/speechify';
import { pcm16ToWav } from '../../../src/core/wav';
import type { TTSProvider } from '../../../src/core/providers/types';

const JSON_ERROR = '{"error":{"message":"Insufficient balance"}}';
const providers: { name: string; create(fetch: typeof globalThis.fetch): TTSProvider }[] = [
  { name: 'OpenAI/Compatible speech', create: fetch => createOpenAICompatibleProvider({ id: 'compatible', label: 'Fixture', apiKey: '', baseURL: 'https://fixture.example', model: 'm', keyRequired: false, route: 'speech' }, { fetch }) },
  { name: 'Kokoro raw fallback', create: fetch => kokoroAdapter.create('https://fixture.example', {
    fetch: (url, init) => String(url).endsWith('/dev/captioned_speech') ? Promise.resolve(new Response('', { status: 404 })) : fetch(url, init),
  }) },
];
for (const fixture of providers) describe(fixture.name, () => {
  const speak = (response: () => Response) => fixture.create(async () => response()).synthesize('A sentence.', { voice: 'alloy', signal: new AbortController().signal });
  it.each([
    ['application/json', JSON_ERROR],
    ['text/html; charset=utf-8', '<html>Sign in</html>'],
    ['text/plain', 'quota exceeded'],
  ])('rejects a 200 %s reply rather than returning PCM', async (type, body) => {
    await expect(speak(() => new Response(body, { headers: { 'Content-Type': type } })))
      .rejects.toMatchObject({ name: 'SynthesisError', retriable: false });
  });
  it('preserves the server message in a JSON error answered with 200', async () => {
    await expect(speak(() => new Response(JSON_ERROR, { headers: { 'Content-Type': 'application/json' } })))
      .rejects.toThrow('Insufficient balance');
  });
  it.each([null, 'application/octet-stream', 'audio/pcm;rate=24000'])('keeps valid raw samples under %s', async type => {
    const result = await speak(() => new Response(new Uint8Array([0, 1, 0, 2]), { headers: type ? { 'Content-Type': type } : {} }));
    expect(result).toMatchObject({ audio: 'pcm', sampleRate: 24000, samples: new Uint8Array([0, 1, 0, 2]) });
  });
  it.each(['audio/pcm', 'application/octet-stream', null])('rejects a trailing half sample under %s (#595)', async type => {
    const response = () => new Response(Uint8Array.of(0, 64, 1), { headers: type ? { 'Content-Type': type } : {} });
    await expect(speak(response)).rejects.toMatchObject({ kind: 'decode-failed', retriable: false });
  });
  it.each([1, 2])('preserves one second of octet-stream PCM with %i channels (#939)', async channels => {
    const bytes = new Uint8Array(16000 * channels * 2);
    bytes.set([0, 64]);
    const type = `application/octet-stream;rate=16000;channels=${channels}`;
    const result = await speak(() => new Response(bytes, { headers: { 'Content-Type': type } }));
    expect(result).toMatchObject({ audio: 'pcm', sampleRate: 16000 });
    if (result.audio !== 'pcm') return;
    expect(result.samples.length).toBe(32000);
    expect(result.samples.slice(0, 2)).toEqual(Uint8Array.of(0, 64 / channels));
  });

  it('checks stereo frame length only after recognizing encoded octet-stream audio (#939)', async () => {
    const headers = { 'Content-Type': 'application/octet-stream;channels=2' };
    await expect(speak(() => new Response(Uint8Array.of(0, 64), { headers }))).rejects.toMatchObject({ kind: 'decode-failed' });
    await expect(speak(() => new Response(Uint8Array.of(0xff, 0xfb, 0x90, 0, 0), { headers })))
      .resolves.toMatchObject({ audio: 'encoded', mediaType: 'audio/mpeg' });
  });

  it('keeps one second of stereo PCM at one second in the mono Clip (#487)', async () => {
    const stereo = new Uint8Array(16000 * 4);
    stereo.set([0, 64, 0, 0]);
    const result = await speak(() => new Response(stereo, { headers: { 'Content-Type': 'audio/pcm;rate=16000;channels=2' } }));
    expect(result.audio).toBe('pcm');
    if (result.audio !== 'pcm') return;
    expect(result.samples.length / 2 / result.sampleRate).toBe(1);
    expect(result.samples.slice(0, 2)).toEqual(Uint8Array.of(0, 32));
  });
  // ADR 0027 and 0037: speakable text that comes back with no audio is an error, not silence (#235)
  it.each([
    ['a 200 with no body and no type', () => new Response(new Uint8Array(0), { status: 200 })],
    ['a 200 with no body under audio/pcm', () => new Response(new Uint8Array(0), { headers: { 'Content-Type': 'audio/pcm' } })],
    ['a 204', () => new Response(null, { status: 204 })],
  ])('refuses %s, which carried no audio', async (_name, response) => {
    await expect(speak(response)).rejects.toMatchObject({ name: 'SynthesisError', kind: 'unknown', retriable: false, message: expect.stringMatching(/no audio/) });
  });
  it('keeps the container signature authoritative when a PCM request receives encoded audio', async () => {
    const result = await speak(() => new Response(new Uint8Array([0x49, 0x44, 0x33, 4]), { headers: { 'Content-Type': 'audio/pcm' } }));
    expect(result).toMatchObject({ audio: 'encoded', mediaType: 'audio/mpeg' });
  });
  it.each(['audio/wav', 'audio/pcm', null])('rejects a header-only WAV under %s (#527)', async type => {
    const wav = pcm16ToWav(new Uint8Array(0), 24000);
    await expect(speak(() => new Response(wav, { headers: type ? { 'Content-Type': type } : {} })))
      .rejects.toMatchObject({ kind: 'decode-failed', retriable: false, message: expect.stringMatching(/no audio/) });
  });
  it.each([0, 2, 0xffffffff])('preserves WAV samples even with a declared data length of %i (#527)', async size => {
    const wav = pcm16ToWav(Uint8Array.of(0, 64), 24000);
    new DataView(wav.buffer).setUint32(40, size, true);
    await expect(speak(() => new Response(wav))).resolves.toMatchObject({ audio: 'encoded', mediaType: 'audio/wav', bytes: wav });
  });
});

it('rejects a header-only WAV in a Base64 reply without blaming the encoding (#527)', async () => {
  const data = btoa(String.fromCharCode(...pcm16ToWav(new Uint8Array(0), 24000)));
  const cases: [TTSProvider, string][] = [
    [kokoroAdapter.create('https://fixture.invalid', { fetch: async () => Response.json({ audio: data }) }), 'af_bella'],
    [createMimoProvider('fixture', { fetch: async () => Response.json({ choices: [{ message: { audio: { data } } }] }) }), 'Mia'],
    [createSpeechifyProvider({ apiKey: 'fixture' }, { fetch: async () => Response.json({ audio_format: 'wav', audio_data: data }) }), 'en-US/george'],
  ];
  for (const [provider, voice] of cases) {
    await expect(provider.synthesize('One.', { voice, signal: new AbortController().signal }), provider.id)
      .rejects.toMatchObject({ kind: 'decode-failed', retriable: false, message: expect.stringMatching(/no audio/) });
  }
});
