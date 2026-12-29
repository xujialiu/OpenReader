import { describe, expect, it } from 'vitest';
import { normalizeBaseURL, providerAddress } from '../../../src/core/providers/base-url';
import { createCompatibleProvider } from '../../../src/core/providers/compatible';
import { kokoroAdapter } from '../../../src/core/providers/local/kokoro';

it.each(['compatible', 'local'])('keeps user information out of %s diagnostics and on the wire (#786)', async id => {
  const target = 'fixture.invalid:8880/proxy@path';
  const address = `https://fixture:part@tail@${target}`;
  const baseURL = address + '/v1?scope=test#fragment';
  const requests: string[] = [];
  const fetch: typeof globalThis.fetch = async input => {
    requests.push(String(input));
    throw new Error('offline');
  };
  const provider = id === 'local'
    ? kokoroAdapter.create(baseURL, { fetch })
    : createCompatibleProvider({ baseURL, apiKey: '', model: 'fixture' }, { fetch });
  const expected = id === 'local' ? 'Cannot reach Kokoro at ' : 'Cannot reach ';
  await expect(provider.listVoices()).rejects.toThrow(expected + 'https://' + target);
  await expect(provider.synthesize('Go', { signal: new AbortController().signal, voice: 'af_bella' }))
    .rejects.toThrow(expected + 'https://' + target);
  const speech = id === 'local' ? '/dev/captioned_speech' : '/v1/audio/speech';
  expect(requests).toEqual([address + '/v1/audio/voices?scope=test', address + speech + '?scope=test']);
});

describe('normalizeBaseURL', () => {
  it('leaves a plain origin alone', () => {
    expect(normalizeBaseURL('https://api.openai.com')).toBe('https://api.openai.com');
    expect(normalizeBaseURL('http://localhost:8880')).toBe('http://localhost:8880');
  });

  // The OpenAI SDK documents base_url="http://localhost:8880/v1"; the provider
  // appends /v1/... itself, so that suffix must go
  it('drops the /v1 suffix the OpenAI SDK expects, with or without a trailing slash', () => {
    expect(normalizeBaseURL('http://localhost:8880/v1')).toBe('http://localhost:8880');
    expect(normalizeBaseURL('http://localhost:8880/v1/')).toBe('http://localhost:8880');
    expect(normalizeBaseURL('https://proxy.example.com/openai/V1')).toBe('https://proxy.example.com/openai');
  });

  it('drops trailing slashes and surrounding whitespace', () => {
    expect(normalizeBaseURL('https://api.openai.com/')).toBe('https://api.openai.com');
    expect(normalizeBaseURL('  https://api.openai.com//  ')).toBe('https://api.openai.com');
  });

  it('keeps a path that merely ends in v1 as part of a longer word', () => {
    expect(normalizeBaseURL('https://example.com/apiv1')).toBe('https://example.com/apiv1');
  });
});

it('normalizes just the path and keeps query values off the displayed base (#500)', () => {
  const address = providerAddress(' https://fixture.invalid/proxy/v1/?a=1&a=%23+?&path=/v1#skip ');
  expect(address.base).toBe('https://fixture.invalid/proxy');
  expect(address.endpoint('/v1/models')).toBe('https://fixture.invalid/proxy/v1/models?a=1&a=%23+?&path=/v1');
  expect(providerAddress('https://fixture.invalid#note?x=1').endpoint('/v1/models')).toBe('https://fixture.invalid/v1/models');
});

it.each([
  ['http://v1', 'http://v1', ''],
  ['https://V1/?region=local#note', 'https://V1', '?region=local'],
  ['http://v1/v1/', 'http://v1', ''],
])('keeps the hostname when building Provider routes at %s (#1069)', async (baseURL, host, query) => {
  const requests: string[] = [];
  const fetch: typeof globalThis.fetch = async input => {
    const url = String(input);
    requests.push(url);
    if (url.includes('/audio/voices')) return Response.json({ voices: ['af_bella'] });
    if (url.includes('/dev/')) return Response.json({ audio: 'AQI=' });
    return new Response(Uint8Array.of(1, 2));
  };
  const options = { signal: new AbortController().signal, voice: 'af_bella' };
  const compatible = createCompatibleProvider({ baseURL, apiKey: '', model: 'fixture' }, { fetch });
  const kokoro = kokoroAdapter.create(baseURL, { fetch });
  for (const provider of [compatible, kokoro]) {
    await provider.listVoices();
    await provider.synthesize('Hi', options);
  }
  expect(requests).toEqual([
    host + '/v1/audio/voices' + query, host + '/v1/audio/speech' + query,
    host + '/v1/audio/voices' + query, host + '/dev/captioned_speech' + query,
  ]);
});
