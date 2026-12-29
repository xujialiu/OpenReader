import { base64ToBytes, encodedClip } from './audio';
import { providerAddress } from './base-url';
import { SynthesisError } from './errors';
import { responseAudio, responseErrorText, responseJSON, throwIfAborted } from './response';
import { askThroughServerErrors, ServerError } from './server-error';
import { serverReason } from './server-reason';
import { MULTILINGUAL, type ListVoicesOptions, type ProviderId, type SynthesisOptions, type SynthesisResult, type TTSProvider, type VoiceInfo } from './types';

export { serverReason } from './server-reason';

/**
 * The client shared by OpenAI Compatible and Xiaomi MiMo. OpenAI's speech
 * API as every server that speaks it has it — `/v1/audio/speech` for the bytes,
 * `/v1/models` as the cheapest authenticated probe, `/v1/audio/voices` where a
 * server publishes its voices — plus the chat completions route that carries
 * audio as base64, which is all some servers' TTS has. What used to be read off
 * the hostname is said by the caller: whether a key is required, the route, the
 * voices the server documents, the name its errors carry.
 */

/**
 * How a server synthesizes: OpenAI's `/v1/audio/speech`, which answers with the
 * audio bytes, or a chat completion with an `audio` object, which answers with
 * base64 audio inside the JSON — the shape OpenAI gave its audio chat models,
 * and the only one some gateways expose (their `/v1/audio/speech` is a 404).
 */
export type SynthesisRoute = 'speech' | 'chat';

export type OpenAICompatibleConfig = {
  /** The provider's id: the voice ids' prefix and the cache's provider key. */
  id: ProviderId;
  /** What the errors call the server: "OpenAI speech: HTTP 502". */
  label: string;
  apiKey: string;
  baseURL: string;
  /**
   * Sent with every request, before the Authorization header. For gateways
   * that authenticate with their own headers — a Cloudflare Access service
   * token (`CF-Access-Client-Id` / `CF-Access-Client-Secret`), a reverse
   * proxy with a custom header — in front of a server that has no key.
   */
  headers?: Record<string, string>;
  model: string;
  /** Comma-separated voice ids to offer; empty means "ask the server, else `defaultVoices`, else nothing". */
  voices?: string;
  /**
   * Whether a request without a key is refused before it goes out — a
   * hosted service, which answers 401 otherwise. A compatible server may
   * have none (Kokoro-FastAPI, Chatterbox-TTS-Server) or sit behind a
   * gateway that wants other headers: with no key the request goes out
   * without Authorization, and a server that wanted one answers 401.
   */
  keyRequired: boolean;
  route: SynthesisRoute;
  /** MiMo returns a WAV with its own sample rate. Other chat gateways use MP3. */
  chatFormat?: 'wav' | 'mp3';
  /** The voices the server documents, for one that publishes no list; none when absent. */
  defaultVoices?: readonly string[];
};

/** What the speech route is asked for first, and what it is asked for after a server refuses that (ADR 0013). */
export const PCM_FORMAT = 'pcm';
export const FALLBACK_FORMAT = 'mp3';
/** The statuses a server refuses an unknown `response_format` with: 400, and FastAPI's 422 for a value outside a `Literal` (#65). */
const FORMAT_REFUSALS: readonly number[] = [400, 422];

/**
 * The servers that have *proved* they cannot do PCM, by answering the MP3
 * request that followed their refusal: one for the running app, whatever the
 * number of Provider objects (#202). A Reading and a Download build a Provider
 * for every sentence they send (`synthesize` in `src/offline/runtime.ts`), so a
 * memory inside one was gone by the next sentence, and every sentence paid the
 * refusal again. Kept by Provider, Address and Model, the same arrangement as
 * Fish's `sharedVoiceCache` and Speechify's `sharedQueue`; a test hands in its
 * own and stays isolated.
 */
export const sharedPcmRefusals = new Set<string>();

/** "alloy, nova" or one per line → ['alloy', 'nova']. */
export function parseVoiceIds(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean))];
}

/**
 * Read a voice list in the shapes OpenAI-compatible servers use — there is
 * no standard: Kokoro-FastAPI answers `{ voices: [{ id, name }] }`, others
 * `{ voices: ["id"] }`, `{ data: [...] }`, or a bare array. Returns [] when
 * nothing usable is found.
 */
export function parseVoiceList(body: unknown): { id: string; label: string }[] {
  const container = body as { voices?: unknown; data?: unknown } | unknown[] | null;
  const items = Array.isArray(container)
    ? container
    : Array.isArray(container?.voices)
      ? container.voices
      : Array.isArray(container?.data)
        ? container.data
        : [];
  const out: { id: string; label: string }[] = [];
  for (const item of items) {
    if (typeof item === 'string') {
      if (item.trim()) out.push({ id: item, label: item });
      continue;
    }
    const obj = item as { id?: unknown; voice_id?: unknown; name?: unknown } | null;
    const id = [obj?.id, obj?.voice_id, obj?.name].find((v): v is string => typeof v === 'string' && !!v.trim());
    if (!id) continue;
    const name = typeof obj?.name === 'string' && obj.name.trim() ? obj.name : id;
    out.push({ id, label: name });
  }
  return out;
}

/** `{ data: [{ id }] }` as OpenAI answers, or `{ models: [...] }`, or a bare array. */
export function parseModelList(body: unknown): string[] {
  const container = body as { data?: unknown; models?: unknown } | unknown[] | null;
  const items = Array.isArray(container)
    ? container
    : Array.isArray(container?.data)
      ? container.data
      : Array.isArray(container?.models)
        ? container.models
        : [];
  const out: string[] = [];
  for (const item of items) {
    const id = typeof item === 'string' ? item : (item as { id?: unknown } | null)?.id;
    if (typeof id === 'string' && id.trim() && !out.includes(id)) out.push(id);
  }
  return out;
}

function statusError(status: number, what: string): SynthesisError {
  if (status === 401 || status === 403) return new SynthesisError('auth', `${what}: the server rejected the API key (${status})`);
  if (status === 429) return new SynthesisError('rate-limit', `${what}: rate limited (429)`);
  // The server's passing failure: a synthesis asks it again (#237, ADR 0084)
  if (status >= 500) return new ServerError(status, `${what}: HTTP ${status}`);
  return new SynthesisError('unknown', `${what}: HTTP ${status}`);
}

/**
 * The typed error for a refused request. OpenAI reports an exhausted
 * balance as 429 with code "insufficient_quota" — the same status as rate
 * limiting, told apart only by the body. Any other refusal quotes the
 * server's reason after the status, when the body gives one: a wrong voice
 * id is the common case, and the server names the right ones.
 */
function refusalFrom(status: number, body: string, what: string): SynthesisError {
  if (status === 429 && /insufficient_quota|exceeded your current quota/i.test(body)) {
    return new SynthesisError('quota', 'The server refused to synthesize: quota exceeded (insufficient_quota)');
  }
  const error = statusError(status, what);
  const reason = error.kind === 'unknown' ? serverReason(body) : '';
  const message = reason ? `${error.message} — ${reason}` : error.message;
  if (status === 402) return new SynthesisError('quota', message);
  if (!reason) return error;
  return error instanceof ServerError ? new ServerError(status, message) : new SynthesisError('unknown', message);
}

/** The base64 audio of a chat completion reply, `choices[0].message.audio.data`; null when the reply carries none. */
export function chatAudioData(reply: unknown): string | null {
  const choices = (reply as { choices?: unknown } | null)?.choices;
  const first = (Array.isArray(choices) ? choices[0] : null) as { message?: { audio?: { data?: unknown } | null } | null } | null;
  const data = first?.message?.audio?.data;
  return typeof data === 'string' && data ? data : null;
}

export type OpenAICompatibleDeps = {
  fetch: typeof fetch;
  /** The servers known to refuse PCM; the module's shared one when absent. */
  pcmRefusals?: Set<string>;
  /** The pause before a 5xx is asked again; `setTimeout` when absent, nothing in the tests. */
  wait?: (ms: number) => Promise<void>;
};

export function createOpenAICompatibleProvider(cfg: OpenAICompatibleConfig, deps: OpenAICompatibleDeps): TTSProvider & Required<Pick<TTSProvider, 'listModels'>> {
  // Tolerates the SDK's `/v1` suffix and trailing slashes
  const { base, endpoint } = providerAddress(cfg.baseURL);
  const authHeaders = (): Record<string, string> => ({
    ...(cfg.headers ?? {}),
    ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
  });
  const missingKey = () => cfg.keyRequired && !cfg.apiKey;
  const noKey = () => new SynthesisError('no-key', `${cfg.label} API key is not set`);

  /**
   * Whether this server has *proved* it cannot do PCM, by answering the MP3
   * request that followed its refusal. Only a successful fallback records it,
   * so a 400 about anything else — a voice id the server does not have is the
   * common one — cannot latch a server into MP3. It is kept until the app is
   * closed; another Address or Model is asked for PCM again.
   */
  const pcmRefusals = deps.pcmRefusals ?? sharedPcmRefusals;
  const pause = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const server = () => `${cfg.id} ${endpoint('')} ${cfg.model}`;

  async function get(path: string, signal?: AbortSignal): Promise<Response> {
    throwIfAborted(signal, cfg.label);
    try {
      return await deps.fetch(endpoint(path), { headers: authHeaders(), signal });
    } catch (e) {
      throwIfAborted(signal, cfg.label);
      throw new SynthesisError('network', `Cannot reach ${base}: ${e}`);
    }
  }

  async function post(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
    throwIfAborted(signal, cfg.label);
    try {
      return await deps.fetch(endpoint(path), {
        method: 'POST',
        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
    } catch (e) {
      throwIfAborted(signal, cfg.label);
      // Named as the Voice list names it, so the owner of a server of their own knows which to look at (#280)
      throw new SynthesisError('network', `Cannot reach ${base}: ${e}`);
    }
  }

  /**
   * One synthesis on the speech route, which answers with the bytes.
   *
   * PCM is asked for first, because that is what the playback engine wants and
   * because it deletes the encoder padding that would otherwise be audible at
   * every sentence boundary (ADR 0013). But this route is spoken by *any*
   * server, and a self-hosted one may only emit MP3: a 400 or a 422 — the
   * statuses a server uses for a `response_format` it does not know, 422
   * being FastAPI's (the owner's Chatterbox, #65) — switches this sentence to
   * MP3. Its retries keep that format. Other sentences learn it only once
   * a fallback produces audio.
   */
  function speechAttempt(text: string, voice: string, signal?: AbortSignal) {
    const what = `${cfg.label} speech`;
    const ask = (format: string) => post('/v1/audio/speech', { model: cfg.model, voice, input: text, response_format: format }, signal);
    const knownMp3 = pcmRefusals.has(server());
    let format = knownMp3 ? FALLBACK_FORMAT : PCM_FORMAT;
    return async (): Promise<SynthesisResult> => {
      let response = await ask(format);
      if (format === PCM_FORMAT && FORMAT_REFUSALS.includes(response.status)) {
        await responseErrorText(response, what, signal);
        format = FALLBACK_FORMAT;
        response = await ask(format);
      }
      if (!response.ok) throw refusalFrom(response.status, await responseErrorText(response, what, signal), what);
      const clip = await responseAudio(response, what, signal);
      if (format === PCM_FORMAT) return clip;
      pcmRefusals.add(server());
      return { ...clip, note: knownMp3 ? 'the server does not do PCM; asked for MP3' : 'the server refused PCM; asked for MP3' };
    };
  }

  /**
   * One synthesis on the chat route. The text goes as an `assistant` message
   * with an `audio` object naming the voice and format, and the audio comes
   * back as base64 in `choices[0].message.audio.data`; a reply without it — a
   * chat model in the Model field answers text — is an error here, at a
   * connection check and while reading alike, never a silent empty clip.
   *
   * A known MiMo server supplies its WAV header and sample rate. The generic
   * gateway route keeps requesting MP3.
   */
  async function speakOnChatRoute(text: string, voice: string, signal?: AbortSignal): Promise<SynthesisResult> {
    const what = 'chat/completions audio';
    const format = cfg.chatFormat ?? FALLBACK_FORMAT;
    const response = await post('/v1/chat/completions', { model: cfg.model, messages: [{ role: 'assistant', content: text }], audio: { format, voice } }, signal);
    if (!response.ok) throw refusalFrom(response.status, await responseErrorText(response, what, signal), what);
    let reply: unknown;
    try {
      reply = await responseJSON(response, what, signal);
    } catch (error) {
      if (error instanceof SynthesisError) throw error;
      throw new SynthesisError('unknown', `${what}: the reply was not JSON`);
    }
    const data = chatAudioData(reply);
    if (!data) throw new SynthesisError('unknown', `${what}: the reply carried no audio — is "${cfg.model}" a speech model?`);
    try {
      const bytes = base64ToBytes(data);
      if (!bytes.length) throw new SynthesisError('unknown', `${what}: the reply carried no audio`);
      return { ...encodedClip(bytes, format === 'wav' ? 'audio/wav' : 'audio/mpeg'), note: 'audio through /v1/chat/completions' };
    } catch (e) {
      if (e instanceof SynthesisError) throw e;
      throw new SynthesisError('unknown', `${what}: the audio was not valid base64 (${e})`);
    }
  }

  /**
   * One synthesis on the configured route, asked again after a 5xx, three
   * tries in all (#237, ADR 0084). A try on the speech route is its PCM
   * request and, after a refusal of the format, its MP3 one.
   */
  const speak = (text: string, voice: string, signal?: AbortSignal): Promise<SynthesisResult> =>
    askThroughServerErrors(
      cfg.route === 'chat' ? () => speakOnChatRoute(text, voice, signal) : speechAttempt(text, voice, signal),
      { pause, signal, what: cfg.label },
    );

  /**
   * The voices the server publishes on /v1/audio/voices (a common extension
   * of OpenAI-compatible servers — OpenAI itself answers 404), or null when
   * it publishes none: a 404 or a 405, or a reply with no voices in it. Any
   * other refusal is an error (ADR 0079).
   */
  async function publishedVoices(signal?: AbortSignal): Promise<VoiceInfo[] | null> {
    const response = await get('/v1/audio/voices', signal);
    throwIfAborted(signal, cfg.label);
    if (response.ok) {
      let body: unknown = null;
      try {
        body = await responseJSON(response, `${base}/v1/audio/voices`, signal);
      } catch (error) {
        if (error instanceof SynthesisError) throw error;
        // Not JSON: the route exists but is something else; fall through
      }
      const published = parseVoiceList(body);
      return published.length ? published.map((v) => ({ ...v, locale: MULTILINGUAL })) : null;
    }
    if (response.status !== 404 && response.status !== 405) {
      // A missing listing route permits documented names. A gateway failure
      // does not: caching those names would prevent the next open retrying.
      const what = `${base}/v1/audio/voices`;
      if (response.status >= 500) throw new SynthesisError('network', `${what}: HTTP ${response.status}`);
      throw statusError(response.status, what);
    }
    return null;
  }

  /**
   * The model ids the server offers, or null when it publishes no model list:
   * a 404 or a 405 (Chatterbox-TTS-Server answers 404), or a reply that is not
   * JSON. A refused key is an error.
   */
  async function publishedModels(signal?: AbortSignal): Promise<string[] | null> {
    const url = `${base}/v1/models`;
    const response = await get('/v1/models', signal);
    throwIfAborted(signal, cfg.label);
    if (response.status === 404 || response.status === 405) return null;
    if (!response.ok) throw statusError(response.status, url);
    try {
      return parseModelList(await responseJSON(response, url, signal));
    } catch (error) {
      if (error instanceof SynthesisError) throw error;
      return null;
    }
  }

  /**
   * Whether the synthesis route is there, asked without asking it to speak
   * (#209, ADR 0026): a POST of `{}`, which carries no text, so nothing is
   * synthesized or billed. A server refuses a body missing `model`, `input` and
   * `voice` before it looks at any of them — FastAPI with 422, OpenAI with 400
   * — while a body naming a voice can be answered 404 by a real route
   * (Chatterbox-TTS-Server's, for a voice file it does not have). So a 404 or
   * a 405 here, or a web page, says there is no speech API at the Address.
   */
  async function synthesisRouteAnswers(signal?: AbortSignal): Promise<void> {
    const route = cfg.route === 'chat' ? '/v1/chat/completions' : '/v1/audio/speech';
    const response = await post(route, {}, signal);
    throwIfAborted(signal, cfg.label);
    if (response.status === 401 || response.status === 403) throw statusError(response.status, `${base}${route}`);
    const page = response.ok && /text\/html/i.test(response.headers.get('Content-Type') ?? '');
    if (response.status === 404 || response.status === 405 || page) {
      throw new SynthesisError('unknown', `${cfg.label}: nothing at ${base} answers ${route} (HTTP ${response.status}${page ? ', a web page' : ''}). Check the Address.`);
    }
  }

  const provider: TTSProvider & Required<Pick<TTSProvider, 'listModels'>> = {
    id: cfg.id,
    // OpenAI's speech endpoint returns no timing information at all, and
    // neither does the chat route (a probed gateway's `transcript` is null,
    // 2026-09-06). Nothing is estimated to fill the gap (ADR 0005).
    capabilities: { wordTimestamps: false },

    /**
     * Voices, in order of trust: the ones the owner typed; the ones the
     * server publishes on /v1/audio/voices (a common extension of
     * OpenAI-compatible servers — OpenAI itself answers 404); the ones the
     * caller documents for it (OpenAI's own list). A server that cannot be
     * reached at all is an error, not a reason to show the documented names
     * for it.
     */
    async listVoices(options?: ListVoicesOptions): Promise<VoiceInfo[]> {
      const custom = parseVoiceIds(cfg.voices ?? '');
      if (custom.length) return custom.map((id) => ({ id, label: id, locale: MULTILINGUAL }));
      const published = await publishedVoices(options?.signal);
      return published ?? (cfg.defaultVoices ?? []).map((id) => ({ id, label: id, locale: MULTILINGUAL }));
    },

    /** The model ids the server offers, none when it publishes no list; the cheapest authenticated request the API has. */
    async listModels({ signal } = {}): Promise<string[]> {
      if (missingKey()) throw noKey();
      return (await publishedModels(signal)) ?? [];
    },

    /**
     * That an API is at the Address and takes the key, without synthesizing
     * (ADR 0026). A model list proves it, and a voice list of the server's own
     * does. A server that publishes neither (#209) has only the speech route,
     * or no speech API at all, and the documented voices `listVoices` would
     * then give say nothing about which: so the speech route is asked whether
     * it is there.
     */
    async checkConnection({ signal } = {}): Promise<void> {
      if (missingKey()) throw noKey();
      if ((await publishedModels(signal))?.length) return;
      if (await publishedVoices(signal)) return;
      await synthesisRouteAnswers(signal);
    },

    /**
     * A two-character request on the configured route, discarded.
     * listModels proves the key is accepted; only an actual synthesis
     * proves the account can spend, the voice is accepted and — on the
     * chat route — the model answers audio at all.
     */
    async checkSynthesis(voice: string): Promise<void> {
      if (missingKey()) throw noKey();
      await speak('Hi', voice);
    },

    async synthesize(text: string, o: SynthesisOptions): Promise<SynthesisResult> {
      if (missingKey()) throw noKey();
      return speak(text, o.voice, o.signal);
    },
  };
  return provider;
}
