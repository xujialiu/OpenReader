import { localeForKokoroVoice } from './local/kokoro';
import { MULTILINGUAL } from './types';

const MODEL_ID = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/i;

// These take a prompt or speaker description in the passage itself (ADR 0105).
const PROMPT_DRIVEN = new Set([
  'bytedance-seed/seed-audio-1-0',
  'bytedance-seed/seed-audio-1-5',
  'qwen/qwen-audio-3.1-tts-next',
]);

export function openRouterVoiceId(model: string, voice: string): string {
  return JSON.stringify([model, voice]);
}

export function decodeOpenRouterVoice(id: string): { model: string; voice: string } | null {
  let pair: unknown;
  try { pair = JSON.parse(id); } catch { return null; }
  if (!Array.isArray(pair) || pair.length !== 2) return null;
  const [model, voice] = pair;
  if (typeof model !== 'string' || !MODEL_ID.test(model) || typeof voice !== 'string') return null;
  return { model, voice };
}

const FORMATS = ['mp3', 'wav', 'opus', 'flac', 'pcm'] as const;
export type SpeechRoute = {
  format: typeof FORMATS[number];
  timed: boolean;
  provider?: { only: string[]; ignore?: string[] };
};
type Speaker = { locale: string; route: SpeechRoute };
type Model = { name: string; speakers: Map<string, Speaker>; fish?: SpeechRoute };
export type SpeechCatalog = Map<string, Model>;

// Treat all published parameters as belonging to the same endpoint. In the
// Model summary an unknown voice list can mask a perfectly usable endpoint.
type Output = {
  type?: string;
  languages?: unknown;
  supported_parameters?: {
    voice?: { values?: unknown };
    response_format?: { values?: unknown };
    stream_format?: { values?: unknown };
    timestamp_granularities?: { values?: unknown };
  };
};
type Endpoint = { provider_slug?: string; input_modalities?: { type?: string }[]; output_modalities?: Output[] };
type Listing = Endpoint & { id?: string; name?: string; endpoints?: Endpoint[] };

function speech(endpoint: Endpoint): Output | undefined {
  if (!Array.isArray(endpoint?.output_modalities)) return;
  return endpoint.output_modalities.find(output => output?.type === 'speech');
}

function localeFor(model: string, voice: string, languages: unknown): string {
  if (model === 'hexgrad/kokoro-82m' && /^[abzjefhip][fm]_/.test(voice)) return localeForKokoroVoice(voice);
  if (model.startsWith('microsoft/mai-voice-')) {
    const locale = /^([a-z]{2,3}-[A-Z]{2})-/.exec(voice);
    if (locale) return locale[1];
  }
  if (model.startsWith('deepgram/')) {
    const locale = /-([a-z]{2}(?:-[A-Z]{2})?)$/.exec(voice);
    if (locale) return locale[1];
  }
  if (model.startsWith('mistralai/voxtral-mini-tts-')) {
    if (voice.startsWith('en_')) return 'en-US';
    if (voice.startsWith('gb_')) return 'en-GB';
    if (voice.startsWith('fr_')) return 'fr';
  }
  if (model.startsWith('minimax/') && voice.startsWith('English_')) return 'en';
  if (model.startsWith('qwen/qwen-audio-3.1-tts-flash')) {
    const locale = /_([a-z]{2,3})(?:_([a-z]{2}))?$/.exec(voice);
    if (locale) return locale[2] ? locale[1] + '-' + locale[2].toUpperCase() : locale[1];
  }
  const single = Array.isArray(languages) && languages.length === 1 ? languages[0] : null;
  return typeof single === 'string' && /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(single) ? single : MULTILINGUAL;
}

type Candidate = { slug: string; formats: unknown[]; timed: boolean; languages?: unknown };
const slugOf = (endpoint: Endpoint) => typeof endpoint?.provider_slug === 'string' ? endpoint.provider_slug.trim() : '';

// Prefer a timed endpoint even when an untimed one has a smaller format.
// If only some endpoints qualify, OpenRouter must never choose outside them.
function routeFor(candidates: Candidate[], slugs: string[]): SpeechRoute | undefined {
  if (!candidates.length) return;
  for (const timed of [true, false]) {
    for (const format of FORMATS) {
      const matches = candidates.filter(c => c.timed === timed && c.formats.includes(format));
      if (!matches.length) continue;
      if (matches.length === slugs.length) return { format, timed };
      const only = matches.map(c => c.slug).filter(s => s && slugs.indexOf(s) === slugs.lastIndexOf(s));
      if (!only.length) continue;
      // A base slug in "only" also admits its variants and regions.
      const ignore = slugs.filter(s => !only.includes(s) && only.some(base => s.startsWith(base + '/')));
      return { format, timed, provider: ignore.length ? { only, ignore } : { only } };
    }
  }
}

function candidatesFor(endpoint: Endpoint, id: string, speakers: Map<string, Candidate[]>, fish: Candidate[]): void {
  const input = endpoint?.input_modalities;
  if (input && (!Array.isArray(input) || !input.some(i => i?.type === 'text'))) return;
  const output = speech(endpoint);
  const params = output?.supported_parameters;
  const formats = params?.response_format?.values;
  if (!Array.isArray(formats)) return;
  const streams = params?.stream_format?.values;
  if (Array.isArray(streams) && !streams.includes('audio')) return;
  const timings = params?.timestamp_granularities?.values;
  const slug = slugOf(endpoint);
  const adapter = (slug || id).split('/')[0];
  // Raw PCM has no header. Only HeyGen Voice 1 needs it and documents 44.1 kHz.
  const pcm = adapter === 'heygen' && /^heygen\/heygen-voice-1(?:-turbo)?(?::free)?$/.test(id);
  const candidate = {
    slug, formats: formats.filter(f => f !== 'pcm' || pcm),
    timed: Array.isArray(timings) && timings.includes('word'), languages: output?.languages,
  };
  if (id.startsWith('fish-audio/')) {
    if (adapter === 'fish-audio') fish.push(candidate);
    return;
  }
  const values = params?.voice?.values;
  const voices = new Set<string>(Array.isArray(values) ? values.filter(v => typeof v === 'string' && v.trim()) : []);
  // An omitted voice and a published voice literally named "default" differ.
  if (['assemblyai', 'heygen', 'speechify'].includes(adapter)) voices.add('');
  for (const voice of voices) {
    const candidates = speakers.get(voice) ?? [];
    candidates.push(candidate);
    speakers.set(voice, candidates);
  }
}

export function speechCatalog(rows: Listing[]): SpeechCatalog {
  const models: SpeechCatalog = new Map();
  for (const row of rows) {
    const id = row?.id;
    if (typeof id !== 'string' || !MODEL_ID.test(id) || PROMPT_DRIVEN.has(id.split(':')[0])) continue;
    const endpoints = Array.isArray(row.endpoints) && row.endpoints.length ? row.endpoints : [row];
    const references: Candidate[] = [];
    const candidates = new Map<string, Candidate[]>();
    for (const endpoint of endpoints) candidatesFor(endpoint, id, candidates, references);
    const slugs = endpoints.map(slugOf);
    const fish = routeFor(references, slugs);
    const speakers = new Map<string, Speaker>();
    const languages = speech(row)?.languages;
    for (const [voice, choices] of candidates) {
      const route = routeFor(choices, slugs);
      if (route) speakers.set(voice, { route, locale: localeFor(id, voice, languages ?? choices[0].languages) });
    }
    const name = typeof row.name === 'string' && row.name.trim() ? row.name.trim() : id;
    if (fish || speakers.size) models.set(id, { name, speakers, fish });
  }
  return models;
}

type Price = { id?: string; pricing?: Record<string, unknown> };

function cost(pricing: Price['pricing']): 'paid' | 'free' | undefined {
  if (!pricing || pricing.prompt == null || pricing.completion == null) return;
  let paid = false;
  for (const [field, value] of Object.entries(pricing)) {
    if (field === 'discount') continue;
    if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return;
    const rate = Number(value);
    if (!Number.isFinite(rate) || rate < 0) return;
    if (rate > 0) paid = true;
  }
  return paid ? 'paid' : 'free';
}

export function modelChoices(models: SpeechCatalog, prices: Price[]): { id: string; label: string }[] {
  const rates = new Map(prices.map(row => [row?.id, cost(row?.pricing)]));
  return Array.from(models, ([id, model]) => {
    const variant = id.endsWith(':free');
    const price = rates.get(id) ?? (variant ? 'free' : undefined);
    let name = model.name;
    if (variant) {
      name = name.replace(/(?:\s+(?:\(free\)|free))+$/i, '');
      if (!name.endsWith(':free')) name += ':free';
    }
    // The literal variant suffix already labels this choice as free.
    const label = price && !(variant && price === 'free') ? name + ' — ' + price : name;
    return { id, label, free: price === 'free' };
  }).sort((a, b) => Number(b.free) - Number(a.free) || a.label.localeCompare(b.label, 'en') || a.id.localeCompare(b.id, 'en'))
    .map(({ id, label }) => ({ id, label }));
}
