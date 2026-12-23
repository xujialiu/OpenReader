import { describe, expect, it } from 'vitest';

import type { PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder } from '../../../src/core/document/pdf-passage';

type Row = [text: string, x: number, y: number, width: number, height?: number];

function paper(rows: Row[], width = 600) {
  const page: PdfPage = { text: '', width, height: 800, label: '1', lines: [] };
  for (const [text, x, y, width, height = 10] of rows) {
    const start = page.text.length;
    page.text += text + '\n';
    page.lines.push({ start, end: start + text.length, x, y, width, height });
  }
  return { outline: [], pages: [page] };
}

function checkOrders(rows: Row[], order: number[], width?: number, silent: number[] = []) {
  const source = paper(rows, width);
  const expected = order.map(i => {
    const { start, end } = source.pages[0].lines[i];
    return { page: 0, start, end };
  });
  const layout = buildPdfLayout(source);
  const reading = layout.blocks.flatMap(({ text }, block) => pdfRanges(layout, block, 0, text.length));
  expect(reading).toEqual(expected.filter((_, i) => !silent.includes(order[i])));
  expect(selectionOrder(source)[0]).toEqual(expected);
  for (const [block, runs] of layout.runs.entries()) {
    for (const { page, start, end, offset } of runs) {
      expect(pdfHit(layout, page, start)).toEqual({ block, offset });
      expect(pdfHit(layout, page, end - 1)).toEqual({ block, offset: offset + end - start - 1 });
    }
  }
}

describe('Printed PDF line fragments (#644)', () => {
  it('keeps each glossary term with its definition even when definitions start at different margins', () => {
    checkOrders([
      ['Harbour lights', 60, 100, 91, 14], ['Lights marking the entrance.', 156, 100, 265, 14],
      ['Cloud cover', 60, 121, 72, 14], ['The fraction of sky under clouds.', 137, 121, 268, 14],
      ['Mist', 60, 142, 31, 14], ['Tiny drops suspended above the land.', 96, 142, 332, 14],
      ['The next paragraph.', 60, 163, 372, 14],
    ], [0, 1, 2, 3, 4, 5, 6], 486);
  });

  it('does not turn a fragmented byline beside a sidebar into three columns', () => {
    const rows: Row[] = [];
    for (const y of [100, 114, 128]) {
      rows.push(['The same phrase.', 42, y, 120], ['The same phrase.', 215, y, 110],
        ['Avery and', 325.5, y, 98], ['the team.', 424, y, 120]);
    }
    checkOrders(rows, [0, 4, 8, 1, 2, 3, 5, 6, 7, 9, 10, 11]);
  });

  it('retains separate lines on opposite sides of a narrow gutter', () => {
    checkOrders([
      ['Same line.', 60, 100, 240], ['Same line.', 312, 100, 240],
      ['Next line.', 60, 112, 240], ['Next line.', 312, 112, 240],
    ], [0, 2, 1, 3]);
  });
});

describe('Adjacent figure captions (#667)', () => {
  it('finishes each caption before the next one and resumes the ordinary columns below', () => {
    const rows: Row[] = [
      ['Fig. 1. West bank', 48, 308, 165, 7], ['Fig. 2. River', 219, 308, 174, 7],
      ['Fig. 3. East bank', 399, 308, 165, 7], ['in the morning.', 48, 317, 155, 7],
      ['at midday.', 219, 317, 160, 7], ['in the evening.', 399, 317, 140, 7],
      ['Table 1. Daily readings.', 48, 340, 516, 7],
      ['The walk began.', 48, 390, 252], ['At last.', 312, 390, 252],
      ['We continued.', 48, 402, 252], ['We arrived.', 312, 402, 252],
    ];
    checkOrders(rows, [0, 3, 1, 4, 2, 5, 6, 7, 9, 8, 10], 612, [0, 1, 2, 3, 4, 5, 6]);
  });

  it('retains ordinary columns when one figure is mentioned beside another', () => {
    checkOrders([
      ['Fig. 1. The first view.', 48, 308, 252], ['Fig. 2. The second view.', 312, 308, 252],
      ['Earlier conditions.', 48, 320, 252], ['Later conditions.', 312, 320, 252],
    ], [0, 2, 1, 3], 612, [0, 1]);
  });
});

describe('Narrow left sidebar beside two PDF text columns (#659)', () => {
  const rows: Row[] = [
    ['A title across the two main columns', 146, 52, 340, 22],
    ['A short byline', 146, 84, 153, 14],
    ['Background.', 146, 128, 170], ['The valley.', 356, 128, 198],
    ['The survey.', 146, 140, 196], ['A short inset.', 372, 140, 167],
    ['The results.', 146, 152, 191], ['The marshes.', 356, 152, 198],
    ['The conclusion.', 146, 164, 194], ['The coast.', 356, 164, 198],
  ];

  it('reads the title first and keeps the sidebar out of the abstract', () => {
    checkOrders([...rows,
      ['First note.', 42, 127, 85, 9], ['Another note.', 42, 137, 90, 9],
      ['Further details.', 42, 147, 84, 9], ['Last word.', 42, 157, 76, 9],
    ], [0, 1, 10, 11, 12, 13, 2, 4, 6, 8, 3, 5, 7, 9]);
  });

  it('keeps a taller byline above a sidebar beginning in smaller print', () => {
    checkOrders([rows[0], ['A short byline', 146, 98, 175, 17], ...rows.slice(2),
      ['First note.', 42, 130, 85, 9], ['Another note.', 42, 140, 90, 9],
      ['Further details.', 42, 150, 84, 9], ['Last word.', 42, 160, 76, 9],
    ], [0, 1, 10, 11, 12, 13, 2, 4, 6, 8, 3, 5, 7, 9]);
  });

  it('leaves an isolated heading at the start of its paragraph', () => {
    checkOrders([...rows, ['Findings', 42, 152, 85, 9]],
      [0, 1, 2, 4, 10, 6, 8, 3, 5, 7, 9]);
  });

  it('keeps a right-hand sidebar out of words wrapping within the second column', () => {
    const source = paper([
      ['A wide opening title', 42, 60, 420, 22],
      ['First line.', 42, 150, 214], ['The trans-', 268, 150, 214],
      ['Contact us.', 492, 150, 58, 8], ['Office hours.', 492, 158, 65, 8],
      ['Next line.', 42, 162, 214], ['port service.', 268, 162, 214],
      ['Weekdays.', 492, 166, 66, 8], ['Open daily.', 492, 174, 63, 8],
      ['Last line.', 42, 174, 214], ['The train.', 268, 174, 214],
    ]);
    const layout = buildPdfLayout(source);
    expect(layout.blocks.map(b => b.text).join(' ')).toContain('The transport service.');
    expect(selectionOrder(source)[0].map(r => source.pages[0].lines.findIndex(l => l.start === r.start)))
      .toEqual([0, 1, 5, 9, 2, 6, 10, 3, 4, 7, 8]);
  });

  it('finishes a right-aligned left sidebar separately from the wide abstract beside it', () => {
    checkOrders([
      ['The long title.', 176, 80, 330, 20], ['The authors.', 176, 110, 290],
      ['The opening.', 176, 160, 374], ['The next line.', 176, 174, 374],
      ['The survey.', 176, 188, 374], ['The findings.', 176, 202, 374],
      ['The conclusion.', 176, 216, 374], ['A final word.', 176, 230, 374],
      ['Edited by', 121, 186, 38, 7], ['J. Brown', 90, 196, 69, 7],
      ['The team.', 75, 206, 84, 7], ['Last year.', 99, 216, 60, 7],
    ], [0, 1, 8, 9, 10, 11, 2, 3, 4, 5, 6, 7]);
  });
});

describe('Column changes below floats and abstracts (#655)', () => {
  const body: Row[] = [
    ['The first part.', 40, 220, 255], ['A later part.', 306, 220, 255],
    ['The footpath.', 40, 232, 255], ['The valley.', 306, 232, 255],
    ['An open field.', 40, 244, 255], ['The cabin.', 306, 244, 255],
  ];

  it('restarts both columns below an asymmetric abstract across three lines of leading', () => {
    checkOrders([
      ['History.', 40, 130, 130], ['The opening.', 217, 130, 343],
      ['Dates.', 40, 142, 130], ['The details.', 217, 142, 343],
      ['Sources.', 40, 154, 130], ['The findings.', 217, 154, 343],
      ['A summary.', 217, 166, 343], ['Further results.', 217, 178, 343],
      ['The conclusion.', 217, 190, 343],
      ...body,
    ], [0, 2, 4, 1, 3, 5, 6, 7, 8, 9, 11, 13, 10, 12, 14]);
  });

  it('does not let an offset figure label narrow the gutter below a wide caption', () => {
    checkOrders([
      ['West.', 50, 90, 60], ['Eastern boundary.', 289, 90, 102],
      ['Figure 2. A panorama.', 40, 180, 520],
      ...body,
    ], [0, 1, 2, 3, 5, 7, 4, 6, 8], 600, [2]);
  });

  it('finishes a side caption before even a short pair of columns below the figure', () => {
    checkOrders([
      ['North.', 40, 70, 22],
      ['Figure 1. The view of', 390, 100, 132], ['the trees and', 390, 112, 132],
      ['a distant path under', 390, 124, 132], ['the sky.', 390, 136, 132],
      ...body,
    ], [0, 1, 2, 3, 4, 5, 7, 9, 6, 8, 10], 600, [1, 2, 3, 4]);
  });

  it('continues down each column across a paragraph gap with unchanged margins', () => {
    checkOrders([...body, ...body.map(([text, x, y, w]): Row => [text, x, y + 60, w])],
      [0, 2, 4, 6, 8, 10, 1, 3, 5, 7, 9, 11]);
  });
});

describe('Marginal headings above a two-column bibliography (#651)', () => {
  const entries: Row[] = [
    ['1. The valley. 2012.', 50, 260, 192, 8], ['4. The canal. 2017.', 262, 260, 192, 8],
    ['2. The gorge. 2013.', 50, 270, 192, 8], ['5. The hill. 2018.', 262, 270, 192, 8],
    ['3. The field. 2014.', 50, 280, 192, 8], ['6. The lake. 2019.', 262, 280, 192, 8],
  ];

  function checkSection(body: Row[], order: number[], rightStartsEarly = false) {
    const lower = entries.slice();
    if (rightStartsEarly) lower.splice(1, 0, ['A continuation.', 272, 237, 182, 8]);
    const rows: Row[] = [...body, ['References', 50, 240, 64, 11], ...lower];
    const source = paper(rows, 505);
    const layout = buildPdfLayout(source);
    const ids = (ranges: { start: number }[]) =>
      ranges.map(r => source.pages[0].lines.findIndex(line => line.start === r.start));
    const refs = rightStartsEarly ? [0, 3, 5, 1, 2, 4, 6] : [0, 2, 4, 1, 3, 5];
    expect(ids(selectionOrder(source)[0])).toEqual([
      ...order, body.length, ...refs.map(i => body.length + 1 + i),
    ]);
    expect(ids(layout.runs.flat())).toEqual(order);
  }

  it('keeps left-margin headings between the indented paragraphs that surround them', () => {
    checkSection([
      ['An opening paragraph.', 159, 100, 295], ['Its last line.', 159, 112, 143],
      ['Summary', 51, 140, 71], ['Our findings.', 159, 140, 295],
      ['Acknowledgments', 51, 168, 89], ['A thank you.', 159, 190, 295],
      ['Additional thanks.', 159, 202, 242], ['More thanks.', 159, 214, 120],
    ], [0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('finishes both upper columns before a separate smaller bibliography with the same gutter', () => {
    checkSection([
      ['The research team.', 50, 180, 192], ['Additional data.', 262, 180, 192],
      ['The work was local.', 50, 192, 192], ['The study area.', 262, 192, 192],
      ['Thanks.', 50, 204, 92], ['The maps are public.', 262, 204, 172],
    ], [0, 2, 4, 1, 3, 5], true);
  });

  it('retains a real overlapping stack in a narrow left sidebar', () => {
    checkOrders([
      ['Project notes.', 52, 110, 96], ['The river.', 166, 110, 390],
      ['How to cite.', 52, 122, 90], ['A report.', 166, 122, 340],
      ['First edition.', 52, 134, 96], ['A summary.', 166, 134, 390],
    ], [0, 2, 4, 1, 3, 5], 505);
  });

  it('leaves a continuing right column alone when References starts within the left one', () => {
    const source = paper([
      ['The last result.', 50, 210, 192], ['Second entry continued.', 262, 210, 192, 8],
      ['Further remarks.', 50, 222, 192], ['The journal.', 262, 220, 168, 8],
      ['References', 50, 240, 64, 11], ['Another source.', 262, 232, 192, 8],
      ...entries,
    ], 505);
    expect(selectionOrder(source)[0].map(r => source.pages[0].lines.findIndex(l => l.start === r.start)))
      .toEqual([0, 2, 4, 6, 8, 10, 1, 3, 5, 7, 9, 11]);
  });
});

describe('Hanging numbers in PDF Selection Order (#648)', () => {
  it('keeps unpunctuated labels at the start of the right column with their entries', () => {
    checkOrders([
      ['The orchard paths.', 52, 200, 228], ['14', 307, 200, 7], ['The southern track.', 319, 200, 208],
      ['Paths beside the river.', 52, 210, 199], ['The old ford.', 319, 210, 145],
      ['The eastern ridge.', 52, 220, 225], ['15', 307, 220, 7], ['The northern trail.', 319, 220, 222],
      ['A map of the lake.', 52, 230, 210], ['The wooded hills.', 319, 230, 178],
    ], [0, 3, 5, 8, 1, 2, 4, 6, 7, 9]);
  });

  it('does not shift the margin for an isolated measurement at the end of a line', () => {
    checkOrders([
      ['This trail measures', 52, 200, 248], ['12', 302, 200, 9], ['The other trail.', 319, 200, 208],
      ['miles from the lake.', 52, 212, 227], ['Further north.', 319, 212, 205],
    ], [0, 1, 3, 2, 4]);
  });

  it('keeps short index terms with the indented entries below them', () => {
    const rows: Row[] = [];
    for (const y of [120, 144, 168]) {
      rows.push(['Mountain walks.', 60, y, 144], ['Coast.', 252, y, 30],
        ['North ridge.', 68, y + 12, 124], ['Hiking in the dunes.', 260, y + 12, 134]);
    }
    checkOrders(rows, [0, 2, 4, 6, 8, 10, 1, 3, 5, 7, 9, 11], 486);
  });

  it('includes the wider hanging indent of numbered Contents entries', () => {
    const rows: Row[] = [];
    for (const y of [120, 156, 192]) {
      rows.push(['Mountain walks.', 54, y, 238], ['112.', 312, y, 18], ['A long walk.', 336, y, 190],
        ['The old pass.', 78, y + 12, 212], ['Details of the route.', 336, y + 12, 178],
        ['The new pass.', 78, y + 24, 210], ['Alternative routes.', 336, y + 24, 160]);
    }
    checkOrders(rows, [0, 3, 5, 7, 10, 12, 14, 17, 19, 1, 2, 4, 6, 8, 9, 11, 13, 15, 16, 18, 20], 612);
  });

  it('keeps the outer column intact when most of it wraps around portraits', () => {
    const rows: Row[] = [];
    for (let i = 0; i < 8; i++) {
      const x = i < 2 || i === 7 ? 312 : 394;
      rows.push(['The earlier account.', 49, 120 + i * 10, 251, 8],
        ['An illustrated account.', x, 120 + i * 10, 563 - x, 8]);
    }
    checkOrders(rows, [0, 2, 4, 6, 8, 10, 12, 14, 1, 3, 5, 7, 9, 11, 13, 15], 612);
  });
});
