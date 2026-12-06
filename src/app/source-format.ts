import type { DocumentFormat } from '../core/document';

export const EPUB_MEDIA_TYPE = 'application/epub+zip';
export const DOCUMENT_MEDIA_TYPES = [EPUB_MEDIA_TYPE, 'text/plain', 'text/markdown'];

export function sourceFormat(name: string, mimeType?: string): DocumentFormat | null {
  const dot = name.lastIndexOf('.');
  const extension = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
  if (extension === 'epub' || extension === 'txt' || extension === 'md') return extension;
  if (extension === 'markdown') return 'md';
  if (mimeType === EPUB_MEDIA_TYPE) return 'epub';
  if (mimeType === 'text/markdown') return 'md';
  // Other plain-text subtypes (source code, scripts) can reach the Files picker too.
  return null;
}
