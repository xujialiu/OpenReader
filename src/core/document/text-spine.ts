import { graphemeSegments } from 'unicode-segmenter/grapheme';

// Keep each WebView and Download preparation small. The budget is in UTF-16 code units.
// Prefer block boundaries and allow a normal paragraph to finish before forcing a cut.
const SECTION_SIZE = 48 * 1024;

export function xmlCharacters(value: string): string {
  return value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]/gu, '\ufffd');
}

export function xml(value: string): string {
  return xmlCharacters(value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

type Markup = string | (() => string);
interface Element {
  tag: string;
  start: Markup;
  resume?: string;
  ordinal?: number;
}
interface Heading { title: string; level: number; href: string; atStart: boolean }
interface Section { href: string; markup: Markup[]; headings: Heading[]; hasReadingText: boolean; hasMath?: boolean }

function newSection(number: number): Section {
  return { href: `part-${number}.xhtml`, markup: [], headings: [], hasReadingText: false };
}

// A break after punctuation must also keep any combining marks with it (#495).
// Only oversized runs need segmentation. Walk each once, keeping the last preferred break.
function* chunkEnds(text: string) {
  if (text.length > SECTION_SIZE) {
    let start = 0, preferred = 0;
    for (const { index, segment } of graphemeSegments(text)) {
      const end = index + segment.length;
      if (index > start && end > start + SECTION_SIZE) {
        // A single oversized grapheme stays whole in its own section.
        start = preferred > start + SECTION_SIZE - 1024 && end <= preferred + SECTION_SIZE ? preferred : index;
        yield start;
        if (text.length - start <= SECTION_SIZE) break;
      }
      if (/^[\s。！？.!?]/u.test(segment)) preferred = end;
    }
  }
  if (text.length) yield text.length;
}

export class TextSpine {
  readonly sections = [newSection(1)];
  get hasReadingText() { return this.sections.some(section => section.hasReadingText); }
  private section = this.sections[0];
  private stack: Element[] = [];
  private opened = 0;
  private size = 0;
  private targets = new Map<string, string>();
  private canonicalTargets?: Map<string, string | undefined>;
  private suffixes = new Map<string, number>();
  private table?: { start: number; header?: Markup[]; hasRow: boolean; hasMath: boolean };

  // Materialize ancestors only when they actually have content on this page. A continued list,
  // quotation or formatted paragraph thus reopens around its first child in the next file.
  private append(markup: string) {
    while (this.opened < this.stack.length) {
      const element = this.stack[this.opened++];
      this.section.markup.push(element.start);
      if (element.resume) element.start = element.resume;
    }
    this.section.markup.push(markup);
    this.size += markup.length;
  }

  private get decorationOnly() {
    return !this.section.hasReadingText && !this.section.headings.length;
  }

  // A final rule or empty image after a forced break belongs to the preceding
  // page. No heading targets or later section paths move when folding this tail.
  finish() {
    if (!this.decorationOnly || this.sections.length === 1) return;
    const tail = this.sections.pop()!;
    this.section = this.sections.at(-1)!;
    this.section.markup = this.section.markup.concat(tail.markup);
  }

  private split() {
    if (!this.size || this.decorationOnly) return;
    while (this.opened) this.section.markup.push(`</${this.stack[--this.opened].tag}>`);
    this.section = newSection(this.sections.length + 1);
    this.sections.push(this.section);
    this.size = 0;
  }

  block() {
    if (this.size >= SECTION_SIZE) this.split();
  }

  open(tag: string, start: Markup = `<${tag}>`, resume?: string) {
    this.stack.push({ tag, start, resume });
  }

  tableHead() {
    // Materialize the wrapper before recording the reusable header. Keep
    // deferred links intact until heading destinations have been assigned.
    this.append('');
    this.table = { start: this.section.markup.length, hasRow: false, hasMath: false };
    this.open('thead');
  }

  tableBody() {
    const table = this.table!;
    table.header = this.section.markup.slice(table.start);
    this.open('tbody');
  }

  tableRow() {
    const table = this.table!;
    // Never cut a row into partial cells or strand a header without data.
    if (table.header && table.hasRow && this.size >= SECTION_SIZE && !this.decorationOnly) {
      this.close(); // tbody
      this.split();
      this.append('');
      this.section.markup = this.section.markup.concat(table.header);
      this.section.hasMath ||= table.hasMath;
      this.open('tbody');
    }
    if (table.header) table.hasRow = true;
    this.open('tr');
  }

  endTable() {
    this.table = undefined;
    this.close(); // table
    this.close(); // scroll wrapper
  }

  orderedList(start: number) {
    this.stack.push({ tag: 'ol', start: '<ol>', ordinal: start });
  }

  listItem() {
    this.block();
    const list = this.stack[this.stack.length - 1];
    if (list.ordinal !== undefined) list.start = `<ol start="${list.ordinal++}">`;
    this.open('li');
  }

  close() {
    if (this.opened < this.stack.length) this.append('');
    const element = this.stack.pop()!;
    this.opened--;
    this.section.markup.push(`</${element.tag}>`);
    this.size += element.tag.length + 3;
  }

  empty(tag: 'hr' | 'br') {
    this.append(`<${tag}/>`);
  }

  image(href: string, alt: string, title: string) {
    const label = title ? ` title="${xml(title)}"` : '';
    this.append(`<img src="${xml(href)}" alt="${xml(alt)}"${label}/>`);
  }

  // Generated presentation MathML must stay intact across section breaks.
  math(mathml: string) {
    if (!this.table && this.size >= SECTION_SIZE * 2) this.split();
    this.section.hasReadingText = true;
    if (this.table && !this.table.header) this.table.hasMath = true;
    this.section.hasMath = true;
    this.append(mathml);
  }

  private appendText(value: string) {
    this.section.hasReadingText ||= /\S/u.test(value);
    this.append(xml(value));
  }

  text(value: string) {
    if (this.table) return this.appendText(value);
    let at = 0;
    for (const end of chunkEnds(value)) {
      if (at || this.size >= SECTION_SIZE * 2 || (end < value.length && this.size >= SECTION_SIZE)) this.split();
      this.appendText(value.slice(at, end));
      at = end;
    }
  }

  heading(level: number, label: string, major: boolean, markdown = false) {
    // An empty image alternative or a rule before the first heading is not
    // a preface. Keep the decoration on the heading's page (#608).
    if (major) this.split();
    else this.block();
    const base = label.toLowerCase().trim().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s+/g, '-') || 'heading';
    let slug = base;
    let suffix = this.suffixes.get(base) ?? 0;
    while (this.targets.has(slug)) slug = `${base}-${++suffix}`;
    this.suffixes.set(base, suffix);
    // ASCII IDs keep CFI assertions simple even for non-Latin headings.
    const id = `h-${this.targets.size + 1}`;
    const target = `${this.section.href}#${id}`;
    this.targets.set(slug, target);
    const atStart = this.decorationOnly;
    this.section.headings.push({ level, title: label || 'Untitled section', atStart, href: atStart ? this.section.href : target });
    const marker = markdown ? ` data-or-slug="${xml(slug)}"` : '';
    this.open(`h${level}`, `<h${level} id="${id}"${marker}>`, `<h${level}>`);
  }

  private headingTarget(fragment: string) {
    const exact = this.targets.get(fragment);
    if (exact) return exact;
    // Links resolve after layout. Build the fallback once on the first miss,
    // keeping an ambiguous spelling unresolved when both forms were authored.
    if (!this.canonicalTargets) {
      this.canonicalTargets = new Map();
      for (const [slug, target] of this.targets) {
        const key = slug.normalize('NFC');
        this.canonicalTargets.set(key, this.canonicalTargets.has(key) ? undefined : target);
      }
    }
    return this.canonicalTargets.get(fragment.normalize('NFC'));
  }

  link(destination: string, title: string | null) {
    // Forward fragments can refer to headings in files we have yet to lay out. The body
    // resolves these openings only after every heading has a final spine path.
    this.open('a', () => {
      let href: string | undefined;
      if (destination.startsWith('#')) {
        try {
          const fragment = decodeURIComponent(destination.slice(1));
          href = fragment ? this.headingTarget(fragment) : this.sections[0].href;
        } catch { /* A malformed fragment still has readable link text. */ }
      } else if (/^(?:https?:\/\/|mailto:)/i.test(destination)) {
        try { href = new URL(destination).href; } catch { /* Keep the label. */ }
      }
      return '<a' + (href ? ` href="${xml(href)}"` : '') + (title ? ` title="${xml(title)}"` : '') + '>';
    });
  }
}

interface TocItem { title: string; href: string; children: TocItem[] }

export function contentsList(sections: Section[], title: string): string {
  const roots: TocItem[] = [];
  const stack: { level: number; item: TocItem }[] = [];
  for (const [index, section] of sections.entries()) {
    const siblings = () => stack.at(-1)?.item.children ?? roots;
    if (!section.headings[0]?.atStart) {
      // Give the preface and each unheaded continuation a selectable Download. A
      // continuation belongs to its heading when the whole chapter is selected.
      const label = sections.length === 1 || (index === 0 && sections.some(s => s.headings.length)) ? title : `Part ${index + 1}`;
      siblings().push({ title: label, href: section.href, children: [] });
    }
    for (const heading of section.headings) {
      while (stack.length && stack[stack.length - 1].level >= heading.level) stack.pop();
      const item: TocItem = { title: heading.title, href: heading.href, children: [] };
      siblings().push(item);
      stack.push({ level: heading.level, item });
    }
  }
  function list(items: TocItem[]): string {
    return '<ol>' + items.map(item => `<li><a href="${xml(item.href)}">${xml(item.title)}</a>` +
      (item.children.length ? list(item.children) : '') + '</li>').join('') + '</ol>';
  }
  return list(roots);
}
