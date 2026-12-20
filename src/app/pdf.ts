import { requireNativeModule } from 'expo';
import { File, Paths } from 'expo-file-system';
import { offlineNative } from '../../modules/open-reader-offline';
import { asDocumentId, type DocumentId } from '../core/document';
import type { PdfLayout, PdfSource } from '../core/document/pdf';
import { buildPdfLayout } from '../core/document/pdf-layout';
import { matchesSelection, selectionRanges, selectionText } from '../core/document/pdf-passage';
import { HIGHLIGHT_PALETTE, type SavedHighlight } from '../core/document/saved-highlight';
import { documentFile } from './library';

interface PdfFiles {
  inspect(uri: string): Promise<string>;
  extract(uri: string): Promise<string>;
  annotate(uri: string, destination: string, marks: string): Promise<void>;
}

function native() { return requireNativeModule<PdfFiles>('OpenReaderPdf'); }

export async function inspectPdf(uri: string): Promise<DocumentId> {
  const id = asDocumentId(await native().inspect(uri));
  if (!id) throw new Error('Could not identify this PDF.');
  return id;
}

// Concurrent callers share one extraction. Retain only the most recent layout
// after completion so visiting a Library never pins all of its text in memory.
const pending = new Map<DocumentId, Promise<PdfLayout>>();
let last: { id: DocumentId; layout: PdfLayout } | undefined;

export function loadPdf(id: DocumentId): Promise<PdfLayout> {
  if (last?.id === id) return Promise.resolve(last.layout);
  const held = pending.get(id);
  if (held) return held;
  const uri = documentFile(id, 'pdf').uri;
  const work = native().extract(uri).then(json => {
    const layout = buildPdfLayout(JSON.parse(json) as PdfSource);
    if (pending.get(id) === work) last = { id, layout };
    return layout;
  }).finally(() => {
    if (pending.get(id) === work) pending.delete(id);
  });
  pending.set(id, work);
  return work;
}

function localPage(id: DocumentId) {
  return new File(Paths.document, 'pdf-page-' + id.slice(7));
}

export function readPdfPage(id: DocumentId): number {
  try {
    const file = localPage(id);
    const page = file.exists ? Number(file.textSync()) : 0;
    if (Number.isSafeInteger(page) && page >= 0) return page;
  } catch { /* An unavailable last view leaves the saved sentence intact. */ }
  return 0;
}

// A timer or final flush can outlive removal and even a new view of the
// same original. Only the last view opened for that PDF may save (#677).
const pageWriters = new Map<DocumentId, symbol>();

export function openPdfPageWriter(id: DocumentId) {
  const token = Symbol();
  pageWriters.set(id, token);
  function save(page: number) {
    if (pageWriters.get(id) !== token || !Number.isSafeInteger(page) || page < 0) return;
    try { offlineNative?.writeJson(localPage(id).uri, String(page)); } catch { /* Keep the previous page. */ }
  }
  return {
    save,
    close(page: number | null) {
      if (page !== null) save(page);
      if (pageWriters.get(id) === token) pageWriters.delete(id);
    },
  };
}

export function forgetPdf(id: DocumentId) {
  pageWriters.delete(id);
  pending.delete(id);
  if (last?.id === id) last = undefined;
  const file = localPage(id);
  try { if (file.exists) file.delete(); } catch { /* Best-effort removal of view state. */ }
}

export async function exportPdf(uri: string, destination: string, marks: readonly SavedHighlight[]) {
  const source: PdfSource = JSON.parse(await native().extract(uri));
  const annotations = marks.map(mark => {
    const ranges = selectionRanges(mark.cfi);
    if (!ranges.length || !matchesSelection(source, ranges, mark.text)) {
      throw new Error('A saved highlight could not be located in the PDF.');
    }
    return { ranges, text: selectionText(source, ranges, true), note: mark.note, colour: HIGHLIGHT_PALETTE[mark.colour] };
  });
  await native().annotate(uri, destination, JSON.stringify(annotations));
}
