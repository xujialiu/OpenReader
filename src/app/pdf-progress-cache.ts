import type { DocumentId, ReadingPosition } from '../core/document';

// A move or rename preserves the position object. A new sentence or Sync
// replaces it. Keep one verified number per Document, never a second layout.
export const pdfPercentages = new Map<DocumentId, { saved?: { position: ReadingPosition; percent: number } }>();

// Library rows can read a verified result without loading the PDF layout code.
export function knownPdfPercentage(id: DocumentId, position: ReadingPosition) {
  const saved = pdfPercentages.get(id)?.saved;
  return saved?.position === position ? saved.percent : null;
}
