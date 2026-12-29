import { asDocumentFormat, DOCUMENT_FORMATS, type DocumentFormat } from '../core/document/identity';

export const EPUB_MEDIA_TYPE = 'application/epub+zip';
export const MEDIA_TYPE: Record<DocumentFormat, string> = {
  epub: EPUB_MEDIA_TYPE, pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown',
  mobi: 'application/x-mobipocket-ebook', azw: 'application/vnd.amazon.ebook', azw3: 'application/vnd.amazon.mobi8-ebook',
};
// A ZIP is a source for one or more Markdown Documents, never a Library format.
export const DOCUMENT_MEDIA_TYPES = [...Object.values(MEDIA_TYPE), 'application/zip'];

export function isMarkdownArchive(name: string): boolean {
  return /\.zip$/i.test(name);
}

export function sourceFormat(name: string, mimeType?: string): DocumentFormat | null {
  const dot = name.lastIndexOf('.');
  const extension = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
  if (extension === 'markdown') return 'md';
  // Plain text also covers scripts in Files. PDF imports require a .pdf name.
  return asDocumentFormat(extension) ?? DOCUMENT_FORMATS.find(format => format !== 'txt' && format !== 'pdf' && MEDIA_TYPE[format] === mimeType) ?? null;
}
