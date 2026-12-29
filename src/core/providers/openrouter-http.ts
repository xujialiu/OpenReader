import { withTimeout } from '../timeout';
import { SynthesisError } from './errors';
import { modelChoices, speechCatalog, type SpeechCatalog } from './openrouter-catalog';
import { consume, responseErrorText, responseJSON, throwIfAborted } from './response';
import { ServerError } from './server-error';

export const OPENROUTER_URL = 'https://openrouter.ai';
const API = OPENROUTER_URL + '/api/v1';
const MODELS = '/audio/speech/models';
const PRICES = '/models?output_modalities=speech';

type Request =
  | { path: typeof MODELS | typeof PRICES }
  | { path: '/key'; key: string }
  | { path: '/audio/speech'; key: string; body: object };

function budgetRefusal(body: string): boolean {
  try {
    const source = JSON.parse(body)?.error?.metadata?.limit_source;
    return source === 'openrouter_workspace_budget' || source === 'openrouter_guardrail_budget' || source === 'openrouter_key_limit';
  } catch {
    return false;
  }
}

export async function openRouterRequest(fetcher: typeof fetch, request: Request, signal?: AbortSignal): Promise<Response> {
  const headers: Record<string, string> = {};
  if ('key' in request) headers.Authorization = 'Bearer ' + request.key;
  const init: RequestInit = { method: 'GET', headers, credentials: 'omit', redirect: 'error', signal };
  if ('body' in request) {
    headers['Content-Type'] = 'application/json';
    init.method = 'POST';
    init.body = JSON.stringify(request.body);
  }

  const reply = await consume(async () => {
    try { return await fetcher(API + request.path, init); }
    catch { throw new SynthesisError('network', 'Could not reach OpenRouter.'); }
  }, 'OpenRouter', signal);
  throwIfAborted(signal, 'OpenRouter');
  if (reply.ok) return reply;

  // Upstream error messages can echo credentials or document text into the log.
  const status = reply.status;
  const noRetry = status === 429 && reply.headers.get('X-Should-Retry')?.trim().toLowerCase() === 'false';
  const body = await responseErrorText(reply, 'OpenRouter', signal, noRetry);
  const message = 'OpenRouter returned HTTP ' + status + '.';
  if (status >= 500) throw new ServerError(status, message);
  if ((status === 401 || status === 403) && 'key' in request) {
    if (status === 403 && budgetRefusal(body)) {
      throw new SynthesisError('quota', 'OpenRouter reported an exhausted budget (HTTP 403).');
    }
    throw new SynthesisError('auth', `OpenRouter rejected the API key (HTTP ${status}).`);
  }
  if (status === 402) throw new SynthesisError('quota', 'OpenRouter reported insufficient credits (HTTP 402).');
  throw new SynthesisError(status === 429 && !noRetry ? 'rate-limit' : 'unknown', message);
}

export async function openRouterJSON<T>(reply: Response, signal?: AbortSignal): Promise<T> {
  try { return await responseJSON<T>(reply, 'OpenRouter', signal); }
  catch (error) {
    if (error instanceof SynthesisError) throw error;
    throw new SynthesisError('decode-failed', 'OpenRouter returned unreadable JSON.');
  }
}

function publicRows(fetcher: typeof fetch, path: typeof MODELS | typeof PRICES) {
  const controller = new AbortController();
  const { signal } = controller;
  return withTimeout((async () => {
    const reply = await openRouterRequest(fetcher, { path }, signal);
    const result = await openRouterJSON<{ data?: unknown } | null>(reply, signal);
    if (!Array.isArray(result?.data)) throw new SynthesisError('unknown', 'OpenRouter did not return a Model list.');
    return result.data;
  })(), path === PRICES ? 4000 : 8000, () => new SynthesisError('network', 'The OpenRouter Model list timed out.'), () => controller.abort());
}

/** The app wraps fetch separately for each Utterance. Share only public routes,
 * never a speech transport, key or source selection. A new menu refreshes them. */
export class OpenRouterCatalog {
  private snapshot?: { models: SpeechCatalog; until: number };
  private pending?: Promise<SpeechCatalog>;

  load(fetcher: typeof fetch, model?: string, signal?: AbortSignal): Promise<SpeechCatalog> {
    return consume(() => {
      if (model && this.snapshot && Date.now() < this.snapshot.until && this.snapshot.models.has(model)) {
        return Promise.resolve(this.snapshot.models);
      }
      this.pending ??= publicRows(fetcher, MODELS).then(rows => {
        const models = speechCatalog(rows);
        if (!models.size) throw new SynthesisError('unknown', 'OpenRouter returned no compatible speech Models.');
        this.snapshot = { models, until: Date.now() + 30 * 60_000 };
        return models;
      }).finally(() => { this.pending = undefined; });
      return this.pending;
    }, 'OpenRouter Model list', signal);
  }
}

export const sharedOpenRouterCatalog = new OpenRouterCatalog();

export async function loadOpenRouterModels(fetcher: typeof fetch): Promise<readonly { id: string; label: string }[]> {
  const [catalog, pricing] = await Promise.all([
    sharedOpenRouterCatalog.load(fetcher),
    publicRows(fetcher, PRICES).catch(() => []),
  ]);
  return modelChoices(catalog, pricing);
}
