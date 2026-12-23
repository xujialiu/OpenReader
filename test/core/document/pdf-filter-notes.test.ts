import { describe, expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder, selectionText } from '../../../src/core/document/pdf-passage';
import { pdfPlan } from '../../../src/offline/pdf-plan';

type Row = [string, number, number?, number?, number?];

function page(...rows: Row[]): PdfPage {
  const p: PdfPage = { width: 600, height: 800, label: '', text: '', lines: [] };
  for (const [text, y, x = 45, width = 440, height = 12] of rows) {
    const start = p.text.length;
    p.text += text + '\n';
    p.lines.push({ start, end: start + text.length, x, y, width, height });
  }
  return p;
}

describe('PDF notes and numbered prose (#660)', () => {
  it('keeps repeated detached note numbers selectable without reading the notes', () => {
    const pages = ['Red', 'Blue'].map(colour => page(
      ['The day began.', 150], ['We stopped for lunch.', 200], ['The tide rose.', 300],
      ['We followed the path.', 490], ['We looked back.', 680],
      ['2.', 725, 45, 9, 9], [colour + ' is the colour', 725, 65, 200, 9],
      ['of our team.', 738, 65, 100, 9],
    ));
    const source = { pages, outline: [] };
    const layout = buildPdfLayout(source);
    for (const [i, p] of pages.entries()) {
      expect(selectionText(source, selectionOrder(source)[i])).toContain('2.\n' + (i ? 'Blue' : 'Red'));
      for (const line of p.lines.slice(-3)) expect(pdfHit(layout, i, line.start)).toBeNull();
      expect(pdfHit(layout, i, p.lines[4].start)).not.toBeNull();
    }
  });

  it('keeps lower list items when taller lines inflate the median and a real note follows', () => {
    const p = page(
      ['Equipment', 130], ['The bag contained several items.', 300],
      ['We made a list.', 485], ['8. The first 3 kg of supplies', 528],
      ['9. The next item, a jacket', 546], ['for a wet day.', 561, 60, 150, 10],
      ['10. An extra 5 kg of fuel', 577, 39, 200, 10], ['for the way home.', 592, 60, 180, 10],
      ['11. Gloves.', 608, 39, 80, 10], ['12. A map.', 626],
      ['13. A box.', 642], ['14. A spare compass.', 658],
      ['1. A separate footnote.', 724, 45, 220, 9],
    );
    const layout = buildPdfLayout({ pages: [p], outline: [] });
    for (const line of p.lines.slice(0, -1)) expect(pdfHit(layout, 0, line.start)).not.toBeNull();
    expect(pdfHit(layout, 0, p.text.indexOf('separate'))).toBeNull();
  });

  it('skips the rest of a caption when a number begins a separate range on its baseline', () => {
    const p = page(
      ['Results', 120], ['Here are our findings.', 140], ['We ran the study twice.', 220],
      ['Figure 1. The number of', 690, 45, 220, 10],
      ['visitors (n =', 703, 45, 70, 10], ['203) who chose blue.', 703, 118, 120, 10],
    );
    const layout = buildPdfLayout({ pages: [p], outline: [] });
    expect(layout.blocks.at(-1)?.text).toBe('We ran the study twice.');
    expect(pdfHit(layout, 0, p.text.indexOf('203'))).toBeNull();
    expect(selectionOrder(layout.source)[0]).toHaveLength(p.lines.length);
  });

  it('keeps wrapped amounts, dates and units with their numbered item', () => {
    const p = page(
      ['Earlier observations.', 160], ['Measurements', 180], ['Record each value.', 225],
      ['1. We measured a further', 557], ['5 kg.', 572, 63, 40, 10],
      ['2. We left on', 590], ['12 May 2024.', 607, 63, 88, 10],
      ['3. We walked for', 623], ['5 min.', 638, 63, 50, 10],
    );
    const layout = buildPdfLayout({ pages: [p], outline: [] });
    for (const line of p.lines) expect(pdfHit(layout, 0, line.start)).not.toBeNull();
  });

  it('resumes a numbered list after a small data grid', () => {
    const p = page(
      ['Equipment', 120], ['Here are the counts.', 310],
      ['6. Count each item.', 480],
      ['Pens', 510, 45, 100], ['12', 510, 172, 20],
      ['Books', 530, 45, 100], ['18', 530, 172, 20],
      ['7. Continue counting.', 565, 45, 220, 10], ['8. Stop here.', 580],
    );
    const layout = buildPdfLayout({ pages: [p], outline: [] });
    expect(pdfHit(layout, 0, p.text.indexOf('Continue'))).not.toBeNull();
  });

  it('keeps a linked note and its wrapped continuation out of the body even at full height', () => {
    const p = page(
      ['The entry changed.2', 280], ['Our review ends.', 615],
      ['2.', 700, 45, 10], ['See the full report at', 700, 67, 150],
      ['https://example.org/report', 715, 67, 160],
    );
    const layout = buildPdfLayout({ pages: [p], outline: [] });
    expect(pdfHit(layout, 0, p.text.indexOf('See'))).toBeNull();
    expect(pdfHit(layout, 0, p.text.indexOf('https'))).toBeNull();
  });

  it('leaves an ordinary split number beside full-size prose in Reading', () => {
    const p = page(['We travelled.', 160], ['1.', 660, 45, 10], ['Visit the harbour.', 660, 65, 140]);
    const layout = buildPdfLayout({ pages: [p], outline: [] });
    expect(pdfHit(layout, 0, p.text.indexOf('Visit'))).not.toBeNull();
  });

  it.each(['separate', 'inline'])('keeps linked instructions with the next number %s', kind => {
    const second: Row[] = kind === 'inline' ? [['2. Download your report.', 675, 45, 138]] : [
      ['2.', 675, 45, 10], ['Download your report.', 675, 65, 118],
    ];
    const p = page(
      ['Prepare your account.', 100], ['Follow these steps.', 620],
      ['1.', 660, 45, 10], ['Visit https://example.org and sign in.', 660, 65, 210],
      ...second,
      ['3.', 690, 45, 10], ['Read your results.', 690, 65, 104],
    );
    const source = { pages: [p], outline: [], language: 'en' };
    const layout = buildPdfLayout(source);
    const steps = '1. Visit https://example.org and sign in. 2. Download your report. 3. Read your results.';
    expect(layout.blocks.map(b => b.text).join(' ')).toContain(steps);
    expect(pdfPlan(layout, pdfRanges).chapters[0].texts.join(' ')).toContain(steps);
    for (const line of p.lines) expect(pdfHit(layout, 0, line.start)).not.toBeNull();
    expect(selectionText(source, selectionOrder(source)[0])).toBe(p.text.trim());
  });

  it.each(['isolated', 'small', 'callout'])('keeps a linked footnote silent with %s evidence', kind => {
    const height = kind === 'small' ? 9 : 12;
    const paired: Row[] = kind === 'isolated' ? [] : [
      ['2.', 675, 45, 10], ['A second source.', 675, 65, 90, height],
    ];
    const p = page(
      ['The project began.', 100], ['We watched.', 160], ['We waited.', 220], ['A year passed.', 300],
      [kind === 'callout' ? 'The imprint changed.1' : 'The imprint changed.', 450],
      ['1.', 660, 45, 10], ['See https://example.org for details.', 660, 65, 200, height],
      ...paired,
    );
    const layout = buildPdfLayout({ pages: [p], outline: [] });
    for (const line of p.lines.slice(5)) expect(pdfHit(layout, 0, line.start)).toBeNull();
  });

  it.each(['7', '8', '9'])('checks measured call %s against the linked notes as a group', call => {
    const p = page(
      ['The first tool7 was useful.', 130], ['The other tool8 was smaller.', 210],
      ['The results9 follow.', 625], ['7.', 710, 45, 10], ['https://example.org/a', 710, 65, 100],
      ['8.', 725, 45, 10], ['https://example.org/b', 725, 65, 100],
    );
    const at = p.text.indexOf(call);
    p.lines[Number(call) - 7].citations = [{ start: at, end: at + 1 }];
    const source = { pages: [p], outline: [] };
    const layout = buildPdfLayout(source);
    const audible = call === '9';
    for (const line of p.lines.slice(3)) expect(!!pdfHit(layout, 0, line.start)).toBe(audible);
    expect(pdfPlan(layout, pdfRanges).chapters[0].texts.join(' ').includes('https')).toBe(audible);
    expect(pdfHit(layout, 0, p.lines[2].start)).not.toBeNull();
    expect(selectionOrder(source)[0].map(r => r.start)).toEqual(p.lines.map(l => l.start));
  });

  it('keeps a count and the measurements that follow when tall rows inflate the median', () => {
    const p = page(
      ...Array.from({ length: 6 }, (_, i): Row => ['Readings for group ' + i, 100 + i * 32, 85, 275, 18]),
      ['21 out of the 30 samples had missing values.', 670, 62, 460, 13],
      ['The first estimate was 3.5, and the next was 8.1.', 686, 45, 477, 13],
      ['The remaining counts were 1,200 and 7,', 702, 45, 477, 13],
      ['as verified when the results arrived.', 718, 45, 430, 13],
      ['2. A note beneath the review.', 758, 45, 200, 10],
    );
    const source = { pages: [p], outline: [] };
    const layout = buildPdfLayout(source);
    for (const line of p.lines.slice(6, 10)) expect(pdfHit(layout, 0, line.start)).not.toBeNull();
    expect(pdfHit(layout, 0, p.lines[10].start)).toBeNull();
    const prose = p.text.split('\n').slice(6, 10).join(' ');
    expect(pdfPlan(layout, pdfRanges).chapters[0].texts.join(' ')).toContain(prose);
    expect(selectionOrder(source)[0].map(r => r.start)).toEqual(p.lines.map(l => l.start));
  });

  it.each([true, false])('checks overlapping formula boxes against a measured note call (%s)', called => {
    const p = page(
      ['The first result1 is below.', 120], ['The second result follows.', 160],
      ['We looked again.', 310], ['The counts rose.', 470], ['The proof ends.', 640],
      ['1The value is defined by F(x) =', 700, 61, 181, 36],
      ['with x greater than zero.', 700, 45, 197, 39],
      ['n', 700, 251, 4, 36], ['0 f(t). The sum is taken over all integers', 708, 248, 275, 10],
    );
    const at = p.text.indexOf('1');
    if (called) p.lines[0].citations = [{ start: at, end: at + 1 }];
    const source = { pages: [p], outline: [] };
    const layout = buildPdfLayout(source);
    expect(pdfHit(layout, 0, p.lines[4].start)).not.toBeNull();
    for (const line of p.lines.slice(5, called ? 9 : 8)) expect(!!pdfHit(layout, 0, line.start)).toBe(!called);
    expect(pdfPlan(layout, pdfRanges).chapters[0].texts.join(' ').includes('defined')).toBe(!called);
    const ordered = selectionOrder(source)[0];
    for (const line of p.lines) expect(ordered.some(r => r.start === line.start)).toBe(true);
  });
});
