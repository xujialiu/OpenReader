import { strToU8, zipSync, type Zippable } from 'fflate';
import { xml } from './text-spine';

export interface ReadingResource { href: string; type: string; bytes: Uint8Array; properties?: string }
interface Section {
  href: string; title: string; body: string; head?: string; properties?: string;
  markdown?: boolean; bodyStyle?: string; bodyClass?: string; hidden?: boolean;
}
interface Publication {
  title: string; id: string; language: string; contents: string; sections: Section[];
  resources?: ReadingResource[]; authors?: string[];
}

const declaration = '<?xml version="1.0" encoding="UTF-8"?>\n';
export function writeReadingCopy({ title, id, language, contents, sections, resources = [], authors = [] }: Publication): Uint8Array {
  function xhtml(label: string, body: string, head = '', section?: Section) {
    let marker = section?.markdown ? ' data-or-markdown="2"' : '';
    if (section?.bodyClass) marker += ` class="${xml(section.bodyClass)}"`;
    if (section?.bodyStyle) marker += ` style="${xml(section.bodyStyle)}"`;
    if (section?.hidden) marker += ' hidden="hidden"';
    return declaration + '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"' +
      ` lang="${xml(language)}" xml:lang="${xml(language)}"><head><title>${xml(label)}</title>${head}</head><body${marker}>${body}</body></html>`;
  }
  const files: Zippable = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(declaration + '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">' +
      '<rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  };
  const items: string[] = [], refs: string[] = [];
  function add(key: string, href: string, type: string, bytes: Uint8Array, properties?: string) {
    const props = properties ? ` properties="${xml(properties)}"` : '';
    items.push(`<item id="${key}" href="${xml(href)}" media-type="${xml(type)}"${props}/>`);
    files['EPUB/' + href] = bytes;
  }
  sections.forEach((section, index) => {
    const key = `s${index + 1}`;
    add(key, section.href, 'application/xhtml+xml', strToU8(xhtml(section.title, section.body, section.head, section)), section.properties);
    refs.push(`<itemref idref="${key}"/>`);
  });
  resources.forEach((r, i) => add(`r${i + 1}`, r.href, r.type, r.bytes, r.properties));
  const nav = strToU8(xhtml(title, '<nav epub:type="toc"><h1>Contents</h1>' + contents + '</nav>'));
  const opf = strToU8(declaration + '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">' +
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    `<dc:identifier id="book-id">${xml(id)}</dc:identifier><dc:title>${xml(title)}</dc:title><dc:language>${xml(language)}</dc:language>` +
    authors.map(name => `<dc:creator>${xml(name)}</dc:creator>`).join('') +
    '<meta property="dcterms:modified">2026-12-06T00:00:00Z</meta></metadata>' +
    '<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' +
    items.join('') + '</manifest><spine>' + refs.join('') + '</spine></package>');
  if (items.length + 4 >= 0xffff || nav.length > 8 * 1024 * 1024 || opf.length > 8 * 1024 * 1024)
    throw new Error('The document has too many or too large Contents entries.');
  files['EPUB/nav.xhtml'] = nav;
  files['EPUB/package.opf'] = opf;
  return zipSync(files, { level: 1, mtime: new Date(2026, 11, 6) });
}
