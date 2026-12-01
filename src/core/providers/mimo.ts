import { SynthesisError } from './errors';
import { createOpenAICompatibleProvider, type OpenAICompatibleDeps } from './openai-compatible';
import type { TTSProvider, VoiceInfo } from './types';

export const MIMO_URL = 'https://api.xiaomimimo.com';
const MODEL = 'mimo-v2.5-tts';
const voices: VoiceInfo[] = [
  ...['冰糖', '茉莉', '苏打', '白桦'].map((id) => ({ id, label: id, locale: 'zh-CN' })),
  ...['Mia', 'Chloe', 'Milo', 'Dean'].map((id) => ({ id, label: id, locale: 'en' })),
];

export function createMimoProvider(apiKey: string, deps: OpenAICompatibleDeps): TTSProvider {
  const chat = createOpenAICompatibleProvider({
    id: 'mimo', label: 'Xiaomi MiMo', apiKey, baseURL: MIMO_URL, model: MODEL,
    keyRequired: true, route: 'chat', chatFormat: 'wav',
  }, deps);
  return {
    id: chat.id,
    capabilities: chat.capabilities,
    listVoices: async () => voices.slice(),
    async checkConnection(options) {
      const models = await chat.listModels(options);
      if (!models.includes(MODEL)) throw new SynthesisError('unknown', 'Xiaomi MiMo did not list its preset speech model for this key.');
    },
    synthesize: chat.synthesize,
  };
}
