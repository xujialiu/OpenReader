/** A connection check uses the target provider's credentials, independent of the Voice in use. */
import { createProvider } from '../core/providers/factory';
import type { ProviderId, VoiceInfo } from '../core/providers/types';
import { withTimeout } from '../core/timeout';
import { readProviderKey, readGatewayHeaders } from '../keys/store';
import { hasProviderAddress, headersAreOffered, keyIsOffered, missingBeforeVoice, providerDepsFor, providerSettings, readinessSentence, type AppSettings } from './settings';

export async function testProviderConnection(settings: AppSettings, id: ProviderId): Promise<readonly VoiceInfo[]> {
  const abort = new AbortController();
  return withTimeout((async () => {
    const key = keyIsOffered(id) ? await readProviderKey(id) : null;
    const headers = headersAreOffered(id) ? await readGatewayHeaders(id) : null;
    if (key?.outcome === 'refused' || headers?.outcome === 'refused') throw new Error('Credentials could not be read. Unlock the device and try again.');
    const missing = missingBeforeVoice(settings, id, key?.outcome === 'found');
    if (missing.length) throw new Error(readinessSentence(id, missing));
    const provider = createProvider(id, providerSettings({ ...settings, provider: id }, {
      key: key?.outcome === 'found' ? key.secret : '', headers: headers?.outcome === 'found' ? headers.secret : '',
    }), providerDepsFor(id));
    // Some voice lists are static. They cannot prove that an address or key works.
    // Public catalogues cannot verify an OpenRouter key. An empty selection is valid.
    if (provider.checkConnection) {
      await provider.checkConnection({ signal: abort.signal });
      if (id === 'openrouter') return [];
    } else if (id === 'openrouter') {
      throw new Error('OpenRouter could not verify the API key.');
    }
    const voices = await provider.listVoices({ signal: abort.signal });
    if (!voices.length) throw new Error('No voices returned. Check the configuration and try again.');
    return voices;
  })(), 15_000, () => new Error(hasProviderAddress(id)
    ? 'Connection timed out. Check the address and try again.'
    : 'Connection timed out. Check your connection and try again.'), () => abort.abort());
}
