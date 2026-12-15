import type { ActiveProviderId, ProviderId } from './types';

/** A moved account keeps its on-disk Provider id. The other catalogue is
 * playback-only. A Voice id such as alloy can exist independently in both. */
export const OPENAI_ADDRESS = 'https://api.openai.com';
type Choice = {
  compatible: { baseURL: string; migratedOpenAI?: true };
  savedCompatible?: true;
};

export function usingOpenAICatalogue(settings: Choice): boolean {
  return settings.compatible.migratedOpenAI === true && settings.compatible.baseURL === OPENAI_ADDRESS;
}

/** Provider shown in the Player → original storage key for the chosen Voice. */
export function recordingProvider(settings: Choice, provider: ProviderId): ProviderId {
  return provider === 'compatible' && !settings.savedCompatible && usingOpenAICatalogue(settings)
    ? 'openai-official' : provider;
}

/** Original storage key → Provider allowed to fetch missing audio, if any. */
export function speechProvider(settings: Choice, id: ProviderId): ActiveProviderId | null {
  if (id === 'openai-official') return usingOpenAICatalogue(settings) ? 'compatible' : null;
  if (id === 'compatible' && usingOpenAICatalogue(settings)) return null;
  return id;
}
