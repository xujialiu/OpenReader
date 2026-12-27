import { COMPATIBLE_LABEL } from './compatible';
import type { ActiveProviderId, ProviderId } from './types';

const ACTIVE_PROVIDER_LABELS: Readonly<Record<ActiveProviderId, string>> = {
  azure: 'Azure',
  cloudflare: 'Cloudflare Workers AI',
  fish: 'Fish Audio',
  local: 'Kokoro FastAPI',
  compatible: COMPATIBLE_LABEL,
  openrouter: 'OpenRouter',
  speechify: 'Speechify',
  mimo: 'Xiaomi MiMo',
};

/** Saved recordings also need the name of the retired Provider. */
export const PROVIDER_LABELS: Readonly<Record<ProviderId, string>> = {
  ...ACTIVE_PROVIDER_LABELS,
  'openai-official': 'OpenAI',
};

/** Settings and the Voice drawer use the displayed names, independent of enablement order. */
export const PROVIDER_ORDER: readonly ActiveProviderId[] = (Object.keys(ACTIVE_PROVIDER_LABELS) as ActiveProviderId[])
  .sort((a, b) => ACTIVE_PROVIDER_LABELS[a].localeCompare(ACTIVE_PROVIDER_LABELS[b], 'en'));
