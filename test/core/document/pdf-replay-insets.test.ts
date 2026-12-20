import { describe, expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit } from '../../../src/core/document/pdf-layout';
import { selectionOrder } from '../../../src/core/document/pdf-passage';

function chapter() {
  const page: PdfPage = { width: 505, height: 720, label: '1', text: '', lines: [] };
  function add(text: string, x: number, y: number, width: number, height = 9) {
    const start = page.text.length;
    page.text += text + '\n';
    page.lines.push({ start, end: start + text.length, x, y, width, height });
  }
  add('2', 51, 36, 6);
  add('The ocean', 70, 36, 55);
  add('2', 51, 68, 6);
  add('The ocean', 70, 68, 55);
  add('currents', 51, 81, 51);
  add('2.1', 51, 144, 12);
  add('The ocean', 73, 144, 55);
  add('floor', 51, 157, 33);
  for (const y of [67, 80, 93, 106, 119, 143, 156, 169, 182]) {
    add('The crew continued the survey from the boat.', 159, y, 295, 10);
  }
  return page;
}

describe('Numbered PDF headings beside indented prose (#642, #651)', () => {
  it('keeps a wide decimal heading even when its text repeats the running head', () => {
    const pages = [21, 22, 23].map(n => {
      const p: PdfPage = { label: '', width: 531, height: 666, lines: [], text: '' };
      function line(text: string, x: number, y: number, width: number, height: number) {
        const start = p.text.length;
        p.text += text + '\n';
        p.lines.push({ x, y, width, height, start, end: start + text.length });
      }
      line(n + 'Chapter 3', 57, 25, 173, 11);
      line('Weather over the ocean', 239, 25, 110, 11);
      if (n === 21) {
        line('3.2', 57, 51, 24, 14);
        line('Weather over the ocean', 93, 51, 255, 14);
      }
      line('Storms are coming.', 93, 101, 135, 12);
      return p;
    });
    const source = { pages, outline: [{ title: '3.2\tWeather over the ocean', page: 0, depth: 0 }] };
    const layout = buildPdfLayout(source);
    expect(selectionOrder(source).map(r => r.length)).toEqual([3, 1, 1]);
    expect(layout.blocks[0]).toMatchObject({ role: 'heading', text: '3.2 Weather over the ocean' });
  });

  it('skips a publication footer with a page count and DOI but keeps a URL by itself', () => {
    const data = chapter();
    function line(text: string, x: number, y: number, width: number) {
      const start = data.text.length;
      data.text += text + '\n';
      data.lines.push({ x, y, width, height: 7, start, end: start + text.length });
      return start;
    }
    const url = line('www.example.org/start', 40, 652, 90);
    const footer = line('Review 12.', 40, 681, 90);
    line('www.example.org', 201, 681, 80);
    line('1of2', 441, 681, 28);
    line('https://doi.org/10.1000/example', 40, 691, 150);
    const layout = buildPdfLayout({ pages: [data, chapter()], outline: [] });
    expect(pdfHit(layout, 0, url)).not.toBeNull();
    expect(pdfHit(layout, 0, footer)).toBeNull();
    expect(selectionOrder(layout.source)[0].every(r => r.start < footer)).toBe(true);
  });

  it('retains the first line below a running head and places each heading at its paragraph', () => {
    const data = chapter();
    const second = chapter();
    second.text = second.text.replaceAll('crew', 'team');
    const source = { pages: [data, second], outline: [
      { title: '2 The ocean currents', page: 0, depth: 0, y: 62 },
      { title: '2.1 The ocean floor', page: 0, depth: 1, y: 138 },
    ] };
    const layout = buildPdfLayout(source);
    const starts = [2, 3, 4, 8, 9, 10, 11, 12, 5, 6, 7, 13, 14, 15, 16].map(i => data.lines[i].start);
    expect(selectionOrder(source)[0].map(r => r.start)).toEqual(starts);
    expect(layout.runs.flat().filter(r => !r.page).map(r => r.start)).toEqual(starts);
    expect(pdfHit(layout, 0, data.lines[0].start)).toBeNull();
    expect(pdfHit(layout, 0, data.lines[1].start)).toBeNull();
    for (const [i, entry] of source.outline.entries()) {
      expect(layout.blocks[layout.anchors.get('h' + i)!]).toMatchObject({ role: 'heading', text: entry.title });
    }
  });

  it('keeps an unrelated sidebar together without a matching outline heading', () => {
    const data = chapter();
    const source = { pages: [data], outline: [{ title: '2.1 A different title', page: 0, depth: 1 }] };
    const starts = selectionOrder(source)[0].map(r => r.start);
    expect(starts.indexOf(data.lines[7].start)).toBeLessThan(starts.indexOf(data.lines[8].start));
    expect(starts).toContain(data.lines[7].start);
  });

  it('leaves a running title above the body silent even when it repeats the section label', () => {
    const data = chapter();
    const source = { pages: [data, chapter()], outline: [
      { title: '2 The ocean', page: 0, depth: 0, y: 62 },
    ] };
    const order = selectionOrder(source)[0];
    expect(order[0].start).toBe(data.lines[2].start);
    expect(order[1].start).toBe(data.lines[3].start);
    expect(pdfHit(buildPdfLayout(source), 0, data.lines[1].start)).toBeNull();
  });

  it('matches a printed trademark without changing the title text or confusing section numbers', () => {
    const data = chapter();
    data.text = data.text.replaceAll('The ocean', 'Currents™');
    const source = { pages: [data], outline: [
      { title: '2 Currents currents', page: 0, depth: 0, y: 62 },
      { title: '2.1 Currents floor', page: 0, depth: 1, y: 138 },
    ] };
    const layout = buildPdfLayout(source);
    expect(layout.blocks[layout.anchors.get('h0')!].text).toBe('2 Currents™ currents');
    expect(layout.blocks[layout.anchors.get('h1')!].text).toBe('2.1 Currents™ floor');
    expect(pdfHit(layout, 0, data.lines[6].end - 1)?.block).toBe(layout.anchors.get('h1'));
  });
});
