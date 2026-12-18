import { describe, expect, it } from 'vitest';

import { FOLLOWING_STATE_MESSAGE, RENDERER_MESSAGE, SELECTION_MESSAGE, TAP_MESSAGE } from '../../src/renderer/messages';

import { standInPage, type Section, type StandInPage } from './stand-in-page';

/**
 * **The Tap Lock (#325).** While it is on, a
 * tap on text posts no tap, so the Reading does not move. Links still browse
 * with the Player open. A finger dragging the page is still Browsing, and the long
 * press of Word Lookup still selects.
 *
 * Run over the real page program and epub.js's own link handler; see
 * `stand-in-page.ts` for what is doubled.
 */

const BODY = '<p id="plain">A line of plain words to tap on.</p><p id="line"><a id="link" href="ch7.xhtml#x">Chapter Seven</a></p>';

function open(): { page: StandInPage; section: Section } {
  const page = standInPage();
  const section = page.addSection(5, BODY);
  page.sweep();
  return { page, section };
}

const taps = (page: StandInPage) => page.posted.filter((m) => m.type === TAP_MESSAGE);
const following = (page: StandInPage) => page.posted.filter((m) => m.type === FOLLOWING_STATE_MESSAGE).map((m) => m.following);

describe('with the Tap Lock on', () => {
  it('a tap on text does nothing', () => {
    const { page, section } = open();
    page.send({ kind: 'tapLock', on: true });
    page.click(section, section.document.getElementById('plain'));
    expect({ taps: taps(page), following: following(page) }).toEqual({ taps: [], following: [] });
  });

  it('a tap on a link browses without choosing a sentence', () => {
    const { page, section } = open();
    page.send({ kind: 'tapLock', on: true });
    const event = page.click(section, section.document.getElementById('link'));
    expect({ followed: page.followed, taps: taps(page), following: following(page), defaultPrevented: event.defaultPrevented })
      .toEqual({ followed: ['/OEBPS/ch7.xhtml#x'], taps: [], following: [false], defaultPrevented: true });
  });

  it('while playing collapsed, vertical drags are blocked but a link still opens', () => {
    const { page, section } = open();
    page.send({ kind: 'followOnly', on: true, linksAsText: false });
    page.send({ kind: 'tapLock', on: true });
    page.touch(section, 'touchstart', [7, 300]);
    page.touch(section, 'touchmove', [7, 300]);
    page.touch(section, 'touchmove', [7, 360]);
    expect(following(page)).toEqual([]);
    page.click(section, section.document.getElementById('plain'));
    page.click(section, section.document.getElementById('link'));
    expect({ followed: page.followed, taps: taps(page) }).toEqual({ followed: ['/OEBPS/ch7.xhtml#x'], taps: [] });
  });

  it('a finger dragging the page is still Browsing', () => {
    const { page, section } = open();
    page.send({ kind: 'tapLock', on: true });
    page.touch(section, 'touchstart', [7, 300]);
    page.touch(section, 'touchmove', [7, 300]);
    page.touch(section, 'touchmove', [7, 360]);
    expect(following(page)).toEqual([false]);
  });

  it('a long press still selects a word to look up', () => {
    const { page, section } = open();
    page.send({ kind: 'lookup', enabled: true });
    page.send({ kind: 'tapLock', on: true });
    page.select(section, 'plain');
    expect(page.posted.filter((m) => m.type === SELECTION_MESSAGE).map((m) => m.text)).toContain('plain');
  });
});

describe('with the Tap Lock off again', () => {
  it('a tap on text reads from there, and a link is followed', () => {
    const { page, section } = open();
    page.send({ kind: 'tapLock', on: true });
    page.send({ kind: 'tapLock', on: false });
    page.click(section, section.document.getElementById('plain'));
    page.click(section, section.document.getElementById('link'));
    expect({ followed: page.followed, taps: taps(page) })
      .toEqual({ followed: ['/OEBPS/ch7.xhtml#x'], taps: [{ type: TAP_MESSAGE, block: '5.0', offset: 1 }] });
  });
});

/**
 * **What a locked tap leaves in the Debug Log (#336).** A Debug Mode build's
 * program says, as a `[renderer]` line, each tap the lock kept from acting: one
 * on the words, naming the Block. A tap on blank space would
 * have done nothing anyway, so it says nothing; and the plain program, as every
 * build without Debug Mode has it, says nothing at all (ADR 0054).
 */
describe('the Debug Log under the Tap Lock', () => {
  const BLANK = '<p id="plain">A line of plain words to tap on.</p><p id="line"><a id="link" href="ch7.xhtml#x">Chapter Seven</a></p><div id="blank"></div>';
  function opened(debugMode: boolean): { page: StandInPage; section: Section } {
    const page = standInPage({ debugMode });
    const section = page.addSection(5, BLANK);
    page.sweep();
    return { page, section };
  }
  const lines = (page: StandInPage) => page.posted.filter((m) => m.type === RENDERER_MESSAGE && /Tap Lock/.test(m.line)).map((m) => m.line);

  it('says which Block a locked tap on the words was kept from reading', () => {
    const { page, section } = opened(true);
    page.send({ kind: 'tapLock', on: true });
    page.click(section, section.document.getElementById('plain'));
    expect({ lines: lines(page), taps: taps(page) }).toEqual({ lines: ['a tap on block 5.0 did nothing: the Tap Lock is on'], taps: [] });
  });

  it('writes no lock diagnostic when a link is followed', () => {
    const { page, section } = opened(true);
    page.send({ kind: 'tapLock', on: true });
    page.click(section, section.document.getElementById('link'));
    expect({ lines: lines(page), followed: page.followed }).toEqual({ lines: [], followed: ['/OEBPS/ch7.xhtml#x'] });
  });

  it('says nothing for a locked tap on blank space, which would have done nothing anyway', () => {
    const { page, section } = opened(true);
    page.send({ kind: 'tapLock', on: true });
    page.click(section, section.document.getElementById('blank'));
    expect(lines(page)).toEqual([]);
  });

  it('says nothing for a tap with the lock off', () => {
    const { page, section } = opened(true);
    page.click(section, section.document.getElementById('plain'));
    expect({ lines: lines(page), taps: taps(page).length }).toEqual({ lines: [], taps: 1 });
  });

  it('says nothing in a build without Debug Mode', () => {
    const { page, section } = opened(false);
    page.send({ kind: 'tapLock', on: true });
    page.click(section, section.document.getElementById('plain'));
    page.click(section, section.document.getElementById('link'));
    expect(page.posted.filter((m) => m.type === RENDERER_MESSAGE)).toEqual([]);
  });
});
