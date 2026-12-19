import type { Block, BlockRole } from '../segmenter';

/** A continuous sequence with one stable original-page Locator per Block. */
interface PdfBlock extends Block {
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
  start: number;
  end: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PdfPage {
  text: string;
  width: number;
  height: number;
  label: string;
  lines: PdfLine[];
}

export interface PdfOutline {
  title: string;
  page: number;
  depth: number;
  y?: number;
}

export interface PdfSource {
  pages: PdfPage[];
  outline: PdfOutline[];
  language?: string;
}

/** A verbatim slice of the page at this UTF-16 offset in the Block. */
export interface PdfRun extends PdfRange {
  offset: number;
}

export interface PdfLayout {
  source: PdfSource;
  blocks: PdfBlock[];
  anchors: Map<string, number>;
  /** Distinct physical pages in reading order for each Block. */
  pages: number[][];
  language: string;
  /** In Block order, then reading order, which can differ from PDFPage.string order. */
  runs: PdfRun[][];
}
