import { PCM_SAMPLE_RATE } from './audio';
import { SynthesisError } from './errors';
import { decodeFishVoice, fishVoiceIds, listPublicFishVoices, type FishDeps } from './fish';
import { openRouterClip } from './openrouter-audio';
import { decodeOpenRouterVoice, openRouterVoiceId, type SpeechRoute } from './openrouter-catalog';
import { openRouterJSON, openRouterRequest, sharedOpenRouterCatalog, type OpenRouterCatalog } from './openrouter-http';
import { throwIfAborted } from './response';
import { askThroughServerErrors } from './server-error';
import { isSpeakable } from './speechify';
import type { TTSProvider } from './types';

export { decodeOpenRouterVoice, openRouterVoiceId } from './openrouter-catalog';
export { OPENROUTER_URL, loadOpenRouterModels } from './openrouter-http';

export type OpenRouterConfig = {
  apiKey: string;
  /** The Model being browsed. A recording carries its own Model in the Voice ID. */
  model: string;
  includeOfficial: boolean;
  includeManual: boolean;
  voices: string;
};

export function createOpenRouterProvider(cfg: OpenRouterConfig, deps: FishDeps & { catalog?: OpenRouterCatalog }): TTSProvider {
  const catalog = deps.catalog ?? sharedOpenRouterCatalog;
  const pause = deps.wait ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));

  function apiKey(): string {
    const key = cfg.apiKey.trim();
    if (!key) throw new SynthesisError('no-key', 'OpenRouter needs an API key.');
    return key;
  }

  return {
    id: 'openrouter',
    capabilities: { wordTimestamps: true },

    async checkConnection({ signal } = {}) {
      const reply = await openRouterRequest(deps.fetch, { path: '/key', key: apiKey() }, signal);
      const result = await openRouterJSON<{ data?: { label?: unknown } | null } | null>(reply, signal);
      const label = result?.data?.label;
      if (typeof label !== 'string' || !label.trim()) {
        throw new SynthesisError('unknown', 'OpenRouter did not return API key information.');
      }
    },

    async listVoices({ signal } = {}) {
      throwIfAborted(signal, 'OpenRouter');
      const { model, includeOfficial, includeManual, voices } = cfg;
      if (!model) return [];
      if (model.startsWith('fish-audio/') && !includeOfficial && !(includeManual && fishVoiceIds(voices).length)) return [];
      const entry = (await catalog.load(deps.fetch, model, signal)).get(model);
      if (!entry) throw new SynthesisError('unknown', 'OpenRouter no longer lists this Model.');
      if (entry.fish) {
        const listed = await listPublicFishVoices({ includeOfficial, includeManual, voices }, deps, { signal });
        return listed.flatMap(item => {
          const raw = decodeFishVoice(item.id)?.id;
          return raw && raw !== 'default' ? [{ ...item, id: openRouterVoiceId(model, raw.toLowerCase()) }] : [];
        });
      }
      return Array.from(entry.speakers, ([voice, { locale }]) => ({
        id: openRouterVoiceId(model, voice), label: voice || 'Default voice', locale,
      }));
    },

    async synthesize(text, { voice: id, signal }) {
      throwIfAborted(signal, 'OpenRouter');
      const key = apiKey();
      const pair = decodeOpenRouterVoice(id);
      if (!pair) throw new SynthesisError('unknown', 'Invalid OpenRouter Voice.');
      const { model, voice } = pair;
      if (!isSpeakable(text)) return { audio: 'pcm', samples: new Uint8Array(0), sampleRate: PCM_SAMPLE_RATE, note: 'no speakable text' };

      // Discovery shares the synthesis retry limit. Once resolved, keep the
      // route even if a menu refresh replaces the catalogue between attempts.
      let route: SpeechRoute | undefined;
      return askThroughServerErrors(async () => {
        if (!route) {
          const entry = (await catalog.load(deps.fetch, model, signal)).get(model);
          // Saved Fish references are independent of the visible Voice sources.
          route = entry?.fish && /^[a-f0-9]{32}$/i.test(voice) ? entry.fish : entry?.speakers.get(voice)?.route;
          if (!route) throw new SynthesisError('unknown', 'OpenRouter no longer lists this Model and Voice.');
        }
        const body = {
          model, input: text, response_format: route.format,
          ...(voice ? { voice } : {}),
          ...(route.provider ? { provider: route.provider } : {}),
          ...(route.timed ? { timestamp_granularities: ['word'] } : {}),
        };
        const reply = await openRouterRequest(deps.fetch, { path: '/audio/speech', key, body }, signal);
        return openRouterClip(reply, route, text, signal);
      }, { what: 'OpenRouter speech', signal, pause });
    },
  };
}
