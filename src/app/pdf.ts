import { File, Paths } from 'expo-file-system';
import { offlineNative } from '../../modules/open-reader-offline';
import { asDocumentId, type DocumentId, type ReadingPosition } from '../core/document';
import type { PdfLayout, PdfSource } from '../core/document/pdf';
import { matchesSelection, selectionRanges, selectionText } from '../core/document/pdf-passage';
import { HIGHLIGHT_PALETTE, type SavedHighlight } from '../core/document/saved-highlight';
import { debugLog, shortId } from '../debug/debug-log';
import { DEBUG_MODE } from '../debug/mode';
import { documentFile } from './library';
import { materializePdfLayout, readForPdfLayout } from './pdf-layout-cache';
import { nativePdf } from './pdf-native';
import { pdfReadingPercentage } from './pdf-progress';
import type { Library } from './use-library';

export async function inspectPdf(uri: string): Promise<DocumentId> {
  const id = asDocumentId(await nativePdf().inspect(uri));
  if (!id) throw new Error('Could not identify this PDF.');
  return id;
}

// Concurrent callers share one extraction. Retain only the most recent layout
// after completion so visiting a Library never pins all of its text in memory.
interface Extraction {
  start(): void;
  work: Promise<PdfLayout | null>;
  imported: boolean;
  foreground: boolean;
  view?: AbortSignal;
  source?: PdfSource;
  consumers: Set<{ original?(source: PdfSource): void }>;
}

const pending = new Map<DocumentId, Extraction>();
let last: { id: DocumentId; layout: PdfLayout; view?: AbortSignal } | undefined;

// Keep speculative requests in JS until the native queue is free. A Reader
// or Download can then go next, even when many files were just imported.
const waiting = new Set<Extraction>();
const running = new Set<Extraction>();
let idleScheduled = false;

function start(job: Extraction) {
  waiting.delete(job);
  running.add(job);
  job.start();
}

function advance() {
  if (running.size || !waiting.size) return;
  for (const job of waiting) {
    if (job.consumers.size) {
      start(job); // A visible Library row needs its Reading Progress.
      return;
    }
  }
  if (idleScheduled) return;
  idleScheduled = true;
  const whenIdle = () => {
    idleScheduled = false;
    const next = waiting.values().next().value;
    if (!running.size && next) start(next);
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(whenIdle);
  else setTimeout(whenIdle, 0);
}

function requestExtraction(id: DocumentId): Extraction {
  const existing = pending.get(id);
  if (existing) return existing;
  let start!: () => void;
  const ready = new Promise<void>(resolve => { start = resolve; });
  const consumers: Extraction['consumers'] = new Set();
  function requireRequest() {
    if (pending.get(id) !== job || (!job.imported && !consumers.size)) throw new Error('PDF load cancelled.');
  }
  const work = ready.then(async () => {
    try {
      requireRequest();
      const readStart = DEBUG_MODE ? performance.now() : 0;
      const uri = documentFile(id, 'pdf').uri;
      const source = await readForPdfLayout(uri, id);
      requireRequest();
      // Idle import has prepared the native source. Only a live consumer
      // needs to parse the source or restore the derived layout.
      if (!consumers.size) return null;
      const layoutStart = DEBUG_MODE ? performance.now() : 0;
      const layout = await materializePdfLayout(uri, id, source, () => {
        requireRequest();
        return consumers.size > 0;
      }, original => {
        job.source = original;
        for (const consumer of consumers) consumer.original?.(original);
      });
      requireRequest();
      if (!consumers.size || !layout) return null;
      if (DEBUG_MODE && job.view && !job.view.aborted) {
        debugLog('probe', `pdf-open ${shortId(id)} prepared readMs=${Math.round(layoutStart - readStart)} layoutMs=${Math.round(performance.now() - layoutStart)}`);
      }
      // Checking a different Library row should not evict the book in use.
      if (job.foreground || !last?.view || last.view.aborted) last = { id, layout, view: job.view };
      return layout;
    } finally {
      if (pending.get(id) === job) pending.delete(id);
      running.delete(job);
      advance();
    }
  });
  const job: Extraction = { start, work, consumers, foreground: false, imported: false };
  pending.set(id, job);
  waiting.add(job);
  return job;
}

export async function prepareImportedPdf(id: DocumentId): Promise<void> {
  if (last?.id === id) return;
  const job = requestExtraction(id);
  job.imported = true;
  advance();
  await job.work;
}

export function loadPdf(id: DocumentId, { signal, progress = false, original }: {
  signal?: AbortSignal; progress?: boolean; original?(source: PdfSource): void;
} = {}): Promise<PdfLayout> {
  if (signal?.aborted) return Promise.reject(new Error('PDF load cancelled.'));
  if (signal && !progress) {
    const source = last?.id === id ? 'memory' : pending.has(id) ? 'in-flight' : 'new';
    debugLog('probe', `pdf-open ${shortId(id)} reader-layout source=${source}`);
  }
  if (last?.id === id) {
    if (!progress && signal) last.view = signal;
    return Promise.resolve(last.layout);
  }
  const job = requestExtraction(id);
  // A Download has no view lifetime. It keeps a shared request alive
  // even after all of the attached views have gone away.
  if (!progress) {
    job.foreground = true;
    if (signal) job.view = signal;
  }
  const consumer = { original };
  job.consumers.add(consumer);
  if (job.source) original?.(job.source);
  if (signal) {
    const cancel = () => {
      job.consumers.delete(consumer);
      if (!job.consumers.size && !job.imported && waiting.delete(job)) job.start();
    };
    signal.addEventListener('abort', cancel, { once: true });
    const clear = () => signal.removeEventListener('abort', cancel);
    void job.work.then(clear, clear);
  }
  if (!progress && waiting.has(job)) start(job);
  advance();
  return job.work.then(layout => {
    if (!layout) throw new Error('PDF load cancelled.');
    return layout;
  });
}

// A move or rename preserves the position object. A new sentence or Sync
// replaces it. Keep one verified number per Document, never a second layout.
const percentages = new Map<DocumentId, { saved?: { position: ReadingPosition; percent: number } }>();

export async function pdfProgress(id: DocumentId, position: ReadingPosition, signal: AbortSignal) {
  const state = percentages.get(id) ?? {};
  if (state.saved?.position === position) return state.saved.percent;
  percentages.set(id, state);
  const layout = await loadPdf(id, { signal, progress: true });
  if (signal.aborted || percentages.get(id) !== state) return null;
  const percent = pdfReadingPercentage(layout, position);
  if (percent !== null) state.saved = { position, percent };
  return percent;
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

export async function forgetPdf(id: DocumentId) {
  pageWriters.delete(id);
  percentages.delete(id);
  const job = pending.get(id);
  pending.delete(id);
  if (job) {
    if (waiting.delete(job)) job.start(); // Settle without opening the deleted file.
    // Removing a running import cannot cancel PDFKit. Keep further imports
    // behind it in JS so a foreground request can still go next.
    if (!job.imported) running.delete(job);
    advance();
  }
  if (last?.id === id) last = undefined;
  const file = localPage(id);
  try { if (file.exists) file.delete(); } catch { /* Best-effort removal of view state. */ }
  return nativePdf().forgetExtraction(id);
}

export async function removeLibraryPdf(library: Library, id: DocumentId) {
  if (!library.current(id)) return;
  try {
    library.remove(id);
  } catch (error) {
    // Removing highlights or the original can fail after the catalogue commits.
    // Revoke the job immediately and let the caller report that cleanup error.
    if (!library.current(id)) void forgetPdf(id).catch(() => {});
    throw error;
  }
  return forgetPdf(id);
}

export async function exportPdf(uri: string, destination: string, marks: readonly SavedHighlight[]) {
  const source: PdfSource = JSON.parse(await nativePdf().extract(uri));
  const annotations = marks.map(mark => {
    const ranges = selectionRanges(mark.cfi);
    if (!ranges.length || !matchesSelection(source, ranges, mark.text)) {
      throw new Error('A saved highlight could not be located in the PDF.');
    }
    return { ranges, text: selectionText(source, ranges, true), note: mark.note, colour: HIGHLIGHT_PALETTE[mark.colour] };
  });
  await nativePdf().annotate(uri, destination, JSON.stringify(annotations));
}
