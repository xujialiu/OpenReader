import { asDocumentFormat, DOCUMENT_FORMATS, type DocumentFormat } from '../core/document/identity';

export const EPUB_MEDIA_TYPE = 'application/epub+zip';
export const MEDIA_TYPE: Record<DocumentFormat, string> = {
  epub: EPUB_MEDIA_TYPE, txt: 'text/plain', md: 'text/markdown',
  mobi: 'application/x-mobipocket-ebook', azw: 'application/vnd.amazon.ebook', azw3: 'application/vnd.amazon.mobi8-ebook',
};
export const DOCUMENT_MEDIA_TYPES = Object.values(MEDIA_TYPE);

export function sourceFormat(name: string, mimeType?: string): DocumentFormat | null {
  const dot = name.lastIndexOf('.');
  const extension = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
  if (extension === 'markdown') return 'md';
  // Generic plain text also covers source code and scripts in Files.
  return asDocumentFormat(extension) ?? DOCUMENT_FORMATS.find(format => format !== 'txt' && MEDIA_TYPE[format] === mimeType) ?? null;
}
