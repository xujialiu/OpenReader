import { useCallback, useState, useSyncExternalStore } from 'react';
import type { ProviderId } from '../core/providers/types';
import { useShell } from './routes';
import { testProviderConnection } from './provider-connection';
import { flushProviderEdits, latestProviderEdit } from './provider-edits';
import { providerConfiguration, type AppSettings } from './settings';
import { rememberVoices } from './voice-catalog';
import { voiceLists } from './use-voices';

const checking = new Set<ProviderId>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
function setChecking(id: ProviderId, busy: boolean) {
  if (busy) checking.add(id);
  else checking.delete(id);
  for (const listener of listeners) listener();
}

// Standalone Fish also checks the enabled sources. OpenRouter checks only its key.
function checkedConfiguration(settings: AppSettings, id: ProviderId) {
  return id === 'fish' ? settings.fish : providerConfiguration(settings, id);
}

// A recovered configuration can be a fresh object with the same field values (#558).
function matchesCheck(checked: Record<string, unknown> | null, current: Record<string, unknown> | null) {
  if (checked === current) return true;
  if (!checked || !current) return false;
  return Object.keys(checked).length === Object.keys(current).length
    && Object.entries(checked).every(([field, value]) => current[field] === value);
}

export function useProviderConnection(id: ProviderId) {
  const { settings, setSettings, retrySettingsRead } = useShell();
  const busy = useSyncExternalStore(subscribe, () => checking.has(id));
  const config = checkedConfiguration(settings, id);
  const [result, setResult] = useState<{ id: ProviderId; config: typeof config; note: string | null } | null>(null);
  const clearNote = useCallback(() => setResult(null), []);
  if (result && (result.id !== id || result.config !== config)) setResult(null);
  const enabled = settings.enabledProviders.includes(id);

  const run = async (enable: boolean) => {
    if (retrySettingsRead || checking.has(id)) return;
    // A later visit still sees the running check. Only this visit owns its note.
    const pending = { id, config, note: null };
    // The last input event can arrive before the fields lock (#848).
    const edit = latestProviderEdit(id);
    setResult(pending);
    setChecking(id, true);
    let note: string;
    try {
      await flushProviderEdits(id);
      if (latestProviderEdit(id) !== edit) return;
      const voices = await testProviderConnection(settings, id);
      if (latestProviderEdit(id) !== edit) return;
      if (id !== 'openrouter') rememberVoices(settings, id, voices);
      if (enable) setSettings((previous) => {
        if (!matchesCheck(config, checkedConfiguration(previous, id))) return previous;
        return { ...previous, enabledProviders: [...new Set([...previous.enabledProviders, id])] };
      });
      note = 'Connection successful';
    } catch (problem) {
      note = problem instanceof Error ? problem.message : 'Connection failed. Try again.';
    } finally {
      setChecking(id, false);
    }
    setResult((current) => current === pending ? { ...pending, note } : current);
  };
  const disable = () => {
    voiceLists.cancel(id);
    setSettings((previous) => ({ ...previous, enabledProviders: previous.enabledProviders.filter((provider) => provider !== id) }));
    clearNote();
  };
  return { enabled, busy, note: result?.note ?? null, clearNote, test: () => run(false),
    toggle: () => enabled ? disable() : void run(true) };
}
