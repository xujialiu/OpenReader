import { expect, it } from 'vitest';
import type { PdfSource } from '../../../src/core/document/pdf';
import { buildPdfLayout } from '../../../src/core/document/pdf-layout';
import { matchesSelection, selectionText } from '../../../src/core/document/pdf-passage';
import { PdfReader } from '../../../src/renderer/pdf-reader';

it('keeps the recovered final letter on the selected side of a printed gap (#692)', () => {
  const source: PdfSource = { outline: [], pages: [{
    text: 'Asmalbag', width: 300, height: 500, label: '1',
    lines: [{ start: 0, end: 8, x: 50, y: 100, width: 75, height: 12 }],
    insertions: [{ at: 1, text: ' ' }, { at: 5, text: 'l ' }],
  }] };
  const word = [{ page: 0, start: 1, end: 5 }];
  const phrase = [{ page: 0, start: 0, end: 5 }];
  expect(selectionText(source, word)).toBe('small');
  expect(selectionText(source, word, true)).toBe('smal');
  expect(selectionText(source, [{ page: 0, start: 5, end: 8 }])).toBe('bag');
  for (const excerpt of ['A small', 'A smal', 'Asmal']) expect(matchesSelection(source, phrase, excerpt)).toBe(true);
  expect(matchesSelection(source, phrase, 'A smile')).toBe(false);
  const events: unknown[] = [];
  const reader = new PdfReader();
  reader.attach({ command: async () => {} }, buildPdfLayout(source), 0, event => events.push(event),
    () => {}, () => {}, error => { throw new Error(error); });
  reader.event({ kind: 'selection', ranges: word, top: 20, bottom: 40 });
  expect(events.at(-1)).toMatchObject({ text: 'small', multipleWords: false, location: { cfi: 'pdf-selection:1:0.1.5' } });
  reader.event({ kind: 'selection', ranges: phrase, top: 20, bottom: 40 });
  expect(events.at(-1)).toMatchObject({ text: 'A small', multipleWords: true });
  reader.detach();
});
