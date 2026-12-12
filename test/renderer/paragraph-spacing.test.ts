import { describe, expect, it } from 'vitest';

import { appearanceCss, DEFAULT_APPEARANCE, type LineSpacing } from '../../src/renderer/highlighter';
import { standInPage } from './stand-in-page';

// Supply synthetic border boxes after margin collapse. Run the page's own
// walk, adoption and live Appearance handling. WebKit verifies the layout.
function chapter(html: string, fixed = false) {
  const page = standInPage();
  const section = page.addSection(1, html);
  const doc = section.document;
  if (fixed) doc.documentElement.setAttribute('data-openreader-fixed-layout', '');
  const padding = new Map<string, string>();
  const measured: string[] = [];
  const styled = new Set<any>();
  const original = doc.defaultView.getComputedStyle;
  let height = '30px';
  doc.defaultView.getComputedStyle = (el: any) => ({
    ...original(el), lineHeight: height,
    paddingBlockStart: (el.getAttribute('before') || 0) + 'px',
    paddingBlockEnd: (el.getAttribute('after') || 0) + 'px',
  });
  doc.querySelectorAll = () => [...styled];
  for (const el of Array.from(doc.body.getElementsByTagName('*')) as any[]) {
    const id = el.getAttribute('id');
    const top = Number(el.getAttribute('top'));
    el.getBoundingClientRect = () => {
      measured.push(id);
      expect(padding.size).toBe(0);
      return { top, bottom: top + 30, height: 30, width: 360 };
    };
    el.style = {
      setProperty(name: string, value: string) {
        expect(name).toBe('--openreader-paragraph-padding');
        styled.add(el);
        padding.set(id, value);
      },
      removeProperty(name: string) {
        expect(name).toBe('--openreader-paragraph-padding');
        styled.delete(el);
        padding.delete(id);
      },
    };
  }
  page.sweep();
  const blocks = page.blocks(section);
  return {
    padding, measured, blocks,
    change(removeBookIndents: boolean, lineSpacing: LineSpacing = 1.25, lineHeight = '30px') {
      height = lineHeight;
      page.send({ kind: 'appearance', css: appearanceCss({ ...DEFAULT_APPEARANCE, removeBookIndents, lineSpacing }) });
    },
  };
}

describe('Remove book indents keeps prose paragraphs distinct (#483)', () => {
  it('fills only the missing part of a line and recalculates from the book on each change', () => {
    const { padding, change, blocks } = chapter(
      '<p id="first" top="0">A full line.</p><p id="zero" top="30">　你好。</p>' +
      '<div id="half" top="75">A reply.</div><p id="full" top="135">One.</p><p id="larger" top="225">Two.</p>');
    expect([...padding]).toEqual([['zero', '30px'], ['half', '15px']]);
    expect(blocks.map(b => b.text)).toEqual(['A full line.', '　你好。', 'A reply.', 'One.', 'Two.']);
    change(true, 1.5, '36px');
    expect([...padding]).toEqual([['zero', '36px'], ['half', '21px'], ['full', '6px']]);
    change(false);
    expect(padding.size).toBe(0);
    change(true, 'original', '20px');
    expect([...padding]).toEqual([['zero', '20px'], ['half', '5px']]);
  });

  it('counts padding on both sides and measures the gap only once', () => {
    const { padding } = chapter('<p top="0" after="6">One</p><p id="two" top="40" before="4">Two</p>');
    // 6 + 10 + 4 = 20. Add 10 to the existing 4, leaving the margins alone.
    expect([...padding]).toEqual([['two', '14px']]);
  });

  it('preserves blank lines made with explicit breaks or an empty paragraph', () => {
    const { padding } = chapter(
      '<p top="0">One<br/> <br/></p><p top="30">Two</p><p top="60"> <br/>Three</p>' +
      '<p top="90">&#160;</p><p top="120">Four<br/>more</p><p id="five" top="150">Five</p>');
    expect([...padding]).toEqual([['five', '30px']]);
  });

  it('uses the local line height for Original with normal font metrics', () => {
    const { padding, change } = chapter('<p top="0">One</p><p id="two" top="40" before="4">Two</p>');
    change(true, 'original', 'normal');
    expect(padding.get('two')).toBe('max(4px, 1lh - 10px)');
  });

  it('separates dialogue inside a quotation and leaves boundaries and special content alone', () => {
    const { padding, blocks } = chapter(
      '<h2>Title</h2><p top="0">Before<br/>still before</p>' +
      '<blockquote><p top="30">“Who?”</p><p id="reply" top="60">“Me.”</p></blockquote>' +
      '<p top="90">After</p><p style="text-align:center" top="120">* * *</p><p top="150">After scene</p>' +
      ['li', 'td', 'figcaption', 'code', 'pre', 'div class="verse"', 'div role="caption"', 'div xmlns:epub="http://www.idpf.org/2007/ops" epub:type="z3998:poem"']
        .map(tag => '<' + tag + '><p top="180">One</p><p top="210">Two</p></' + tag.split(' ')[0] + '>').join(''));
    expect([...padding]).toEqual([['reply', '30px']]);
    expect(blocks[1].text).toBe('Before\nstill before');
  });

  it('leaves fixed-layout pages alone', () => {
    const { padding, measured } = chapter('<p top="0">One</p><p top="30">Two</p>', true);
    expect([padding.size, measured.length]).toEqual([0, 0]);
  });
});
