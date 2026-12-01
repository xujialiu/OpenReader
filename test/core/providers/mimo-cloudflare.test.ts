import { describe, expect, it, vi } from 'vitest';
import { createCloudflareProvider } from '../../../src/core/providers/cloudflare';
import { createMimoProvider } from '../../../src/core/providers/mimo';

const accountId = 'a'.repeat(32);
const config = { accountId, apiToken: 'cf-token' };
const request = (voice: string) => ({ voice, signal: new AbortController().signal });
const catalog = (...names: string[]) => Response.json({ success: true, result: names.map((name) => ({ name })) });
const aura1 = '@cf/deepgram/aura-1';
const aura2 = '@cf/deepgram/aura-2-en';
const spanish = '@cf/deepgram/aura-2-es';

describe('Xiaomi MiMo', () => {
  it('checks the preset Model without speaking, lists the eight named Voices, then sends assistant text for one WAV', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ data: [{ id: 'mimo-v2.5-tts' }] }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { audio: { data: 'UklGRg==' } } }] }));
    const provider = createMimoProvider('mi-key', { fetch });
    await provider.checkConnection!();
    const voices = await provider.listVoices();
    expect(voices.filter((v) => v.locale === 'zh-CN').map((v) => v.id)).toEqual(['冰糖', '茉莉', '苏打', '白桦']);
    expect(voices.filter((v) => v.locale === 'en').map((v) => v.id)).toEqual(['Mia', 'Chloe', 'Milo', 'Dean']);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0]![0])).toBe('https://api.xiaomimimo.com/v1/models');
    const clip = await provider.synthesize('你好。', request('冰糖'));
    expect(clip).toMatchObject({ audio: 'encoded', mediaType: 'audio/wav', bytes: Uint8Array.from([82, 73, 70, 70]) });
    expect(clip).not.toHaveProperty('timestamps');
    const [url, init] = fetch.mock.calls[1]!;
    expect(String(url)).toBe('https://api.xiaomimimo.com/v1/chat/completions');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer mi-key');
    expect(JSON.parse(String(init?.body))).toEqual({ model: 'mimo-v2.5-tts', messages: [{ role: 'assistant', content: '你好。' }], audio: { format: 'wav', voice: '冰糖' } });
  });
});

describe('Cloudflare Workers AI', () => {
  it('lists only available Aura Models and keeps the two Luna Voices distinct', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(catalog(aura1, aura2, spanish, '@cf/myshell-ai/melotts'))
      .mockResolvedValueOnce(catalog(aura1, '@cf/unknown/voice'));
    const provider = createCloudflareProvider(config, { fetch });
    const voices = await provider.listVoices();
    expect(voices).toHaveLength(62);
    expect(voices.filter((voice) => voice.id.endsWith('/luna')).map((voice) => voice.label).sort()).toEqual(['Luna · Aura 1', 'Luna · Aura 2']);
    const one = await provider.listVoices();
    expect(one).toHaveLength(12);
    expect(one.every((voice) => voice.id.startsWith(aura1 + '/'))).toBe(true);
    for (const [url, init] of fetch.mock.calls) {
      expect(String(url)).toBe(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/models/search?task=Text-to-Speech&per_page=100`);
      expect(init?.method).toBe('GET');
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer cf-token');
    }
  });
  it('sends each Luna to its own Model at natural pace and reads audio without word timings', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'audio/wav' } }));
    const provider = createCloudflareProvider(config, { fetch });
    for (const model of [aura1, aura2]) {
      const clip = await provider.synthesize('Hello.', request(model + '/luna'));
      expect(clip).toMatchObject({ audio: 'encoded', mediaType: 'audio/wav' });
      expect(clip).not.toHaveProperty('timestamps');
      const [url, init] = fetch.mock.lastCall!;
      expect(String(url)).toBe(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`);
      expect(JSON.parse(String(init?.body))).toEqual({ text: 'Hello.', speaker: 'luna', encoding: 'linear16', container: 'wav', sample_rate: 24000 });
    }
    await expect(provider.synthesize('Hello.', request(aura1 + '/not-a-speaker'))).rejects.toThrow('Unknown');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('refuses malformed accounts before sending and distinguishes exhausted quota from transient failures', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response('', { status: 502 }))
      .mockResolvedValueOnce(Response.json({ errors: [{ message: 'Daily neuron allocation exceeded' }] }, { status: 429 }));
    const deps = { fetch, wait: vi.fn(async () => {}) };
    await expect(createCloudflareProvider({ ...config, accountId: '?' }, deps).listVoices()).rejects.toThrow('Account ID');
    expect(fetch).not.toHaveBeenCalled();
    await expect(createCloudflareProvider(config, deps).synthesize('Hello.', request(aura2 + '/luna'))).rejects.toMatchObject({ kind: 'quota' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(deps.wait).toHaveBeenCalledTimes(1);
  });
});
