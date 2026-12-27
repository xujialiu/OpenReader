/** Serialize credential autosaves across screens, so Enable always tests the latest edit. */
import type { ProviderId } from '../core/providers/types';
const writes = new Map<ProviderId, Promise<void>>();
const failures = new Map<string, string>();
const listeners = new Set<() => void>();

// Presence reads must wait for the whole replacement, including across visits (#843).
export function latestProviderEdit(id: ProviderId) { return writes.get(id); }
export function subscribeProviderEdits(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function saveProviderEdit(id: ProviderId, field: string, write: () => Promise<string | null>): Promise<void> {
  const next = (writes.get(id) ?? Promise.resolve()).then(async () => {
    try {
      const error = await write();
      if (error) failures.set(`${id}:${field}`, 'Credentials could not be saved. Try editing again.');
      else failures.delete(`${id}:${field}`);
    } catch { failures.set(`${id}:${field}`, 'Credentials could not be saved. Try editing again.'); }
  });
  writes.set(id, next);
  for (const listener of listeners) listener();
  return next;
}
export async function flushProviderEdits(id: ProviderId, field?: string): Promise<void> {
  await writes.get(id);
  const error = field === undefined
    ? [...failures].find(([key]) => key.startsWith(`${id}:`))?.[1]
    : failures.get(`${id}:${field}`);
  if (error) throw new Error(error);
}
