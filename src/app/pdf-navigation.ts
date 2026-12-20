import type { NavigationEntry } from '../core/document/contents';
import type { PdfSource } from '../core/document/pdf';

export function pdfNavigation(source: PdfSource): NavigationEntry[] {
  const entries: NavigationEntry[] = [];
  const parents: { depth: number; subitems: NavigationEntry[] }[] = [];
  source.outline.forEach(({ title, depth }, index) => {
    // PDFKit can omit an ancestor without a local destination. Siblings
    // still have equal source depths, even across missing levels.
    while (parents.length && parents.at(-1)!.depth >= depth) parents.pop();
    const subitems: NavigationEntry[] = [];
    const id = 'h' + index;
    const siblings = parents.at(-1)?.subitems ?? entries;
    siblings.push({ id, label: title, href: 'document.pdf#' + id, subitems });
    parents.push({ depth, subitems });
  });
  return entries;
}
