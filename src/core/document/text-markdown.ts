import { Parser, type Node } from 'commonmark';
import type { TextSpine } from './text-spine';

function inlineText(root: Node): string {
  const walker = root.walker();
  const parts: string[] = [];
  for (let step = walker.next(); step; step = walker.next()) {
    const { node } = step;
    if (node.type === 'text' || node.type === 'code') parts.push(node.literal ?? '');
    if (node.type === 'linebreak' || node.type === 'softbreak') parts.push(' ');
  }
  return parts.join('');
}

/** Interpret only CommonMark structure. The source cannot supply an XHTML tag or attribute. */
export function markdownSpine(text: string, spine: TextSpine) {
  const walker = new Parser().parse(text).walker();
  for (let step = walker.next(); step; step = walker.next()) {
    const { node, entering } = step;
    switch (node.type) {
      case 'heading':
        if (entering) spine.heading(node.level, inlineText(node).trim(), node.parent?.type === 'document' && node.level <= 2);
        else spine.close();
        break;
      case 'paragraph':
        if (entering) spine.block();
        if (node.parent?.parent?.listTight) break;
        if (entering) spine.open('p');
        else spine.close();
        break;
      case 'block_quote':
        if (entering) { spine.block(); spine.open('blockquote'); }
        else spine.close();
        break;
      case 'list':
        if (entering) {
          spine.block();
          if (node.listType === 'ordered') spine.orderedList(node.listStart);
          else spine.open('ul');
        } else spine.close();
        break;
      case 'item':
        if (entering) spine.listItem();
        else spine.close();
        break;
      case 'text':
        spine.text(node.literal ?? '');
        break;
      case 'emph':
      case 'strong':
        if (entering) spine.open(node.type === 'emph' ? 'em' : 'strong');
        else spine.close();
        break;
      case 'softbreak':
        spine.text('\n');
        break;
      case 'linebreak':
        spine.empty('br');
        break;
      case 'thematic_break':
        spine.block();
        spine.empty('hr');
        break;
      case 'code_block':
      case 'code':
        if (node.type === 'code_block') { spine.block(); spine.open('pre'); }
        spine.open('code');
        spine.text(node.literal ?? '');
        spine.close();
        if (node.type === 'code_block') spine.close();
        break;
      case 'link':
        if (entering) spine.link(node.destination ?? '', node.title);
        else spine.close();
        break;
      case 'image':
        if (entering) {
          spine.text(inlineText(node));
          walker.resumeAt(node, false);
        }
        break;
      // Raw HTML, including scripts, embedded documents and remote resources, contributes no markup.
    }
  }
  spine.finish();
}
