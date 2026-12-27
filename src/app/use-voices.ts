/** Voice lists are fetched only for explicitly enabled providers. */
import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { createProvider } from '../core/providers/factory';
import type { ProviderId, VoiceInfo } from '../core/providers/types';
import { readGatewayHeaders, readProviderKey } from '../keys/store';

import { catalogVoices, rememberVoices, scope, subscribeVoiceCatalog, voiceCatalogSnapshot } from './voice-catalog';
import { createVoiceLists, VoiceListingCancelled } from './voice-lists';
import {
  enabledProviders,
  headersAreOffered,
  keyIsOffered,
  PROVIDER_LABELS,
  providerDepsFor,
  providerSettings,
  type AppSettings,
} from './settings';

/**
 * The one set of listings the running app has: the start-up prefetch in
 * `shell.tsx` and every open voice sheet ask through it (#24), so a sheet
 * opened while the start-up listing is out waits for that same request.
 */
export const voiceLists = createVoiceLists({
  async list(settings, provider, signal) {
    // OpenRouter's Model and Voice catalogues, including Fish lookups, are public.
    const key = provider !== 'openrouter' && keyIsOffered(provider) ? await readProviderKey(provider) : null;
    if (signal.aborted) throw new VoiceListingCancelled();
    if (key?.outcome === 'refused') {
      throw new Error(`The Keychain would not hand over the key: ${key.refusal.message}`);
    }
    const gateway = headersAreOffered(provider) ? await readGatewayHeaders(provider) : null;
    if (signal.aborted) throw new VoiceListingCancelled();
    if (gateway?.outcome === 'refused') {
      throw new Error(`The Keychain would not hand over the gateway headers: ${gateway.refusal.message}`);
    }
    /**
     * `provider` and not `settings.provider`: this list exists so that a Voice
     * can be chosen from a Provider that is **not** the one reading, and
     * `providerSettings` writes the credential into the section of whichever
     * Provider the settings name (philosophy rule 3). So the settings are
     * pointed at the Provider being asked, which is the Provider whose key was
     * just read, and nothing else gets it.
     */
    const built = createProvider(
      provider,
      providerSettings(
        { ...settings, provider },
        {
          key: key?.outcome === 'found' ? key.secret : '',
          headers: gateway?.outcome === 'found' ? gateway.secret : '',
        },
      ),
      providerDepsFor(provider),
    );
    return built.listVoices({ signal });
  },
  remember: rememberVoices,
  current: (key) => voiceCatalogSnapshot()[key],
  scope,
});

export interface VoiceLists {
  /** The providers the owner explicitly enabled, in display order. */
  enabled: readonly ProviderId[];
  /** Pass the OpenRouter drawer's draft Model for its own list, status and messages. */
  voicesOf(provider: ProviderId, model?: string): readonly VoiceInfo[] | null;
  /** Whether a Provider is being asked right now — by this sheet, another, or the app's start. */
  asking(provider: ProviderId, model?: string): boolean;
  /**
   * What the last ask of this Provider said went wrong, or what it said about
   * itself; null once its Voices are held (#205). Kept per Provider, so a
   * failure is never shown under another Provider's Voices.
   */
  noteOf(provider: ProviderId, model?: string): string | null;
  /** Ask a Provider for its Voices, joining an ask already in flight. Does nothing for a Provider that is not enabled. */
  ask(provider: ProviderId, model?: string): void;
}

function forListing(settings: AppSettings, provider: ProviderId, model?: string): AppSettings {
  if (provider !== 'openrouter' || model === undefined || model === settings.openrouter.model) return settings;
  return { ...settings, openrouter: { ...settings.openrouter, model } };
}

function describe(problem: unknown): string {
  return problem instanceof Error ? problem.message : String(problem);
}

export function useVoiceLists(settings: AppSettings): VoiceLists {
  const lists = useSyncExternalStore(subscribeVoiceCatalog, voiceCatalogSnapshot);
  const inFlight = useSyncExternalStore(voiceLists.subscribe, voiceLists.asking);
  const [notes, setNotes] = useState<Readonly<Record<string, string>>>({});

  /**
   * The settings as they are, for the ask below, which runs after an await and must
   * not read a value from the render that started it.
   */
  const settingsRef = useRef(settings);
  useLayoutEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const enabled = useMemo(
    () => enabledProviders(settings),
    [settings],
  );

  const voicesOf = useCallback((provider: ProviderId, model?: string) =>
    catalogVoices(lists, forListing(settings, provider, model), provider), [lists, settings]);
  const asking = useCallback((provider: ProviderId, model?: string) =>
    inFlight.has(scope(forListing(settings, provider, model), provider)), [inFlight, settings]);
  // A list held since the failure (a Test connection in Settings lists it
  // too) is the answer the sentence was about, so the sentence goes.
  const noteOf = useCallback((provider: ProviderId, model?: string) => {
    if (voicesOf(provider, model)?.length) return null;
    return notes[scope(forListing(settings, provider, model), provider)] ?? null;
  }, [voicesOf, settings, notes]);

  const ask = useCallback((provider: ProviderId, model?: string) => {
    const settingsNow = forListing(settingsRef.current, provider, model);
    if (!settingsNow.enabledProviders.includes(provider)) return;
    if (provider === 'openrouter' && !settingsNow.openrouter.model) return;
    const key = scope(settingsNow, provider);
    // A late reply belongs to exactly the Model and sources that were asked.
    const file = (note: string | null) => setNotes((was) => {
      if ((was[key] ?? null) === note) return was;
      const next = { ...was };
      if (note === null) delete next[key];
      else next[key] = note;
      return next;
    });
    file(null);
    const label = PROVIDER_LABELS[provider];
    voiceLists.load(settingsNow, provider).then(
      (listed) => {
        if (listed.length === 0) file(provider === 'openrouter'
          ? 'OpenRouter returned no Voices for this Model.' : `${label} answered, and published no Voices.`);
      },
      (problem: unknown) => { if (!(problem instanceof VoiceListingCancelled)) file(describe(problem)); },
    );
  }, []);

  return { enabled, voicesOf, asking, noteOf, ask };
}
