import { alignWords, describeAlignment } from '../../align';
import type { TimedWord } from '../../align';
import { base64ToBytes, readClip } from '../audio';
import { providerAddress } from '../base-url';
import { SynthesisError } from '../errors';
import { responseAudio, responseJSON, throwIfAborted } from '../response';
import { askThroughServerErrors, ServerError } from '../server-error';
import type { ListVoicesOptions, SynthesisOptions, SynthesisResult, TTSProvider, VoiceInfo } from '../types';

/** Kokoro voice ids encode language and gender via a prefix, e.g. af_bella = American Female. */
const LOCALE_BY_PREFIX: Record<string, string> = {
  a: 'en-US',
  b: 'en-GB',
  z: 'zh-CN',
  j: 'ja-JP',
  e: 'es-ES',
  f: 'fr-FR',
  h: 'hi-IN',
  i: 'it-IT',
  p: 'pt-BR',
};

export function localeForKokoroVoice(voiceId: string): string {
  const underscore = voiceId.indexOf('_');
  if (underscore < 1) return 'en-US';
  return LOCALE_BY_PREFIX[voiceId[0]] ?? 'en-US';
}

type CaptionedResponse = {
  audio?: string;
  timestamps?: { word?: string; start_time?: number; end_time?: number }[];
};

function toTimedWords(raw: CaptionedResponse['timestamps']): TimedWord[] {
  if (!Array.isArray(raw)) return [];
  const words: TimedWord[] = [];
  for (const t of raw) {
    if (typeof t?.word !== 'string' || typeof t.start_time !== 'number' || typeof t.end_time !== 'number') {
      continue;
    }
    if (!Number.isFinite(t.start_time) || !Number.isFinite(t.end_time) || t.end_time < t.start_time) continue;
    words.push({ text: t.word, start: t.start_time, end: t.end_time });
  }
  return words;
}

/**
 * The system's reason when it refused a request over the connection's security
 * rather than for want of a server: a TLS failure, a certificate it would not
 * trust, an App Transport Security refusal (#210). Read from the error's text,
 * the only place Expo's fetch puts it (`UnexpectedException` carries the
 * error's `localizedDescription`); a reason worded otherwise is asked about as
 * any other failure is.
 */
const SECURE_CONNECTION = /secure connection|certificate/i;

export type LocalEngineDeps = {
  fetch: typeof fetch;
  /**
   * Sent with every request. For a gateway in front of the server — a
   * Cloudflare Access service token (`CF-Access-Client-Id` /
   * `CF-Access-Client-Secret`), a reverse proxy with its own header — so
   * that the Local engine, and with it word-level highlighting, works from
   * another machine.
   */
  headers?: Record<string, string>;
  /** The pause before a 5xx is asked again; `setTimeout` when absent, nothing in the tests. */
  wait?: (ms: number) => Promise<void>;
};

function createKokoroProvider(rawBaseURL: string, deps: LocalEngineDeps): TTSProvider {
  // "http://localhost:8880/v1/" is what the OpenAI SDK docs teach; the paths
  // below already start with /v1 or /dev
  const { base: baseURL, endpoint } = providerAddress(rawBaseURL);
  // A gateway answers 401/403 when the credentials are missing or wrong;
  // that is a different problem from the server being down, and the owner is
  // told so ("rejected the credentials") instead of being sent to Docker.
  // A 5xx is the server's passing failure, which a synthesis asks again (#237, ADR 0084).
  function statusError(what: string, status: number): SynthesisError {
    if (status === 401 || status === 403) return new SynthesisError('auth', `${what}: the server rejected the credentials (${status})`);
    if (status === 402) return new SynthesisError('quota', `${what} returned 402`);
    if (status === 429) return new SynthesisError('rate-limit', `${what}: rate limited (429)`);
    if (status >= 500) return new ServerError(status, `${what} returned ${status}`);
    return new SynthesisError('unknown', `${what} returned ${status}`);
  }
  const pause = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const call = async (path: string, init: RequestInit): Promise<Response> => {
    throwIfAborted(init.signal, 'Kokoro');
    const headers = { ...(deps.headers ?? {}), ...((init.headers as Record<string, string> | undefined) ?? {}) };
    let response: Response;
    try {
      response = await deps.fetch(endpoint(path), { ...init, headers });
    } catch (e) {
      throwIfAborted(init.signal, 'Kokoro');
      // fetch throws outright when the local server isn't up. This must be
      // distinguished here, otherwise the owner would just see a "network
      // error" and go check their own broadband. The message is shown as it
      // is, so it names the address that was tried, asks whether the server is
      // running, and gives the system's reason after it. When that reason is
      // about the secure connection the question is left out (#210): the
      // server was reached, or never asked, and the reason says what failed.
      const reason = String(e);
      const question = SECURE_CONNECTION.test(reason) ? '' : ' Is the server running?';
      throw new SynthesisError('local-server-down', `Cannot reach Kokoro at ${baseURL}.${question} (${reason})`);
    }
    throwIfAborted(init.signal, 'Kokoro');
    return response;
  };

  /**
   * What is asked for on both routes. `pcm` because ADR 0013 wants samples and
   * Kokoro-FastAPI's format list has them; `stream: false` because the captioned
   * route otherwise answers newline-delimited JSON chunks, which is not one JSON
   * document and fails to parse. There is no `speed`: Natural Pace (ADR 0009).
   */
  const payloadFor = (text: string, voice: string) => ({
    model: 'kokoro',
    input: text,
    voice,
    response_format: 'pcm',
    return_timestamps: true,
    stream: false,
  });

  /** One try of a synthesis: the captioned route, and the plain one when that gives no audio. */
  async function synthesizeOnce(text: string, o: SynthesisOptions): Promise<SynthesisResult> {
    const init: RequestInit = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payloadFor(text, o.voice)),
      signal: o.signal,
    };

    const captioned = await call('/dev/captioned_speech', init);
    if ([401, 402, 403].includes(captioned.status)) {
      // The same gateway checks credentials and payment on the plain route.
      throw statusError('Kokoro speech', captioned.status);
    }

    if (captioned.ok) {
      let body: CaptionedResponse | null;
      try {
        body = await responseJSON(captioned, 'Kokoro speech', o.signal);
      } catch (e) {
        if (e instanceof SynthesisError) throw e;
        throw new SynthesisError('decode-failed', `Kokoro captioned response is not valid JSON: ${e}`);
      }
      // An empty string is no audio either: the plain route is asked, and refuses a reply with none (#235).
      if (typeof body?.audio === 'string' && body.audio.trim()) {
        // The audio arrives inside JSON, so there is no Content-Type to read:
        // readClip has only the bytes to go on, and reports `encoded` if a
        // server ignored `response_format` and sent a container anyway.
        let clip: SynthesisResult;
        try {
          clip = readClip(base64ToBytes(body.audio));
        } catch (e) {
          if (e instanceof SynthesisError) throw e;
          throw new SynthesisError('decode-failed', `Kokoro audio is not valid base64: ${e}`);
        }
        const words = toTimedWords(body.timestamps);
        if (!words.length) return { ...clip, note: 'the captioned reply came without word timestamps' };
        // The server speaks a rewritten text and returns its words; the
        // aligner pairs what it can and bridges the rest, and the debug line
        // says how much of each
        const aligned = alignWords(words, text);
        if (!aligned.timestamps.length) return { ...clip, note: `none of the ${words.length} words the server returned is in the text` };
        const note = describeAlignment(aligned);
        return { ...clip, timestamps: aligned.timestamps, ...(note ? { note } : {}) };
      }
    }

    // Older versions or minimal deployments may not have
    // /dev/captioned_speech. Fall back to the plain endpoint, at the cost
    // of losing word timings — ADR 0005: fall back to utterance level rather
    // than estimating. The note says why, so the debug output can tell a
    // wrong server from a wordless voice.
    const note = captioned.ok
      ? 'the captioned reply had no audio; fell back to /v1/audio/speech'
      : `/dev/captioned_speech returned ${captioned.status}; fell back to /v1/audio/speech`;
    const plain = await call('/v1/audio/speech', init);
    if (!plain.ok) {
      throw statusError('Kokoro speech', plain.status);
    }
    return { ...await responseAudio(plain, 'Kokoro speech', o.signal), note };
  }

  return {
    id: 'local',
    capabilities: { wordTimestamps: true },

    async listVoices(options?: ListVoicesOptions): Promise<VoiceInfo[]> {
      const response = await call('/v1/audio/voices', { signal: options?.signal });
      if (!response.ok) {
        throw statusError('Kokoro voices', response.status);
      }
      let body: { voices?: unknown } | null;
      try {
        body = await responseJSON(response, 'Kokoro voices', options?.signal);
      } catch (e) {
        if (e instanceof SynthesisError) throw e;
        throw new SynthesisError('decode-failed', `Kokoro voices response is not valid JSON: ${e}`);
      }
      // Older servers list plain ids; current Kokoro-FastAPI lists
      // `{ id, name }` objects. Accept both, or the list comes back empty.
      const entries = Array.isArray(body?.voices) ? body.voices : [];
      const voices: VoiceInfo[] = [];
      for (const entry of entries) {
        const id = typeof entry === 'string' ? entry : (entry as { id?: unknown })?.id;
        if (typeof id !== 'string' || !id.trim()) continue;
        const name = (entry as { name?: unknown })?.name;
        voices.push({ id, label: typeof name === 'string' && name.trim() ? name : id, locale: localeForKokoroVoice(id) });
      }
      return voices;
    },

    /**
     * One synthesis, asked again after a 5xx, three tries in all (#237, ADR
     * 0084). A try is the captioned request and its fallback to the plain
     * route, so a 5xx counts only when the plain route answered it too.
     */
    synthesize(text: string, o: SynthesisOptions): Promise<SynthesisResult> {
      return askThroughServerErrors(() => synthesizeOnce(text, o), { pause, signal: o.signal, what: 'Kokoro' });
    },

    /**
     * Any OpenAI-compatible server answers /v1/audio/voices and
     * /v1/audio/speech, so a wrong address "works" with the word timings
     * silently gone. This proves /dev/captioned_speech itself, so a connection
     * check can say so while the owner is still looking at the settings.
     */
    async checkWordTimestamps(voice: string): Promise<{ ok: boolean; detail?: string }> {
      const init: RequestInit = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payloadFor('Test.', voice)),
      };
      const notKokoro = 'this looks like a plain OpenAI-compatible server (choose OpenAI Compatible), or an old Kokoro-FastAPI';
      const captioned = await call('/dev/captioned_speech', init);
      if (captioned.status === 401 || captioned.status === 403) {
        throw statusError('Kokoro speech', captioned.status);
      }
      if (!captioned.ok) {
        return { ok: false, detail: `/dev/captioned_speech returned ${captioned.status} — ${notKokoro}` };
      }
      let body: CaptionedResponse | null;
      try {
        body = await responseJSON(captioned, 'Kokoro speech');
      } catch (error) {
        if (error instanceof SynthesisError) throw error;
        return { ok: false, detail: `the reply to /dev/captioned_speech is not captioned JSON — ${notKokoro}` };
      }
      return toTimedWords(body?.timestamps).length
        ? { ok: true }
        : { ok: false, detail: 'the server answered /dev/captioned_speech without word timestamps' };
    },
  };
}

export const kokoroAdapter = {
  id: 'kokoro',
  label: 'Kokoro-FastAPI',
  voiceName: 'Kokoro',
  site: { host: 'github.com/remsky/Kokoro-FastAPI', url: 'https://github.com/remsky/Kokoro-FastAPI' },
  defaultBaseURL: 'http://localhost:8880',
  capabilities: { wordTimestamps: true },
  create: createKokoroProvider,
};
