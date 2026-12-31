import type { DocumentId } from '../core/document';
import { PDF_REVISION, type PdfCacheEntry, type PdfLayout, type PdfRange, type PdfSource } from '../core/document/pdf';
import type { PdfStructuredText } from '../core/document/pdf-sdt';
import { publishPdfBlocks } from '../core/document/pdf-narration';
import { registerPdfSelectionCache } from '../core/document/pdf-passage';
import { SEGMENTATION } from '../core/segmenter/revision';
import { nativePdf } from './pdf-native';

// The format, PDF reading-order rules and shared sentence rules must all agree.
// Format 2 retains omitted passages for shared PDF Position verification.
const REVISION = [2, PDF_REVISION, SEGMENTATION].join('/');

export async function readForPdfLayout(uri: string, id: DocumentId): Promise<string[]> {
  const pdf = nativePdf();
  return pdf.readForLayout ? pdf.readForLayout(uri, id, REVISION) : [await pdf.extractCached(uri, id)];
}

interface StoredLayout extends Pick<PdfLayout, 'blocks' | 'runs' | 'pages' | 'language' | 'pageSpans' | 'silentRegions' | 'omittedText'> {
  anchors: [string, number][];
  silentHeadings?: [string, PdfRange | null][];
}

function entry<T>(id: DocumentId, stamp: string, part: 'layout' | 'narration' | 'selection', saved?: string): PdfCacheEntry<T> {
  return {
    read() {
      if (!saved) return;
      const json = saved;
      saved = undefined;
      try {
        const value = JSON.parse(json);
        return value?.revision === REVISION ? value : undefined;
      } catch { return; }
    },
    write(value) {
      try {
        void nativePdf().storePreparedPart?.(id, stamp, REVISION, part, JSON.stringify({ ...value, revision: REVISION })).catch(() => {});
      } catch { /* Keep the live result when storage or serialization fails. */ }
    },
  };
}

function restore(source: PdfSource, data?: StoredLayout): PdfLayout | undefined {
  // Native verified the original, exact source record, revision and payload
  // checksum. Reject an unreadable or incomplete serialization as a miss.
  try {
    if (!data || !Array.isArray(data.blocks) || !Array.isArray(data.runs) || !Array.isArray(data.pages) ||
        data.runs.length !== data.blocks.length || data.pages.length !== data.blocks.length ||
        !Array.isArray(data.anchors) || data.language !== (source.language?.trim() || 'en')) return;
    const { blocks, runs, pages, language, pageSpans, silentRegions, omittedText } = data;
    if (!Array.isArray(omittedText) || omittedText.length !== source.pages.length) return;
    const layout: PdfLayout = { source, blocks, runs, pages, language, pageSpans, silentRegions, omittedText, anchors: new Map(data.anchors) };
    if (data.silentHeadings) layout.silentHeadings = new Map(data.silentHeadings);
    return layout;
  } catch { return; }
}

export async function materializePdfLayout(uri: string, id: DocumentId,
  [json, stamp, saved, narration, selection]: string[], hasConsumer: () => boolean,
  original: (source: PdfSource) => void): Promise<PdfLayout | null> {
  const source: PdfSource = JSON.parse(json);
  const cache = stamp ? entry<StoredLayout>(id, stamp, 'layout', saved) : undefined;
  const restored = restore(source, cache?.read());
  if (stamp) registerPdfSelectionCache(source, entry(id, stamp, 'selection', restored ? selection : undefined));
  let layout = restored;
  if (!layout) {
    original(source);
    try {
      // Prepared books need only restore(). Load the builder alongside the
      // native structured text when this PDF actually needs a new layout.
      const [raw, { buildSdtPdfLayout }] = await Promise.all([
        nativePdf().readSdt(uri, id, stamp ?? ''), import('../core/document/pdf-sdt'),
      ]);
      if (!hasConsumer()) return null;
      const structure: PdfStructuredText = JSON.parse(raw);
      layout = buildSdtPdfLayout(source, structure);
    } catch (error) {
      if (!hasConsumer()) return null;
      throw new Error('Could not prepare PDF reading order.', { cause: error });
    }
    if (cache) {
      const { blocks, runs, pages, pageSpans, silentRegions, omittedText, language, anchors, silentHeadings } = layout;
      cache.write({ blocks, runs, pages, pageSpans, silentRegions, omittedText, language,
        anchors: [...anchors], silentHeadings: silentHeadings && [...silentHeadings] });
    }
  }
  publishPdfBlocks(layout.blocks, stamp ? entry(id, stamp, 'narration', restored ? narration : undefined) : undefined);
  return layout;
}
