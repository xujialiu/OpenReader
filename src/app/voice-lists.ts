/**
 * Asking Providers for their Voices, once per Provider at a time, for whoever
 * asks (#24).
 *
 * The voice sheet used to be the only thing that asked, and only when it
 * opened: "the one fetch that is not a tap, and it is the owner's own act".
 * The owner found the price of that rule on every fresh start — the first tap
 * on a language waited while Fish's four or five listing requests went out —
 * and asked for the lists to be fetched in the background when the app starts.
 * So the listing lives here instead of inside the hook, where both the start
 * and the sheet can reach it:
 *
 * - **One request per Provider and settings scope while it is in flight.** A
 *   sheet opened while the start-up listing is still out waits for that same
 *   request rather than sending a second one.
 * - **Providers are asked at once, not one after another.** The hook used to
 *   refuse a second ask while one was running, so the fourth Provider in the
 *   start-up list would have waited for the first three.
 * - **The start-up ask is silent.** Nobody is looking at a list yet, so a
 *   failure there says nothing; opening the sheet asks again and reports, as it
 *   always has.
 *
 * It is also what fills Fish's session voice cache before a Fish voice first
 * reads a short sentence, which is where #23's language hint finds the voice's
 * language and region.
 */

import { fishVoiceIds } from '../core/providers/fish';
import type { ProviderId, VoiceInfo } from '../core/providers/types';
import { withTimeout } from '../core/timeout';

import { enabledProviders, isOpenRouterFishModel, openRouterSources, PROVIDER_LABELS, type AppSettings } from './settings';

/** Philosophy rule 1: a request that never settles is a spinner that never stops. The same number the Provider screen uses. */
export const ASK_TIMEOUT_MS = 15_000;

/** An intentional empty Fish list needs a setup change, not another request. */
export function voiceSourceNote(settings: AppSettings, provider: ProviderId, model = settings.openrouter.model): string | null {
  if (provider === 'fish' && settings.fish.includeOwn) return null;
  const source = provider === 'fish' ? settings.fish : provider === 'openrouter' && isOpenRouterFishModel(model)
    ? openRouterSources({ ...settings.openrouter, model }) : null;
  if (!source || source.includeOfficial) return null;
  if (!source.includeManual) return 'Turn on a Voice source in Settings.';
  return fishVoiceIds(source.voices).length ? null : 'Add a Voice ID or link in Settings.';
}

export interface VoiceListDeps {
  /** The listing itself, with the Provider's credential read and the Provider built. */
  list(settings: AppSettings, provider: ProviderId, signal: AbortSignal): Promise<VoiceInfo[]>;
  /** Where a listing is kept once it has arrived. */
  remember(settings: AppSettings, provider: ProviderId, voices: readonly VoiceInfo[]): void;
  /** The current list for one scope. Each publication has its own array. */
  current(scope: string): readonly VoiceInfo[] | undefined;
  /** What makes two listings the same one: the Provider, and whatever settings change its answer. */
  scope(settings: AppSettings, provider: ProviderId): string;
}

export class VoiceListingCancelled extends Error {}

export interface VoiceLists {
  /** Disable withdraws the Provider's outstanding listings, even during a Keychain read. */
  cancel(provider: ProviderId): void;
  /** The Provider's Voices, joining a listing already in flight for the same scope. Rejects with what went wrong. */
  load(settings: AppSettings, provider: ProviderId): Promise<readonly VoiceInfo[]>;
  /** Every enabled Provider, asked at once, and every failure kept to itself. */
  prefetch(settings: AppSettings): void;
  /** The scopes being asked right now; a new set whenever that changes, for `useSyncExternalStore`. */
  asking(): ReadonlySet<string>;
  subscribe(listener: () => void): () => void;
}

export function createVoiceLists(deps: VoiceListDeps): VoiceLists {
  const inFlight = new Map<string, {
    provider: ProviderId; abort: AbortController; promise: Promise<readonly VoiceInfo[]>;
  }>();
  const listeners = new Set<() => void>();
  let snapshot: ReadonlySet<string> = new Set();
  const publish = () => {
    snapshot = new Set(inFlight.keys());
    for (const listener of listeners) listener();
  };

  function load(settings: AppSettings, provider: ProviderId): Promise<readonly VoiceInfo[]> {
    if (!settings.enabledProviders.includes(provider)) return Promise.reject(new VoiceListingCancelled());
    if ((provider === 'openrouter' && !settings.openrouter.model) || voiceSourceNote(settings, provider)) return Promise.resolve([]);
    const scope = deps.scope(settings, provider);
    const running = inFlight.get(scope);
    if (running) return running.promise;
    const before = deps.current(scope);
    const label = PROVIDER_LABELS[provider];
    const abort = new AbortController();
    const cancelled = new Promise<never>((_, reject) => {
      abort.signal.addEventListener('abort', () => reject(new VoiceListingCancelled()), { once: true });
    });
    const promise = withTimeout(
      Promise.race([deps.list(settings, provider, abort.signal), cancelled]),
      ASK_TIMEOUT_MS,
      () => new Error(`${label} did not answer within ${ASK_TIMEOUT_MS / 1000} seconds.`),
      () => abort.abort(),
    )
      .then((voices) => {
        if (abort.signal.aborted) throw new VoiceListingCancelled();
        // Enable or Test connection may have published a newer account's Voices (#551).
        const current = deps.current(scope);
        if (current && current !== before) return current;
        deps.remember(settings, provider, voices);
        return voices as readonly VoiceInfo[];
      })
      .finally(() => {
        // A new listing can occupy this scope immediately after Disable (#837).
        if (inFlight.get(scope)?.promise !== promise) return;
        inFlight.delete(scope);
        publish();
      });
    inFlight.set(scope, { provider, abort, promise });
    publish();
    return promise;
  }

  return {
    load,
    cancel(provider) {
      let changed = false;
      for (const [scope, entry] of inFlight) {
        if (entry.provider !== provider) continue;
        inFlight.delete(scope);
        entry.abort.abort();
        changed = true;
      }
      if (changed) publish();
    },
    prefetch(settings) {
      for (const provider of enabledProviders(settings)) void load(settings, provider).catch(() => {});
    },
    asking: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
