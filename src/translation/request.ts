import type { LookupDirection, LookupMode, TranslationService, TranslationTarget } from './settings';

export interface LookupRequest {
  text: string; mode: LookupMode; direction: LookupDirection; target: TranslationTarget;
  service: TranslationService; microsoftRegion: string; microsoftKey?: string;
}
export const MAX_LOOKUP_LENGTH = 5000;

/** Check before first-use Consent and at the transport boundary for direct callers. */
export function validateLookup(request: LookupRequest) {
  const text = request.text.trim();
  if (!text) throw new Error('Select some text first.');
  // A code point takes at most two UTF-16 units. Reject larger passages before allocating the array.
  if (text.length > 2 * MAX_LOOKUP_LENGTH || Array.from(text).length > MAX_LOOKUP_LENGTH) {
    throw new Error(`Select at most ${MAX_LOOKUP_LENGTH.toLocaleString()} characters.`);
  }
  const microsoftKey = request.microsoftKey?.trim() ?? '';
  if (request.mode === 'translation' && request.service === 'microsoft' && !microsoftKey) {
    throw new Error('Add a Microsoft Translator key in Settings.');
  }
  return { text, microsoftKey };
}
