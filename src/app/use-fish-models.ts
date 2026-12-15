import { useEffect, useState } from 'react';
import { fishModelLabel, fishModels, sharedFishModels, type FishSpeechModel } from '../core/providers/fish-models';
import { providerDeps } from './settings';

/** Each visit can retry discovery. Both menus share the same bounded request and price labels. */
export function useFishModels(visible: boolean, saved: string) {
  const [discovered, setDiscovered] = useState<readonly FishSpeechModel[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    void sharedFishModels.load(providerDeps.fetch).then(
      (models) => { if (active) setDiscovered(models); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [visible]);
  if (!visible && failed) setFailed(false);
  const choices = fishModels(discovered, saved).map((model) => ({ value: model.id, label: fishModelLabel(model) }));
  return { choices, failed: visible && failed };
}
