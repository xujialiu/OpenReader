import { selectAll } from 'css-select';
import { DomUtils, parseDocument } from 'htmlparser2';
import { describe, expect, it } from 'vitest';
import { ILLUSTRATION_MESSAGE, TAP_MESSAGE } from '../../src/renderer/messages';
import { themeCss } from '../../src/renderer/highlighter';
import { illustrationSource } from '../../src/app/illustration-page';
import { standInPage } from './stand-in-page';

const root = 'file:///cache/openreader-publications/book';
const src = root + '/publication/images/fig%201.jpg';

describe('opening an illustration', () => {
  for (const locked of [true, false]) {
    it(`opens a linked image with Tap Lock ${locked ? 'on' : 'off'} without navigating or reading`, () => {
      const page = standInPage();
      const section = page.addSection(1, '<p><a href="chapter2.xhtml"><img id="figure" alt="Eye" /></a></p>');
      const image = section.document.getElementById('figure');
      image.closest = () => image;
      image.currentSrc = src;
      page.sweep();
      page.send({ kind: 'tapLock', on: locked });
      page.send({ kind: 'doubleTap', on: true });
      page.contact(section, image, 0, 50);
      page.click(section, image);
      expect(page.followed).toEqual([]);
      expect(page.posted.filter(m => m.type === ILLUSTRATION_MESSAGE || m.type === TAP_MESSAGE))
        .toEqual([{ type: ILLUSTRATION_MESSAGE, src, background: '#ffffff' }]);
    });
  }

  it('falls back to the current reading Theme when no background can be measured (#571)', () => {
    const page = standInPage();
    const section = page.addSection(1, '<img id="picture"/>');
    const image = section.document.getElementById('picture');
    image.closest = () => image;
    image.currentSrc = src;
    page.sweep();
    for (const scheme of ['light', 'dark', 'light'] as const) {
      page.send({ kind: 'theme', css: themeCss(scheme) });
      page.click(section, image);
    }
    expect(page.posted.filter(m => m.type === ILLUSTRATION_MESSAGE).map(m => m.background))
      .toEqual(['#ffffff', '#111114', '#ffffff']);
  });

  function tapSvg(panels: string, attributes = '') {
    const page = standInPage();
    const section = page.addSection(1, '<a href="chapter2.xhtml"><svg id="figure" xmlns="http://www.w3.org/2000/svg" ' + attributes + '>' + panels + '</svg></a>');
    const svg = section.document.getElementById('figure');
    const target = section.document.getElementById('left');
    target.closest = () => svg;
    svg.baseURI = root + '/publication/chapter.xhtml';
    // xmldom supplies the section tree. Add WebKit's selectors and SVGAnimatedString.
    const groups = parseDocument(panels, { xmlMode: true }).children.filter(DomUtils.isTag);
    svg.querySelectorAll = (selector: string) => selectAll(selector, groups)
      .map(node => section.document.getElementById(node.attribs.id));
    svg.querySelector = (selector: string) => svg.querySelectorAll(selector)[0] ?? null;
    for (const image of svg.getElementsByTagName('image')) image.href = { baseVal: image.getAttribute('href') };
    page.sweep();
    page.click(section, target);
    expect(page.followed).toEqual([]);
    return page.posted.filter(m => m.type === ILLUSTRATION_MESSAGE || m.type === TAP_MESSAGE);
  }

  it('leaves a linked figure on the page when its grouped image files depend on the EPUB (#455)', () => {
    const messages = tapSvg('<g><image id="left" href="left.png"/></g><g><image id="right" href="right.png"/></g>');
    expect(messages).toEqual([]);
  });

  it('opens a single wrapped raster from its section directory', () => {
    expect(tapSvg('<g><image id="left" href="images/fig%201.jpg"/></g>')).toEqual([{ type: ILLUSTRATION_MESSAGE, src, background: '#ffffff' }]);
  });

  // Red on the left, blue on the right. Rotating around the centre swaps them.
  const strip = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4AWP4z8Dwn4Hh/38AD/kD/dtv74kAAAAASUVORK5CYII=';
  const raster = '<image id="left" width="2" height="1" href="' + strip + '"/>';

  it('keeps an ordinary embedded raster in its original format', () => {
    expect(tapSvg(raster)).toEqual([{ type: ILLUSTRATION_MESSAGE, src: strip, background: '#ffffff' }]);
    expect(tapSvg(raster, 'viewBox="0 0 2 1"')[0].src).toBe(strip);
  });

  it.each([
    ['right panel', raster, 'viewBox="1 0 1 1"'],
    ['left panel', raster, 'viewBox="0 0 1 1"'],
    ['shifted image', raster.replace('<image ', '<image x="-1" '), 'viewBox="0 0 2 1"'],
    ['slice', raster.replace('width="2"', 'width="1" preserveAspectRatio="xMinYMin slice"'), 'viewBox="0 0 1 1"'],
  ])('preserves the selected part of an embedded strip for %s (#979)', (_, picture, view) => {
    const [message] = tapSvg(picture, view);
    expect(message.src).toMatch(/^data:image\/svg\+xml/);
    const source = decodeURIComponent(message.src);
    expect(source).toContain(view);
    expect(source).toContain(strip);
    if (picture.includes('slice')) expect(source).toContain('xMinYMin slice');
  });

  it.each(['transparent', 'composite'])('keeps padded image data URLs inside a %s figure (#979, #1001)', kind => {
    const padded = raster.replace('data:image/', 'data: image/');
    const picture = kind === 'transparent' ? padded.replace('<image ', '<image opacity="0.2" ') : padded + raster.replace('left', 'right');
    const [message] = tapSvg(picture, 'viewBox="0 0 2 1"');
    expect(message?.src).toMatch(/^data:image\/svg\+xml/);
    const source = decodeURIComponent(message.src);
    expect(source).toContain('data: image/png');
    expect(source).toContain(kind === 'transparent' ? 'opacity="0.2"' : 'id="right"');
  });

  it.each([
    ['image', raster.replace('<image ', '<image transform="rotate(180 1 0.5)" '), 'rotate(180 1 0.5)'],
    ['group', '<g id="group" transform="rotate(180 1 0.5)">' + raster + '</g>', 'rotate(180 1 0.5)'],
    ['style', raster.replace('<image ', '<image style="transform:rotate(180deg); transform-origin:center" '), 'rotate(180deg)'],
  ])('preserves the %s rotation of a single embedded raster in the full-screen source (#562)', (_, picture, rotation) => {
    const messages = tapSvg(picture);
    expect(messages).toHaveLength(1);
    expect(messages[0].type).toBe(ILLUSTRATION_MESSAGE);
    const source = decodeURIComponent(messages[0].src);
    expect(source).toContain(rotation);
    expect(source).toContain(strip);
  });

  it.each([
    ['stylesheet', '<style id="theme">image{filter:invert(1)}</style>' + raster, ''],
    ['inline style', raster.replace('<image ', '<image style="filter:invert(1)" '), ''],
    ['group', '<g id="group" filter="invert(1)">' + raster + '</g>', ''],
    ['root', raster, 'filter="invert(1)"'],
  ])('keeps the %s filter of a single embedded picture in the full-screen source (#620)', (_, picture, attributes) => {
    const [message] = tapSvg(picture, attributes);
    expect(message.src).toMatch(/^data:image\/svg\+xml/);
    const source = decodeURIComponent(message.src);
    expect(source).toContain('invert(1)');
    expect(source).toContain(strip);
  });

  it.each([
    ['image', 'opacity="0.4"'],
    ['image', 'style="opacity:0.4"'],
    ['image', 'style="clip-path:inset(0 50% 0 0)"'],
    ['image', 'style="mask-image:linear-gradient(black 50%,transparent 50%)"'],
    ['group', 'style="-webkit-mask:linear-gradient(black 50%,transparent 50%)"'],
    ['root', 'style="mask:linear-gradient(black 50%,transparent 50%)"'],
    ['group', 'clip-path="inset(0 50% 0 0)"'],
    ['root', 'opacity="0.4"'],
    ['root', 'style="clip-path:inset(0 50% 0 0)"'],
  ])('retains transparency from the %s with %s (#979)', (where, rule) => {
    const picture = where === 'image' ? raster.replace('<image ', '<image ' + rule + ' ')
      : where === 'group' ? '<g id="group" ' + rule + '>' + raster + '</g>' : raster;
    const [message] = tapSvg(picture, 'viewBox="0 0 2 1"' + (where === 'root' ? ' ' + rule : ''));
    expect(message.src).toMatch(/^data:image\/svg\+xml/);
    const source = decodeURIComponent(message.src);
    expect(source).toContain(rule);
    expect(source).toContain(strip);
  });

  it('opens the whole figure when both grouped panels are embedded', () => {
    const messages = tapSvg('<g><image id="left" href="data:image/png;base64,AA=="/></g><g><image id="right" href="data:image/png;base64,AQ=="/></g>');
    expect(messages).toHaveLength(1);
    expect(messages[0].type).toBe(ILLUSTRATION_MESSAGE);
    expect(messages[0].src).toMatch(/^data:image\/svg\+xml/);
    const figure = decodeURIComponent(messages[0].src.split(',').slice(1).join(','));
    expect(figure).toContain('data:image/png;base64,AA==');
    expect(figure).toContain('data:image/png;base64,AQ==');
  });

  it('opens local resources within the current publication or embedded image data', () => {
    expect(illustrationSource(src, root)).toBe(src);
    expect(illustrationSource('data:image/svg+xml,<svg/>', root)).toBe('data:image/svg+xml,<svg/>');
    expect(illustrationSource(root + '/visible/index.html', root)).toBeNull();
    expect(illustrationSource(root + '/publication/%2E%2E%2Fvisible/index.html', root)).toBeNull();
    expect(illustrationSource('https://example.com/image.jpg', root)).toBeNull();
  });
});
