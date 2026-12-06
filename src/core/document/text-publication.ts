import { strToU8, zipSync, type Zippable } from 'fflate';
import { decodePublicationText } from './text-encoding';
import { markdownSpine } from './text-markdown';
import { contentsList, TextSpine, xml } from './text-spine';

export { textEncodingChoices } from './text-encoding';

// Require a chapter number at the start and a clear title boundary. Ordinary sentences
// mentioning a chapter, including "Chapter 2 explains …", stay in the reading text.
const englishChapter = /^chapter[ \t]+(?:\d{1,6}|[ivxlcdm]{1,10})(?:\s*[:—–-]\s*[^.!?;]{1,64})?$/i;
const chineseChapter = /^第[〇零一二三四五六七八九十百千万萬两兩廿卅0-9０-９]{1,12}[章回卷节節部](?:(?:[ \t\u3000]+|[：:—-]\s*)[^。！？；，、.!?;,]{1,40})?$/u;

function plainSpine(text: string, spine: TextSpine) {
  for (const match of text.matchAll(/[^\n]+/g)) {
    const line = match[0];
    const title = line.trim();
    if (!title) continue;
    if (title.length <= 90 && (englishChapter.test(title) || chineseChapter.test(title))) {
      spine.heading(1, title, true);
    } else {
      spine.block();
      spine.open('p');
    }
    spine.text(line);
    spine.close();
  }
}

const declaration = '<?xml version="1.0" encoding="UTF-8"?>\n';
function xhtml(title: string, body: string) {
  return declaration + '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="und" xml:lang="und">' +
    `<head><title>${xml(title)}</title></head><body>${body}</body></html>`;
}

/** A self-contained EPUB 3 reading copy. Spine order, markup, IDs and archive bytes are
 * deterministic for the same source and arguments, including across time zones. */
export function generateTextEpub(textBytes: Uint8Array, format: 'txt' | 'md', encoding: string, title: string, id: string): Uint8Array {
  const text = decodePublicationText(textBytes, encoding);
  if (!title.trim() || !id.trim()) throw new Error('A text publication needs a title and identifier.');
  const spine = new TextSpine();
  if (format === 'txt') plainSpine(text, spine);
  else if (format === 'md') markdownSpine(text, spine);
  else throw new Error('Unsupported text publication format.');
  if (!spine.hasReadingText) throw new Error('The document contains no readable content.');

  // OCF requires this exact member first, uncompressed and without a ZIP extra field.
  const files: Zippable = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(declaration + '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">' +
      '<rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  };
  const items: string[] = [];
  const refs: string[] = [];
  for (const [index, section] of spine.sections.entries()) {
    const key = `s${index + 1}`;
    items.push(`<item id="${key}" href="${section.href}" media-type="application/xhtml+xml"/>`);
    refs.push(`<itemref idref="${key}"/>`);
    const body = section.markup.map(part => typeof part === 'string' ? part : part()).join('');
    files['EPUB/' + section.href] = strToU8(xhtml(section.headings[0]?.title || title, body));
  }
  files['EPUB/nav.xhtml'] = strToU8(xhtml(title, '<nav epub:type="toc"><h1>Contents</h1>' + contentsList(spine.sections, title) + '</nav>'));
  // Use the converter revision date. A wall-clock modification date would change the
  // package CRC and hence the EPUB manifest digest on each independent import.
  files['EPUB/package.opf'] = strToU8(declaration + '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">' +
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    `<dc:identifier id="book-id">${xml(id)}</dc:identifier><dc:title>${xml(title)}</dc:title><dc:language>und</dc:language>` +
    '<meta property="dcterms:modified">2026-12-06T00:00:00Z</meta></metadata>' +
    '<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
    items.join('') + '</manifest><spine>' + refs.join('') + '</spine></package>');
  // Match the existing EPUB reader's metadata and non-ZIP64 member limits.
  if (spine.sections.length + 4 >= 0xffff || files['EPUB/nav.xhtml'].length > 8 * 1024 * 1024 ||
      files['EPUB/package.opf'].length > 8 * 1024 * 1024) throw new Error('The document has too many or too large Contents entries.');
  return zipSync(files, { level: 1, mtime: new Date(2026, 11, 6) });
}
