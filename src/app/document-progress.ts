import { Directory, File, FileMode, Paths } from 'expo-file-system';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { readLocator, type DocumentFormat, type DocumentId, type ReadingPosition } from '../core/document';
import type { ArchiveBytes } from '../core/document/zip';
import { indexReadingText, readingPercentage, type SectionLength } from '../renderer/reading-progress';
import { documentFile } from './library';
import { knownPdfPercentage } from './pdf-progress-cache';

async function withBook<T>(id: DocumentId, read: (archive: ArchiveBytes) => Promise<T>): Promise<T> {
  const file = documentFile(id, 'epub');
  const handle = file.open(FileMode.ReadOnly);
  try {
    return await read({ size: file.size, read(offset, length) {
      handle.offset = offset;
      return handle.readBytesSync(length);
    } });
  } finally { handle.close(); }
}

function workSlice() {
  let since = Date.now();
  return async () => {
    if (Date.now() - since < 8) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    since = Date.now();
  };
}

const building = new Map<DocumentId, Promise<SectionLength[]>>();
const revisions = new Map<DocumentId, number>();
const pdfMeasurements = new Map<DocumentId, { revision: number; work: Promise<number | null> }>();
const watchers = new Set<() => void>();
const stale = new Set<DocumentId>();
const indexDirectory = () => new Directory(Paths.cache, 'reading-lengths-v5');
function subscribe(listener: () => void) {
  watchers.add(listener);
  return () => { watchers.delete(listener); };
}

export function usePublicationRevision(id: DocumentId) {
  return useSyncExternalStore(subscribe, () => revisions.get(id) ?? 0);
}

/** An upgrade or repair preserves the Library entry and Reading Position. Only its
 * measured text changes. An older indexer can still hold the previous file. */
export function refreshReadingProgress(id: DocumentId, format: DocumentFormat = 'epub') {
  revisions.set(id, (revisions.get(id) ?? 0) + 1);
  if (format !== 'pdf') invalidateIndex(id);
  for (const notify of watchers) notify();
}

function invalidateIndex(id: DocumentId) {
  building.delete(id);
  // The replacement can have the same size and modification time (#1046).
  // Bypass the old index until fresh lengths have been written.
  stale.add(id);
  try {
    // A negative lookup can still leave an index for the next launch (#1113).
    new File(indexDirectory(), id + '.json').delete();
  } catch { /* Missing or inaccessible. This session bypasses the old index. */ }
}

async function loadIndex(id: DocumentId) {
  const archive = documentFile(id, 'epub');
  const source = [archive.size, archive.modificationTime].join('/');
  const revision = revisions.get(id);
  const directory = indexDirectory();
  const file = new File(directory, id + '.json');
  if (!stale.has(id) && file.exists) {
    try {
      const cached = JSON.parse(await file.text());
      const lengths: unknown = cached?.lengths;
      if (cached?.source === source && Array.isArray(lengths) && lengths.every((item) => item && typeof item.path === 'string'
        && Number.isSafeInteger(item.length) && item.length >= 0)) return lengths as SectionLength[];
    } catch { /* An interrupted or evicted cache is rebuilt from the EPUB. */ }
  }
  const lengths = await withBook(id, (archive) => indexReadingText(archive, workSlice()));
  try {
    // A scan can still hold the old archive. Publish the finished index
    // without yielding between the revision check and the cache write.
    if (revisions.get(id) !== revision) return lengths;
    directory.create({ intermediates: true, idempotent: true });
    file.writeSync(JSON.stringify({ source, lengths }));
    stale.delete(id);
  } catch { /* These lengths still serve this request when the cache cannot be written. */ }
  return lengths;
}

function indexFor(id: DocumentId) {
  let pending = building.get(id);
  if (!pending) {
    pending = loadIndex(id).finally(() => { if (building.get(id) === pending) building.delete(id); });
    building.set(id, pending);
  }
  return pending;
}

export function useReadingPercentage(id: DocumentId, position: ReadingPosition | null, focused = true) {
  const revision = usePublicationRevision(id);
  const pdf = position && readLocator(position.locator, 'pdf') !== null ? position : null;
  const known = pdf && knownPdfPercentage(id, pdf);
  const measure = !pdf || (focused && known === null);
  const [found, setFound] = useState<{ id: DocumentId; revision: number; position: ReadingPosition; percent: number | null } | null>(null);
  useEffect(() => {
    if (!position || !measure) return;
    let current = true;
    let controller: AbortController | undefined;
    const timer = setTimeout(async () => {
      try {
        let percent: number | null;
        if (pdf) {
          const { pdfProgress } = await import('./pdf');
          if (!current) return;
          // A retry after repair must not join the pending native read of
          // the damaged file (#1071). Same-revision lookups still share it.
          const previous = pdfMeasurements.get(id);
          if (previous && previous.revision !== revision) {
            await previous.work.catch(() => null);
            if (!current) return;
          }
          controller = new AbortController();
          const work = pdfProgress(id, pdf, controller.signal);
          pdfMeasurements.set(id, { revision, work });
          try { percent = await work; }
          finally { if (pdfMeasurements.get(id)?.work === work) pdfMeasurements.delete(id); }
          // An invalidated row must not redraw from a later import of the same PDF.
          if (percent === null) return;
        } else {
          const sections = await indexFor(id);
          if (!current) return;
          percent = await withBook(id, (archive) => readingPercentage(archive, sections, position, workSlice()));
        }
        if (current) setFound({ id, revision, position, percent });
      } catch {
        if (current && !pdf) setFound({ id, revision, position, percent: null });
      }
    }, 0);
    return () => { current = false; controller?.abort(); clearTimeout(timer); };
  }, [id, revision, position, pdf, measure]);
  if (pdf) return known;
  return found?.id === id && found.revision === revision && found.position === position ? found.percent : null;
}
