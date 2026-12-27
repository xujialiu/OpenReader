import { SynthesisError } from './errors';
import { responseAudio, responseErrorText, responseJSON, throwIfAborted } from './response';
import { askThroughServerErrors, ServerError } from './server-error';
import type { TTSProvider, VoiceInfo } from './types';

export const CLOUDFLARE_URL = 'https://api.cloudflare.com';
export const validCloudflareAccount = (value: string): boolean => /^[a-f0-9]{32}$/i.test(value.trim());

// Model and speaker together identify a recording, including speakers offered by both generations.
function aura(model: string, label: string, groups: Record<string, string>): VoiceInfo[] {
  return Object.entries(groups).flatMap(([locale, names]) => names.split(' ').map((name) => ({
    id: `@cf/deepgram/${model}/${name}`,
    label: `${name[0]!.toUpperCase()}${name.slice(1)} · ${label}`,
    locale,
  })));
}

const voices = [
  ...aura('aura-2-en', 'Aura 2', {
    'en-US': 'andromeda apollo arcas aries asteria athena atlas aurora callista cora cordelia delia electra harmonia helena hera hermes iris janus juno jupiter luna mars minerva neptune odysseus ophelia orion orpheus phoebe pluto saturn thalia vesta zeus',
    'en-AU': 'hyperion theia', 'en-GB': 'draco pandora', 'en-PH': 'amalthea',
  }),
  ...aura('aura-2-es', 'Aura 2', {
    'es-MX': 'sirio estrella javier', 'es-ES': 'nestor carina alvaro diana',
    'es-CO': 'celeste', 'es-419': 'aquila selena',
  }),
  ...aura('aura-1', 'Aura 1', {
    'en-US': 'asteria arcas orion orpheus luna zeus perseus hera stella',
    'en-GB': 'athena helios', 'en-IE': 'angus',
  }),
];

function cloudflareError(status: number, body: string): SynthesisError {
  let reason = '';
  try {
    const message = JSON.parse(body)?.errors?.[0]?.message;
    if (typeof message === 'string') reason = message.slice(0, 300);
  } catch { /* Some gateways return HTML. The status still describes the refusal. */ }
  const message = `Cloudflare Workers AI: HTTP ${status}${reason ? ` — ${reason}` : ''}`;
  if (status >= 500) return new ServerError(status, message);
  if (status === 401 || status === 403) return new SynthesisError('auth', `Cloudflare rejected the Account ID or API Token (HTTP ${status}).`);
  if (status === 402 || (status === 429 && /allocation|quota|neuron|daily limit/i.test(reason))) return new SynthesisError('quota', message);
  return new SynthesisError(status === 429 ? 'rate-limit' : 'unknown', message);
}

export function createCloudflareProvider(
  config: { accountId: string; apiToken: string },
  deps: { fetch: typeof fetch; wait?: (ms: number) => Promise<void> },
): TTSProvider {
  async function request(path: string, signal?: AbortSignal, body?: object): Promise<Response> {
    throwIfAborted(signal, 'Cloudflare Workers AI');
    const token = config.apiToken.trim();
    if (!token) throw new SynthesisError('no-key', 'Cloudflare Workers AI needs an API Token.');
    if (!validCloudflareAccount(config.accountId)) throw new SynthesisError('unknown', 'Cloudflare Workers AI needs a 32-character hexadecimal Account ID.');
    const base = `${CLOUDFLARE_URL}/client/v4/accounts/${config.accountId.trim()}/ai`;
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (body) headers['Content-Type'] = 'application/json';
    let response: Response;
    try {
      response = await deps.fetch(base + path, { method: body ? 'POST' : 'GET', headers, signal, body: JSON.stringify(body) });
    } catch {
      throwIfAborted(signal, 'Cloudflare Workers AI');
      throw new SynthesisError('network', 'Could not reach Cloudflare Workers AI.');
    }
    if (!response.ok) throw cloudflareError(response.status, await responseErrorText(response, 'Cloudflare Workers AI', signal));
    return response;
  }

  return {
    id: 'cloudflare', capabilities: { wordTimestamps: false },
    async listVoices({ signal } = {}) {
      const response = await request('/models/search?task=Text-to-Speech&per_page=100', signal);
      let reply: { success?: boolean; result?: { name?: string }[] } | null;
      try {
        reply = await responseJSON(response, 'Cloudflare model list', signal);
      } catch (error) {
        if (error instanceof SynthesisError) throw error;
        throw new SynthesisError('unknown', 'Cloudflare returned an unreadable model list.');
      }
      if (reply?.success === false || !Array.isArray(reply?.result)) throw new SynthesisError('unknown', 'Cloudflare did not return a model list.');
      const available = new Set(reply.result.map((entry) => entry?.name));
      return voices.filter(({ id }) => available.has(id.slice(0, id.lastIndexOf('/'))));
    },
    async synthesize(text, { voice, signal }) {
      if (!voices.some(({ id }) => id === voice)) throw new SynthesisError('unknown', 'Unknown Cloudflare Workers AI Voice.');
      const separator = voice.lastIndexOf('/');
      const model = voice.slice(0, separator);
      const speaker = voice.slice(separator + 1);
      return askThroughServerErrors(async () => {
        const response = await request(`/run/${model}`, signal, { text, speaker, encoding: 'linear16', container: 'wav', sample_rate: 24000 });
        return responseAudio(response, 'Cloudflare speech', signal);
      }, { what: 'Cloudflare speech', signal, pause: deps.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))) });
    },
  };
}
