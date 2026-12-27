import { compile, selectAll } from 'css-select';
import { generate, ident, lexer, parse, type CssNode, type List } from 'css-tree';
import { DomHandler, DomUtils, Parser, type parseDocument } from 'htmlparser2';
import { calculate, compare } from 'specificity';

type HtmlNode = ReturnType<typeof parseDocument>['children'][number];
type HtmlElement = ReturnType<typeof DomUtils.getElementsByTagName>[number];
type Display = { hidden: boolean | undefined; important: boolean };
type Rule = Display & { matches: (node: HtmlElement) => boolean; specificity: ReturnType<typeof calculate> };
type Sheet = { path: string; css: string };
type ReadSheet = (from: string, href: string) => Sheet | undefined;

function displayDeclaration(nodes: List<CssNode>): Display | undefined {
  let winner: Display | undefined;
  nodes.forEach(node => {
    if (node.type !== 'Declaration' || ident.decode(node.property).toLowerCase() !== 'display') return;
    if (!node.important && winner?.important) return;
    const value = ident.decode(generate(node.value)).trim().toLowerCase();
    // Invalid declarations cannot undo a valid display rule. Revert restores the HTML default.
    if (value !== 'none' && !lexer.matchProperty('display', value).matched) return;
    winner = { hidden: value === 'revert' ? undefined : value === 'none', important: !!node.important };
  });
  return winner;
}

// The progress index is device-local and independent of window dimensions.
function screenMedia(media: string): boolean {
  return !media.trim() || media.split(',').some(query => {
    // Negation applies to the entire query. Only evaluate queries with a
    // media type alone, never the prefix of a viewport-dependent condition.
    const type = /^(?:(not|only)\s+)?([a-z][\w-]*)$/.exec(query.trim().toLowerCase());
    if (!type || ['and', 'or', 'not', 'only'].includes(type[2])) return false;
    const matches = type[2] === 'all' || type[2] === 'screen';
    return type[1] === 'not' ? !matches : matches;
  });
}

function sheetRules(sheet: Sheet, read: ReadSheet, ancestors: Set<string>): Rule[] {
  const rules: Rule[] = [];
  const addRules = (nodes: List<CssNode>) => nodes.forEach(node => {
    if (node.type === 'Atrule' && node.prelude) {
      if (node.name.toLowerCase() === 'media' && node.block && screenMedia(generate(node.prelude))) addRules(node.block.children);
      if (node.name.toLowerCase() === 'import' && node.prelude.type === 'AtrulePrelude') {
        const [url, ...media] = node.prelude.children.toArray();
        if ((url?.type === 'String' || url?.type === 'Url') && screenMedia(media.map(n => generate(n)).join(' '))) {
          const imported = read(sheet.path, url.value);
          if (imported && !ancestors.has(imported.path)) rules.push(...sheetRules(imported, read, new Set([...ancestors, imported.path])));
        }
      }
    }
    if (node.type !== 'Rule' || node.prelude.type !== 'SelectorList') return;
    const display = displayDeclaration(node.block.children);
    if (!display) return;
    node.prelude.children.forEach(selector => {
      const text = generate(selector);
      try {
        rules.push({ ...display, matches: compile<HtmlNode, HtmlElement>(text), specificity: calculate(text) });
      } catch { /* An unsupported selector cannot identify an element in this index. */ }
    });
  });
  const ast = parse(sheet.css);
  if (ast.type === 'StyleSheet') addRules(ast.children);
  return rules;
}

export async function parseSection(parser: Parser, source: string, yieldIfBusy: () => Promise<void>) {
  for (let at = 0; at < source.length; at += 32768) {
    await yieldIfBusy();
    parser.write(source.slice(at, at + 32768));
  }
  parser.end();
}

/** Build selectors only for sheets that can affect display. EPUB text stays in its original coordinates. */
export function progressDisplay(read: ReadSheet) {
  const linked = new Map<string, Rule[]>();
  return async (path: string, source: string, yieldIfBusy: () => Promise<void>) => {
    const rules: Rule[] = [];
    let style: string[] | null = null;
    let templateDepth = 0;
    if (/<(?:style|link)\b/i.test(source)) {
      await parseSection(new Parser({
        onopentag(name, attrs) {
          if (name === 'template') templateDepth++;
          if (templateDepth || (name === 'link' && attrs.disabled !== undefined)) return;
          if (!screenMedia(attrs.media ?? '') || (attrs.type && attrs.type.toLowerCase() !== 'text/css')) return;
          if (name === 'style') style = [];
          const rel = (attrs.rel ?? '').toLowerCase().split(/\s+/);
          if (name !== 'link' || !rel.includes('stylesheet') || rel.includes('alternate') || !attrs.href) return;
          const sheet = read(path, attrs.href);
          if (!sheet) return;
          let cached = linked.get(sheet.path);
          if (!cached) {
            cached = sheetRules(sheet, read, new Set([sheet.path]));
            linked.set(sheet.path, cached);
          }
          rules.push(...cached);
        },
        ontext(text) { style?.push(text); },
        onclosetag(name) {
          if (name === 'template') templateDepth--;
          if (name === 'style' && style) {
            rules.push(...sheetRules({ path, css: style.join('') }, read, new Set([path])));
            style = null;
          }
        },
      }, { recognizeSelfClosing: true }), source, yieldIfBusy);
    }

    const byOffset = new Map<number, Display>();
    if (rules.length) {
      // Sibling and descendant selectors need the section's element tree. Release it before measuring the text.
      const dom = new DomHandler(undefined, { withStartIndices: true });
      await parseSection(new Parser(dom, { recognizeSelfClosing: true }), source, yieldIfBusy);
      rules.sort((a, b) => Number(a.important) - Number(b.important) || compare(a.specificity, b.specificity));
      for (const rule of rules) {
        await yieldIfBusy();
        for (const el of selectAll<HtmlNode, HtmlElement>(rule.matches, dom.root.children)) byOffset.set(el.startIndex!, rule);
      }
    }
    const inline = new Map<string, Display | undefined>();
    return (offset: number, css?: string) => {
      const sheet = byOffset.get(offset);
      if (!css || !/display|\\/i.test(css)) return sheet?.hidden;
      if (!inline.has(css)) {
        const ast = parse(css, { context: 'declarationList' });
        inline.set(css, ast.type === 'DeclarationList' ? displayDeclaration(ast.children) : undefined);
      }
      const declaration = inline.get(css);
      return declaration && (declaration.important || !sheet?.important) ? declaration.hidden : sheet?.hidden;
    };
  };
}
