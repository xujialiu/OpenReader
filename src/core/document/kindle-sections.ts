import { strFromU8, unzlibSync } from 'fflate';
import { MOBI, getIndexData } from 'foliate-js/mobi.js';
import { Parser } from 'htmlparser2';

export interface Destination { section: number; offset: number }
interface Fragment extends Destination { length: number }
export interface KindleSections {
  // A one-byte-per-character view keeps Kindle offsets intact until links are resolved.
  markup: string[];
  /** Bytes of reopened MOBI markup before the original text of each section. */
  prefixBytes?: number[];
  destination: (href: string) => Destination | undefined;
  flow: (index: number) => Uint8Array;
}

const invalid = () => new Error('The Kindle file has incomplete or invalid publication data.');
export async function openKindle(bytes: Uint8Array): Promise<MOBI> {
  if (strFromU8(bytes.subarray(60, 68), true) !== 'BOOKMOBI' || bytes.length < 86) throw invalid();
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = header.getUint16(76);
  let minimum = 78 + count * 8;
  if (!count || minimum > bytes.length) throw invalid();
  for (let i = 0; i < count; i++) {
    const offset = header.getUint32(78 + i * 8);
    if (offset < minimum || offset >= bytes.length) throw invalid();
    minimum = offset;
  }
  const book = new MOBI({ unzlib: unzlibSync });
  await book.open({ slice: (start, end) => ({ arrayBuffer: async () => bytes.slice(start, end).buffer }) }, true);
  if (/^(true|yes|1)$/i.test(book.headers.exth?.fixedLayout?.trim() ?? '')) throw fixedLayout();
  return book;
}

function fixedLayout() {
  return new Error('This Kindle book has a fixed page layout. OpenReader can open reflowable Kindle books.');
}

const removed = new Set(['script', 'iframe', 'object', 'embed', 'form', 'base', 'mbp:pagebreak', 'pagebreak', 'guide', 'reference']);
export const omitKindleElement = (name: string) => removed.has(name) || name.startsWith('mbp:');
const nonReading = new Set(['head', 'title', 'template', 'noscript', 'style']);

export function skipKindleText(name: string, attributes: Record<string, string>) {
  return attributes.hidden !== undefined || nonReading.has(name) || omitKindleElement(name);
}

function mobiSections(raw: string): KindleSections {
  const starts = [0], ends: number[] = [];
  const wrappers: string[] = [], prefixes = [''];
  const isBreak = (name: string) => name === 'mbp:pagebreak' || name === 'pagebreak';
  // Tokenize the one-character-per-byte view so quoted attributes, comments
  // and script text cannot create page breaks or shift filepos targets.
  let skipped = 0;
  const parser = new Parser({
    onopentag(name, attributes, implied) {
      // Splitting here would turn the rest of a hidden subtree into body text.
      if (skipped) { skipped++; return; }
      if (!isBreak(name)) {
        if (skipKindleText(name, attributes)) skipped = 1;
        else if (name !== 'html' && name !== 'body')
          wrappers.push(implied ? '' : raw.slice(parser.startIndex, parser.endIndex + 1));
        return;
      }
      // The next page is parsed independently. Reopen its original containers
      // so inherited formatting survives even when the break is inside a div.
      prefixes.push(wrappers.join(''));
      ends.push(parser.startIndex);
      starts.push(parser.endIndex + 1);
    },
    onclosetag(name, implied) {
      if (skipped) { skipped--; return; }
      if (!isBreak(name) && name !== 'html' && name !== 'body') wrappers.pop();
      // A paired marker ends after its closing tag. Byte zero of the next
      // section must address the note itself, including bare text (#600).
      if (!implied && isBreak(name) && !/[^ \t\r\n]/.test(raw.slice(starts.at(-1), parser.startIndex)))
        starts[starts.length - 1] = parser.endIndex + 1;
    },
  }, { decodeEntities: false, recognizeSelfClosing: true });
  if (/pagebreak/i.test(raw)) parser.end(raw);
  ends.push(raw.length);
  return {
    markup: starts.map((start, i) => prefixes[i] + raw.slice(start, ends[i])),
    prefixBytes: prefixes.map(prefix => prefix.length),
    destination(href) {
      const pos = /^filepos:(\d+)$/i.exec(href);
      if (!pos) return;
      const offset = Number(pos[1]);
      if (offset >= raw.length) return;
      let lo = 0, hi = starts.length;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >>> 1;
        if (starts[mid] <= offset) lo = mid;
        else hi = mid;
      }
      // A filepos can address the page break itself. Its target belongs on
      // the next page, since the separator has no element in the EPUB (#507).
      if (offset >= ends[lo]) return { section: lo + 1, offset: prefixes[lo + 1].length };
      return { section: lo, offset: prefixes[lo].length + offset - starts[lo] };
    },
    flow() { throw invalid(); },
  };
}

export async function kindleSections(book: MOBI): Promise<KindleSections> {
  const chunks: string[] = [];
  for (let i = 0; i < book.headers.palmdoc.numTextRecords; i++) {
    chunks.push(strFromU8(await book.loadText(i), true));
    if (i % 128 === 127) await new Promise(resolve => setTimeout(resolve, 0));
  }
  const raw = chunks.join('');
  if (raw.startsWith('%MOP')) throw fixedLayout();
  const kf8 = book.headers.kf8;
  if (!kf8) return mobiSections(raw);
  const load = book.loadRecord.bind(book);
  const skeletons = (await getIndexData(kf8.skel, load)).table;
  const fragments = (await getIndexData(kf8.frag, load)).table;
  const targets = new Map<number, Fragment>();
  let nextFragment = 0;
  const markup = skeletons.map(({ tagMap }, section) => {
    const [start, length] = tagMap[6];
    const [count] = tagMap[1];
    if (start + length > raw.length || nextFragment + count > fragments.length) throw invalid();
    let html = raw.slice(start, start + length);
    for (let i = 0; i < count; i++) {
      const { name, tagMap: tags } = fragments[nextFragment++];
      const at = Number(name) - start;
      const [offset, size] = tags[6];
      const source = start + length + offset;
      if (at < 0 || at > html.length || source + size > raw.length) throw invalid();
      html = html.slice(0, at) + raw.slice(source, source + size) + html.slice(at);
      targets.set(tags[4][0], { section, offset: at, length: size });
    }
    return html;
  });
  if (nextFragment !== fragments.length) throw invalid();
  const flows = kf8.numFdst > 1 && kf8.fdst < 0xffffffff ? new DataView(await load(kf8.fdst)) : null;
  return {
    markup,
    destination(href) {
      const match = /^kindle:pos:fid:([0-9a-v]+):off:([0-9a-v]+)$/i.exec(href);
      if (!match) return;
      const frag = targets.get(parseInt(match[1], 32));
      const offset = parseInt(match[2], 32);
      if (frag && offset <= frag.length) return { section: frag.section, offset: frag.offset + offset };
    },
    flow(index) {
      if (!flows || index >= flows.getUint32(8)) throw invalid();
      const start = flows.getUint32(12 + index * 8), end = flows.getUint32(16 + index * 8);
      if (end < start || end > raw.length) throw invalid();
      return Uint8Array.from(raw.slice(start, end), c => c.charCodeAt(0));
    },
  };
}
