import { DEFAULT_FISH_MODEL } from '../core/providers/fish-models';
import { decodeOpenRouterVoice } from '../core/providers/openrouter';
import type { OfflineVoice } from './model';

type VoiceIdentity = Pick<OfflineVoice, 'provider' | 'voice' | 'model'>;
/** Model-less Fish records were all made with the formerly fixed free Model. */
export const fishModelOf = (voice: VoiceIdentity): string | undefined =>
  voice.provider === 'fish' ? voice.model ?? DEFAULT_FISH_MODEL : undefined;

/** OpenRouter stores the entire pair in voice_id, including any :free suffix. */
export const openRouterPair = (voice: VoiceIdentity) =>
  voice.provider === 'openrouter' ? decodeOpenRouterVoice(voice.voice) : null;

/** An inventory read can remember a Voice by ID before its name is known. */
export function narrationLabel(voice: OfflineVoice): string {
  if (voice.label && voice.label !== voice.voice) return voice.label;
  if (voice.provider !== 'openrouter' || !voice.voice) return voice.voice;
  const pair = openRouterPair(voice);
  return pair ? pair.voice || 'Default voice' : 'Voice';
}

/** Keep old free-audio addresses byte for byte; no moving or copying paid-for files. */
export function narrationIdentity(voice: VoiceIdentity): string {
  const model = fishModelOf(voice);
  return JSON.stringify(model && model !== DEFAULT_FISH_MODEL
    ? [voice.provider, model, voice.voice]
    : [voice.provider, voice.voice]);
}
export function withFishModel<T extends VoiceIdentity>(voice: T, model: string): T {
  return voice.provider === 'fish' ? { ...voice, model } : voice;
}
export function inFishModel(voice: VoiceIdentity, model: string): boolean {
  return voice.provider !== 'fish' || fishModelOf(voice) === model;
}
