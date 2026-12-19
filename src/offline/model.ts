import type { ProviderId } from '../core/providers/types';
import type { Block } from '../core/segmenter';
import { segmentNarration } from '../core/segmenter/sentencex';
import type { DocumentNavigation } from '../core/document/navigation';

export interface Chapter {
  id: string; title: string; depth: number; parent: string | null; texts: string[];
  section?: number | null; fragment?: string;
  /** False means text has not been read. */
  prepared?: boolean;
  /** Old prepared text still counts until the current rules have Rechecked it. */
  recheck?: boolean;
  /** Metadata queries omit text. Only the scheduler loads a selected chapter. */
  textCount?: number;
  textsLoaded?: boolean;
}
type PlanSection = NonNullable<DocumentNavigation['sections'][number]> & {
  /** Present on the single PDF section, including after a cold start before the Library loads. */
  pdfRevision?: number;
};
export interface NarrationPlan {
  version: 2; chapters: Chapter[];
  sections?: (PlanSection | null)[]; preparedSections?: number[];
}
export const isPdfPlan = (plan: NarrationPlan) => plan.sections?.[0]?.pdfRevision !== undefined;
export const isPdfPage = (id: string) => id.startsWith('pdf:p');
export interface OfflineVoice {
  provider: ProviderId; voice: string; label: string;
  /** Fish speech Model; absent in existing records means s2.1-pro-free (#229). */
  model?: string;
}
export type TaskState = 'queued' | 'preparing' | 'downloading' | 'paused' | 'waiting' | 'blocked' | 'interrupted' | 'done';
/** Older versions also persisted the waiting state's message as a task error. */
export const NETWORK_WAIT_MESSAGE = 'No network connection, waiting to reconnect';
export interface DownloadTask {
  id: string; document: string; voice: OfflineVoice;
  /** The current selection, including any additions while the Download is unfinished. */
  chapters: string[];
  /** All chapters chosen for this Voice and still owned, including earlier selections.
   * Older tasks and a first selection use chapters for both purposes. */
  ownedChapters?: readonly string[];
  state: TaskState; error: string | null; failed: string[];
  /**
   * The chapters the owner paused, by their ring or all at once, which the
   * scheduler passes over until they are resumed (#56). A task is `paused` when
   * every chapter it has left is here. Absent reads as none.
   */
  paused?: string[];
  /**
   * The chapters being written: each one with a text out or its text being
   * prepared by the writer, in the order they were begun (#311). Empty between
   * passes. Read only while the task runs (ADR 0027).
   */
  writing?: string[];
  /** Retained audio ownership, but no request to fill holes found by Recheck.
   * Reloaded from the catalogue's durable holds, not trusted from task JSON. */
  recheckHeld?: string[];
}
/**
 * A Contents entry of one section, placed by the page: the Block its anchor
 * starts at (`anchorBlock` in `highlighter.ts`), or null when the section has no
 * element with the entry's fragment (#167).
 */
export interface NavPoint { id: string; title: string; depth: number; parent: string | null; block: number | null }

/** Segment the section once, exactly as playback does; chapter boundaries never
 * change synthesis text, even when a sentence crosses a navigation anchor.
 *
 * An entry whose anchor the section lacks (#167) marks no boundary: its text, if
 * it has any, is read with the entry before it, so every sentence of the section
 * is still prepared, and the entry is returned with nothing to speak, as a cover
 * page is. */
export function sectionChapters(section: number, blocks: Block[], points: NavPoint[], language: string, locatePreparedText = false): Chapter[] {
  const ordered = points
    .filter((point): point is NavPoint & { block: number } => point.block !== null)
    .sort((a, b) => a.block - b.block);
  if (!ordered.length || ordered[0].block > 0) ordered.unshift({
    id: `section-${section}`, title: blocks.slice(0, ordered[0]?.block ?? blocks.length).find((b) => b.role === 'heading')?.text.trim().replace(/\s+/g, ' ') || `Part ${section + 1}`,
    depth: 0, parent: null, block: 0,
  });
  const chapters: Chapter[] = ordered.map(({ block: _, ...point }) => ({ ...point, texts: [] }));
  let at = 0;
  function append(block: number, text: string) {
    while (at + 1 < ordered.length && ordered[at + 1].block <= block) at++;
    chapters[at].texts.push(text);
  }
  for (const utterance of segmentNarration(blocks, language)) {
    if (!utterance.speakable) continue;
    if (locatePreparedText) {
      // Recover the fragment boundary even inside a sentence joined by the
      // current splitter. The catalogue owns the historical utterance cuts.
      let start = 0;
      utterance.spans.forEach((span, i) => {
        // Two pieces of one opening word still share one fragment (#484).
        const next = utterance.spans[i + 1];
        if (next?.block === span.block) return;
        append(span.block, utterance.text.slice(start, next?.textOffset));
        if (next) start = next.textOffset;
      });
    } else {
      append(utterance.spans[0].block, utterance.text);
    }
  }
  for (const { block, ...point } of points) if (block === null) chapters.push({ ...point, texts: [] });
  return chapters;
}

export function descendants(chapters: Chapter[], id: string): Chapter[] {
  const ids = new Set([id]);
  // The navigation is parent-before-child, including empty volume headings.
  for (const chapter of chapters) if (chapter.parent && ids.has(chapter.parent)) ids.add(chapter.id);
  return chapters.filter((chapter) => ids.has(chapter.id) && speaks(chapter));
}
export const chapterTextCount=(chapter:Chapter)=>chapter.textCount??chapter.texts.length;
/** A chapter with something to speak, or one whose text has not been read yet and so may have. A cover or a picture page does not. */
export const speaks = (chapter: Chapter) => chapter.prepared === false || chapterTextCount(chapter) > 0;

export function navigationPlan(navigation: DocumentNavigation): NarrationPlan {
  const chapters: Chapter[] = navigation.chapters.map((chapter) => ({ ...chapter, texts: [], prepared: chapter.section === null }));
  // Every unlisted file is selectable. A leading fragment may leave a preface
  // before its first chapter, so retain that possible coverage until rendered.
  navigation.sections.forEach((file, section) => {
    if (!file) return;
    const entries = chapters.filter((chapter) => chapter.section === section);
    if (entries.some((chapter) => !chapter.fragment)) return;
    const extra: Chapter = { id: `section-${section}`, title: `Part ${section + 1}`, parent: null, depth: 0, section, texts: [], prepared: false, fragment: '' };
    const at = chapters.findIndex((chapter) => chapter.section !== null && chapter.section !== undefined && chapter.section >= section);
    chapters.splice(at < 0 ? chapters.length : at, 0, extra);
  });
  return { version: 2, chapters, sections: navigation.sections, preparedSections: [] };
}

export function withPreparedSection(plan: NarrationPlan, section: number, prepared: Chapter[]): NarrationPlan {
  const found = new Map(prepared.map((chapter) => [chapter.id, chapter]));
  const chapters = plan.chapters.map((chapter) => {
    if (chapter.section !== section) return chapter;
    const content = found.get(chapter.id);
    return { ...chapter, texts: content?.texts ?? [], prepared: true,
      title: chapter.id.startsWith('section-') && content ? content.title : chapter.title };
  });
  return { ...plan, chapters, preparedSections: [...new Set([...(plan.preparedSections ?? []), section])].sort((a, b) => a - b) };
}
export const fullyPrepared = (plan: NarrationPlan) => !!plan.sections && plan.preparedSections?.length === plan.sections.filter(Boolean).length;
