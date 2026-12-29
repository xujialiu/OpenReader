import { describe, expect, it } from 'vitest';

import { DOCUMENT_LINK_MESSAGE, FOLLOWING_STATE_MESSAGE, TAP_MESSAGE } from '../../src/renderer/messages';
import { standInPage } from './stand-in-page';

function setup(markdown = true, width = 900) {
  const page = standInPage();
  const section = page.addSection(1, '<p id="before">Before.</p><div class="or-table-scroll" data-or-silent="true">' +
    '<table><tbody><tr><td><a href="https://example.org/" id="site">Column</a></td><td>2</td></tr></tbody></table></div><p>After.</p>');
  const doc = section.document;
  if (markdown) doc.body.setAttribute('data-or-markdown', '2');
  const table = doc.getElementsByTagName('div')[0];
  table.clientWidth = 320;
  table.scrollWidth = width;
  const site = doc.getElementById('site');
  const before = doc.getElementById('before');
  page.sweep();
  function touch(type: string, x: number, y: number) {
    const point = { target: site, clientX: x, clientY: y, screenX: x, screenY: y, identifier: 2 };
    const event = { type, target: site, timeStamp: 100, isTrusted: true, currentTarget: doc, changedTouches: [point],
      touches: type === 'touchend' || type === 'touchcancel' ? [] : [point] };
    for (const listener of section.listeners.get(type) ?? []) listener.fn(event);
  }
  return { page, section, doc, site, before, touch };
}

describe('sliding a wide Markdown table (#902)', () => {
  it.each(['touchend', 'touchcancel'])('keeps a fling inside the table through %s and releases the next gesture', async end => {
    const { page, section, doc, site, before, touch } = setup();
    expect(doc.head.textContent).toContain('overflow-x: auto');
    expect(doc.head.textContent).toContain('max-width: min(14em, 48cqi)');
    expect(doc.head.textContent).toContain('user-select: text !important');
    page.send({ kind: 'doubleTap', on: true });
    touch('touchstart', 30, 10);
    touch('touchmove', 60, 12);
    touch('touchmove', 240, 32);
    // The native fling may arrive on either side of the DOM release.
    await page.rendition.prev();
    touch(end, 240, 32);
    await page.rendition.next();
    expect(page.click(section, site).defaultPrevented).toBe(true);
    expect(page.turns).toEqual([]);
    expect(page.posted.filter(m => [DOCUMENT_LINK_MESSAGE, TAP_MESSAGE, FOLLOWING_STATE_MESSAGE].includes(m.type))).toEqual([]);
    page.contact(section, site, 250, 300);
    page.click(section, site);
    expect(page.posted.filter(m => m.type === DOCUMENT_LINK_MESSAGE)).toHaveLength(1);
    page.contact(section, before, 500, 550);
    await page.rendition.prev();
    await page.rendition.next();
    expect(page.turns).toEqual(['prev', 'next']);
  });

  it('keeps vertical Browsing available even over the wide table', () => {
    const { page, touch } = setup();
    touch('touchstart', 60, 200);
    touch('touchmove', 60, 180);
    touch('touchmove', 63, 120);
    expect(page.posted.filter(m => m.type === FOLLOWING_STATE_MESSAGE)).toEqual([{ type: FOLLOWING_STATE_MESSAGE, following: false }]);
  });

  it.each([[true, 320], [false, 900]] as const)('leaves native swipes alone for Markdown=%s with a %s px table', async (markdown, width) => {
    const { page, touch } = setup(markdown, width);
    touch('touchstart', 30, 10);
    touch('touchmove', 220, 10);
    await page.rendition.prev();
    expect(page.turns).toEqual(['prev']);
  });
});
