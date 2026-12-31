import { readLocator, sha256Hex, type DocumentId, type LibraryEntry, type ReadingPosition } from '../core/document';
import { PDF_REVISION } from '../core/document/pdf';
import { SEGMENTATION } from '../core/segmenter/revision';

interface Storage {
  read(): string | null;
  write(value: string): void;
  source(id: DocumentId): string | null;
}

interface Saved {
  position: ReadingPosition;
  percent: number;
  digest?: string;
}

// A move or rename preserves the position object. A new sentence or Sync
// replaces it. Keep one verified number per Document, never a second layout.
const pdfPercentages = new Map<DocumentId, { saved?: Saved; requested?: ReadingPosition }>();
let storage: Storage | undefined;

// Keep only a number and its binding on disk. A changed quotation or context
// can invalidate a position even with the same Locator and Stamp (#709).
function digest(id: DocumentId, saved: Saved) {
  const source = storage?.source(id);
  if (!source) return;
  const { locator, anchor, stamp } = saved.position;
  const key = [PDF_REVISION, SEGMENTATION, source, id, readLocator(locator, 'pdf'),
    anchor.exact, anchor.prefix, anchor.suffix, stamp.at, stamp.device, saved.percent];
  // Recheck page quotations saved before complete desktop comparison (#1128, #1135).
  if (readLocator(locator, 'pdf')?.startsWith('pdf:page:')) key.push('page-v3');
  return sha256Hex(new TextEncoder().encode(JSON.stringify(key)));
}

/** Bind verified results to the newly parsed objects before the first row renders. */
export function restorePdfPercentages(entries: readonly LibraryEntry[], disk: Storage) {
  storage = disk;
  if (!entries.some(entry => entry.format === 'pdf' && entry.position)) return;
  let records: Record<string, { percent: number; digest: string }>;
  try {
    const value = JSON.parse(disk.read() ?? 'null');
    if (value?.version !== 1 || !value.records || typeof value.records !== 'object') return;
    records = value.records;
  } catch { return; }
  for (const { id, position, format } of entries) {
    if (format !== 'pdf' || !position) continue;
    const row = records[id];
    if (!row || typeof row.digest !== 'string' || !Number.isInteger(row.percent) || row.percent < 0 || row.percent > 100) continue;
    const saved = { position, percent: row.percent, digest: row.digest };
    try {
      if (saved.digest === digest(id, saved)) pdfPercentages.set(id, { saved });
    } catch { /* No readable source for this row. */ }
  }
}

function persist() {
  if (!storage) return;
  const records: Record<string, { percent: number; digest: string }> = {};
  for (const [id, { saved }] of pdfPercentages) {
    if (saved?.digest) records[id] = { percent: saved.percent, digest: saved.digest };
  }
  try { storage.write(JSON.stringify({ version: 1, records })); }
  catch { /* A full or unavailable cache only costs another check on restart. */ }
}

/** A newer request, or removal followed by a fresh import, retires older
 * results even when both consumers shared one layout request. */
export function checkPdfPercentage(id: DocumentId, position: ReadingPosition, signal: AbortSignal) {
  const row = pdfPercentages.get(id) ?? {};
  pdfPercentages.set(id, row);
  row.requested = position;
  const current = () => !signal.aborted && pdfPercentages.get(id) === row && row.requested === position;
  return {
    current,
    keep(percent: number | null) {
      if (!current() || percent === null) return null;
      const saved: Saved = { position, percent };
      row.saved = saved;
      try {
        saved.digest = digest(id, saved);
        if (saved.digest) persist();
      } catch { /* A failed cache write leaves the in-memory result intact. */ }
      return percent;
    },
  };
}

export function forgetPdfPercentage(id: DocumentId) {
  if (pdfPercentages.delete(id)) persist();
}

// Library rows can read a verified result without loading the PDF layout code.
export function knownPdfPercentage(id: DocumentId, position: ReadingPosition) {
  const saved = pdfPercentages.get(id)?.saved;
  return saved?.position === position ? saved.percent : null;
}
