import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { asDocumentId } from '../../src/core/document';
import { openDocument } from '../../src/app/document';
import { DownloadIndexer } from '../../src/offline/indexer';

const source = vi.hoisted(() => ({
  id: `sha256:${'2'.repeat(64)}`,
  archive: { exists: true, uri: 'file:///library/original.epub' },
  packageUri: 'file:///cache/book/publication/OEBPS/content.opf',
  prepare: vi.fn(),
  render: vi.fn(() => null),
  fail: vi.fn(),
  request: { token: 11, section: 0, points: [] },
}));
vi.mock('expo-file-system', () => ({ File: class {}, FileMode: {} }));
vi.mock('../../src/app/library', () => ({ documentFile: () => source.archive }));
vi.mock('../../src/app/epub-publication', () => ({ prepareEpubPublication: source.prepare }));
vi.mock('../../src/app/reader-file-system', () => ({ useReaderFileSystem: () => ({}) }));
vi.mock('../../src/renderer/highlighter', () => ({ highlighterSource: () => '' }));
vi.mock('react-native', () => ({ View: 'view', useWindowDimensions: () => ({ width: 400, height: 800 }) }));
vi.mock('@epubjs-react-native/core', async () => ({
  Reader: source.render, ReaderProvider: (await import('react')).Fragment, useReader: () => ({ injectJavascript: vi.fn() }),
}));
vi.mock('../../src/offline/runtime', () => ({
  useDownloads() {}, indexDocument: () => source.id, preparationRequest: () => source.request,
  planOf: () => null, failPreparation: source.fail,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let mounted: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => mounted?.unmount());
  mounted = undefined;
  vi.clearAllMocks();
});

it('opens the saved archive through the same package preparation for reading and offline narration', async () => {
  source.prepare.mockResolvedValue(source.packageUri);
  const identity = { id: asDocumentId(source.id)!, format: 'epub' as const, publicationId: null, publicationIdSource: 'none' as const };
  expect(await openDocument(identity, 'Book')).toEqual({ identity, title: 'Book', packageUri: source.packageUri });
  await act(async () => { mounted = create(createElement(DownloadIndexer)); });
  expect(source.prepare.mock.calls).toEqual([[source.id, source.archive], [source.id, source.archive]]);
  expect(source.render).toHaveBeenCalledWith(expect.objectContaining({ src: source.packageUri }), undefined);
});

it('reports a failed offline package preparation against the active chapter request', async () => {
  source.prepare.mockRejectedValue(new Error('Disk is full'));
  await act(async () => { mounted = create(createElement(DownloadIndexer)); });
  expect(source.fail).toHaveBeenCalledWith(11, 'Error: Disk is full');
  expect(source.render).not.toHaveBeenCalled();
});
