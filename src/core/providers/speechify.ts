import { graphemeSegments } from 'unicode-segmenter/grapheme';
import { alignWordsToText, type TimedWord } from '../align';
import { PCM_SAMPLE_RATE, base64ToBytes, concatBytes, encodedClip, pcmSeconds } from './audio';
import { SynthesisError } from './errors';
import { consume, responseErrorText, responseJSON, throwIfAborted } from './response';
import { mayRetryServerError, serverErrorNote, serverErrorPause } from './server-error';
import { MULTILINGUAL, type ListVoicesOptions, type SynthesisOptions, type SynthesisResult, type Timestamp, type TTSProvider, type VoiceInfo } from './types';

/**
 * Speechify: the Simba models over `POST /v1/audio/speech`, behind one API key.
 * Measured against the live API on 2026-09-09
 * (Zotero-TTS `notes/NOTES_2026-09-09.md`):
 * - the voice list is paginated, 200 a page, 992 voices in five pages, and
 *   every voice has exactly one locale — kept in the published id, since
 *   the locale is what synthesis needs: the model (the API's own rule,
 *   `simba-3.2` for English and `simba-3.0` for everything else) and the
 *   `language` hint that keeps a multilingual voice in its language. A
 *   wrong key is a 401 on the list, so the list is the connection check;
 * - the reply is JSON: base64 audio beside `speech_marks`, whose chunks
 *   carry a word's text and its milliseconds — and character offsets that
 *   drift by one per full-width punctuation mark on CJK text, so the words
 *   are aligned by their text (`core/align.ts`), never by the offsets;
 * - the Free plan allows one request at a time and one per second: every
 *   request goes through one queue shared by every instance (a provider is
 *   built per call), one at a time unless a download was given more by the
 *   owner (`atOnce`, #64), a Reading's ahead of a download's still waiting
 *   (`download`, #75), and a 429 waits what Retry-After says and asks again;
 * - the route takes 2,000 characters: a longer utterance is split and the
 *   pieces asked for separately;
 * - `* * *` answered 502 after a minute: text with no letter and no digit
 *   is never sent, and answers empty audio, which plays as a short pause.
 *
 * The plugin asked for MP3 and wrapped the split pieces' samples in a WAV of
 * its own. Under ADR 0013 both go: PCM is asked for throughout, and the pieces
 * are joined as samples, which is also what removes the encoder padding that
 * was audible at every piece boundary.
 */

export type SpeechifyConfig = {
  apiKey: string;
  /**
   * How many requests may be out with this instance's (#64): the owner's
   * Sentences at once for a download, one when absent, which is every reading.
   */
  atOnce?: number;
  /**
   * Whether this instance's requests are a Download's, which wait behind
   * every other request still waiting (#75). Absent for a Reading, the voice
   * list and the connection check, which the owner is waiting on now.
   */
  download?: boolean;
};

export type SpeechifyDeps = {
  fetch: typeof fetch;
  /** The pause before a retry; `setTimeout` when absent, nothing in the tests. */
  wait?: (ms: number) => Promise<void>;
  /** The queue every request goes through; the module's shared one when absent, so instances built per call share one limit. */
  queue?: RequestQueue;
};

export const SPEECHIFY_API = 'https://api.speechify.ai';
/** The API's recommendation for English voices — every English voice lists it — and its default for the rest (its models list, 2026-09-09). */
export const MODEL_ENGLISH = 'simba-3.2';
export const MODEL_OTHER = 'simba-3.0';
/**
 * Raw 16-bit samples at 24 kHz, the one format that needs no decoding
 * (ADR 0013). The plugin asked for `mp3_24000_64` to halve the bytes it cached;
 * that trade is gone now that the cache holds samples either way.
 */
export const OUTPUT_FORMAT = 'pcm_24000';
/** What the route takes: 400 "Field input must not exceed 2000 characters" above it (measured 2026-09-09). */
export const MAX_INPUT_CHARS = 2000;
/** The most the list route gives per page; 992 voices are five pages. */
export const PAGE_SIZE = 200;
const MAX_PAGES = 25;
/** How many times a 429 is waited out before it surfaces; the free plan's cap is one request at a time, one per second. */
export const RATE_LIMIT_RETRIES = 3;
const RETRY_AFTER_DEFAULT_MS = 1000;
const RETRY_AFTER_MAX_MS = 5000;

/**
 * Each request with a width: it is sent once fewer than its width are out,
 * and one waiting at the head holds back everything behind it. A width of one
 * is one at a time, which the Free plan needs — it refuses a second
 * simultaneous request with a 429, and the prefetcher sends up to five. A
 * download the owner allowed more carries more (#64).
 *
 * A Download's request joins the back of the queue. Any other — a Reading's,
 * the voice list, the connection check — goes in front of every Download's
 * request still waiting and behind the others like it (#75). None is ever
 * sent ahead of a request already out, so a Reading, one at a time, waits for
 * what is out when it asks and for nothing behind it. Which kind a request is
 * is said by `download`, not read off its width: a Download at one sentence
 * at a time has a Reading's width. A task whose signal was aborted while it
 * waited is rejected unsent.
 */
export class RequestQueue {
  private out = 0;
  private readonly waiting: { width: number; download: boolean; start(): void }[] = [];

  run<T>(task: () => Promise<T>, signal?: AbortSignal, width = 1, download = false): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const cancelled = () => reject(new SynthesisError('unknown', 'aborted while waiting for the queue'));
      if (signal?.aborted) return cancelled();
      const start = () => {
        signal?.removeEventListener('abort', onAbort);
        if (signal?.aborted) return cancelled();
        this.out++;
        (async () => task())().then(resolve, reject).finally(() => { this.out--; this.next(); });
      };
      const entry = { width: Math.max(1, Math.floor(width) || 1), download, start };
      const onAbort = () => {
        const index = this.waiting.indexOf(entry);
        if (index < 0) return;
        this.waiting.splice(index, 1);
        cancelled();
        this.next(); // A wider Download behind this entry may already have a free slot.
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const firstDownload = download ? -1 : this.waiting.findIndex((waiting) => waiting.download);
      if (firstDownload < 0) this.waiting.push(entry);
      else this.waiting.splice(firstDownload, 0, entry);
      this.next();
    });
  }

  private next(): void {
    while (this.waiting.length && this.out < this.waiting[0]!.width) this.waiting.shift()!.start();
  }
}

/** The queue of the running app: one per module, whatever the number of provider instances. */
export const sharedQueue = new RequestQueue();

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** A voice as `GET /v1/voices` lists it; the fields that are read. */
export type SpeechifyVoice = { id?: unknown; display_name?: unknown; gender?: unknown; locale?: unknown };

/**
 * The voices as the catalog lists them: the locale in front of the id, the
 * display name with the gender as the label, and the id appended where two
 * voices share a name and gender (five names do, measured 2026-09-09). A
 * voice without a locale goes to the multilingual group.
 */
export function speechifyVoices(list: readonly SpeechifyVoice[]): VoiceInfo[] {
  const entries = list.flatMap((voice) => {
    const id = str(voice?.id);
    if (!id) return [];
    const locale = str(voice.locale) || MULTILINGUAL;
    if (!LOCALE.test(locale)) return [];
    const gender = str(voice.gender);
    return [{ id, locale, name: str(voice.display_name) || id, gender: gender === 'male' || gender === 'female' ? gender : '' }];
  });
  const shared = new Map<string, number>();
  for (const entry of entries) {
    const key = `${entry.name}|${entry.gender}`;
    shared.set(key, (shared.get(key) ?? 0) + 1);
  }
  return entries.map((entry) => {
    const inside = [entry.gender, (shared.get(`${entry.name}|${entry.gender}`) ?? 0) > 1 ? entry.id : ''].filter(Boolean).join(', ');
    return { id: `${entry.locale}/${entry.id}`, label: inside ? `${entry.name} (${inside})` : entry.name, locale: entry.locale };
  });
}

const LOCALE = /^(?:mul|[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)$/;

/** A published voice id back into its locale and Speechify id; null for anything else. */
export function decodeSpeechifyVoice(encoded: string): { locale: string; id: string } | null {
  const at = encoded.indexOf('/');
  if (at < 1) return null;
  const locale = encoded.slice(0, at);
  const id = encoded.slice(at + 1);
  if (!id || !LOCALE.test(locale)) return null;
  return { locale, id };
}

/** The API's own rule: `simba-3.2` serves every English voice, `simba-3.0` every other language. */
export function modelForLocale(locale: string): string {
  return /^en(?:-|$)/i.test(locale) ? MODEL_ENGLISH : MODEL_OTHER;
}

/** Whether there is anything to say: a letter or a digit. `* * *` cost 60 s and a 502 (measured 2026-09-09). */
export function isSpeakable(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/**
 * An utterance over the cap in pieces the route takes: each cut at the last
 * sentence end before the cap, else the last whitespace, else the cap
 * itself. The pieces concatenate back to the text, so `offset` is where
 * each begins in it.
 */
export function splitForSpeechify(text: string, max = MAX_INPUT_CHARS): { text: string; offset: number }[] {
  if (text.length <= max) return [{ text, offset: 0 }];
  // Even a preferred break may fall before a combining mark or inside CRLF.
  const boundary = new Uint8Array(text.length);
  for (const { index } of graphemeSegments(text)) boundary[index] = 1;
  const pieces: { text: string; offset: number }[] = [];
  let offset = 0;
  while (text.length - offset > max) {
    const window = text.slice(offset, offset + max);
    let cut = 0;
    for (const match of window.matchAll(/[。！？]|[.!?]\s/g)) {
      const end = match.index + match[0].length;
      if (boundary[offset + end]) cut = end;
    }
    if (cut < 1) {
      for (let i = window.length - 1; i >= 0; i--) {
        if (/\s/.test(window[i]) && boundary[offset + i + 1]) {
          cut = i + 1;
          break;
        }
      }
    }
    if (cut < 1) {
      cut = window.length;
      while (cut && !boundary[offset + cut]) cut--;
      if (!cut) throw new RangeError('Speechify input limit cannot fit one character.');
    }
    pieces.push({ text: window.slice(0, cut), offset });
    offset += cut;
  }
  pieces.push({ text: text.slice(offset), offset });
  return pieces;
}

/** What the reply's `audio_format` names, for the formats the API can answer with other than `pcm`. */
const MIME: Record<string, string> = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', aac: 'audio/aac' };

type SpeechReply = { audio_data?: unknown; audio_format?: unknown; speech_marks?: unknown };

/** The chunks of a reply as timed words: the text and the milliseconds, to seconds; anything else is skipped. */
function timedWords(reply: SpeechReply): TimedWord[] {
  const chunks = (reply.speech_marks as { chunks?: unknown } | null)?.chunks;
  if (!Array.isArray(chunks)) return [];
  const out: TimedWord[] = [];
  for (const chunk of chunks) {
    const { value, start_time, end_time } = (chunk ?? {}) as { value?: unknown; start_time?: unknown; end_time?: unknown };
    if (typeof value !== 'string' || typeof start_time !== 'number' || typeof end_time !== 'number') continue;
    if (!Number.isFinite(start_time) || !Number.isFinite(end_time) || end_time < start_time) continue;
    out.push({ text: value, start: start_time / 1000, end: end_time / 1000 });
  }
  return out;
}

/** What a refusal says, from Speechify's `{ error: { code, message } }`; empty for any other body. Whitespace collapsed: a validation message spans lines. */
export function speechifyReason(body: string): { code: string; message: string } {
  try {
    const error = (JSON.parse(body) as { error?: { code?: unknown; message?: unknown } } | null)?.error;
    return { code: str(error?.code), message: str(error?.message).replace(/\s+/g, ' ').slice(0, 300) };
  } catch {
    return { code: '', message: '' };
  }
}

const RATE_CODES = new Set(['rate_limited', 'concurrency_limit_reached']);
const QUOTA = /quota|allowance|usage|credit|payment|insufficient|limit[ _]reached/i;

/**
 * Whether a refusal is the plan's allowance rather than its pace or the
 * key. What the Free plan's hard cap answers is documented nowhere and was
 * not measured (2026-09-09): a 402 is, and so is a code or message naming
 * the allowance on a 403 or a 429 — never the two 429 codes the pace
 * limits answer with, whose messages speak of the plan too, and never a
 * 400, whose limits are the request's own.
 */
function isQuota(status: number, reason: { code: string; message: string }): boolean {
  if (status === 402) return true;
  // A 400 quoting a limit is the request's — "must not exceed 2000 characters" — never the plan's
  if (status !== 403 && status !== 429) return false;
  if (RATE_CODES.has(reason.code)) return false;
  if (status === 429 && !reason.code) {
    // A bare "limit reached" can mean requests per second. Require explicit
    // evidence of an exhausted allowance before stopping the whole Download.
    return /\binsufficient (?:credits?|balance)\b|\bcharacter (?:allowance|quota) (?:used up|exhausted|exceeded)\b/i.test(reason.message);
  }
  return QUOTA.test(`${reason.code} ${reason.message}`);
}

function refusal(status: number, body: string, what: string): SynthesisError {
  const reason = speechifyReason(body);
  const quoted = reason.message ? ` — ${reason.message}` : reason.code ? ` — ${reason.code}` : '';
  if (isQuota(status, reason)) return new SynthesisError('quota', `${what}: Speechify refused to synthesize (${status})${quoted}`);
  if (status === 401 || status === 403) return new SynthesisError('auth', `${what}: Speechify rejected the API key (${status})${quoted}`);
  if (status === 429) return new SynthesisError('rate-limit', `${what}: rate limited (429)${quoted}`);
  return new SynthesisError('unknown', `${what}: HTTP ${status}${quoted}`);
}

/** How long a 429 asks to wait: its Retry-After in seconds, a second without one, five at most. */
function retryAfterMs(response: Response): number {
  const seconds = Number(response.headers.get('Retry-After') ?? '');
  if (!Number.isFinite(seconds) || seconds <= 0) return RETRY_AFTER_DEFAULT_MS;
  return Math.min(RETRY_AFTER_MAX_MS, Math.round(seconds * 1000));
}

export function createSpeechifyProvider(cfg: SpeechifyConfig, deps: SpeechifyDeps): TTSProvider {
  const apiKey = () => cfg.apiKey.trim();
  const headers = (): Record<string, string> => ({ Authorization: `Bearer ${apiKey()}` });
  const queue = deps.queue ?? sharedQueue;
  const pause = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  function requireKey(): void {
    if (!apiKey()) throw new SynthesisError('no-key', 'Speechify API key is not set');
  }

  async function request(path: string, init: RequestInit, what: string): Promise<Response> {
    try {
      return await deps.fetch(`${SPEECHIFY_API}${path}`, init);
    } catch (e) {
      throwIfAborted(init.signal, what);
      throw new SynthesisError('network', `${what}: cannot reach api.speechify.ai (${e})`);
    }
  }

  /**
   * One request through the queue, with the two retries: a 429 waits what
   * Retry-After says and asks again, up to RATE_LIMIT_RETRIES times,
   * unless its body names the allowance; a 5xx is asked again, three tries
   * in all, 500 ms and then 1 s apart, as by every Provider (#237, ADR 0084).
   * The note says what happened; the Debug Log shows each try as its own
   * request line.
   */
  function exchange<T>(path: string, init: RequestInit, what: string, signal?: AbortSignal): Promise<{ reply: T; note: string }> {
    return queue.run(async () => {
      let waits = 0;
      const retried: number[] = [];
      for (;;) {
        // Cancellation must free the shared slot during fetch and backoff too.
        const response = await consume(() => request(path, init, what), what, signal);
        if (response.ok) {
          const waited = waits ? ` after ${waits} rate-limit wait${waits === 1 ? '' : 's'}` : '';
          // Headers alone do not finish a transfer. Hold the shared slot until the body settles.
          return { reply: await readReply<T>(response, what, signal), note: `${serverErrorNote(retried)}${waited}` };
        }
        const body = await responseErrorText(response, what, signal);
        if (response.status === 429 && waits < RATE_LIMIT_RETRIES && !isQuota(429, speechifyReason(body))) {
          waits++;
          await consume(() => pause(retryAfterMs(response)), what, signal);
          continue;
        }
        if (mayRetryServerError(response.status, retried.length)) {
          retried.push(response.status);
          await consume(() => pause(serverErrorPause(retried.length)), what, signal);
          continue;
        }
        throw refusal(response.status, body, what);
      }
    }, signal, cfg.atOnce, cfg.download === true);
  }

  async function readReply<T>(response: Response, what: string, signal?: AbortSignal): Promise<T> {
    try {
      return await responseJSON<T>(response, what, signal);
    } catch (error) {
      if (error instanceof SynthesisError) throw error;
      throw new SynthesisError('unknown', `${what}: the reply was not JSON`);
    }
  }

  function audioBytes(reply: SpeechReply, what: string): Uint8Array<ArrayBuffer> {
    const data = reply?.audio_data;
    if (typeof data !== 'string' || !data.trim()) throw new SynthesisError('unknown', `${what}: the reply carried no audio`);
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = base64ToBytes(data);
    } catch (e) {
      throw new SynthesisError('unknown', `${what}: the audio was not valid base64 (${e})`);
    }
    // A dangling byte would shift every sample in the next piece.
    if (str(reply.audio_format) === 'pcm' && bytes.length % 2) {
      throw new SynthesisError('decode-failed', `${what}: incomplete PCM audio frame`);
    }
    return bytes;
  }

  async function synthesizeOnce(body: Record<string, unknown>, what: string, signal?: AbortSignal): Promise<{ reply: SpeechReply; note: string }> {
    const init: RequestInit = { method: 'POST', headers: { ...headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal };
    return exchange<SpeechReply>('/v1/audio/speech', init, what, signal);
  }

  /** A word can only belong to the request that timed it, even if another piece contains the same word. */
  function pieceTimings(reply: SpeechReply, { text, offset }: { text: string; offset: number }, seconds: number): Timestamp[] {
    const words = timedWords(reply);
    const timestamps = words.length ? alignWordsToText(words, text) : [];
    if (!offset && !seconds) return timestamps;
    return timestamps.map(t => ({
      start: t.start + seconds, end: t.end + seconds,
      charStart: t.charStart + offset, charEnd: t.charEnd + offset,
    }));
  }

  /** The result with the timings only when some word aligned — never the key with nothing behind it — and the note either way. */
  function finish(clip: SynthesisResult, timestamps: Timestamp[], note: string): SynthesisResult {
    return timestamps.length ? { ...clip, timestamps, note } : { ...clip, note: `${note}: no word timings in the reply` };
  }

  async function speak(text: string, voice: string, signal?: AbortSignal): Promise<SynthesisResult> {
    requireKey();
    const decoded = decodeSpeechifyVoice(voice);
    if (!decoded) throw new SynthesisError('unknown', `Unknown Speechify voice: ${voice}`);
    // A hard cut can leave punctuation alone even when the Utterance is Speakable.
    const pieces = splitForSpeechify(text).filter(piece => isSpeakable(piece.text));
    if (!pieces.length) return { audio: 'pcm', samples: new Uint8Array(0), sampleRate: PCM_SAMPLE_RATE, note: 'no speakable text' };
    const model = modelForLocale(decoded.locale);
    const what = `Speechify ${model}`;
    const base = { voice_id: decoded.id, model, ...(decoded.locale === MULTILINGUAL ? {} : { language: decoded.locale }), audio_format: 'pcm', output_format: OUTPUT_FORMAT };

    if (pieces.length === 1) {
      const { reply, note } = await synthesizeOnce({ input: pieces[0].text, ...base }, what, signal);
      const bytes = audioBytes(reply, what);
      const format = str(reply.audio_format);
      // The reply names its own format, so there is nothing to sniff: PCM is
      // what was asked for, and anything else is handed on to be decoded.
      const clip: SynthesisResult =
        format === 'pcm' ? { audio: 'pcm', samples: bytes, sampleRate: PCM_SAMPLE_RATE } : encodedClip(bytes, MIME[format] ?? 'audio/mpeg');
      return finish(clip, pieceTimings(reply, pieces[0], 0), `${model}${note}`);
    }

    // Over the cap: the pieces in turn, their samples end to end, with the
    // later pieces' words moved by the earlier pieces' durations. The plugin
    // re-wrapped them in a WAV here because Zotero's decoder needed a container
    // and Speechify's own WAV declares a 26-byte `data` chunk whatever it
    // holds; a result that carries samples and a rate needs no container at
    // all, so `pcm16ToWav` is not called any more.
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    const timestamps: Timestamp[] = [];
    let seconds = 0;
    let notes = '';
    for (const piece of pieces) {
      const { reply, note } = await synthesizeOnce({ input: piece.text, ...base }, what, signal);
      const bytes = audioBytes(reply, what);
      const format = str(reply.audio_format);
      if (format !== 'pcm') throw new SynthesisError('unknown', `${what}: asked for PCM for a piece of a long utterance, got ${format || 'no format'}`);
      chunks.push(bytes);
      timestamps.push(...pieceTimings(reply, piece, seconds));
      seconds += pcmSeconds(bytes.length, PCM_SAMPLE_RATE);
      notes += note;
    }
    return finish({ audio: 'pcm', samples: concatBytes(chunks), sampleRate: PCM_SAMPLE_RATE }, timestamps, `${model} in ${pieces.length} pieces${notes}`);
  }

  const provider: TTSProvider = {
    id: 'speechify',
    // Every reply carries speech marks with the words' milliseconds (measured 2026-09-09); never estimated
    capabilities: { wordTimestamps: true },

    /**
     * Every page of the key's voice list, through the queue like every
     * other request (the list routes share the plan's one-at-a-time cap).
     * An authenticated request, so it is also the connection check: a
     * wrong key fails here, before anything is spent.
     */
    async listVoices(options?: ListVoicesOptions): Promise<VoiceInfo[]> {
      requireKey();
      const what = 'Speechify voice list';
      const raw: SpeechifyVoice[] = [];
      let cursor = '';
      for (let pages = 0; pages < MAX_PAGES; pages++) {
        const path = `/v1/voices?limit=${PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const { reply } = await exchange<{ voices?: unknown; has_more?: unknown; next_cursor?: unknown }>(
          path, { headers: headers(), signal: options?.signal }, what, options?.signal,
        );
        const list = reply?.voices;
        if (!Array.isArray(list)) throw new SynthesisError('unknown', `${what}: the reply was not a voice list`);
        raw.push(...(list as SpeechifyVoice[]));
        const next = reply.has_more ? str(reply.next_cursor) : '';
        if (!next) break;
        cursor = next;
      }
      return speechifyVoices(raw);
    },

    /** Two letters on the voice's own route, discarded: proves the account can spend and the model answers. */
    async checkSynthesis(voice: string): Promise<void> {
      await speak('Hi', voice);
    },

    synthesize(text: string, o: SynthesisOptions): Promise<SynthesisResult> {
      return speak(text, o.voice, o.signal);
    },
  };
  return provider;
}
