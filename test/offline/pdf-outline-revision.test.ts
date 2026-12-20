import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildPdfLayout, pdfRanges } from '../../src/core/document/pdf-layout';
import { audioKey } from '../../src/offline/catalog-keys';
import type { NarrationPlan } from '../../src/offline/model';
import { pdfPlan, retainPdfChapterIds } from '../../src/offline/pdf-plan';
import { testCatalog } from './sqlite';

let folder: string;
let store: ReturnType<typeof testCatalog>;
async function open() {
  store = testCatalog({ path: join(folder, 'catalog.sqlite') });
  await store.catalog.initialize();
}
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'outline-revision-'));
  await open();
});
afterEach(() => {
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

function source(titles: string[], firstPage = 0) {
  const outline = titles.map((title, index) => ({
    title, depth: index === 2 ? 1 : 0, page: index === 0 ? firstPage : index,
  }));
  return {
    outline, language: 'en',
    pages: ['Introduction.', 'We watch the sunrise.', 'We watch the sunset.', ''].map(text => ({
      text, width: 500, height: 700, label: '',
      lines: text ? [{ x: 60, y: 100, height: 12, width: 300, start: 0, end: text.length }] : [],
    })),
  };
}
async function reopen(plan: NarrationPlan, replacing: boolean) {
  const prepared = plan.chapters.map(c => ({ ...c, keys: c.texts.map(audioKey) }));
  await store.catalog.saveSection('book', 0, prepared, { sections: plan.sections, replacing });
  store.close();
  await open();
  return (await store.catalog.plan('book'))!;
}

it.each([
  { variant: 'a padded namesake', labels: ['\0Day', 'Day', 'Day'], page: 0, fragment: 'h1' },
  { variant: 'an interior NUL', labels: ['Cover', 'Day\0light', 'Evening'], page: 0, fragment: 'h1' },
  { variant: 'a visible padded label', labels: ['Cover', '\0Day', 'Evening'], page: 0, fragment: 'h1' },
  { variant: 'an omitted empty label', labels: ['\0', 'Day', 'Evening'], page: 3, fragment: 'h0' },
  { variant: 'an omitted empty label and repeated title', labels: ['\0', 'Day', 'Day'], page: 3, fragment: 'h0' },
  { variant: 'a silent visible label', labels: ['Silent', 'Day', 'Day'], page: 3, fragment: 'h1' },
])('preserves the selected destination after Recheck with $variant (#670)', async ({ labels, page, fragment }) => {
  const old = source(labels, page);
  const prior = pdfPlan(buildPdfLayout(old), pdfRanges);
  prior.sections![0]!.pdfRevision = 6;
  if (page === 3) expect(prior.chapters.some(c => c.id === 'pdf:h0')).toBe(false);
  const saved = await reopen(prior, false);
  const outline = old.outline.map(entry => ({ ...entry, title: entry.title.replace(/^\0+|\0+$/gu, '') }))
    .filter(entry => entry.title);
  const layout = buildPdfLayout({ ...old, outline });
  const next = pdfPlan(layout, pdfRanges);
  retainPdfChapterIds(saved, next, outline);
  expect(next.chapters.find(c => c.id === 'pdf:h1')).toMatchObject({ fragment, texts: ['We watch the sunrise.'] });
  expect(next.chapters.find(c => c.id === 'pdf:h2')).toMatchObject({ parent: 'pdf:h1', texts: ['We watch the sunset.'] });
  const again = pdfPlan(layout, pdfRanges);
  retainPdfChapterIds(await reopen(next, true), again, outline);
  expect(again.chapters).toEqual(next.chapters);
});

it('does not grant a repeated heading permission when an omitted old entry makes its identity uncertain (#670)', async () => {
  // Either of two invisible entries could have been the padding-only one.
  // The saved plan alone knows that just h1 was spoken.
  const old = source(['\0', 'Day', 'Day'], 3);
  old.outline[2].page = 3;
  const prior = pdfPlan(buildPdfLayout(old), pdfRanges);
  prior.sections![0]!.pdfRevision = 6;
  const saved = await reopen(prior, false);
  expect(saved.chapters.filter(c => c.fragment)).toMatchObject([{ id: 'pdf:h1' }]);
  const outline = old.outline.slice(1);
  const next = pdfPlan(buildPdfLayout({ ...old, outline }), pdfRanges);
  retainPdfChapterIds(saved, next, outline);
  expect(next.chapters.some(c => c.id === 'pdf:h1')).toBe(false);
});

it('uses a consecutive pair to distinguish a spoken title from a silent namesake (#670)', async () => {
  const old = source(['Day', 'Day', 'Day'], 3);
  old.outline.splice(1, 0, { title: 'Night', page: 3, depth: 0 });
  const layout = buildPdfLayout(old);
  const prior = pdfPlan(layout, pdfRanges);
  prior.sections![0]!.pdfRevision = 6;
  const saved = await reopen(prior, false);
  const next = pdfPlan(layout, pdfRanges);
  retainPdfChapterIds(saved, next, old.outline);
  expect(next.chapters).toEqual(prior.chapters);
});
