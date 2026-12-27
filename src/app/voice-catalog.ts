/** Names already returned by a Provider, independent of any Reader's lifetime. */
import { File, Paths } from 'expo-file-system';
import { offlineNative } from '../../modules/open-reader-offline';
import { azureRegion } from '../core/providers/azure';
import type { ProviderId, VoiceInfo } from '../core/providers/types';
import { openRouterSources, type AppSettings } from './settings';

type Snapshot = Readonly<Record<string, readonly VoiceInfo[]>>;
let lists: Snapshot = {};
let names: Snapshot = {};
let nameState: 'unread' | 'unavailable' | 'loaded' = 'unread';
const listeners = new Set<() => void>();
const file = () => new File(Paths.document, 'voice-names.json');

// A self-hosted server's ids are only meaningful at that server, and Azure's
// list is the region's own.
export function scope(settings: AppSettings, provider: ProviderId): string {
  if (provider === 'cloudflare') return JSON.stringify([provider, settings.cloudflare.accountId.trim()]);
  if (provider === 'openrouter') {
    const { includeOfficial, includeManual, voices } = openRouterSources(settings.openrouter);
    return JSON.stringify([provider, settings.openrouter.model, includeOfficial, includeManual, voices]);
  }
  // Fish lists reference Voices by source. Changing the speech Model leaves that list intact.
  if (provider === 'fish') {
    const { includeOfficial, includeOwn, includeManual, voices } = settings.fish;
    return JSON.stringify([provider, includeOfficial, includeOwn, includeManual, voices]);
  }
  return JSON.stringify([provider, provider === 'compatible' ? settings.compatible.baseURL.trim() :
    provider === 'local' ? `${settings.local.engine}:${settings.local.baseURL.trim()}` :
      provider === 'azure' ? azureRegion(settings.azure.region) ?? settings.azure.region.trim() : '']);
}

// OpenRouter Voice IDs contain the exact Model. Captions survive browsing a
// different Model or removing a source, without becoming selectable there.
function captionScope(provider: ProviderId, key: string) {
  return provider === 'fish' || provider === 'openrouter' ? JSON.stringify([provider, null]) : key;
}

function mergeNames(older: readonly VoiceInfo[], newer: readonly VoiceInfo[]): VoiceInfo[] {
  const merged = new Map(older.map((voice) => [voice.id, voice]));
  for (const voice of newer) merged.set(voice.id, voice);
  return [...merged.values()];
}

function loadNames(): void {
  if (nameState === 'loaded') return;
  nameState = 'unavailable';
  try {
    const source = file();
    if (!source.exists) {
      // Expo also reports false when the app lacks read access (#561).
      if (!source.parentDirectory.list().some((entry) => entry.name === source.name)) nameState = 'loaded';
      return;
    }
    const text = source.textSync();
    nameState = 'loaded';
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const valid: Record<string, VoiceInfo[]> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (!Array.isArray(value)) continue;
      valid[key] = value.filter((v): v is VoiceInfo => v && typeof v.id === 'string' &&
        typeof v.label === 'string' && typeof v.locale === 'string')
        .map(({ id, label, locale }) => ({ id, label, locale }));
    }
    // A listing received while the file was unreadable has the newer labels.
    for (const [key, current] of Object.entries(names)) valid[key] = mergeNames(valid[key] ?? [], current);
    names = valid;
  } catch { /* Optional display metadata: never stop reading on a corrupt cache. */ }
}

export const subscribeVoiceCatalog = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
export const voiceCatalogSnapshot = (): Snapshot => lists;
export function catalogVoices(snapshot: Snapshot, settings: AppSettings, provider: ProviderId): readonly VoiceInfo[] | null {
  return snapshot[scope(settings, provider)] ?? null;
}
export function knownVoice(settings: AppSettings): VoiceInfo | null {
  // Retry a refused read on the next listing, never on every render.
  if (nameState === 'unread') loadNames();
  const key = scope(settings, settings.provider);
  const nameKey = captionScope(settings.provider, key);
  return lists[key]?.find((voice) => voice.id === settings.voice) ??
    names[nameKey]?.find((voice) => voice.id === settings.voice) ?? null;
}
export function rememberVoices(settings: AppSettings, provider: ProviderId, voices: readonly VoiceInfo[]): void {
  loadNames();
  const key = scope(settings, provider);
  const clean = voices.map(({ id, label, locale }) => ({ id, label, locale }));
  // A disabled Fish account can have a new key. Its next Enable must retire
  // every old source combination, including ones the reader can now switch back on.
  if (provider === 'fish' && !settings.enabledProviders.includes(provider)) {
    lists = Object.fromEntries(Object.entries(lists).filter(([old]) => !old.startsWith('["fish",')));
  }
  lists = { ...lists, [key]: clean };
  // Keep names of previously selected voices even if a later list omits them.
  // Source filters change selectable voices, not the identity of a remembered speaker.
  const nameKey = captionScope(provider, key);
  names = { ...names, [nameKey]: mergeNames(names[nameKey] ?? [], clean) };
  if (nameState === 'loaded') {
    // A failed in-place write can truncate every Provider's saved captions (#853).
    try { offlineNative?.writeJson(file().uri, JSON.stringify(names)); } catch { /* The session still knows the name. */ }
  }
  for (const listener of listeners) listener();
}
