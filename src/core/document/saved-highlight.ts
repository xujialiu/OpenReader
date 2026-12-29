export const HIGHLIGHT_PALETTE = {
  yellow: '#ffc64c', green: '#73df92', pink: '#f58acb', purple: '#bc96ef', blue: '#67bff4',
};
export type HighlightColour = keyof typeof HIGHLIGHT_PALETTE;
export const NOTE_FOLD = { maxSize: 8, lineHeightFraction: 0.4 } as const;

// epub.js writes IDs verbatim, even when they contain a comma, slash or
// closing bracket. Even a step-like suffix can be part of the ID, as in
// x[1]/2. A later ] before the next [ still belongs to this ID (#531).
export const HIGHLIGHT_CFI_ASSERTION = /\[(.*?)\](?=\/\d|!\/|,\/|\)$|$)(?![^[\]]*\])/g;

export interface Passage {
  section: number;
  cfi: string;
  /** The plain text between the selection handles, including rendered breaks. */
  text: string;
  /** Trimmed DOM Range text for CFI verification when it differs from the excerpt. */
  rangeText?: string | null;
  block: number;
  offset: number;
  endBlock: number;
}
/** A union measured against the chapter, with the precise rows it can replace. */
export interface HighlightGroup {
  passage: Passage;
  members: { id: number; cfi: string }[];
}

export interface SavedHighlight extends Passage {
  id: number;
  colour: HighlightColour;
  chapter: string;
  chapterKey: string;
  note: string | null;
  noteCreatedAt: number | null;
}

/** The reading page needs the DOM text for range verification and a flag for the Note fold. */
export type HighlightPaintMark = Pick<SavedHighlight, 'id' | 'section' | 'cfi' | 'colour'> & { text: string; hasNote: boolean };

export function highlightPaintMark({ id, section, cfi, text, rangeText, colour, note }: SavedHighlight): HighlightPaintMark {
  // Earlier highlights stored the DOM Range text as their excerpt.
  return { id, section, cfi, text: rangeText ?? text, colour, hasNote: !!note };
}

export interface SelectionLocation extends Passage {
  inside: number | null;
  top: number;
  bottom: number;
}
