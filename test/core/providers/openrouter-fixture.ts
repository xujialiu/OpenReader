import { vi } from 'vitest';
import { FishVoiceCache } from '../../../src/core/providers/fish';
import { createOpenRouterProvider, OPENROUTER_URL, openRouterVoiceId, type OpenRouterConfig } from '../../../src/core/providers/openrouter';
import { OpenRouterCatalog } from '../../../src/core/providers/openrouter-http';

export const API = OPENROUTER_URL + '/api/v1';
export const SPEECH = API + '/audio/speech';
export const MODELS = SPEECH + '/models';
export const PRICES = API + '/models?output_modalities=speech';
export const MODEL = 'example/speech';
export const SETTINGS: OpenRouterConfig = {
  apiKey: '  test-key  ', model: MODEL, voices: '', includeManual: false, includeOfficial: true,
};

export function endpoint(slug: string, voices: string[], formats = ['mp3'], timed = false, languages?: string[]) {
  return {
    provider_slug: slug,
    output_modalities: [{
      type: 'speech', languages,
      supported_parameters: {
        voice: voices.length ? { values: voices } : { type: 'unknown' },
        response_format: { values: formats },
        ...(timed ? { timestamp_granularities: { values: ['word', 'character'] } } : {}),
      },
    }],
  };
}

export function model(id = MODEL, voices = ['sarah'], formats = ['mp3'], timed = false) {
  return { id, ...endpoint(id.split('/')[0], voices, formats, timed) };
}

export const options = (id = MODEL, speaker = 'sarah') => ({
  voice: openRouterVoiceId(id, speaker), signal: new AbortController().signal,
});

export const mp3 = () => new Response(new Uint8Array([0xff, 0xfb, 0x90, 1]), { headers: { 'Content-Type': 'audio/mpeg' } });

export function fixture(rows: unknown[] = [model()], respond: (url: string, init?: RequestInit) => Response | Promise<Response> = mp3) {
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) =>
    String(url) === MODELS ? Response.json({ data: rows }) : respond(String(url), init));
  const wait = vi.fn(async (_ms: number) => {});
  const deps = { fetch, wait, catalog: new OpenRouterCatalog(), cache: new FishVoiceCache() };
  const provider = (over: Partial<OpenRouterConfig> = {}) => createOpenRouterProvider({ ...SETTINGS, ...over }, deps);
  const posts = () => fetch.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => JSON.parse(String(init?.body)));
  return { fetch, provider, posts, wait, deps };
}
