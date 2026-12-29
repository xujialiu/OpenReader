import { Parser } from 'htmlparser2';
import { decodeEpubMemberName, decodeEpubText } from '../core/document/epub-text';
import { findAnchor, readLocator, type ReadingPlace, type TextAnchor } from '../core/document';
import { readArchiveMember, resolveArchivePath } from '../core/document/cover';
import { readDocumentPackage } from '../core/document/navigation';
import { readZipDirectory, type ArchiveBytes, type LocatedZipMember } from '../core/document/zip';
import { canonicalCfi, spineIndexOf } from './cursor';
import { progressDisplay, parseSection } from './progress-display';
import { matchImageAnchor } from './image-anchor';

const excluded = new Set(['head', 'script', 'style', 'noscript', 'template', 'rt', 'rp', 'title']);
const blockElements = new Set([
  'address', 'article', 'aside', 'blockquote', 'caption', 'dd', 'details', 'div', 'dl', 'dt', 'fieldset',
  'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr',
  'li', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot',
  'th', 'thead', 'tr', 'ul',
]);

function separates(name: string, display?: string) {
  if (!display || display === 'inherit') return blockElements.has(name);
  return !/^(?:inline|ruby|contents|initial|unset)/.test(display);
}

// Match the page walker's desktop quotation, including #337's filename exclusion.
function imageDescription(attributes: Record<string, string>) {
  const label = attributes['aria-label']?.trim();
  if (label) return label;
  const alt = attributes.alt?.trim();
  if (!alt || /\s/.test(alt)) return alt;
  return /^(?:https?|file|data):|[\\/]|[.](?:png|jpe?g|gif|svg|webp|bmp|tiff?|avif)$/i.test(alt) ? '' : alt;
}

const weight = (text: string) => text.replace(/\s/gu, '').length;
export type SectionLength = { path: string; length: number };

function markup(archive: ArchiveBytes, member?: LocatedZipMember): string {
  if (!member) throw new Error('Missing spine section.');
  return decodeEpubText(readArchiveMember(archive, member, 32 * 1024 * 1024));
}

function stylesIn(archive: ArchiveBytes, members: Map<string, LocatedZipMember>) {
  return progressDisplay((from, href) => {
    let path: string;
    try { path = resolveArchivePath(from, href); } catch { return undefined; }
    const member = members.get(path);
    return member ? { path, get css() { return markup(archive, member); } } : undefined;
  });
}

/** Count body text without retaining a DOM. For a saved CFI retain only its element's text. */
async function measure(source: string, steps: number[], displayAt: (at: number, css?: string) => string | undefined, yieldIfBusy: () => Promise<void>) {
  const stack: { name: string; implied: boolean; children: number; visible: boolean; onPath: boolean; collect: boolean }[] = [];
  let length = 0;
  type Run = { start: number; parts: string[]; size: number; images: { at: number; text: string }[] };
  const runs: Run[] = [];
  let current: Run | undefined;
  function run() {
    if (!current) {
      current = { start: length, parts: [], size: 0, images: [] };
      runs.push(current);
    }
    return current;
  }
  let markdown = false;
  function append(text: string) {
    if (stack.at(-1)?.collect) {
      const here = run();
      here.parts.push(text);
      here.size += text.length;
    }
    length += weight(text);
  }
  function enter(name: string, visible: boolean, implied = false, display?: string) {
    const parent = stack.at(-1);
    const step = parent ? 2 * ++parent.children : 0;
    // epub.js paths start at the document element's children.
    const onPath = parent ? parent.onPath && step === steps[stack.length - 1] : name === 'html';
    // A nested Block counts toward the percentage but has its own CFI.
    // The parent can continue in another run at a later weight (#1099).
    const split = visible && parent?.collect && separates(name, display);
    if (split) current = undefined;
    const collect = visible && ((onPath && stack.length === steps.length) || (!!parent?.collect && !split));
    stack.push({ name, implied, children: 0, visible, onPath, collect });
  }
  function leave() {
    stack.pop();
  }
  const parser = new Parser({
    onopentag(name, attributes) {
      if ((name === 'html' || name === 'body') && attributes['data-or-markdown'] === '2') markdown = true;
      let parent = stack.at(-1);
      // The HTML reader opens a group for direct rows or columns. It can span several parser callbacks.
      if (parent?.implied) {
        const continues = name === 'template' || (parent.name === 'tbody'
          ? name === 'tr' || name === 'script' || name === 'style'
          : name === 'col');
        if (!continues) {
          leave();
          parent = stack.at(-1);
        }
      }
      if (parent?.name === 'table' && (name === 'tr' || name === 'col')) {
        enter(name === 'tr' ? 'tbody' : 'colgroup', parent.visible, true);
      }
      const eligible = (name === 'body' || !!parent?.visible) && !excluded.has(name);
      const display = eligible ? displayAt(parser.startIndex, attributes.style) : undefined;
      const visible = eligible && (display === undefined ? attributes.hidden === undefined : display !== 'none');
      // Keep the same text as the live Block, including the offsets of
      // sentences following a formula. Still count the real CFI steps.
      const speech = markdown && name === 'span' ? attributes['data-or-speech'] : undefined;
      if (markdown && (attributes['data-or-silent'] === 'true' || speech !== undefined)) {
        if (visible && speech && attributes['data-or-silent'] !== 'true') append(speech);
        enter(name, false);
        return;
      }
      enter(name, visible, false, display);
      if (!stack.at(-1)?.collect) return;
      if (name === 'br') append('\n');
      if (name === 'img') {
        const description = imageDescription(attributes);
        if (description) {
          const here = run();
          here.images.push({ at: here.size, text: description });
        }
      }
    },
    ontext(text) {
      if (stack.at(-1)?.visible) append(text);
    },
    onclosetag(name) {
      if (name === 'table' && stack.at(-1)?.implied) leave();
      leave();
    },
  }, { recognizeSelfClosing: true });
  await parseSection(parser, source, yieldIfBusy);
  return { length, runs };
}

export async function indexReadingText(archive: ArchiveBytes, yieldIfBusy: () => Promise<void>): Promise<SectionLength[]> {
  const { sections, members } = readDocumentPackage(archive);
  const display = stylesIn(archive, members);
  const lengths: SectionLength[] = [];
  for (const section of sections) {
    await yieldIfBusy();
    if (!section) {
      // The Reader skips this slot but later CFIs still count it (#234, #828).
      lengths.push({ path: '', length: 0 });
      continue;
    }
    const source = markup(archive, members.get(section.path));
    const result = await measure(source, [], await display(section.path, source, yieldIfBusy), yieldIfBusy);
    lengths.push({ path: section.path, length: result.length });
  }
  return lengths;
}

export async function readingPercentage(archive: ArchiveBytes, sections: SectionLength[], place: ReadingPlace, yieldIfBusy: () => Promise<void>): Promise<number | null> {
  const cfi = canonicalCfi(readLocator(place.locator, 'epub') ?? '');
  const section = spineIndexOf(cfi);
  const path = /!((?:\/\d+)+)\)$/.exec(cfi);
  if (section === null || !sections[section]?.path || !path) return null;
  const total = sections.reduce((sum, item) => sum + item.length, 0);
  if (!total) return null;
  const members = new Map(readZipDirectory(archive).map(item => [decodeEpubMemberName(item.name), item]));
  const sectionPath = sections[section].path;
  const source = markup(archive, members.get(sectionPath));
  const display = await stylesIn(archive, members)(sectionPath, source, yieldIfBusy);
  const steps = path[1].slice(1).split('/').map(Number);
  const { length, runs } = await measure(source, steps, display, yieldIfBusy);
  if (length !== sections[section].length) return null;
  const found = findAnchor(place.anchor, runs.map(({ start, parts, images }) => {
    const text = parts.join('');
    const match = images.length ? (anchor: TextAnchor) => matchImageAnchor(anchor, text, images) : undefined;
    return { locator: place.locator, start, text, match };
  }));
  if (!found || found.ambiguous) return null;
  const { start, text } = found.place;
  const before = sections.slice(0, section).reduce((sum, item) => sum + item.length, 0);
  return Math.round(100 * (before + start + weight(text.slice(0, found.match.start))) / total);
}
