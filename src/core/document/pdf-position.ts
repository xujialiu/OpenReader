/** The shared spec reserves "pdf" for a future cross-product dialect (ADR 0031).
 * Older readers preserve this OpenReader-only format as an opaque item. */
export const PDF_POSITION_FORMAT = 'openreader-pdf-v1';

export function pdfLocator(text: string): { page: number; start: number } | null {
  const match = /^pdf:1:(0|[1-9]\d*):(0|[1-9]\d*)$/.exec(text);
  if (!match) return null;
  const page = Number(match[1]);
  const start = Number(match[2]);
  return Number.isSafeInteger(page) && Number.isSafeInteger(start) ? { page, start } : null;
}
