import { expect, it } from 'vitest';

import { appearanceCss, DEFAULT_APPEARANCE } from '../../src/renderer/highlighter';
import { BLOCKS_MESSAGE } from '../../src/renderer/messages';

import { standInPage } from './stand-in-page';

// Exercise adoption, sampling and live restyles. Model only the CSSOM subset
// used here. font-inheritance.cjs checks the same path with real WebKit.
it.each([true, false])('preserves one adjustment when WebKit repeats it: %s (#589)', repeats => {
  const page = standInPage({ bodyTextSize: null });
  const section = page.addSection(1, '<p>Prose <em>nested</em></p>');
  const doc = section.document;
  const rules: string[] = [];
  const sheet = {
    cssRules: rules,
    insertRule(css: string, index: number) { rules.splice(index, 0, css); return index; },
    deleteRule(index: number) { rules.splice(index, 1); },
  };
  const create = doc.createElement.bind(doc);
  let detections = 0;
  doc.createElement = (tag: string) => {
    const el = create(tag);
    if (tag === 'style') {
      let text = '';
      el.sheet = sheet;
      Object.defineProperty(el, 'id', { set: (id: string) => el.setAttribute('id', id) });
      Object.defineProperty(el, 'textContent', {
        get: () => text,
        set: (css: string) => { text = css; rules.length = 0; },
      });
    } else if (tag === 'span') {
      el.style = { cssText: '' };
      el.remove = () => { detections++; el.parentNode.removeChild(el); };
    }
    return el;
  };
  const p = doc.getElementsByTagName('p')[0];
  const em = p.firstChild.nextSibling;
  doc.querySelectorAll = (selector: string) => selector === 'html, body, body *' ? [doc.documentElement, doc.body, p, em] : [];
  const original = doc.defaultView.getComputedStyle;
  const computed = (el: any) => {
    const css = doc.getElementById('openreader-highlight')?.textContent ?? '';
    const percent = rules.some(rule => rule.includes('text-size-adjust: 100%')) ? 100 :
      Number(/-webkit-text-size-adjust: ([\d.]+)%/.exec(css)?.[1] ?? 100);
    const factor = percent / 100;
    let size = 16 * factor;
    if (el.tagName === 'span') {
      size = el.parentNode.tagName === 'span' && repeats ? 36 : 24;
    } else if (repeats) {
      for (let node = el.parentElement; node; node = node.parentElement) size *= factor;
      const key = el.getAttribute('data-openreader-font');
      if (rules.some(rule => rule.includes('[data-openreader-font="' + key + '"]') && rule.includes('font-size: ' + key + 'px !important'))) {
        size = Number(key) * factor;
      }
    }
    return { ...original(el), fontSize: size + 'px', getPropertyValue: () => percent + '%' };
  };
  doc.defaultView.getComputedStyle = computed;
  page.sweep();
  expect(computed(p).fontSize).toBe('24px');
  expect(computed(em).fontSize).toBe('24px');
  expect(page.posted.find(m => m.type === BLOCKS_MESSAGE).sizes).toEqual([[16, 11]]);
  expect(page.blocks(section).map(block => block.text)).toEqual(['Prose nested']);
  for (const size of [16, 12, 32, 24] as const) {
    page.send({ kind: 'appearance', css: appearanceCss({ ...DEFAULT_APPEARANCE, size }) });
    expect(computed(em).fontSize).toBe(size + 'px');
    expect(rules).toHaveLength(repeats && size !== 16 ? 1 : 0);
  }
  expect(detections).toBe(1);
  expect(p.hasAttribute('data-openreader-font')).toBe(repeats);
});
