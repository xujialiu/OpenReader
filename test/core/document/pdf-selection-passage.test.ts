import { expect, it } from 'vitest';
import type { PdfRange, PdfSource } from '../../../src/core/document/pdf';
import { buildPdfLayout } from '../../../src/core/document/pdf-layout';
import { matchesSelection, measurePdfHighlight, passageFor, selectionRanges, selectionText } from '../../../src/core/document/pdf-passage';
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

it.each([' daywas rain', ', then rain.'])('keeps a recovered final letter before existing “%s” (#692)', tail => {
  const text = 'Al' + tail;
  const source: PdfSource = { outline: [], pages: [{
    text, width: 300, height: 500, label: '1',
    lines: [{ start: 0, end: text.length, x: 50, y: 100, width: 120, height: 12 }],
    insertions: [{ at: 2, text: 'l' }],
  }] };
  const word = [{ page: 0, start: 0, end: 2 }];
  expect(selectionText(source, word)).toBe('All');
  expect(selectionText(source, word, true)).toBe('Al');
  expect(matchesSelection(source, word, 'Al')).toBe(true);
  expect(matchesSelection(source, word, 'All')).toBe(true);
  expect(matchesSelection(source, word, 'Ally')).toBe(false);
  const events: unknown[] = [];
  const reader = new PdfReader();
  reader.attach({ command: async () => {} }, buildPdfLayout(source), 0, event => events.push(event),
    () => {}, () => {}, error => { throw error; });
  reader.event({ kind: 'selection', ranges: word, top: 20, bottom: 40 });
  expect(events.at(-1)).toMatchObject({ text: 'All', multipleWords: false, location: { cfi: 'pdf-selection:1:0.0.2' } });
  reader.detach();
  const partial = { ...source.pages[0], text: 'Aly', lines: [] };
  expect(selectionText({ pages: [partial], outline: [] }, word)).toBe('Al');
});

it('verifies both older PDF excerpts and exports the original slice when a ligature was a blank (#696)', () => {
  const sheet = {
    originalText: 'con nedair con nedair', text: 'conﬁnedair conﬁnedair', width: 300, height: 500, label: '1',
    lines: [{ start: 0, end: 21, x: 50, y: 100, width: 105, height: 12 }],
    insertions: [{ at: 7, text: ' ' }, { at: 18, text: ' ' }],
  };
  const source: PdfSource = { outline: [], pages: [sheet] };
  const span = [{ page: 0, start: 11, end: 21 }];
  expect(selectionText(source, span)).toBe('conﬁned air');
  expect(selectionText(source, span, true)).toBe('con nedair');
  expect(matchesSelection(source, span, 'con nedair')).toBe(true);
  expect(matchesSelection(source, span, 'con ned air')).toBe(true);
  expect(matchesSelection(source, span, 'conﬁned air')).toBe(true);
  expect(matchesSelection(source, span, 'confined air')).toBe(false);
  const layout = buildPdfLayout(source);
  const passage = passageFor(layout, span)!;
  const old = { ...passage, text: 'con ned air', id: 8, colour: 'pink' as const, hasNote: true };
  const group = measurePdfHighlight(layout, passage, [old])!;
  expect(group.members).toEqual([{ id: 8, cfi: old.cfi }]);
  expect(selectionRanges(group.passage.cfi)).toEqual(span);
  expect(group.passage.text).toBe('conﬁned air');
});

it('accepts only verified insertions at their original offsets across repeated words (#720)', () => {
  const sheet = {
    originalText: 'pro le smalbagsmalbag', text: 'proﬁle smalbagsmalbag', width: 300, height: 500, label: '', lines: [],
    insertions: [{ at: 11, text: 'l ' }, { at: 14, text: ' ' }, { at: 18, text: 'l ' }],
  };
  const source = { outline: [], pages: [sheet] };
  const ranges = [{ page: 0, start: 0, end: sheet.text.length }];
  for (const words of ['small bag smalbag', 'smalbag small bag', 'smal bag smallbag', 'smalbagsmalbag']) {
    expect(matchesSelection(source, ranges, 'pro le ' + words), words).toBe(true);
    expect(matchesSelection(source, ranges, 'proﬁle ' + words), words).toBe(true);
  }
  for (const wrong of ['pro lesmall bag smalbag', 'pro le small  bag smalbag', 'pro le smallbag s malbag',
    'pro le smalbag smal', 'pro le smalbag\nsmall bag', 'pro le smalbag small big']) {
    expect(matchesSelection(source, ranges, wrong), wrong).toBe(false);
  }
});

it('sends visible running text separately from order and keeps an entirely clipped page empty (#704)', () => {
  const paper = { originalText: 'A pro le\nFull text.', text: 'A proﬁle\nFull text.', width: 400, height: 600, label: '1',
    lines: [{ start: 0, end: 8, x: 25, y: 12, width: 62, height: 10 },
      { start: 9, end: 19, x: 25, y: 160, width: 70, height: 12 }] };
  const source: PdfSource = { outline: [], pages: [paper, { ...paper, label: '2' },
    { ...paper, label: '3', lines: [], allTextClipped: true }] };
  const commands: { kind: string; margins: PdfRange[]; ranges: PdfRange[] }[] = [];
  const reader = new PdfReader();
  reader.attach({ command: async json => { commands.push(JSON.parse(json)); } }, buildPdfLayout(source), 0,
    () => {}, () => {}, () => {}, error => { throw new Error(error); });
  const order = commands.find(c => c.kind === 'order')!;
  expect(order.margins.map(r => r.page)).toEqual([0, 1]);
  expect(selectionText(source, order.margins)).toBe('A proﬁle\nA proﬁle');
  expect(selectionText(source, order.ranges)).toBe('Full text.\nFull text.');
  reader.detach();
});

it('preserves adjacent printed lines when overlapping a PDF mark (#707)', () => {
  const layout = buildPdfLayout({ outline: [], pages: [{
    label: '1', width: 500, height: 600, text: 'Light rainfalls again.',
    lines: [{ start: 0, end: 10, x: 30, y: 100, width: 70, height: 12 },
      { start: 10, end: 22, x: 30, y: 113, width: 75, height: 12 }],
  }] });
  const a = { page: 0, start: 0, end: 10 }, b = { page: 0, start: 10, end: 22 };
  const passage = (...ranges: PdfRange[]) => passageFor(layout, ranges)!;
  const mark = { ...passage(a, b), id: 10, colour: 'green' as const, hasNote: true };
  const group = measurePdfHighlight(layout, passage({ ...a, start: 6 }), [mark])!;
  expect(group.passage.text).toBe('Light rain\nfalls again.');
  expect(selectionRanges(group.passage.cfi)).toEqual([a, b]);
  expect(group.members).toEqual([{ id: mark.id, cfi: mark.cfi }]);
  const left = { ...mark, ...passage(a) };
  expect(measurePdfHighlight(layout, passage(b), [left])?.members).toEqual([]);
  const overlap = { ...mark, ...passage({ ...a, start: 4 }) };
  expect(measurePdfHighlight(layout, passage({ ...a, end: 8 }), [overlap])?.passage).toEqual(passage(a));
});
