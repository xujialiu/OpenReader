import type { NavigationEntry } from '../core/document/contents';
import type { PdfSource } from '../core/document/pdf';

export function pdfNavigation(source: PdfSource): NavigationEntry[] {
  const entries: NavigationEntry[] = [];
  const levels = [entries];
  source.outline.forEach(({ title, depth }, index) => {
    levels.length = Math.min(levels.length, Math.max(1, depth + 1));
    const subitems: NavigationEntry[] = [];
    const id = 'h' + index;
    levels[levels.length - 1].push({ id, label: title, href: 'document.pdf#' + id, subitems });
    levels.push(subitems);
  });
  return entries;
}
