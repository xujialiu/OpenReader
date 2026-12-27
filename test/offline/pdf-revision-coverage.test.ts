import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildPdfLayout, pdfRanges } from '../../src/core/document/pdf-layout';
import { SEGMENTATION } from '../../src/core/segmenter/revision';
import { audioKey } from '../../src/offline/catalog-keys';
import { type Chapter, sectionChapters } from '../../src/offline/model';
import { pdfPlan } from '../../src/offline/pdf-plan';
import { BLOCK_WALK } from '../../src/renderer/highlighter';
import { testCatalog } from './sqlite';

// Saved cuts from before #639. Exercise each revision independently so
// one invalidation cannot cover for forgetting the other.
let folder: string;
let store: ReturnType<typeof testCatalog>;
async function open() {
  store = testCatalog({ path: join(folder, 'catalog.sqlite') });
  await store.catalog.initialize();
}
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'revision-coverage-'));
  await open();
});
afterEach(() => {
  store.close();
  rmSync(folder, { recursive: true, force: true });
});

const prepared = (chapter: Chapter) => ({ ...chapter, keys: chapter.texts.map(audioKey) });
async function saveClips(texts: string[]) {
  await store.catalog.rememberVoice('book', 'A', { provider: 'speechify', voice: 'A', label: 'Reader' });
  for (const text of texts) {
    const key = audioKey(text);
    await store.catalog.beginWrite('book', 'A', key);
    await store.catalog.commitWrite({ document: 'book', voice: 'A', key, path: key, format: 'encoded', size: 1 });
  }
}
async function verifyHeld(id: string, saved: string[], count: number) {
  store.close();
  await open();
  expect(await store.catalog.recheckSections()).toEqual([]);
  expect(await store.catalog.recheckHolds('book', 'A')).toEqual([id]);
  expect(await store.catalog.progress('book', 'A')).toEqual([{ id, complete: false, count }]);
  for (const text of saved) expect(await store.catalog.getClip('book', 'A', audioKey(text))).toBeTruthy();
}

it('Rechecks a saved non-PDF title split by segmentation 11 and retains unchanged coverage (#662)', async () => {
  const [chapter] = sectionChapters(0, [{ text: 'It was calm. I knew—Mr. Vale had arrived.' }], [], 'en');
  const saved = ['It was calm.', 'I knew—Mr.', 'Vale had arrived.'];
  await store.catalog.savePlan('book', {
    version: 2, sections: [{ path: 'one', href: 'one' }], preparedSections: [],
    chapters: [{ ...chapter, section: 0, texts: [], prepared: false }],
  });
  await store.catalog.saveSection('book', 0, [prepared({ ...chapter, texts: saved })]);
  await saveClips(saved);
  await store.catalog.recordWalk(BLOCK_WALK);
  await store.catalog.recordSegmentation(11);
  store.close();
  await open();
  expect(await store.catalog.preparedSegmentation()).toBeLessThan(SEGMENTATION);
  await store.catalog.prepareAgain(BLOCK_WALK, SEGMENTATION);
  expect(await store.catalog.recheckSections()).toEqual([{ document: 'book', section: 0 }]);
  expect(await store.catalog.progress('book', 'A')).toEqual([{ id: chapter.id, complete: true, count: 3 }]);
  expect(chapter.texts).toEqual(['It was calm.', 'I knew—Mr. Vale had arrived.']);
  await store.catalog.saveSection('book', 0, [prepared(chapter)]);
  await verifyHeld(chapter.id, saved, 1);
});

it('Rechecks a PDF revision 6 heading even with current shared segmentation (#706)', async () => {
  const text = '3.4. Distant regions';
  const layout = buildPdfLayout({
    language: 'en', outline: [{ title: text, page: 0, depth: 0 }],
    pages: [{ text, width: 500, height: 800, label: '',
      lines: [{ start: 0, end: text.length, x: 40, y: 100, width: 320, height: 12 }] }],
  });
  const plan = pdfPlan(layout, pdfRanges);
  const [chapter] = plan.chapters;
  const saved = ['3.4.', 'Distant regions'];
  await store.catalog.recordSegmentation(SEGMENTATION);
  await store.catalog.saveSection('book', 0, [prepared({ ...chapter, texts: saved })], {
    sections: [{ path: 'document.pdf', href: 'document.pdf', pdfRevision: 6 }], replacing: false,
  });
  await saveClips(saved);
  store.close();
  await open();
  expect(await store.catalog.recheckSections()).toEqual([{ document: 'book', section: 0 }]);
  expect(await store.catalog.progress('book', 'A')).toEqual([{ id: chapter.id, complete: true, count: 2 }]);
  expect(chapter.texts).toEqual([text]);
  await store.catalog.saveSection('book', 0, [prepared(chapter)], { sections: plan.sections, replacing: true });
  await verifyHeld(chapter.id, saved, 0);
});

it('holds a partial PDF only for a Voice losing covered speech and needing a new Clip (#783)', async () => {
  const page = (id: string, ...texts: string[]) => prepared({ id, title: id, depth: 0, parent: null, section: 0, texts });
  const old = 'A familiar line.', replacement = 'A corrected line.', missing = 'Still pending.';
  const sections = [{ path: 'document.pdf', href: 'document.pdf', pdfRevision: 6 }];
  await store.catalog.saveSection('book', 0, [
    page('changed', old, missing), page('other', old, missing), page('shared', old, old, missing),
    page('removed', old, missing), page('moved', old, missing),
  ], { sections, replacing: false });
  await saveClips([old]);
  await store.catalog.rememberVoice('book', 'B', { provider: 'speechify', voice: 'B', label: 'Other' });
  for (const text of [old, replacement]) {
    const key = audioKey(text);
    await store.catalog.beginWrite('book', 'B', key);
    await store.catalog.commitWrite({ document: 'book', voice: 'B', key, path: key, format: 'encoded', size: 1 });
  }
  await store.catalog.initialize();
  const next = [
    page('changed', replacement, missing), page('other', old, missing), page('shared', old, replacement, missing),
    page('removed', missing), page('moved', missing, old),
  ];
  await store.connection.execAsync("CREATE TRIGGER fail_replace BEFORE DELETE ON chapters BEGIN SELECT RAISE(ABORT, 'refused'); END;");
  await expect(store.catalog.saveSection('book', 0, next, { sections, replacing: true })).rejects.toThrow('refused');
  expect(await store.catalog.recheckHolds('book', 'A')).toEqual([]);
  await store.connection.execAsync('DROP TRIGGER fail_replace');
  await store.catalog.saveSection('book', 0, next, { sections, replacing: true });
  expect(await store.catalog.recheckHolds('book', 'A')).toEqual(['changed', 'shared']);
  expect(await store.catalog.recheckHolds('book', 'B')).toEqual([]);
  await store.catalog.saveTasks([], { document: 'book', voice: 'A', chapters: ['changed'] });
  expect(await store.catalog.recheckHolds('book', 'A')).toEqual(['shared']);
});
