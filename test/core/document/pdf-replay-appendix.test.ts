import { expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder } from '../../../src/core/document/pdf-passage';
import { pdfPlan } from '../../../src/offline/pdf-plan';

function appendix(captioned: boolean) {
  const page: PdfPage = { label: '1', width: 600, height: 800, text: '', lines: [] };
  function add(text: string, x: number, y: number, width: number, height = 9) {
    const start = page.text.length;
    page.text += text + '\n';
    page.lines.push({ x, y, width, height, start, end: start + text.length });
  }
  add('The team recorded two sets of observations.', 59, 110, 477, 11);
  for (const [x, count] of [[76, 5], [314, 9]]) {
    for (let i = 0; i < count; i++) {
      const width = i % 2 ? 30 : 22;
      add(i ? 'Shore' : 'Term', x + 58 - width, 150 + i * 12, width);
      add(i ? 'The edge of a lake' : 'Meaning', x + 74, 150 + i * 12, 120);
    }
    const title = captioned ? 'Table C.' + (count === 5 ? 1 : 2) + ': ' : '';
    add(title + 'Terms from the water-', x, 162 + count * 12, 240, 11);
    add('front survey.', x, 176 + count * 12, 153, 10);
  }
  return { pages: [page], outline: [] };
}

it('keeps adjacent appendix tables in their own rows before both captions (#723)', () => {
  const data = appendix(true);
  const layout = buildPdfLayout(data);
  const text = layout.blocks.map(b => b.text).join(' ');
  expect(text).toBe('The team recorded two sets of observations. Table C.1: Terms from the waterfront survey. Table C.2: Terms from the waterfront survey.');
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts.join(' ')).toBe(text);
  expect(selectionOrder(data)[0].map(r => r.start)).toEqual(data.pages[0].lines.map(l => l.start));
  expect(pdfHit(layout, 0, data.pages[0].lines[3].start)).toBeNull();
});

it('retains the same aligned terms without a numbered table caption', () => {
  const data = appendix(false);
  const layout = buildPdfLayout(data);
  expect(pdfHit(layout, 0, data.pages[0].lines[3].start)).not.toBeNull();
  expect(layout.blocks.some(b => b.text.includes('The edge of a lake'))).toBe(true);
});

function measurements(caption: string, panels: number) {
  const p: PdfPage = { label: '1', width: 600, height: 840, text: '', lines: [] };
  function add(text: string, x: number, y: number, width: number, height = 10) {
    const start = p.text.length;
    p.text += text + '\n';
    p.lines.push({ x, y, width, height, start, end: start + text.length });
  }
  add(caption, 60, 90, 476, 11);
  add('of wind.', 60, 106, 46, 11);
  for (let i = 0; i < panels; i++) {
    const y = 130 + i * 179;
    add('Trial ' + (i + 1), 270, y, 70);
    add('Daily height', 300, y + 20, 45);
    add('Location', 173, y + 34, 30);
    add('Percentile', 273, y + 35, 90);
    for (let j = 0; j < 3; j++) add((j + 1) * 25 + '%', 245 + j * 70, y + 48, 18, 12);
    for (let j = 0; j < 5; j++) {
      const top = y + 68 + j * 20;
      add(['North', 'East', 'West', 'South', 'Harbour'][j], 173, top, 38, 17);
      if (!j) add('0.12 ±0.01 0.23 ±0.02 0.34 ±0.03', 225, top, 196, 17);
      else for (let k = 0; k < 3; k++) add('0.45 ±0.04', 225 + k * 70, top, 57, 17);
    }
  }
  add('21 out of the 30 days had usable measurements. The values ranged', 76, 700, 459, 13);
  add('from 3.5 to 8.1, with a mean of 4.5 ±0.5 throughout the survey.', 60, 716, 475, 13);
  add('The largest waves, at 8.1 and 7.9, were measured in autumn,', 60, 732, 475, 13);
  add('after a prolonged period of strong winds.', 60, 748, 410, 13);
  return { outline: [], pages: [p] };
}

it('keeps stacked appendix panels in physical rows between a wrapped caption and prose (#725)', () => {
  const source = measurements('Table B.4: Wave heights at different levels', 3);
  const p = source.pages[0];
  const layout = buildPdfLayout(source);
  const lines = p.text.trim().split('\n');
  const expected = [...lines.slice(0, 2), ...lines.slice(-4)].join(' ');
  expect(layout.blocks.map(b => b.text).join(' ')).toBe(expected);
  expect(pdfPlan(layout, pdfRanges).chapters[0].texts.join(' ')).toBe(expected);
  expect(selectionOrder(source)[0].map(r => r.start)).toEqual(p.lines.map(l => l.start));
  for (const [i, line] of p.lines.entries()) {
    expect(!!pdfHit(layout, 0, line.start)).toBe(i < 2 || i >= p.lines.length - 4);
  }
});

it('requires an appendix caption and repeated panels before removing measured runs', () => {
  for (const source of [measurements('The survey compares different levels', 3),
    measurements('Table B.4: Wave heights at different levels', 1)]) {
    const layout = buildPdfLayout(source);
    expect(pdfHit(layout, 0, source.pages[0].text.indexOf('0.12'))).not.toBeNull();
    expect(pdfHit(layout, 0, source.pages[0].text.indexOf('4.5 ±0.5'))).not.toBeNull();
  }
});
