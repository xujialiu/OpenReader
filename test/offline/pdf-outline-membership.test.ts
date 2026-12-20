import { expect, it } from 'vitest';
import { downloadedRows } from '../../src/app/download-rows';
import { pdfNavigation } from '../../src/app/pdf-navigation';
import { segmentDocument } from '../../src/app/segment';
import { contentsOf } from '../../src/core/document/contents';
import type { PdfOutline } from '../../src/core/document/pdf';
import { buildPdfLayout, pdfRanges } from '../../src/core/document/pdf-layout';
import { descendants } from '../../src/offline/model';
import { pdfPlan } from '../../src/offline/pdf-plan';

function report(texts: string[], outline: PdfOutline[]) {
  const layout = buildPdfLayout({
    outline,
    pages: texts.map(text => ({
      text, label: '', width: 510, height: 730,
      lines: text ? [{ start: 0, end: text.length, x: 60, y: 100, width: 240, height: 12 }] : [],
    })),
  });
  const { chapters } = pdfPlan(layout, pdfRanges);
  const { rows } = contentsOf(pdfNavigation(layout.source), ['document.pdf']);
  const reading = segmentDocument(layout.blocks, layout.language).filter(u => u.speakable).map(u => u.text);
  return { layout, chapters, rows, reading };
}

it.each(['silent', 'missing', 'invalid'] as const)(
  'keeps siblings independent when their parent is %s, including repeated labels (#672)', kind => {
    const outline = [
      { title: 'Volume', page: 0, depth: 0 },
      { title: 'References', page: kind === 'invalid' ? 99 : 1, depth: 1 },
      { title: 'Appendix', page: 2, depth: 2 },
      { title: 'Examples', page: 3, depth: 3 },
      { title: 'Appendix', page: 4, depth: 2 },
      { title: 'Closing', page: 5, depth: 1 },
      { title: 'Afterword', page: 6, depth: 0 },
    ];
    if (kind === 'missing') outline.splice(1, 1);
    const { chapters, rows, reading } = report([
      'Volume', 'References', 'Appendix', 'Examples', 'Appendix', 'Closing', 'Afterword',
    ], outline);
    const [volume, first, examples, second, closing, afterword] = chapters;
    expect(chapters.flatMap(c => c.texts)).toEqual(reading);
    expect(descendants(chapters, first.id)).toEqual([first, examples]);
    expect(descendants(chapters, volume.id)).toEqual([volume, first, examples, second, closing]);
    expect(second).toMatchObject({ parent: volume.id, depth: 1 });
    expect(afterword).toMatchObject({ parent: null, depth: 0 });
    const saved = new Map([first, examples].map(c => [c.id, { id: c.id, count: 1, complete: true }]));
    const checked = downloadedRows(rows, chapters, saved);
    expect([...checked].map(i => rows[i].id)).toEqual([first.fragment, examples.fragment]);
  },
);

it('covers an outline targeting blank versos, with unlisted opening and closing text (#639)', () => {
  const { chapters, reading, layout } = report([
    'Before the journey.', '', 'Arrival', 'Rain falls.', '', 'Departure', 'After the journey.', '',
  ], [
    { title: 'Arrival', page: 1, depth: 0 },
    { title: 'Departure', page: 4, depth: 0 },
    { title: 'End paper', page: 7, depth: 0 },
  ]);
  expect(chapters.map(c => [c.fragment, c.texts.join(' ')])).toEqual([
    ['', 'Before the journey.'],
    ['h0', 'Arrival Rain falls.'],
    ['h1', 'Departure After the journey.'],
  ]);
  expect(chapters.flatMap(c => c.texts)).toEqual(reading);
  const fallback = pdfPlan({ ...layout, source: { ...layout.source, outline: [] } }, pdfRanges);
  expect(fallback.chapters.map(c => c.texts.length)).toEqual([1, 0, 1, 1, 0, 1, 1, 0]);
});

it('keeps a missing first level from nesting the rest of a paper under its first subsection (#672)', () => {
  const titles = ['Report', 'Overview', 'North', 'South', 'Summary'];
  const depths = [1, 2, 3, 3, 2];
  const { chapters } = report(titles, titles.map((title, page) => ({ title, page, depth: depths[page] })));
  expect(chapters.map(c => c.depth)).toEqual([0, 1, 2, 2, 1]);
  expect(descendants(chapters, chapters[1].id).map(c => c.title)).toEqual(['Overview', 'North', 'South']);
});
