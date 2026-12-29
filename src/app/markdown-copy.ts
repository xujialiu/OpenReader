import type { Element } from '@xmldom/xmldom';
import { searchTextAnchor } from '../core/document/anchor';
import { annotateChapter } from '../core/document/annotated-chapter';
import { readArchiveMember } from '../core/document/cover';
import { decodeEpubText } from '../core/document/epub-text';
import type { LibraryEntry } from '../core/document/library';
import { readDocumentNavigation, readDocumentPackage } from '../core/document/navigation';
import { readLocator, type ReadingPosition } from '../core/document/position';
import type { SavedHighlight } from '../core/document/saved-highlight';
import type { ArchiveBytes } from '../core/document/zip';

const cannotVerify = 'The Markdown reading copy could not be verified.';
const positionProblem = 'The Reading Position could not be verified at the same sentence.';
const markProblem = 'A Saved Highlight or its Note could not be verified on the same passage.';

/** The version belongs to the generated spine, never the Contents or a quoted code sample. */
export function markdownCopy(archive: ArchiveBytes, id: string) {
  const publication = readDocumentPackage(archive);
  const { pack, sections, members, read } = publication;
  if (pack.getElementById('book-id')?.textContent !== id || !sections.length) throw new Error(cannotVerify);
  function chapter(index: number) {
    const path = sections[index]?.path;
    if (!path || !members.has(path)) throw new Error(cannotVerify);
    const doc = read(path);
    const html = doc.documentElement;
    const body = doc.getElementsByTagName('body')[0];
    if (html?.localName !== 'html' || !body || body.parentNode !== html) throw new Error(cannotVerify);
    const version = body.getAttribute('data-or-markdown') ?? html.getAttribute('data-or-markdown');
    if (version !== null && version !== '2') throw new Error(cannotVerify);
    return { body, path, current: version === '2' };
  }
  const first = chapter(0);
  return {
    current: first.current,
    navigation: () => readDocumentNavigation(archive, publication),
    async verify(position: ReadingPosition | null, marks: SavedHighlight[]) {
      const at = position && positionPath(position);
      if (at && !sections[at.section]) throw new Error(positionProblem);
      const bySection = new Map<number, SavedHighlight[]>();
      for (const mark of marks) {
        const spine = /^epubcfi\(\/6\/(\d+)(?:\[(s\d+)\])?!/.exec(mark.cfi);
        if (!sections[mark.section] || !spine || Number(spine[1]) !== 2 * (mark.section + 1) ||
            (spine[2] && spine[2] !== 's' + (mark.section + 1))) throw new Error(markProblem);
        const group = bySection.get(mark.section) ?? [];
        group.push(mark);
        bySection.set(mark.section, group);
      }
      let block: string | null = null;
      const texts: string[] = [];
      let since = Date.now();
      for (let index = 0; index < sections.length; index++) {
        const { current, body, path } = index ? chapter(index) : first;
        if (current !== first.current) throw new Error(cannotVerify);
        if (position || marks.length) texts.push((body.textContent ?? '').normalize('NFC'));
        if (position && at?.section === index) block = verifyPosition(body, at.path, position);
        const group = bySection.get(index);
        if (group) {
          // Share already checks both endpoints, ID assertions and the complete DOM Range
          // text, including multi-Block selections. Its output is never saved here.
          const source = decodeEpubText(readArchiveMember(archive, members.get(path)!, 8 * 1024 * 1024), { fatal: true });
          try { annotateChapter(source, group, [], true); }
          catch { throw new Error(markProblem); }
        }
        if (Date.now() - since >= 12) {
          await new Promise<void>(resolve => setTimeout(resolve, 0));
          since = Date.now();
        }
      }
      // A changed layout can put a second copy at a perfectly valid old CFI.
      // Require a single occurrence in each edition even when both CFIs work.
      function unique(value: string) {
        const quote = value.normalize('NFC');
        if (!quote.trim()) return false;
        let seen = false;
        for (const text of texts) {
          const start = text.indexOf(quote);
          if (start < 0) continue;
          if (seen || text.indexOf(quote, start + 1) >= 0) return false;
          seen = true;
        }
        return seen;
      }
      if (position && !unique(position.anchor.exact)) throw new Error(positionProblem);
      for (const mark of marks) if (!unique(mark.rangeText ?? mark.text)) throw new Error(markProblem);
      return block;
    },
  };
}

function positionPath(position: ReadingPosition) {
  const cfi = readLocator(position.locator, 'epub');
  const match = cfi && /^epubcfi\(\/6\/(\d+)(?:\[(s\d+)\])?!\/4((?:\/\d+(?:\[h-\d+\])?)+)\)$/.exec(cfi);
  if (!match) throw new Error(positionProblem);
  const section = Number(match[1]) / 2 - 1;
  if (match[2] && match[2] !== 's' + (section + 1)) throw new Error(positionProblem);
  return { section, path: match[3] };
}

/** Accept only a generated Block whose DOM text is also the Reader's verbatim text.
 * A table cell, equation or mixed list with nested Blocks needs the live renderer. */
function verifyPosition(body: Element, path: string, position: ReadingPosition) {
  let element = body;
  for (const step of path.matchAll(/\/(\d+)(?:\[(h-\d+)\])?/g)) {
    const children = Array.from(element.childNodes).filter((child): child is Element => child.nodeType === 1);
    const next = children[Number(step[1]) / 2 - 1];
    if (!next || (step[2] && next.getAttribute('id') !== step[2])) throw new Error(positionProblem);
    if (!/^(p|h[1-6]|pre|li|ul|ol|blockquote)$/.test(next.tagName)) throw new Error(positionProblem);
    element = next;
  }
  if (!/^(p|h[1-6]|pre|li)$/.test(element.tagName) ||
      Array.from(element.getElementsByTagName('*')).some(node => !/^(a|em|strong|code)$/.test(node.tagName))) {
    throw new Error(positionProblem);
  }
  const text = element.textContent ?? '';
  const match = searchTextAnchor(position.anchor, text, { approximate: false });
  if (!match || match === 'uncertain' || match.ambiguous || match.agreement !== 'exact' ||
      !text.slice(0, match.start).normalize('NFC').endsWith(position.anchor.prefix) ||
      !text.slice(match.end).normalize('NFC').startsWith(position.anchor.suffix)) throw new Error(positionProblem);
  return text;
}

export async function verifyMarkdownUpdate(entry: LibraryEntry, marks: SavedHighlight[], before: ArchiveBytes, after: ArchiveBytes) {
  const kept = markdownCopy(before, entry.id);
  const next = markdownCopy(after, entry.id);
  if (kept.current || !next.current) throw new Error(cannotVerify);
  const block = await kept.verify(entry.position, marks);
  if (await next.verify(entry.position, marks) !== block) throw new Error(positionProblem);
  return next.navigation();
}
