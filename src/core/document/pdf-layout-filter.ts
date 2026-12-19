import { isSpeakable } from '../segmenter/speakable';
import type { PdfLine, PdfPage, PdfRun, PdfSource } from './pdf';
import { type Line, middle } from './pdf-layout-order';

// A number in the prose is never enough. Require citation syntax, leaving
// parenthesised amounts, dates, exponents and uncertain cases in the Reading.
const OMIT = /\u00ad|[[［]\s*\d{1,3}(?:\s*[,;，、–—−-]\s*\d{1,3})*\s*[\]］]|\(\p{Lu}[\p{L}'’-]+ et al\.,?\s*(?:19|20)\d\d[a-z]?\)/gu;

export interface SpokenLine extends Line {
  runs: PdfRun[];
  softBreak: boolean;
}

export function spokenLine(line: Line): SpokenLine | null {
  const { text, page } = line;
  const runs: PdfRun[] = [];
  let spoken = '';
  let from = 0;
  let citation = false;
  function keep(to: number) {
    const raw = text.slice(from, to);
    const part = raw.trim();
    if (!part) return;
    const start = line.start + from + raw.length - raw.trimStart().length;
    if (citation && spoken && !/^[,.;:!?%)\]，。；：！？）]/u.test(part) &&
        !/[\p{Script=Han}（(]$/u.test(spoken)) spoken += ' ';
    runs.push({ page, start, end: start + part.length, offset: spoken.length });
    spoken += part;
    citation = false;
  }
  for (const match of text.matchAll(OMIT)) {
    keep(match.index);
    if (match[0] !== '\u00ad') citation = true;
    from = match.index + match[0].length;
  }
  keep(text.length);
  if (!isSpeakable(spoken)) return null;
  return { ...line, text: spoken, runs, softBreak: text.endsWith('\u00ad') };
}

export const CAPTION = /^(?:(?:fig(?:ure)?\.?|table|plate)\s*[A-Z]?\d+|[图圖表]\s*\d+)/iu;
const PAGE_NUMBER = /^(?:[-–—·]\s*)?(?:(?:page|p\.)\s*)?(?:\d{1,5}|x{0,3}(?:ix|iv|v?i{1,3}|v)|x{1,3})(?:\s*(?:\/|of)\s*\d+)?(?:\s*[-–—·])?$/iu;
const SECTION = /^(?:part|chapter|section|appendix|book|volume)\s+\S+$/iu;

function margin(line: PdfLine, page: PdfPage) {
  if (!line.height || !page.height) return;
  const position = middle(line) / page.height;
  if (position < 0.11) return 'top';
  if (position > 0.89) return 'bottom';
}

// Count a running head only once per page. The same words in the body, or
// in an outlined heading, retain their own ranges.
export function runningMargins(source: PdfSource) {
  const first = new Map<string, number>();
  const repeated = new Set<string>();
  function key(edge: string, text: string, page: number) {
    const name = text.toLowerCase().replace(/\s+/gu, ' ')
      .replace(/(?:page|p\.)\s*\d+\s+of\s+\d+$/u, '')
      .replace(/^\d{1,5}\s+|\s+\d{1,5}$/gu, match => {
        const number = match.trim();
        return number === String(page + 1) || number === source.pages[page].label ? '' : match;
      });
    return edge + ':' + name;
  }
  for (const [i, page] of source.pages.entries()) {
    for (const line of page.lines) {
      const edge = margin(line, page);
      if (!edge) continue;
      const id = key(edge, page.text.slice(line.start, line.end).trim(), i);
      if (!first.has(id)) first.set(id, i);
      else if (first.get(id) !== i) repeated.add(id);
    }
  }
  return (line: Line, page: PdfPage, titles: Set<string>) => {
    const edge = margin(line, page);
    if (!edge || titles.has(line.text.toLowerCase())) return false;
    if (PAGE_NUMBER.test(line.text)) return true;
    if (CAPTION.test(line.text) || SECTION.test(line.text)) return false;
    return repeated.has(key(edge, line.text, line.page));
  };
}
