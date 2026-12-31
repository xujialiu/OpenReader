import type { Block, BlockRole } from '../segmenter';

/** Raise when PDF reading order, selection, exclusions or coverage change. Shared
 * sentence rules have their own SEGMENTATION revision. */
export const PDF_REVISION = 29;

export interface PdfSpelling {
  /** Earlier PDFKit or SDT spelling, used only when checking a saved position. */
  pdfOriginalText?: string;
  /** Offsets of extra letters and word gaps in the current Block. */
  pdfExtraOffsets?: number[];
  /** UTF-16 offsets of citation characters in the earlier SDT spelling only. */
  pdfOmittedOffsets?: number[];
}

/** A continuous sequence with one stable original-page Locator per Block. */
interface PdfBlock extends Block, PdfSpelling {
  /** A citation can also predate the repair of a glyph in this Block. */
  pdfLegacy?: PdfSpelling;
  id: string;
  role: BlockRole;
  section: string;
  sectionIndex: number;
  cfi: string;
}

/** Zero-based physical page and half-open UTF-16 offsets in PDFPage.string. */
export interface PdfRange {
  page: number;
  start: number;
  end: number;
}

/** Crop-relative points after rotation, measured right and down from the top left. */
export interface PdfLine {
  /** Entire line lies inside a page-resolved tagged Figure or Table. */
  taggedObject?: boolean;
  start: number;
  end: number;
  /** Raised numeric links, in the same page offsets as the line. */
  citations?: { start: number; end: number }[];
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfPage {
  /** PDF user space to displayed crop coordinates [a, b, c, d, tx, ty]. */
  pdfTransform?: number[];
  text: string;
  /** Unmodified PDFKit text when a verified same-length glyph correction changed text. */
  originalText?: string;
  /** Measured clockwise baseline in displayed crop coordinates. Omitted for upright or uncertain text. */
  textRotation?: 90 | 180 | 270;
  width: number;
  height: number;
  label: string;
  lines: PdfLine[];
  /** Every non-whitespace source unit was measured outside its form clip. */
  allTextClipped?: boolean;
  /** Measured original intervals confirmed outside their own form clip. */
  clippedLines?: PdfLine[];
  /** Text recovered from printed spacing, inserted before this original offset. */
  insertions?: { at: number; text: string }[];
  /** Each spelling replaces one private glyph at an original UTF-16 offset. */
  expansions?: { at: number; text: string }[];
}

export interface PdfOutline {
  title: string;
  page: number;
  depth: number;
  x?: number;
  y?: number;
}

export interface PdfSource {
  pages: PdfPage[];
  outline: PdfOutline[];
  language?: string;
}

/** Optional storage for a completed result. A first consumer reads or computes it. */
export interface PdfCacheEntry<T> {
  read(): T | undefined;
  write(value: T): void;
}

/** A source slice at this UTF-16 offset in the Block. */
export interface PdfRun extends PdfRange {
  offset: number;
  /** Block length of an indivisible glyph whose source and spoken lengths differ. */
  expandedLength?: number;
}

export interface PdfLayout {
  source: PdfSource;
  blocks: PdfBlock[];
  anchors: Map<string, number>;
  /** Browsing targets with no speech or Download. Null means only the page is verified. */
  silentHeadings?: Map<string, PdfRange | null>;
  /** Distinct physical pages in reading order for each Block. */
  pages: number[][];
  /** Physical page membership in half-open UTF-16 offsets of each speech Block. */
  pageSpans?: { page: number; start: number; end: number }[][];
  /** SDT passages outside Reading, indexed by physical page for quotation disambiguation. */
  omittedText?: string[][];
  /** Verified original ranges outside speech and their subsequent body location, if any. */
  silentRegions?: (PdfRange & {
    next?: { block: number; offset: number };
    /** Old SDT spelling, only on the verified start range of a formerly spoken figure paragraph. */
    formerText?: string;
  })[];
  language: string;
  /** In Block order, then reading order, which can differ from PDFPage.string order. */
  runs: PdfRun[][];
}
