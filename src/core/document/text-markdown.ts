import MarkdownIt, { type Token } from 'markdown-it';
import { mathRules, mathText, writeMath } from './markdown-math';
import { MARKDOWN_TABLE_CSS } from './markdown-table';
import type { ReadingResource } from './reading-copy';
import { xml, type TextSpine } from './text-spine';

export const markdownHead = `<style>
img { max-width: 100%; height: auto; }
.or-table-scroll, .or-math-display { display: block; margin: 1em 0; }
.or-math-display { max-width: 100%; overflow-x: auto; }
${MARKDOWN_TABLE_CSS}
</style>`;

// Recognize HTML and all link destinations so we can discard raw tags and
// retain even the labels of unsupported links. Never use the HTML renderer.
const parser = new MarkdownIt({ html: true, linkify: true });
parser.validateLink = () => true;
parser.normalizeLinkText = value => value;
parser.linkify.set({ fuzzyLink: true }).add('ftp:', null).add('//', null);
mathRules(parser);
parser.core.ruler.before('inline', 'task-list', ({ tokens }) => {
  for (let i = 2; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type !== 'inline' || tokens[i - 1].type !== 'paragraph_open' || tokens[i - 2].type !== 'list_item_open') continue;
    // Check the first paragraph before Markdown consumes any backslash escapes.
    const marker = /^\[([ xX])\]\s+/.exec(token.content);
    if (marker) {
      token.meta = { task: marker[1] !== ' ' };
      token.content = token.content.slice(marker[0].length);
    }
  }
});

function inlineText(tokens: Token[]): string {
  const parts: string[] = [];
  for (const token of tokens) {
    switch (token.type) {
      case 'text':
      case 'code_inline': parts.push(token.content); break;
      case 'softbreak':
      case 'hardbreak': parts.push(' '); break;
      case 'image': parts.push(inlineText(token.children ?? [])); break;
      case 'math': parts.push(mathText(token)); break;
    }
  }
  return parts.join('');
}

function automaticLink(destination: string, label: string, following: string) {
  // GFM includes www. addresses, but a filename like notes.md is not a web link.
  if (!/^mailto:/i.test(destination) && !/^(?:https?:\/\/|www\.)/i.test(label)) return false;
  // Linkify can stop before the dot in a split DOI, or at the resolver
  // itself. Keep a standalone resolver link when no identifier follows.
  const doi = /^https?:\/\/(?:(?:dx|www)\.)?doi\.org(?:\/(.*))?$/i.exec(destination);
  if (doi) {
    const path = doi[1];
    if (!path) return !/^\s+\/?10\.\d{4,9}\//.test(following);
    if (/^10(?:\.|$)/.test(path)) return /^10\.\d{4,9}\/[^?#]/.test(path);
  }
  return true;
}

function relative(destination: string) {
  return !!destination && !/^(?:[a-z][a-z\d+.-]*:|[\\/#?])/i.test(destination);
}

function manuscript(destination: string) {
  if (!relative(destination)) return false;
  // Match the ZIP member name, but keep the encoded href as the routing key.
  try {
    return /\.(?:md|markdown)$/i.test(decodeURIComponent(destination.split(/[?#]/, 1)[0]));
  } catch { return false; }
}

/** Walk the same tokens as conversion. Image descriptions are text, so links
 * or images nested inside them do not add another resource or destination. */
export function markdownReferences(text: string): { images: string[]; links: string[] } {
  const images: string[] = [], links: string[] = [];
  for (const block of parser.parse(text, {})) {
    for (const token of block.children ?? []) {
      if (token.type === 'image') images.push(String(token.attrGet('src') ?? ''));
      if (token.type === 'link_open') {
        const href = String(token.attrGet('href') ?? '');
        if (manuscript(href)) links.push(href);
      }
    }
  }
  return { images, links };
}

export type MarkdownImages = ReadonlyMap<string, { bytes: Uint8Array; type: string }>;
const extensions = new Map([
  ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/gif', 'gif'], ['image/webp', 'webp'], ['image/avif', 'avif'],
]);

function inline(tokens: Token[], spine: TextSpine, image: (destination: string) => string | undefined) {
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    switch (token.type) {
      case 'text': spine.text(token.content); break;
      case 'softbreak': spine.text('\n'); break;
      case 'hardbreak': spine.empty('br'); break;
      case 'em_open': spine.open('em'); break;
      case 'strong_open': spine.open('strong'); break;
      case 's_open': spine.open('del'); break;
      case 'math': writeMath(token, spine); break;
      case 'code_inline':
        spine.open('code');
        spine.text(token.content);
        spine.close();
        break;
      case 'image': {
        const href = image(String(token.attrGet('src') ?? ''));
        const alt = inlineText(token.children ?? []);
        if (href) spine.image(href, alt, String(token.attrGet('title') ?? ''));
        else spine.text(alt);
        break;
      }
      case 'link_open': {
        const href = String(token.attrGet('href') ?? '');
        if (manuscript(href)) {
          spine.open('span', `<span data-or-link="${xml(href)}">`);
        } else if (token.markup === 'linkify' && !automaticLink(href, tokens[i + 1].content, tokens[i + 3]?.content ?? '')) {
          spine.text(tokens[i + 1].content);
          i += 2; // automatic links always have one text token followed by link_close
        } else spine.link(href, String(token.attrGet('title') ?? ''));
        break;
      }
      case 'link_close':
      case 's_close':
      case 'em_close':
      case 'strong_close': spine.close(); break;
    }
  }
}

export function markdownSpine(text: string, spine: TextSpine, images?: MarkdownImages): ReadingResource[] {
  // Assign paths in order of appearance. Neither archive paths nor unused
  // resources supplied by an importer can become part of the EPUB.
  const resources = new Map<string, ReadingResource>();
  function image(destination: string) {
    const source = images?.get(destination);
    if (!source || !relative(destination)) return;
    const ext = extensions.get(source.type);
    if (!ext) return;
    const existing = resources.get(destination);
    if (existing) return existing.href;
    const href = `images/${resources.size + 1}.${ext}`;
    resources.set(destination, { href, type: source.type, bytes: source.bytes });
    return href;
  }

  const tokens = parser.parse(text, {});
  for (const [i, token] of tokens.entries()) {
    if (token.hidden) continue; // paragraphs in tight list items
    switch (token.type) {
      case 'heading_open': {
        const level = Number(token.tag.slice(1));
        const label = inlineText(tokens[i + 1].children ?? []).trim();
        spine.heading(level, label, token.level === 0 && level <= 2, true);
        break;
      }
      case 'inline':
        if (token.meta?.task !== undefined) {
          spine.open('span', '<span data-or-silent="true">');
          spine.text(token.meta.task ? '☑ ' : '☐ ');
          spine.close();
        }
        inline(token.children ?? [], spine, image);
        break;
      case 'paragraph_open':
      case 'blockquote_open':
      case 'bullet_list_open':
        spine.block();
        spine.open(token.tag);
        break;
      case 'ordered_list_open':
        spine.block();
        spine.orderedList(Number(token.attrGet('start') ?? 1));
        break;
      case 'list_item_open': spine.listItem(); break;
      case 'hr':
        spine.block();
        spine.empty('hr');
        break;
      case 'math':
      case 'fence':
      case 'code_block':
        spine.block();
        if (token.type === 'math' || (token.type === 'fence' && token.info.trim() === 'math')) {
          writeMath(token, spine);
          break;
        }
        spine.open('pre');
        spine.open('code');
        spine.text(token.content);
        spine.close();
        spine.close();
        break;
      case 'table_open':
        spine.block();
        spine.open('div', '<div class="or-table-scroll">');
        spine.open('table', '<table data-or-silent="true">');
        break;
      case 'thead_open': spine.tableHead(); break;
      case 'tbody_open': spine.tableBody(); break;
      case 'tr_open': spine.tableRow(); break;
      case 'th_open':
      case 'td_open': {
        const style = String(token.attrGet('style') ?? '');
        const align = /^text-align:(left|center|right)$/.test(style) ? ` style="${style}"` : '';
        spine.open(token.tag, `<${token.tag}${align}>`);
        break;
      }
      case 'table_close': spine.endTable(); break;
      case 'heading_close':
      case 'paragraph_close':
      case 'blockquote_close':
      case 'bullet_list_close':
      case 'ordered_list_close':
      case 'list_item_close':
      case 'thead_close':
      case 'tbody_close':
      case 'tr_close':
      case 'th_close':
      case 'td_close': spine.close(); break;
    }
  }
  spine.finish();
  return [...resources.values()];
}
