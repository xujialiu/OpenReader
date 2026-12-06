import { TextDecoder as LegacyDecoder } from '@kayahr/text-encoding/no-encodings';
import '@kayahr/text-encoding/encodings/big5';
import '@kayahr/text-encoding/encodings/gb18030';

type Encoding = 'UTF-8' | 'UTF-16LE' | 'UTF-16BE' | 'GB18030' | 'Big5';
const legacy: Encoding[] = ['GB18030', 'Big5'];

function byteOrderMark([a, b, c]: Uint8Array): Encoding | undefined {
  if (a === 0xef && b === 0xbb && c === 0xbf) return 'UTF-8';
  if (a === 0xff && b === 0xfe) return 'UTF-16LE';
  if (a === 0xfe && b === 0xff) return 'UTF-16BE';
}

function decode(bytes: Uint8Array, encoding: Encoding): string {
  // Pin the Chinese mappings across devices, including Big5-HKSCS and GB18030 four-byte sequences.
  const Decoder = legacy.includes(encoding) ? LegacyDecoder : TextDecoder;
  return new Decoder(encoding, { fatal: true }).decode(bytes);
}

function readable(text: string): string {
  // A form feed is a page break in a text file, but is forbidden in XML.
  text = text.replace(/\r\n?|\f/g, '\n');
  if (/[\x00-\x08\x0b\x0e-\x1f\x7f-\x9f\ufffe\uffff]/u.test(text))
    throw new Error('The file contains characters that cannot be read as text.');
  if (!text.trim()) throw new Error('The file contains no text.');
  return text;
}

export function decodePublicationText(bytes: Uint8Array, label: string): string {
  const encodings: Encoding[] = ['UTF-8', 'UTF-16LE', 'UTF-16BE', ...legacy];
  const encoding = encodings.find(value => value.toLowerCase() === label.toLowerCase());
  if (!encoding) throw new Error('Unsupported text encoding.');
  const bom = byteOrderMark(bytes);
  if ((bom && bom !== encoding) || (encoding.startsWith('UTF-16') && !bom))
    throw new Error('The byte-order mark does not match the text encoding.');
  return readable(decode(bytes, encoding));
}

function preview(text: string, at = 0): string {
  // Never present two identical ASCII introductions when the Chinese text is further down.
  let start = Math.max(0, at - 24);
  if (start && /[\udc00-\udfff]/.test(text[start])) start--;
  const slice = text.slice(start, start + 160).replace(/[\ud800-\udbff]$/, '');
  return (start ? '…' : '') + slice + (start + slice.length < text.length ? '…' : '');
}

/** A BOM or strict UTF-8 is decisive. Otherwise offer every readable legacy decoding. */
export function textEncodingChoices(bytes: Uint8Array): { encoding: string; preview: string }[] {
  const bom = byteOrderMark(bytes);
  if (bom) return [{ encoding: bom, preview: preview(readable(decode(bytes, bom))) }];
  let utf8: string | undefined;
  try { utf8 = decode(bytes, 'UTF-8'); } catch { /* Try the legacy encodings. */ }
  if (utf8 !== undefined) return [{ encoding: 'UTF-8', preview: preview(readable(utf8)) }];

  const choices: { encoding: Encoding; text: string }[] = [];
  for (const encoding of legacy) {
    try { choices.push({ encoding, text: readable(decode(bytes, encoding)) }); }
    catch { /* Malformed bytes or non-text characters rule out this candidate. */ }
  }
  if (!choices.length) throw new Error('The file cannot be decoded as UTF-8, BOM-marked UTF-16, GB18030 or Big5.');
  let at = 0;
  if (choices.length === 2) {
    const [a, b] = choices;
    if (a.text === b.text) return [{ encoding: a.encoding, preview: preview(a.text) }];
    while (a.text[at] === b.text[at]) at++;
  }
  return choices.map(({ encoding, text }) => ({ encoding, preview: preview(text, at) }));
}
