import { forgetGatewayHeaders, forgetProviderKey, readGatewayHeaders, readProviderKey, saveProviderKey,
  type SecretChange, type SecretLookup } from '../keys/store';
import { SENTENCES_AT_ONCE, type AppSettings } from './settings';
import { OPENAI_ADDRESS } from '../core/providers/recording';
import { parseSettings, readSettingsRecord, writeSettings } from './settings-storage';

const official = 'openai-official';
const compatible = 'compatible';

function credential(result: SecretLookup): string | null {
  if (result.outcome === 'refused') throw new Error('Keychain read failed');
  return result.outcome === 'found' ? result.secret : null;
}
function check(result: SecretChange) {
  if (result.outcome !== 'done') throw new Error('Keychain update failed');
}

/** Run before mounting the shell. Each checkpoint is atomic and contains only
 * preferences. The old key survives until the new entry and Address agree. */
async function upgrade(): Promise<void> {
  const record = readSettingsRecord();
  if (!record?.legacy && !record?.stage) return;
  const { data, raw } = record;
  let { stage } = record;
  const settings = parseSettings(raw);
  let next: AppSettings = settings;
  if (!stage) {
    const active = raw.version === 1 && Array.isArray(data.enabledProviders) && data.enabledProviders.includes(official);
    const section = data.openai;
    const model = section && typeof section === 'object' && 'model' in section && typeof section.model === 'string' ? section.model : '';
    const oldKey = credential(await readProviderKey(official));
    const configured = active || !!model.trim() || !!oldKey;
    const keep = !configured || settings.enabledProviders.includes(compatible) || (!active && (
      settings.compatible.baseURL.trim() || settings.compatible.model.trim() ||
      credential(await readProviderKey(compatible)) || credential(await readGatewayHeaders(compatible))
    ));
    if (keep) {
      if (oldKey) check(await forgetProviderKey(official));
      // Keep old recordings available through Switch voice. Never select the
      // same string on a different server on the reader's behalf.
      writeSettings(settings.provider === official ? { ...settings, provider: compatible, voice: '' } : settings);
      return;
    }

    const counts = data.sentencesAtOnce;
    const atOnce = counts && typeof counts === 'object' && official in counts
      ? SENTENCES_AT_ONCE.find(n => n === counts[official]) ?? 1 : 1;
    // Never apply a displaced server's Voice to the new Address.
    next = {
      ...settings,
      provider: settings.provider === official ? compatible : settings.provider,
      ...(settings.provider === compatible && settings.voice ? { savedCompatible: true } : {}),
      compatible: { baseURL: OPENAI_ADDRESS, model, migratedOpenAI: true },
      enabledProviders: active ? [...settings.enabledProviders, compatible] : settings.enabledProviders,
      sentencesAtOnce: { ...settings.sentencesAtOnce, compatible: atOnce },
      consent: settings.consent.filter(key => key !== 'provider:compatible@' + OPENAI_ADDRESS),
    };
    stage = oldKey ? 'copy' : 'clear';
    writeSettings(next, stage);
  }
  if (next.compatible.baseURL !== OPENAI_ADDRESS || !next.compatible.migratedOpenAI) throw new Error('Unexpected migration target');
  if (stage !== 'cleanup') {
    const key = credential(await readProviderKey(official));
    if ((stage === 'copy') !== !!key) throw new Error('Source key changed');
    check(await forgetGatewayHeaders(compatible));
    if (key) check(await saveProviderKey(compatible, key));
    else check(await forgetProviderKey(compatible));
    if (credential(await readProviderKey(compatible)) !== key || credential(await readGatewayHeaders(compatible))) {
      throw new Error('Keychain verification failed');
    }
    writeSettings(next, 'cleanup');
  }
  check(await forgetProviderKey(official));
  writeSettings(next);
}

let pending: Promise<void> | undefined;
export function upgradeOpenAI(): Promise<void> {
  return pending ??= upgrade().finally(() => { pending = undefined; });
}
