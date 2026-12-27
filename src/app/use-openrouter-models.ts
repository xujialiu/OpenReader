import { useEffect, useState } from 'react';
import { loadOpenRouterModels } from '../core/providers/openrouter';
import { providerDeps } from './settings';

/** Public discovery is independent of the key check. Never infer a choice from list order. */
export function useOpenRouterModels(visible: boolean, model: string) {
  const [attempt, setAttempt] = useState(0);
  const [models, setModels] = useState<Awaited<ReturnType<typeof loadOpenRouterModels>> | null>(null);
  if (!visible && models !== null) setModels(null);
  useEffect(() => {
    if (!visible) return;
    let current = true;
    void loadOpenRouterModels(providerDeps.fetch).then(
      (result) => { if (current) setModels(result); },
      () => { if (current) setModels([]); },
    );
    return () => { current = false; };
  }, [visible, attempt]);

  const choices = (models ?? []).map(({ id, label }) => ({ value: id, label }));
  const available = choices.some(({ value }) => value === model);
  const note = !models ? null : !choices.length ? 'OpenRouter Models could not be loaded.'
    : model && !available ? `${model} is no longer listed.` : null;
  const retry = () => { setModels(null); setAttempt((was) => was + 1); };
  return { choices, available, loading: visible && !models, note, retry };
}
