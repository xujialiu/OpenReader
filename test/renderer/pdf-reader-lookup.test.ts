import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { Segmenter as GraphemeSegmenter } from 'unicode-segmenter/intl-adapter';
import { buildPdfLayout } from '../../src/core/document/pdf-layout';
import { SELECTION_MESSAGE, type SelectionMessage } from '../../src/renderer/messages';
import { PdfReader } from '../../src/renderer/pdf-reader';
import { standInPage } from './stand-in-page';

function epubMode(text: string) {
  const page = standInPage();
  const section = page.addSection(0, '<p>Reading.</p>');
  page.sweep();
  page.send({ kind: 'lookup', enabled: true });
  page.select(section, text);
  return page.posted.filter(message => message.type === SELECTION_MESSAGE).at(-1)?.multipleWords;
}

function pdfSelection(text: string) {
  const reader = new PdfReader();
  const messages: SelectionMessage[] = [];
  const layout = buildPdfLayout({ outline: [], pages: [{
    text, label: '', width: 400, height: 600,
    lines: [{ start: 0, end: text.length, x: 40, y: 110, width: 240, height: 14 }],
  }] });
  reader.attach({ command: async () => {} }, layout, 0, message => {
    if (message.type === SELECTION_MESSAGE) messages.push(message);
  }, () => {}, () => {}, () => {});
  const select = (end = text.length, adjusted = false) => {
    reader.event({ kind: 'selection', ranges: [{ page: 0, start: 0, end }], adjusted, top: 10, bottom: 24 });
    return messages.at(-1)!;
  };
  return { reader, select };
}

const boundaries = [
  ['word,word', true], ['word—word', true], ['word - word', true], ['学习，语言', true],
  ['give up', true], ['first\u200bsecond', true], ['a/b', true], ['“ 学习 ”', false],
  ['( word )', false], ['“word,”', false], ["don't", false], ['reader’s', false],
  ['well-known', false], ['well‑known', false], ['e.g.', false], ['1,000.50', false],
  ['学习', false], ['한글', false], ['co\u0302te', false], ['日本語', false], ['ドラえもん', false],
  ['学习：语言', true], ['Hello世界', true], ['NHKニュース', true], ['2025年', true],
] as const;

it.each(boundaries)('uses the EPUB lookup mode for PDF %j with and without a word segmenter (#1009)', (text, expected) => {
  expect(epubMode(text)).toBe(expected);
  const { reader, select } = pdfSelection(text);
  try {
    const full = Intl;
    for (const value of [full.Segmenter, undefined, GraphemeSegmenter]) {
      vi.stubGlobal('Intl', Object.create(full, { Segmenter: { value } }));
      expect.soft(select()).toMatchObject({ text, multipleWords: expected, selecting: false,
        location: { text, cfi: 'pdf-selection:1:0.0.' + text.length } });
    }
  } finally {
    vi.unstubAllGlobals();
    reader.detach();
  }
});

it('rechecks PDF word boundaries when handles shrink the phrase (#1009)', () => {
  const { reader, select } = pdfSelection('green—blue');
  try {
    const first = select();
    expect(first.multipleWords).toBe(true);
    expect(select(5, true)).toMatchObject({ text: 'green', multipleWords: false, session: first.session });
    expect(select(10, true)).toMatchObject({ text: 'green—blue', multipleWords: true, session: first.session });
  } finally { reader.detach(); }
});

it.each(['学习语言', '你好世界', '東京大学'])('uses dictionary word boundaries for PDF %s when available (#1011)', text => {
  expect(epubMode(text)).toBe(true);
  const { reader, select } = pdfSelection(text);
  try { expect(select()).toMatchObject({ text, multipleWords: true }); }
  finally { reader.detach(); }
});

it.runIf(process.platform === 'darwin')('matches the EPUB page with the registered Apple PDF word classifier (#1011)', () => {
  const samples = [...boundaries.map(([text]) => text), '学习语言', '你好', '你好世界', '第一章', '東京大学',
    'ภาษาไทย', '读书📖学习', '学习-语言', 'one\ntwo'];
  const ios = 'modules/open-reader-pdf/ios/';
  const module = readFileSync(ios + 'OpenReaderPdfModule.swift', 'utf8');
  const registration = module.slice(module.indexOf('Name("OpenReaderPdf")'), module.indexOf('AsyncFunction("inspect"'));
  // Run the module's synchronous registration with Foundation on the host.
  // The two stand-ins only collect the exported name and call its real body.
  const output = execFileSync('swift', ['-', ...samples], { encoding: 'utf8', input: `
    ${readFileSync(ios + 'PdfLookup.swift', 'utf8')}
    func Name(_ name: String) { print(name) }
    func Function(_ name: String, _ classify: (String) -> Bool) {
      print(name)
      for sample in CommandLine.arguments.dropFirst() { print(classify(sample)) }
    }
    ${registration}
  ` });
  const [name, method, ...flags] = output.trim().split('\n');
  expect([name, method]).toEqual(['OpenReaderPdf', 'multipleLookupWords']);
  expect(flags).toHaveLength(samples.length);
  samples.forEach((text, i) => expect(flags[i], text).toBe(String(epubMode(text))));
}, 30_000);
