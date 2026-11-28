export const HIGHLIGHT_PALETTE = {
  yellow: '#ffc64c', green: '#73df92', pink: '#f58acb', purple: '#bc96ef', blue: '#67bff4',
};
export type HighlightColour = keyof typeof HIGHLIGHT_PALETTE;
export const NOTE_FOLD = { maxSize: 8, lineHeightFraction: 0.4 } as const;

export interface Passage {
  section: number;
  cfi: string;
  text: string;
  block: number;
  offset: number;
  endBlock: number;
}
export interface SavedHighlight extends Passage {
  id: number;
  colour: HighlightColour;
  chapter: string;
  chapterKey: string;
  note: string | null;
  noteCreatedAt: number | null;
}

/** The reading page needs the fold, while the written Note belongs in the app. */
export type HighlightPaintMark = Pick<SavedHighlight, 'id' | 'section' | 'cfi' | 'text' | 'colour'> & { hasNote: boolean };

export interface SelectionLocation extends Passage {
  inside: number | null;
  top: number;
  bottom: number;
}
