import { describe, expect, it } from 'vitest';

import { DOCUMENT_LINK_MESSAGE, FOLLOWING_STATE_MESSAGE, TAP_MESSAGE } from '../../src/renderer/messages';

import { standInPage, type Section, type StandInPage } from './stand-in-page';

/**
 * **A link in a Document is Browsing (#191).**
 *
 * One tap on a link used to be answered twice: epub.js followed it, and the
 * page also reported a tap on the link's text, so the Reading moved to the
 * link's sentence and the page came straight back from the link's target. The
 * owner's rule: a link moves the page and nothing else, as a Contents row does
 * (ADR 0044, ADR 0063). With the Player collapsed the page only follows and
 * nothing can start Browsing, so there the link is not followed and the tap
 * reads from its sentence like a tap on any other text.
 *
 * Run over the real page program and epub.js's own link handler; see
 * `stand-in-page.ts` for what is doubled.
 */

const BODY = '<p id="plain">Before the list.</p><p id="line"><a id="link" href="ch7.xhtml#x">Chapter Seven</a></p>';

function open(): { page: StandInPage; section: Section } {
  const page = standInPage();
  const section = page.addSection(5, BODY);
  page.sweep();
  return { page, section };
}

const taps = (page: StandInPage) => page.posted.filter((m) => m.type === TAP_MESSAGE);
const links = (page: StandInPage) => page.posted.filter((m) => m.type === DOCUMENT_LINK_MESSAGE);
const following = (page: StandInPage) => page.posted.filter((m) => m.type === FOLLOWING_STATE_MESSAGE).map((m) => m.following);

/** The Reading on the section's first sentence, as Play's first cue puts it there. */
function play(page: StandInPage, section: Section) {
  const block = page.blocks(section)[0];
  page.send({ kind: 'speak', utterance: 0, utteranceRanges: [{ block: block.id, start: 0, end: block.text.length, text: block.text }], words: null, durationMs: 60000, reveal: true });
}

/** The next sentence of a playing Reading begins, in the same section: a cue with `recover`, as use-reading sends every cue after Play's first. */
function nextSentence(page: StandInPage, section: Section) {
  const block = page.blocks(section)[0];
  page.send({ kind: 'speak', utterance: 1, utteranceRanges: [{ block: block.id, start: 0, end: 7, text: block.text.slice(0, 7) }], words: null, durationMs: 60000, recover: true });
}

describe('links to another Document or app (#902, #903)', () => {
  const sibling = '../more/Notes%20A.markdown#unit-2';
  const node = (href: string) => href === sibling ? '<span data-or-link="' + href + '">' : '<a href="' + href + '">';
  const markup = (href: string) => '<p>' + node(href) + '<em id="target">See notes.</em>' +
    (href === sibling ? '</span>' : '</a>') + '</p>';
  function linkPage(href: string) {
    const page = standInPage();
    page.send({ kind: 'markdownLinks', hrefs: [sibling] });
    const section = page.addSection(2, markup(href));
    if (href === sibling) section.document.body.setAttribute('data-or-markdown', '2');
    page.sweep();
    return { page, section, target: section.document.getElementById('target') };
  }

  it.each(['https://example.org/a#1', 'HTTP://example.org/a', 'mailto:paper@example.org', 'MAILTO:paper@example.org', sibling])(
    'keeps %s out of WebKit and sends a single tap to the app with the Player open or Tap Lock on', href => {
      const { page, section, target } = linkPage(href);
      page.send({ kind: 'doubleTap', on: true });
      page.contact(section, target, 1, 50);
      expect(page.click(section, target).defaultPrevented).toBe(true);
      page.send({ kind: 'tapLock', on: true });
      page.send({ kind: 'followOnly', on: true, linksAsText: false });
      expect(page.click(section, target).defaultPrevented).toBe(true);
      const message = { type: DOCUMENT_LINK_MESSAGE, href, origin: 'ch2.xhtml#or-source-1' };
      expect(links(page)).toEqual([message, message]);
      expect([page.followed, taps(page), following(page)]).toEqual([[], [], []]);
    });

  it.each(['https://example.org', 'mailto:paper@example.org', sibling])(
    'treats %s as sentence text while collapsed and unlocked, including double taps', href => {
      const { page, section, target } = linkPage(href);
      page.send({ kind: 'followOnly', on: true, linksAsText: true });
      expect(page.click(section, target).defaultPrevented).toBe(true);
      page.send({ kind: 'doubleTap', on: true });
      page.contact(section, target, 20, 55);
      page.click(section, target);
      expect(taps(page)).toEqual([
        { type: TAP_MESSAGE, block: '2.0', offset: 1 },
        { type: TAP_MESSAGE, block: '2.0', offset: 1, touch: { sequence: 1, time: 20 } },
      ]);
      expect([page.followed, links(page), following(page)]).toEqual([[], [], []]);
    });

  it.each(['https://example.org', 'mailto:paper@example.org', 'ch2.xhtml', sibling])(
    'cancels script clicks on %s', href => {
      const { page, section, target } = linkPage(href);
      expect(page.click(section, target, false).defaultPrevented).toBe(true);
      page.send({ kind: 'followOnly', on: true, linksAsText: true });
      expect(page.click(section, target, false).defaultPrevented).toBe(true);
      expect([page.followed, links(page), taps(page)]).toEqual([[], [], []]);
    });

  it.each(['file:///tmp/book', 'javascript:void(0)', '//example.org/x', 'tel:123', 'data:text/plain,word'])(
    'cancels unsupported %s even if epub.js installed its internal handler', href => {
      const { page, section, target } = linkPage(href);
      expect(page.click(section, target).defaultPrevented).toBe(true);
      expect([page.followed, links(page), taps(page)]).toEqual([[], [], []]);
    });

  it('cancels default navigation if epub.js did not attach its handler', () => {
    const { page, section } = open();
    const link = section.document.getElementById('link');
    link.onclick = null;
    expect(page.click(section, link).defaultPrevented).toBe(true);
    expect([page.followed, links(page), taps(page)]).toEqual([[], [], []]);
  });

  it('marks only exact, live Markdown bindings, retaining the original element ID', () => {
    const page = standInPage();
    const section = page.addSection(1, '<p><span id="src" data-or-link="' + sibling + '">Text.</span></p>');
    const ordinary = page.addSection(4, markup(sibling));
    section.document.documentElement.setAttribute('data-or-markdown', '2');
    page.sweep();
    const span = section.document.getElementById('src');
    page.send({ kind: 'markdownLinks', hrefs: [sibling.split('#')[0]] });
    expect(span.hasAttribute('role')).toBe(false);
    page.click(section, span);
    page.send({ kind: 'markdownLinks', hrefs: [sibling] });
    expect(span.getAttribute('role')).toBe('link');
    expect(section.document.head.textContent).toContain('span[data-or-link][role="link"] { cursor: pointer; text-decoration: underline; }');
    expect(span.hasAttribute('href')).toBe(false);
    page.click(section, span);
    page.click(ordinary, ordinary.document.getElementById('target'));
    page.send({ kind: 'markdownLinks', hrefs: [] });
    expect(span.hasAttribute('role')).toBe(false);
    page.click(section, span);
    expect(links(page)).toEqual([{ type: DOCUMENT_LINK_MESSAGE, href: sibling, origin: 'ch1.xhtml#src' }]);
    expect(taps(page).map(m => m.block)).toEqual(['1.0', '4.0', '1.0']);
  });

  it('locates the second occurrence after reopening the section without adding CFI assertions', () => {
    const page = standInPage();
    const html = '<p id="or-source-3">' + node(sibling) + 'First</span></p><p>' + node(sibling) + 'Again</span></p>';
    function display() {
      const section = page.addSection(3, html);
      section.document.body.setAttribute('data-or-markdown', '2');
      page.sweep();
      return { section, second: section.document.getElementsByTagName('span')[1] };
    }
    const first = display();
    page.send({ kind: 'markdownLinks', hrefs: [sibling] });
    page.click(first.section, first.second);
    const origin = links(page)[0].origin;
    expect(origin).toBe('ch3.xhtml#or-source-3-');
    expect(first.second.hasAttribute('id')).toBe(false);
    page.destroy(first.section);
    const reopened = display();
    reopened.second.getBoundingClientRect = () => ({ left: 44, top: 885 });
    const view = new page.manager.View();
    view.contents = { document: reopened.section.document };
    expect(view.locationOf(origin)).toEqual({ left: 44, top: 885 });
    expect(reopened.second.hasAttribute('id')).toBe(false);
  });
});

describe('a tap in a section of the Document', () => {
  it('on plain text is a tap, and no link is followed', () => {
    const { page, section } = open();
    const event = page.click(section, section.document.getElementById('plain'));
    expect({ followed: page.followed, taps: taps(page), defaultPrevented: event.defaultPrevented, following: following(page) })
      .toEqual({ followed: [], taps: [{ type: TAP_MESSAGE, block: '5.0', offset: 1 }], defaultPrevented: false, following: [] });
  });

  it('on a link follows the link, posts no tap, and tells the Player it is Browsing', () => {
    const { page, section } = open();
    page.click(section, section.document.getElementById('link'));
    expect({ followed: page.followed, taps: taps(page), following: following(page) })
      .toEqual({ followed: ['/OEBPS/ch7.xhtml#x'], taps: [], following: [false] });
  });

  it('on a link while the Reading plays leaves the page at the link when the next sentence begins', () => {
    const { page, section } = open();
    play(page, section);
    page.click(section, section.document.getElementById('link'));
    // epub.js's display of the link's target replaces the section the Reading is in.
    page.destroy(section);
    const shown = page.displays.length;
    nextSentence(page, section);
    expect({ taps: taps(page), pulledBack: page.displays.slice(shown) }).toEqual({ taps: [], pulledBack: [] });
  });

  it('on a link is Browsing that the next revealed sentence ends, as after a Contents row', () => {
    const { page, section } = open();
    page.click(section, section.document.getElementById('link'));
    play(page, section);
    expect(following(page)).toEqual([false, true]);
  });

  it('on a link during a lookup leaves the page at the link when the lookup closes', () => {
    const { page, section } = open();
    play(page, section);
    page.send({ kind: 'lookup', enabled: true });
    page.select(section, 'Before');
    page.click(section, section.document.getElementById('link'));
    page.destroy(section);
    const shown = page.displays.length;
    page.send({ kind: 'lookup', close: true, resumeFollow: true });
    expect({ followed: page.followed, taps: taps(page), pulledBack: page.displays.slice(shown), following: following(page) })
      .toEqual({ followed: ['/OEBPS/ch7.xhtml#x'], taps: [], pulledBack: [], following: [false] });
  });

  it('on a link with the Player collapsed is not followed, and reads from the link’s sentence', () => {
    const { page, section } = open();
    page.send({ kind: 'followOnly', on: true, linksAsText: true });
    const event = page.click(section, section.document.getElementById('link'));
    expect({ followed: page.followed, taps: taps(page), defaultPrevented: event.defaultPrevented, following: following(page) })
      .toEqual({ followed: [], taps: [{ type: TAP_MESSAGE, block: '5.1', offset: 1 }], defaultPrevented: true, following: [] });
  });

  it('a collapsed pause allows Browsing without changing links, and Play returns to Following (#590)', () => {
    const { page, section } = open();
    page.send({ kind: 'followOnly', on: false, linksAsText: true });
    page.touch(section, 'touchstart', [7, 300]);
    page.touch(section, 'touchmove', [7, 300]);
    page.touch(section, 'touchmove', [7, 360]);
    expect(following(page)).toEqual([false]);
    page.click(section, section.document.getElementById('link'));
    expect(page.followed).toEqual([]);
    expect(taps(page)).toHaveLength(1);
    page.send({ kind: 'followOnly', on: true, linksAsText: true });
    expect(following(page)).toEqual([false, true]);
  });

  it('on a link with the Player opened again is followed as Browsing', () => {
    const { page, section } = open();
    page.send({ kind: 'followOnly', on: true, linksAsText: true });
    page.send({ kind: 'followOnly', on: false, linksAsText: false });
    page.click(section, section.document.getElementById('link'));
    expect({ followed: page.followed, taps: taps(page), following: following(page) })
      .toEqual({ followed: ['/OEBPS/ch7.xhtml#x'], taps: [], following: [false] });
  });
});
