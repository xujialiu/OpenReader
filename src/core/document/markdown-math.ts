import { DOMParser, type Element, type Node } from '@xmldom/xmldom';
import type { MarkdownIt, Token } from 'markdown-it';
import { xml, type TextSpine } from './text-spine';

const delimiters = new Map([['\\(', '\\)'], ['\\[', '\\]'], ['$$', '$$'], ['$', '$']]);

/** Match before Markdown removes backslashes. Code spans and fences already
 * own their contents, including any apparent delimiters inside them. */
export function mathRules(parser: MarkdownIt) {
  parser.inline.ruler.before('escape', 'math', (state, silent) => {
    const { src, pos, posMax } = state;
    if (src[pos] !== '\\' && src[pos] !== '$') return false;
    const open = src[pos] === '$' && src[pos + 1] !== '$' ? '$' : src.slice(pos, pos + 2);
    const close = delimiters.get(open);
    if (!close) return false;
    const start = pos + open.length;
    if (open === '$' && (src[pos - 1] === '$' || /\s/.test(src[start]))) return false;
    for (let end = start; end <= posMax - close.length; end++) {
      // Leave later code spans and TeX delimiters alone after an unmatched
      // dollar. GitHub also allows backticks immediately inside a dollar pair.
      if (open === '$' && (src.startsWith('\\(', end) || src.startsWith('\\[', end))) return false;
      if (src[end] === '`' && !(open === '$' && src[start] === '`' && (end === start || src[end + 1] === '$'))) return false;
      if (src.startsWith(close, end)) {
        // Don't turn prices such as "$5 and $10" into a formula.
        if (open === '$' && (/\s/.test(src[end - 1]) || /[\d$]/.test(src[end + 1]))) return false;
        if (end === start) return false;
        if (!silent) {
          const token = state.push('math', '', 0);
          token.markup = open;
          token.content = src.slice(start, end);
        }
        state.pos = end + close.length;
        return true;
      }
      // A new opener starts its own expression if this one was unmatched.
      if (src.startsWith(open, end)) return false;
      if (src[end] === '\\') end++;
    }
    return false;
  });

  // Display delimiters on separate lines protect the intervening TeX from
  // block rules for lists, indentation, etc.
  parser.block.ruler.before('fence', 'math', (state, first, limit, silent) => {
    const line = (i: number) => state.src.slice(state.bMarks[i] + state.tShift[i], state.eMarks[i]).trimEnd();
    const open = line(first);
    if (open !== '$$' && open !== '\\[') return false;
    const close = delimiters.get(open);
    for (let i = first + 1; i < limit; i++) {
      if (state.sCount[i] < state.blkIndent && !state.isEmpty(i)) break;
      if (line(i) === close) {
        if (silent) return true;
        const token = state.push('math', '', 0);
        token.markup = open;
        token.content = '\n' + state.getLines(first + 1, i, state.blkIndent, true);
        token.map = [first, i + 1];
        state.line = i + 1;
        return true;
      }
      if (line(i) === open) break;
    }
    return false;
  }, { alt: ['paragraph'] });
}

// Only presentation MathML goes into the spine. In particular the TeX
// annotation would repeat every expression in selection and text offsets.
const elements = new Set([
  'mrow', 'mi', 'mn', 'mo', 'mtext', 'mspace', 'msup', 'msub', 'msubsup', 'mfrac', 'msqrt', 'mroot',
  'mover', 'munder', 'munderover', 'mstyle', 'mtable', 'mtr', 'mtd', 'mpadded', 'mphantom', 'menclose',
]);
const attributes = new Set([
  'mathvariant', 'displaystyle', 'scriptlevel', 'accent', 'accentunder', 'stretchy', 'fence', 'separator',
  'lspace', 'rspace', 'minsize', 'maxsize', 'largeop', 'movablelimits', 'linethickness', 'notation',
  'width', 'height', 'depth', 'voffset', 'rowspacing', 'columnspacing', 'columnalign', 'rowalign',
]);

function presentation(node: Node): string {
  if (node.nodeType === 3) return xml(node.nodeValue ?? '');
  if (!elements.has(node.nodeName)) throw Error('Unsupported math element');
  const attrs = Array.from((node as Element).attributes).filter(attr => attributes.has(attr.name))
    .map(attr => ' ' + attr.name + '="' + xml(attr.value) + '"').join('');
  const body = Array.from(node.childNodes, presentation).join('');
  return '<' + node.nodeName + attrs + '>' + body + '</' + node.nodeName + '>';
}

// Read the rendered symbols, never the TeX. Reject structures that would
// change meaning if read linearly, including superscripts without a base.
function linear(node: Node): string | undefined {
  switch (node.nodeName) {
    case 'mi':
    case 'mn':
    case 'mo':
    case 'mtext': return node.textContent ?? '';
    case 'mspace': return ' ';
    case 'mrow':
    case 'mstyle': {
      const parts = Array.from(node.childNodes, linear);
      return parts.includes(undefined) ? undefined : parts.join('');
    }
    case 'msup':
    case 'msub': {
      const base = linear(node.childNodes[0]);
      const index = linear(node.childNodes[1])?.trim();
      if (!base?.trim() || !index || !/^[−-]?\d{1,3}$/.test(index)) return;
      const digits = node.nodeName === 'msup' ? '⁰¹²³⁴⁵⁶⁷⁸⁹⁻' : '₀₁₂₃₄₅₆₇₈₉₋';
      return base + Array.from(index, c => digits[Number(c)] ?? digits[10]).join('');
    }
    case 'mfrac': {
      const numerator = linear(node.childNodes[0]), denominator = linear(node.childNodes[1]);
      if (numerator && denominator && /^\d+$/.test(numerator) && /^\d+$/.test(denominator))
        return numerator + '/' + denominator;
    }
  }
}

function speech(root: Node): string | undefined {
  const text = linear(root);
  if (!text || text.length > 100 || !/[\p{L}\p{N}±∓+−×÷=<>≤≥≠≈%]/u.test(text) || /[\\{}]/.test(text)) return;
  return text.replace(/([±∓+−×÷=<>≤≥≠≈])/g, ' $1 ').replace(/(\d)(\p{L})/gu, '$1 $2')
    .replace(/\s+/g, ' ').trim().replace(/^([−+]) (\d)/, '$1$2');
}

function typeset(token: Token) {
  const display = token.markup === '$$' || token.markup === '\\[' || token.type === 'fence';
  const original = token.type === 'fence' ? token.content : token.markup + token.content + delimiters.get(token.markup);
  let tex = token.content.trim();
  if (token.markup === '$' && tex.startsWith('`') && tex.endsWith('`')) tex = tex.slice(1, -1);
  if (tex && tex.length <= 4096) {
    try {
      // Leave KaTeX unloaded until a manuscript needs it. No document scripts,
      // CSS, remote fonts or external resources are required by the result.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const katex: typeof import('katex') = require('katex');
      const output = katex.renderToString(tex, {
        output: 'mathml', displayMode: display, throwOnError: true, strict: 'error',
        maxExpand: 100, maxSize: 16, trust: () => { throw Error('Unsupported math command'); },
      });
      const doc = new DOMParser({ onError: () => { throw Error('Invalid math'); } }).parseFromString(output, 'application/xml');
      const root = doc.getElementsByTagName('semantics')[0].firstChild;
      if (root?.textContent?.trim()) {
        const label = display ? undefined : speech(root);
        const mode = display ? ' display="block"' : '';
        const math = '<math xmlns="http://www.w3.org/1998/Math/MathML"' + mode + '>' + presentation(root) + '</math>';
        return { display, math, label, text: label ?? root.textContent };
      }
    } catch { /* Preserve the original expression, never a parser diagnostic. */ }
  }
  return { display, text: original };
}

export function mathText(token: Token) {
  return typeset(token).text;
}

export function writeMath(token: Token, spine: TextSpine) {
  const { display, math, label, text } = typeset(token);
  const mode = display ? ' class="or-math-display"' : '';
  const reading = label ? ' data-or-speech="' + xml(label) + '"' : ' data-or-silent="true"';
  spine.open('span', '<span' + mode + reading + '>');
  if (math) spine.math(math);
  else spine.text(text);
  spine.close();
}
