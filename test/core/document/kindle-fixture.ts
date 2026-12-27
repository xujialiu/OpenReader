import { strToU8 } from 'fflate';

/** One uncompressed UTF-8 MOBI6 text record, with no NCX or resources. */
export function plainMobi(html: string, title = '') {
  const text = strToU8(html);
  const name = strToU8(title);
  const header = 96; // Palm database header, two record entries and padding.
  const titleStart = header + 16 + 232;
  const start = titleStart + name.length;
  const bytes = new Uint8Array(start + text.length);
  const view = new DataView(bytes.buffer);
  bytes.set(strToU8('BOOKMOBI'), 60);
  view.setUint16(76, 2);
  view.setUint32(78, header);
  view.setUint32(86, start);
  view.setUint16(header, 1); // Uncompressed PalmDOC.
  view.setUint32(header + 4, text.length);
  view.setUint16(header + 8, 1);
  view.setUint16(header + 10, 4096);
  bytes.set(strToU8('MOBI'), header + 16);
  view.setUint32(header + 20, 232);
  view.setUint32(header + 24, 2);
  view.setUint32(header + 28, 65001);
  view.setUint32(header + 36, 6);
  if (name.length) {
    view.setUint32(header + 84, titleStart - header);
    view.setUint32(header + 88, name.length);
    bytes.set(name, titleStart);
  }
  view.setUint32(header + 108, 0xffffffff);
  view.setUint32(header + 244, 0xffffffff);
  bytes.set(text, start);
  return bytes;
}
