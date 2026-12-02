import { describe, expect, it } from 'vitest';
import { ILLUSTRATION_MESSAGE, TAP_MESSAGE } from '../../src/renderer/messages';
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
      page.click(section, image);
      expect(page.followed).toEqual([]);
      expect(page.posted.filter(m => m.type === ILLUSTRATION_MESSAGE || m.type === TAP_MESSAGE))
        .toEqual([{ type: ILLUSTRATION_MESSAGE, src }]);
    });
  }

  it('opens local resources within the current publication or embedded image data', () => {
    expect(illustrationSource(src, root)).toBe(src);
    expect(illustrationSource('data:image/svg+xml,<svg/>', root)).toBe('data:image/svg+xml,<svg/>');
    expect(illustrationSource(root + '/visible/index.html', root)).toBeNull();
    expect(illustrationSource(root + '/publication/%2E%2E%2Fvisible/index.html', root)).toBeNull();
    expect(illustrationSource('https://example.com/image.jpg', root)).toBeNull();
  });
});
