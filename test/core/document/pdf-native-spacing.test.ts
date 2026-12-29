import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { sdtFixture } from '../../app/pdf-sdt-fixture';
import { buildSdtPdfLayout } from '../../../src/core/document/pdf-sdt';
import { pdfNavigation } from '../../../src/app/pdf-navigation';
import { alignWordsToText } from '../../../src/core/align';
import type { PdfSource } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { pdfNarration } from '../../../src/core/document/pdf-narration';
import { ligaturePdf } from './pdf-ligature-fixture';
import { selectionOrder, selectionText } from '../../../src/core/document/pdf-passage';
import { pdfPlan } from '../../../src/offline/pdf-plan';
import { wordCues } from '../../../src/renderer/cursor';

const face = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
const fonts = '/Font << /F 4 0 R >>';

function stream(text: string, fields = '') {
  return '<< ' + fields + ' /Length ' + text.length + ' >>\nstream\n' + text + '\nendstream';
}

describe.runIf(process.platform === 'darwin')('PDF content streams and outline labels', () => {
  let tmp: string;
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'pdf-operators-'));
    const main = join(tmp, 'main.swift');
    writeFileSync(main, `
import PDFKit
let url = URL(fileURLWithPath: CommandLine.arguments[1])
if CommandLine.arguments.count > 2 {
  let doc = PDFDocument(url: url)!
  let page = doc.page(at: 0)!
  if CommandLine.arguments[2] == "--glyph-map" {
    let stream = CGPDFContentStreamCreateWithPage(page.pageRef!)
    defer { CGPDFContentStreamRelease(stream) }
    let object = CGPDFContentStreamGetResource(stream, "Font", "F")!
    var face: CGPDFDictionaryRef?
    precondition(CGPDFObjectGetValue(object, .dictionary, &face))
    let pairs = PdfPrivateGlyph.unicodePairs(face!, wide: true)
    print(pairs.keys.sorted().map { String($0) + "=" + String(pairs[$0]!) }.joined(separator: ","))
  } else if CommandLine.arguments[2] == "--clip-check" {
    print(PdfSpacing.analyze(page, text: page.string!)!.origins.count)
  } else {
    let edits = PdfSpacing.insertions(on: page, text: CommandLine.arguments[2]) ?? []
    print(String(decoding: try JSONEncoder().encode(edits), as: UTF8.self))
  }
} else {
  print(try ReaderPdfSource.extract(url.absoluteString))
}
`);
    execFileSync('swiftc', ['modules/open-reader-pdf/ios/PdfSpacing.swift', 'modules/open-reader-pdf/ios/PdfPrivateGlyph.swift', 'modules/open-reader-pdf/ios/PdfTaggedRegions.swift', 'modules/open-reader-pdf/ios/PdfSource.swift', main, '-o', join(tmp, 'read')]);
    return () => rmSync(tmp, { recursive: true, force: true });
  }, 30000);

  function writePage(body: string, resources = fonts, font = face, ...extra: string[]) {
    writePdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 783] /Resources << ' + resources + ' >> /Contents 5 0 R >>',
      font, stream(body), ...extra,
    ]);
  }

  function writePdf(objects: string[]) {
    let pdf = '%PDF-1.4\n';
    let table = 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
    for (const [i, object] of objects.entries()) {
      table += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
      pdf += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
    }
    writeFileSync(join(tmp, 'test.pdf'), pdf + table + 'trailer\n<< /Size ' + (objects.length + 1) +
      ' /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n');
  }

  function extract(): PdfSource {
    return JSON.parse(execFileSync(join(tmp, 'read'), [join(tmp, 'test.pdf')], { encoding: 'utf8' }));
  }

  function edits(text: string) {
    return JSON.parse(execFileSync(join(tmp, 'read'), [join(tmp, 'test.pdf'), text], { encoding: 'utf8' }));
  }

  function overview(first: string, second: string, rotation = 0) {
    writePdf([
      '<< /Type /Catalog /Pages 2 0 R /Outlines 6 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Rotate ' + rotation + ' /Resources << ' + fonts + ' >> /Contents 5 0 R >>',
      face, stream('BT /F 15 Tf 20 150 Td (Overview) Tj /F 10 Tf 0 -25 Td (First example.) Tj ' +
        '/F 15 Tf 0 -70 Td (Overview) Tj /F 10 Tf 0 -25 Td (Second example.) Tj ET'),
      '<< /Type /Outlines /Count 3 /First 7 0 R /Last 7 0 R >>',
      '<< /Title (Sections) /Parent 6 0 R /First 8 0 R /Last 9 0 R /Count 2 >>',
      '<< /Title (Overview) /Parent 7 0 R /Next 9 0 R /Dest [3 0 R ' + first + '] >>',
      '<< /Title (Overview) /Parent 7 0 R /Prev 8 0 R /A << /S /GoTo /D [3 0 R ' + second + '] >> >>',
    ]);
    const source = extract();
    // SDT rectangles remain in the original, unrotated PDF user space.
    const structure = JSON.parse(sdtFixture(source));
    const boxes = [[20, 147, 83, 162], [20, 123, 83, 133], [20, 52, 83, 67], [20, 28, 98, 38]];
    for (const [i, box] of boxes.entries()) {
      const item = structure.content[i];
      item.anchor.pageRects = [[0, ...box]];
      delete item.content[0].anchor;
      if (i % 2 === 0) Object.assign(item, { type: 'heading', level: 1 });
    }
    const layout = buildSdtPdfLayout(source, structure);
    return { source, layout };
  }

  it.each([
    { second: '/FitH 65', y: 135 }, { second: '/FitBH 65', y: 135 },
    { second: '/FitR 20 40 200 65', y: 135 }, { second: '/XYZ 20 65 null', y: 135 },
    { second: '/FitH 160', y: 40 }, { second: '/Fit', y: undefined },
  ])('keeps explicit coordinates for repeated nested headings at $second (#680)', ({ second, y }) => {
    const { source, layout } = overview('/FitH 160', second);
    expect.soft(source.outline.map(entry => [entry.title, entry.depth, entry.y])).toEqual([
      ['Overview', 1, 40], ['Overview', 1, y],
    ]);
    expect(layout.anchors.get('h0')).toBe(0);
    expect(layout.anchors.get('h1')).toBe(y === 135 ? 2 : 0);
    if (y === 135) expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([
      ['Overview', 'First example.'], ['Overview', 'Second example.'],
    ]);
  });

  it.each([90, 270])('distinguishes adjacent Overview bookmarks after a %i degree turn (#680)', angle => {
    for (const [first, second] of [['/FitH 160', '/FitH 65'], ['/XYZ 20 160 null', '/XYZ 20 65 null']]) {
      const { source, layout } = overview(first, second, angle);
      const starts = source.outline.map((_, i) => pdfRanges(layout, layout.anchors.get('h' + i)!, 0, 1)[0]?.start);
      expect.soft(starts).toEqual([0, source.pages[0].text.lastIndexOf('Overview')]);
      expect.soft(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([
        ['Overview', 'First example.'], ['Overview', 'Second example.'],
      ]);
      const reverse = overview(second, first, angle).layout;
      expect.soft(['h0', 'h1'].map(id => reverse.anchors.get(id))).toEqual([2, 0]);
      const alias = overview(second, second, angle).layout;
      expect.soft(['h0', 'h1'].map(id => alias.anchors.get(id))).toEqual([2, 2]);
    }
  });

  it('joins the prose across tagged figures and tables while leaving their text selectable (#743)', () => {
    const sheet = (contents: number) => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 350 520] ' +
      '/CropBox [20 30 320 500] /Resources << ' + fonts + ' >> /Contents ' + contents + ' 0 R >>';
    const line = (y: number, text: string) => `BT /F 12 Tf 40 ${y} Td (${text}) Tj ET\n`;
    for (const rotation of [0, 90]) {
      writePdf([
        '<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 8 0 R >>',
        `<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 /Rotate ${rotation} >>`,
        sheet(5), face,
        stream(line(360, 'See Figure 2 and Table 3.') + line(320, 'The river is') +
          '/Figure <</MCID 0>> BDC ' + line(220, 'Panel key') + ' EMC'),
        sheet(7),
        stream('/TD <</MCID 0>> BDC ' + line(380, 'Sample row') + ' EMC ' + line(320, 'running east.')),
        '<< /Type /StructTreeRoot /K [9 0 R 10 0 R] /RoleMap << /Diagram /Figure >> ' +
          '/ClassMap << /Plot << /O /Layout /BBox [38 213 106 235] >> >> >>',
        '<< /S /Diagram /Pg 3 0 R /K 0 /P 8 0 R /C [/Plot 0] >>',
        '<< /S /Table /P 8 0 R /K 11 0 R /A [<< /O /Layout /BBox [38 373 125 395] >> 0] >>',
        '<< /S /TR /P 10 0 R /K [<< /S /TD /Pg 6 0 R /K 0 >> << /S /TD >>] >>',
      ]);
      const source = extract();
      const layout = buildPdfLayout(source);
      const spoken = pdfNarration(layout.blocks, 'en').filter(u => u.speakable).map(u => u.text);
      expect(spoken).toEqual(['See Figure 2 and Table 3.', 'The river is running east.']);
      const plan = pdfPlan(layout, pdfRanges);
      expect(plan.chapters.map(c => c.texts)).toEqual([spoken, [spoken[1]]]);
      const selected = selectionOrder(source);
      expect(selectionText(source, selected[0])).toContain('Panel key');
      expect(selectionText(source, selected[1])).toContain('Sample row');
    }
  });

  it('keeps prose under backgrounds, shared table bounds and partial line overlaps (#743)', () => {
    const sheet = (contents: number) => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 480] ' +
      '/Resources << ' + fonts + ' >> /Contents ' + contents + ' 0 R >>';
    const rows = stream('BT /F 12 Tf 40 240 Td (Visitors can follow the path.) Tj ET');
    writePdf([
      '<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 8 0 R >>',
      '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>', sheet(5), face, rows, sheet(7), rows,
      '<< /Type /StructTreeRoot /K [9 0 R 10 0 R 11 0 R] >>',
      '<< /S /Figure /Pg 3 0 R /K 0 /A << /O /Layout /BBox [0 0 320 480] >> >>',
      '<< /S /Table /K [<< /S /TD /Pg 3 0 R /K 1 >> << /S /TD /Pg 6 0 R /K 0 >>] ' +
        '/A << /O /Layout /BBox [30 230 220 260] >> >>',
      '<< /S /Figure /Pg 6 0 R /K 1 /A << /O /Layout /BBox [60 230 180 260] >> >>',
    ]);
    const layout = buildPdfLayout(extract());
    const spoken = pdfNarration(layout.blocks, 'en').filter(u => u.speakable);
    expect(spoken.map(u => u.text)).toEqual(['Visitors can follow the path.', 'Visitors can follow the path.']);
  });

  it('bounds private CID ranges and refuses conflicting or incomplete maps (#737)', () => {
    function pairs(entries: string) {
      const map = '1 begincodespacerange <0000><FFFF> endcodespacerange ' + entries;
      writePage('', fonts, '<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 6 0 R >>', stream(map));
      return execFileSync(join(tmp, 'read'), [join(tmp, 'test.pdf'), '--glyph-map'], { encoding: 'utf8' }).trim();
    }
    expect(pairs('2 beginbfchar <0001> <E01F> <0002> <E01E> endbfchar')).toBe('1=57375,2=57374');
    expect(pairs('1 beginbfrange <0001><0003><e01d> endbfrange')).toBe('1=57373,2=57374,3=57375');
    for (const bad of [
      '2 beginbfchar <0001> <E01F> <0001> <E01E> endbfchar',
      '2 beginbfrange <0001><0003><e01d> <0003><0004><e01e> endbfrange',
      '1 beginbfrange <0001><0003><ffff> endbfrange',
      '1 beginbfrange <0001><0003> endbfrange',
      '1 beginbfrange <0001><ffff><0000> endbfrange',
      '1 beginbfchar <0001> <E01F> endbfchar usecmap',
    ]) expect(pairs(bad)).toBe('');
  });

  it('reads the invoked form while keeping page text and offsets separate (#640)', () => {
    const form = '/Type /XObject /Subtype /Form /BBox [0 0 400 200] /Resources << ' + fonts + ' >>';
    writePage('q /Body Do Q BT /F 10 Tf 20 100 Td [(Clear)-185(winter)-185(sky.)] TJ ET',
      fonts + ' /XObject << /Body 6 0 R /Unused 7 0 R >>', face,
      stream('BT /F 10 Tf 20 150 Td [(Clouds)-185(move)-185(east.)] TJ ET', form),
      stream('BT /F 10 Tf 20 100 Td [(Clear)-185(win)-185(tersky.)] TJ ET', form));
    expect(edits('Cloudsmoveeast.\nClearwintersky.')).toEqual([
      { at: 6, text: ' ' }, { at: 10, text: ' ' }, { at: 21, text: ' ' }, { at: 27, text: ' ' },
    ]);
    const source = extract();
    const layout = buildPdfLayout(source);
    const spoken = layout.blocks.map(b => b.text).join(' ');
    expect(spoken).toContain('Clouds move east.');
    expect(spoken).toContain('Clear winter sky.');
    expect(selectionText(source, selectionOrder(source)[0])).toContain('Clouds move east.');
    layout.runs.forEach((runs, i) => {
      for (const { start, end, offset } of runs) {
        expect(layout.blocks[i].text.slice(offset, offset + end - start)).toBe(source.pages[0].text.slice(start, end));
      }
    });
  });

  it('checks encoded punctuation, digits and an expanded ligature before inserting spaces (#643)', () => {
    const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica ' +
      '/Encoding << /Differences [2 /two.lin /zero.lin /five.lin /T_h 39 /quoteright] >> >>';
    writePage("BT /F 10 Tf 20 150 Td [(\\005e)-220(mill's)-220(\\002\\003\\002\\004)-220(report)] TJ ET", fonts, font);
    const text = 'Themill’s2025report';
    expect(edits('🌱 ' + text)).toEqual([
      { at: 6, text: ' ' }, { at: 12, text: ' ' }, { at: 16, text: ' ' },
    ]);
    expect(edits('Themill’s2026report')).toEqual([]);
    expect(edits(text + '\n' + text)).toEqual([]);
    writePage('BT /F 10 Tf 20 150 Td [(An)-200(e\\006cient)-215(route)] TJ ET', fonts,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Differences [6 /f_f_i] >> >>');
    expect(edits('Aneﬃcientroute')).toEqual([{ at: 2, text: ' ' }, { at: 9, text: ' ' }]);
    expect(edits('Anefficientroute')).toEqual([{ at: 2, text: ' ' }, { at: 11, text: ' ' }]);
  });

  it('puts measured punctuation spaces after a comma or stop and before an opening quote (#741)', () => {
    const courier = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>';
    writePage('BT /F 12 Tf 40 600 Td (1,2\\2263.Aa bc\\223D q\\223E Az\\223 x.AT 5,9\\226N) Tj ET', fonts, courier);
    const p = extract().pages[0];
    expect(p.text).toBe('1,2–3.Aa bc“D q“E Az“ x.AT 5,9–N');
    expect(p.insertions).toEqual([2, 6, 11, 15].map(at => ({ at, text: ' ' })));
  });

  it('measures short words across separately drawn spaces and relative moves (#647)', () => {
    const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /FirstChar 32 /LastChar 122 ' +
      '/Encoding << /Differences [32 /m] >> /Widths [' + '500 '.repeat(91) + '] >>';
    writePage('BT /F 10 Tf 1 0 0 1 20 120 Tm (One,) Tj /G 8 Tf 1 0 0 1 40 120 Tm ( ) Tj ' +
      '/F 10 Tf 1 0 0 1 42 120 Tm (two) Tj /G 8 Tf 1 0 0 1 57 120 Tm [( )] TJ ' +
      '/F 10 Tf 1 0 0 1 60 120 Tm (and) Tj 1 0 0 1 77 120 Tm (six.) Tj ET ' +
      'q BT /G 10 Tf 0.75 Tc (Wide) Tj ET Q ' +
      'BT /F 10 Tf 20 80 Td (a) Tj 7 0 Td ( ild) Tj 22 0 Td (day) Tj 17 0 Td (in) Tj 12 0 Td (May) Tj ET ' +
      'BT /F 10 Tf 20 60 Td (rain) Tj 20 0 Td (coat) Tj 22 -15 Td (shop) Tj ET ' +
      'BT /F 10 Tf 20 30 Td (S) Tj 7 0 Td (K) Tj 7 0 Td (Y) Tj ET',
      '/Font << /F 4 0 R /G 6 0 R >>', font, face);
    expect(edits('🌱 One,twoandsix.')).toEqual([
      { at: 7, text: ' ' }, { at: 10, text: ' ' }, { at: 13, text: ' ' },
    ]);
    expect(edits('amildday inMay')).toEqual([
      { at: 1, text: ' ' }, { at: 5, text: ' ' }, { at: 11, text: ' ' },
    ]);
    expect(edits('amilddayinMay\namilddayinMay')).toEqual([]);
    expect(edits('raincoatshop SKY')).toEqual([]);
  });

  it('removes outline NUL padding before matching headings and planning chapters (#650)', () => {
    const padded = Buffer.from('\ufeffLake Road \0\0', 'utf16le').swap16().toString('hex');
    writePdf([
      '<< /Type /Catalog /Pages 2 0 R /Outlines 6 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << ' + fonts + ' >> /Contents 5 0 R >>',
      face,
      stream('BT /F 11 Tf 20 165 Td (Blue  Bay) Tj 0 -20 Td (The water rose.) Tj ' +
        '0 -40 Td (Lake Road) Tj 0 -20 Td (The path turned inland.) Tj ET'),
      '<< /Type /Outlines /Count 2 /First 7 0 R /Last 8 0 R >>',
      '<< /Parent 6 0 R /Next 8 0 R /Dest [3 0 R /Fit] /Title (Blue  Bay) >>',
      '<< /Parent 6 0 R /Prev 7 0 R /Dest [3 0 R /Fit] /Title <' + padded + '> >>',
    ]);
    const source = extract();
    const titles = ['Blue  Bay', 'Lake Road'];
    expect(source.outline.map(x => x.title)).toEqual(titles);
    expect(pdfNavigation(source).map(x => x.label)).toEqual(titles);
    const layout = buildPdfLayout(source);
    expect(layout.blocks[layout.anchors.get('h1')!].text).toBe('Lake Road');
    expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.title)).toEqual(titles);
  });

  it('recovers a collapsed pair even when PDFKit kept some spaces (#652)', () => {
    writePage('BT /F 10 Tf 4 Tc 20 120 Td [(A)400(l)400(ld)400(a)400(yw)400(a)400(sr)400(a)400(i)400(n)] TJ ET');
    expect(edits('Al daywas rain')).toEqual([{ at: 2, text: 'l' }, { at: 6, text: ' ' }]);
    expect(edits('All daywas rain')).toEqual([{ at: 7, text: ' ' }]);
    expect(edits('Al daywas rain\nAl daywas rain')).toEqual([]);
    expect(edits('Al daywas wind')).toEqual([]);
    expect(edits('All day was rain\nAlldaywasrain')).toEqual([
      { at: 20, text: ' ' }, { at: 23, text: ' ' }, { at: 26, text: ' ' },
    ]);
    expect(edits('Alldaywasrain\n' + 'All day was rain\n'.repeat(20))).toEqual([
      { at: 3, text: ' ' }, { at: 6, text: ' ' }, { at: 9, text: ' ' },
    ]);
  });

  it('locates the collapsed copy of a short phrase by its printed bounds (#652)', () => {
    const widths = Array.from({ length: 58 }, (_, i) => i + 65 === 108 ? 250 : 500).join(' ');
    const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 65 /LastChar 122 /Widths [' + widths + '] >>';
    writePage('BT /F 1 Tf 10 0 0 10 20 155 Tm .44 Tc [(M)440(yb)440(e)440(l)440(l)440(s)] TJ ET ' +
      'BT /F 10 Tf 0 Tc 20 110 Td (Mybells) Tj ET BT /F 10 Tf 20 65 Td (Mybels) Tj ET', fonts, font);
    const source = extract();
    const [first, second, third] = source.pages[0].lines;
    const raw = source.pages[0].text;
    expect(raw.slice(first.start, first.end)).toMatch(/^My ?bell?s$/u);
    const text = selectionText(source, [first, second, third].map(l => ({ page: 0, start: l.start, end: l.end })));
    expect(text.replace(/\s+/gu, ' ')).toBe('My bells Mybells Mybels');
  });

  it('separates a distant margin tab from a numbered line with impossible bounds (#654)', () => {
    writePage('BT /F 10 Tf 533 748 Td (Page) Tj ET BT /F 11 Tf 573 714 Td (123) Tj ET ' +
      'BT /F 8 Tf 60 723 Td /Span <</ActualText <FEFF0009>>> BDC ( ) Tj EMC T* ' +
      '(47. Paper with a title and a long subtitle goes over the river.) Tj ET ' +
      'BT /F 8 Tf 74 714 Td (Longer material on a second line.) Tj ET ' +
      'BT /F 8 Tf 60 705 Td (48. Another reference here.) Tj ET ' +
      'BT /F 8 Tf 60 696 Td (123 47. Two numbers in the text.) Tj ET');
    const source = extract();
    const page = source.pages[0];
    const tab = page.lines.find(l => page.text.slice(l.start, l.end) === '123')!;
    const body = page.lines.find(l => l.start === page.text.indexOf('47. Paper'))!;
    expect(tab).toBeDefined();
    expect(body).toBeDefined();
    expect(tab.x).toBeCloseTo(573);
    expect(tab.width).toBeLessThan(25);
    expect(body.x).toBeCloseTo(60);
    expect(body.x + body.width).toBeLessThan(300);
    expect(body.height).toBeLessThan(12);
    const selected = selectionText(source, selectionOrder(source)[0]);
    expect(selected).toContain('47. Paper with a title');
    expect(selected).not.toContain('123 47. Paper');
    expect(selected).toContain('123 47. Two numbers');
    expect(selectionText(source, [{ page: 0, start: tab.start, end: tab.end }])).toBe('123');
  });

  it('omits the entire confirmed raised marker without editing the selection (#657)', () => {
    writePdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << ' + fonts +
        ' >> /Contents 5 0 R /Annots [6 0 R 7 0 R] >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>',
      stream('BT /F 12 Tf 20 150 Td (Proof.) Tj /F 8 Tf 4 Ts (12e15) Tj 0 Ts /F 12 Tf ( Today.) Tj ET ' +
        'BT /F 12 Tf 20 120 Td (End.) Tj /F 8 Tf 4 Ts (4) Tj 0 Ts /F 12 Tf (Open doors.) Tj ET ' +
        'BT /F 12 Tf 20 90 Td (Scaled.) Tj /F 8 Tf 4 Ts (12e15) Tj 0 Ts /F 12 Tf ( units.) Tj ET ' +
        'BT /F 12 Tf 20 75 Td (Other.) Tj /F 8 Tf 4 Ts (4More) Tj 0 Ts ET ' +
        'BT /F 12 Tf 20 60 Td (Rate.4Open and 7e12 remain.) Tj ET'),
      '<< /Type /Annot /Subtype /Link /Rect [63 155 73 161] /A << /S /GoTo /D [3 0 R /Fit] >> >>',
      '<< /Type /Annot /Subtype /Link /Rect [77 155 88 161] /A << /S /GoTo /D [3 0 R /Fit] >> >>',
    ]);
    const source = extract();
    const page = source.pages[0];
    expect(page.lines.flatMap(l => l.citations ?? []).map(c => page.text.slice(c.start, c.end))).toEqual(['12e15', '4']);
    const spoken = buildPdfLayout(source).blocks.map(b => b.text).join(' ');
    expect(spoken).toContain('Proof. Today.');
    expect(spoken).toContain('End. Open doors.');
    expect(spoken).toContain('Scaled.12e15 units.');
    expect(spoken).toContain('Other.4More');
    expect(spoken).toContain('Rate.4Open and 7e12 remain.');
    expect(selectionText(source, selectionOrder(source)[0])).toContain('Proof.12e15');
  });

  it('recognizes repeated word adjustments under slight negative tracking (#658)', () => {
    writePage('BT /F 10 Tf 20 160 Td -0.167 Tc [(Three)-156.9(birds)-156.9(flew)-157(away.)] TJ ' +
      '0 -30 Td [(After)-156.9(noonlight)] TJ ' +
      '0 -30 Td [(A)-156.9(B)-156.9(C)-156.9(D)-156.9(E)-156.9(F)-156.9(G)-156.9(H)-156.9(I)-156.9(J)] TJ ' +
      '0 -30 Td [(Gold)-155(sm)-161(ith)-169(works)] TJ ET');
    expect(edits('Threebirdsflewaway.')).toEqual([
      { at: 5, text: ' ' }, { at: 10, text: ' ' }, { at: 14, text: ' ' },
    ]);
    expect(edits('Afternoonlight ABCDEFGHIJ Goldsmithworks')).toEqual([]);
  });

  it('uses both positioned arrays to identify the compact occurrence (#647)', () => {
    const widths = '500 '.repeat(91);
    const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /FirstChar 32 /LastChar 122 /Widths [' + widths + '] >>';
    writePage('BT /F 10 Tf 1 0 0 1 20 120 Tm [(Read)-200(in)] TJ ' +
      '1 0 0 1 54 120 Tm [(Section)-200(1)] TJ ET', fonts, font);
    expect(edits('ReadinSection1 then in Section 2')).toEqual([
      { at: 4, text: ' ' }, { at: 6, text: ' ' }, { at: 13, text: ' ' },
    ]);
    expect(edits('ReadinSection1 ReadinSection1')).toEqual([]);
  });

  it('checks the position of each repeated operator before adding gaps (#664)', () => {
    const widths = '600 '.repeat(58);
    const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /FirstChar 65 /LastChar 122 /Widths [' + widths + '] >>';
    const phrase = '[(Red)-165(pine)-165(cone)] TJ';
    writePage('q 1 0 0 1 0 35 cm /Body Do Q BT /F 10 Tf 20 80 Td (Redpinecone) Tj ET',
      fonts + ' /XObject << /Body 6 0 R >>', font,
      stream('BT /F 10 Tf 20 150 TD 24 TL ' + phrase + ' T* ' + phrase + ' ET',
        '/Type /XObject /Subtype /Form /BBox [0 0 400 200] /Resources << ' + fonts + ' >>'));
    const source = extract();
    const page = source.pages[0];
    expect(page.lines).toHaveLength(3);
    const lines = [...page.lines].sort((a, b) => a.y - b.y);
    expect(lines.map(l => selectionText(source, [{ ...l, page: 0 }]))).toEqual([
      'Red pine cone', 'Red pine cone', 'Redpinecone',
    ]);
  });

  it('excludes text clipped by its own figure, preserving visible repetitions (#665)', () => {
    writePage('BT /F 12 Tf 35 580 Td (The ship returned.) Tj 0 -40 Td (The ship returned.) Tj ET ' +
      'q 1 0 0 1 30 100 cm .9 0 0 .9 0 0 cm /Figure Do Q',
      fonts + ' /XObject << /Figure 6 0 R >>', face,
      stream('BT /F 10 Tf 20 650 Td (Hidden introduction.) Tj 0 -120 Td (The ship returned.) Tj ' +
        '0 -380 Td (Shown in the figure.) Tj ET',
      '/Type /XObject /Subtype /Form /BBox [0 100 320 200] /Resources << ' + fonts + ' >>'));
    const source = extract();
    const page = source.pages[0];
    const layout = buildPdfLayout(source);
    const selected = selectionText(source, selectionOrder(source)[0]);
    const spoken = layout.blocks.map(b => b.text).join(' ');
    for (const text of [selected, spoken]) {
      expect(text).not.toContain('Hidden introduction.');
      expect(text.match(/The ship returned\./gu)).toHaveLength(2);
      expect(text).toContain('Shown in the figure.');
    }
    const visible = page.lines.filter(l => page.text.slice(l.start, l.end) === 'The ship returned.');
    expect(visible).toHaveLength(2);
    expect(visible.every(l => Math.abs(l.x - 35) < 0.1)).toBe(true);

    // The bundled worker returns the two clipped runs as ordinary paragraphs.
    // One repeats the printed sentence only 3 pt below it at a different size.
    const structure = JSON.parse(sdtFixture(source));
    for (const [text, rect] of [
      ['Hidden introduction.', [0, 48, 683, 128, 693]],
      ['The ship returned.', [0, 48, 575, 121, 585]],
    ] as const) {
      structure.content.push({ type: 'paragraph', anchor: { pageRects: [rect] }, content: [{ text }] });
    }
    const projected = buildSdtPdfLayout(source, structure);
    expect(pdfPlan(projected, pdfRanges).chapters[0].texts).toEqual([
      'The ship returned.', 'The ship returned.', 'Shown in the figure.',
    ]);
    for (const [block, line] of visible.entries()) {
      expect(pdfHit(projected, 0, line.start)).toEqual({ block, offset: 0 });
    }
    expect(pdfHit(projected, 0, page.text.indexOf('The ship returned.', visible[0].end))).toBeNull();
  });

  it('preserves the visible prefix of a line that ends inside a clipped form (#665)', () => {
    function fixture(top: number) {
      writePage('BT /F 10 Tf 76 402 Td (Ship afloat.) Tj ET /Art Do',
        fonts + ' /XObject << /Art 6 0 R >>', face,
        stream('BT /F 7 Tf 105 401 Td (Printed caption at the top) Tj 0 -250 Td (Visible figures.) Tj ET',
          '/Type /XObject /Subtype /Form /BBox [0 10 450 ' + top + '] /Resources << ' + fonts + ' >>'));
      return extract();
    }
    const source = fixture(180);
    const page = source.pages[0];
    expect(page.text).toContain('Ship afloat.Printed caption at the top');
    expect(page.lines[0]).toMatchObject({ start: 0, end: 12 });
    expect(page.lines[0].width).toBeLessThan(65);
    expect(selectionText(source, selectionOrder(source)[0])).toBe('Ship afloat.\nVisible figures.');
    const layout = buildPdfLayout(source);
    expect(layout.blocks.map(b => b.text).join(' ')).toBe('Ship afloat. Visible figures.');
    expect(pdfRanges(layout, 0, 0, 12)).toEqual([{ page: 0, start: 0, end: 12 }]);

    const visible = fixture(500);
    expect(selectionText(visible, selectionOrder(visible)[0])).toContain('Ship afloat. Printed caption at the top');
  });

  it('marks a detached raised number only next to prose with a matching note (#683)', () => {
    writePage('BT /F 10 Tf 76 402 Td (Ship afloat.) Tj ET BT /F 6 Tf 148 409 Td (1) Tj ET ' +
      'BT /F 10 Tf 76 350 Td (The forecast.) Tj ET BT /F 6 Tf 154 357 Td (2) Tj ET ' +
      'BT /F 10 Tf 76 300 Td (Area 20 cm) Tj ET BT /F 6 Tf 136 307 Td (1) Tj ET ' +
      'BT /F 10 Tf 76 250 Td (Time elapsed.) Tj ET BT /F 6 Tf 180 250 Td (1) Tj ET ' +
      'BT /F 8 Tf 76 75 Td (1. The note.) Tj ET', fonts, '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>');
    const source = extract();
    const page = source.pages[0];
    const marker = page.lines.find(l => l.x === 148)!;
    expect(marker).toBeDefined();
    const { start, end } = marker;
    expect(page.lines.flatMap(l => l.citations ?? [])).toEqual([{ start, end }]);
    expect(selectionText(source, [{ page: 0, start, end }])).toBe('1');
    const layout = buildPdfLayout(source);
    expect(layout.runs.flat().some(r => r.start <= start && r.end > start)).toBe(false);
    expect(layout.blocks.map(b => b.text).join(' ')).toContain('Ship afloat.');
  });

  it('matches encoded double quotes without changing punctuation (#643)', () => {
    const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica ' +
      '/Encoding << /Differences [141 /quotedblleft /quotedblright] >> >>';
    writePage('BT /F 10 Tf 20 160 Td [(\\215New)-210(paths.\\216)-215(\\215Next.\\216)] TJ ET', fonts, font);
    expect(edits('“Newpaths.”“Next.”')).toEqual([{ at: 4, text: ' ' }, { at: 11, text: ' ' }]);
    expect(edits('“Newpaths.””Next.”')).toEqual([]);
  });

  it('keeps an unspaced label separate from a positioned phrase at another location (#664)', () => {
    const font = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /FirstChar 65 /LastChar 122 /Widths [' +
      '600 '.repeat(58) + '] >>';
    writePage('q 10 0 0 10 20 240 cm BT /F 1 Tf 0 0 Td (Red) Tj 1.965 0 Td (pine) Tj ' +
      '2.565 0 Td (cone) Tj ET Q BT /F 10 Tf 20 200 Td (Redpinecone) Tj ET', fonts, font);
    const source = extract();
    const lines = [...source.pages[0].lines].sort((a, b) => a.y - b.y);
    expect(lines.map(l => selectionText(source, [{ ...l, page: 0 }]))).toEqual(['Red pine cone', 'Redpinecone']);
  });

  it('recognizes tight clusters alongside wider printed gaps (#658)', () => {
    writePage('BT /F 10 Tf 20 160 Td -0.26 Tc [(River)-146(banks)-146(with)-146(green)-146(fields.)] TJ ' +
      '0 -20 Td -0.13 Tc [(Compare)-160(results)-160(at)-160(n)-264(=)-264(42)-160(days.)] TJ ' +
      '0 -20 Td 0 Tc [(Narrow)-107(coastal)-113(water)-114(routes.)] TJ ' +
      '0 -20 Td [(Mountain)-110(forest)-124(valley)-140(paths.)] TJ ET');
    expect(edits('Riverbankswithgreenfields.').map((v: { at: number }) => v.at)).toEqual([5, 10, 14, 19]);
    expect(edits('Compareresultsatn = 42days.').map((v: { at: number }) => v.at)).toEqual([7, 14, 16, 22]);
    expect(edits('Narrowcoastalwaterroutes.').map((v: { at: number }) => v.at)).toEqual([6, 13, 18]);
    expect(edits('Mountainforestvalleypaths.')).toEqual([]);
  });

  it('highlights each word across repeated sub-0.105 em gaps in compressed prose (#731)', () => {
    writePage('BT /F 10 Tf 20 160 Td -0.237 Tc [(Bright)-123.6(lan)9.7(terns)-123.6(and)-123.6(paper)-123.6(flowers)] TJ ' +
      '0 -14 Td -0.281 Tc [(decorate)-119.4(the)-119.4(narrow)-119.3(village)-119.4(streets.)] TJ ET');
    const expected = 'Bright lanterns and paper flowers decorate the narrow village streets.';
    const source = extract();
    const layout = buildPdfLayout(source);
    const [sentence] = pdfNarration(layout.blocks, 'en');
    const times = alignWordsToText(sentence.text.match(/[a-z]+/gi)!.map((text, i) =>
      ({ text, start: i, end: i + 1 })), sentence.text);
    const words = wordCues(sentence, layout.blocks.map((_, i) => String(i)), times);
    expect(words.map(word => word.ranges.flatMap(r => pdfRanges(layout, Number(r.block), r.start, r.end))
      .map(r => source.pages[r.page].text.slice(r.start, r.end)).join(''))).toEqual(expected.slice(0, -1).split(' '));
    expect(sentence.text).toBe(expected);
    expect(selectionText(source, selectionOrder(source)[0])).toContain('Bright lanterns and paper flowers');
    expect(edits('Brightlanternsandpaperflowers')).toEqual([6, 14, 17, 22].map(at => ({ at, text: ' ' })));
    expect(edits('Brightlanternsandpaperflowers\nBrightlanternsandpaperflowers')).toEqual([]);
  });

  it('leaves isolated, uneven and tracked adjustments alone in very tight type (#731)', () => {
    writePage('BT /F 10 Tf 20 160 Td -0.237 Tc [(winter)-123.6(light)] TJ ' +
      '0 -20 Td [(Mountain)-119(forest)-123(valley)-120(paths.)] TJ ' +
      '0 -20 Td [(N)-123.6(O)-123.6(V)-123.6(E)-123.6(L)] TJ ET');
    expect(edits('winterlight\nMountainforestvalleypaths.\nNOVEL')).toEqual([]);
  });

  it('checks a short compressed fragment against the same line on either side of a type change (#731)', () => {
    const pair = '[(blue)-123.4(lanterns)] TJ';
    const row = '[(glow)-123.4(above)-123.4(the)-123.4(quiet)-123.4(village)] TJ';
    const tail = '[(near)-123.4(the)-123.4(river.)] TJ';
    const start = 'BT /F 10 Tf 20 160 Td -0.241 Tc ';
    const marker = ' /F 6 Tf 58 3 Td 0 Tc (5) Tj /F 10 Tf 6 -3 Td -0.241 Tc ';
    const first = 'bluelanterns5 glowabovethequietvillage';
    const second = 'glowabovethequietvillage today neartheriver.';
    const offsets = (text: string) => edits(text).map((v: { at: number }) => v.at);
    const encoded = face.replace(' >>', ' /Encoding << /Differences [98 /b 108 /l] >> >>');
    writePage(start + pair + marker + row + ' ET', fonts, encoded);
    expect(offsets(first)).toEqual([4, 18, 23, 26, 31]);
    expect(offsets(first.replace('5 ', '5\n'))).not.toContain(4);
    expect(offsets(first + '\nbluelanterns')).not.toContain(4);
    writePage(start + pair + marker.replace('6 -3', '6 -15') + row + ' ET');
    expect(offsets(first)).not.toContain(4);
    writePage(start + pair.replace('123.4', '119.4') + marker + row + ' ET');
    expect(offsets(first)).not.toContain(4);
    writePage(start + row + ' 120 0 Td -0.291 Tc (today) Tj 27 0 Td -0.241 Tc ' + tail + ' ET');
    expect(offsets(second)).toEqual([4, 9, 12, 17, 35, 38]);
  });

  it('accepts a solitary word gap only on a complete, unambiguous long line (#684)', () => {
    writePage('BT /F 10 Tf 20 160 Td [(neighbourhood)-212.7(celebrations.)] TJ ' +
      '0 -20 Td [(winter)-215(light)] TJ 0 -20 Td [(extraordinary)-80(circumstances.)] TJ ET');
    const words = 'neighbourhoodcelebrations.';
    expect(edits(words)).toEqual([{ at: 13, text: ' ' }]);
    expect(edits(words + '\n' + words)).toEqual([]);
    expect(edits('Another ' + words)).toEqual([]);
    expect(edits('winterlight\nextraordinarycircumstances.')).toEqual([]);
  });

  it('recovers two distinct collapsed pairs in a tightly compensated phrase (#652)', () => {
    const words = ['summer', 'morning', 'grass', 'beside', 'home'];
    const array = words.map(word => '(' + [...word].join(')1000(') + ')').join('');
    writePage('BT /F 10 Tf 20 160 Td 10 Tc [' + array + '] TJ ET');
    const raw = 'sumermorninggrasbesidehome';
    expect(edits(raw)).toEqual([
      { at: 3, text: 'm' }, { at: 5, text: ' ' }, { at: 12, text: ' ' },
      { at: 16, text: 's ' }, { at: 22, text: ' ' },
    ]);
    expect(edits(raw + '\n' + raw)).toEqual([]);
    expect(edits('sumermorninggrasbesideroad')).toEqual([]);
  });

  it('skips the attributed text check when a form clip surrounds the page (#665)', () => {
    function clipCheck(right: number) {
      writePage('BT /F 12 Tf 40 500 Td (A printed sentence.) Tj ET /Art Do',
        fonts + ' /XObject << /Art 6 0 R >>', face,
        stream('BT /F 9 Tf 680 300 Td (An off-page label.) Tj ET',
          '/Type /XObject /Subtype /Form /BBox [0 0 ' + right + ' 783] /Resources << ' + fonts + ' >>'));
      return edits('--clip-check');
    }
    expect(clipCheck(612)).toBe(0);
    expect(clipCheck(280)).toBeGreaterThan(0);
  });

  it('does not rebuild a fully clipped page from raw text, keeping the unmeasured fallback (#665)', () => {
    writePage('/Art Do', fonts + ' /XObject << /Art 6 0 R >>', face,
      stream('BT /F 12 Tf 35 580 Td (Hidden example.) Tj 0 -30 Td (Also hidden.) Tj ET',
        '/Type /XObject /Subtype /Form /BBox [0 100 320 200] /Resources << ' + fonts + ' >>'));
    const source = extract();
    const clipped = source.pages[0];
    expect(clipped.text).toContain('Hidden example.');
    expect(clipped.lines).toEqual([]);
    const unmeasured = { label: '2', text: 'Visible example.', width: 612, height: 783, lines: [] };
    const mixed = { ...source, pages: [clipped, unmeasured] };
    const layout = buildPdfLayout(mixed);
    expect(layout.blocks.map(b => b.text)).toEqual(['Visible example.']);
    expect(selectionOrder(mixed)[0]).toEqual([]);
    expect(selectionText(mixed, selectionOrder(mixed)[1])).toBe('Visible example.');
    expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([[], ['Visible example.']]);
    expect(clipped).toMatchObject({ allTextClipped: true });
    expect(buildPdfLayout(source).blocks).toEqual([]);
    const structure = JSON.parse(sdtFixture(mixed));
    structure.content = ['Hidden example.', 'Also hidden.', unmeasured.text].map((text, i) => ({
      type: 'paragraph', content: [{ text }], anchor: { pageRects: [
        [[0, 35, 577.5, 125, 591], [0, 35, 547.5, 101, 561], [1, 40, 300, 140, 312]][i],
      ] },
    }));
    expect(pdfPlan(buildSdtPdfLayout(mixed, structure), pdfRanges).chapters.map(c => c.texts))
      .toEqual([[], ['Visible example.']]);
  });

  it('aligns a proven ligature to its single original blank for Reading and Download (#696)', () => {
    function fixture(options?: Parameters<typeof ligaturePdf>[0]) {
      writeFileSync(join(tmp, 'test.pdf'), ligaturePdf(options));
      return extract();
    }
    const source = fixture();
    const page = source.pages[0];
    expect(page.text).toBe('A proﬁle is printed.');
    expect(page.originalText).toBe('A pro le is printed.');
    expect(page.text.length).toBe(page.originalText!.length);
    const layout = buildPdfLayout(source);
    expect(layout.blocks[0].text).toBe(page.text);
    expect(pdfHit(layout, 0, 5)).toEqual({ block: 0, offset: 5 });
    expect(pdfRanges(layout, 0, 5, 6)).toEqual([{ page: 0, start: 5, end: 6 }]);
    expect(pdfRanges(layout, 0, 6, 8)).toEqual([{ page: 0, start: 6, end: 8 }]);
    expect(selectionText(source, [{ page: 0, start: 2, end: 8 }])).toBe('proﬁle');
    expect(pdfPlan(layout, pdfRanges).chapters[0].texts).toEqual([page.text]);
    const repeated = fixture({ body:
      'BT /F 10 Tf 70 160 Td (A pro) Tj /G 10 Tf 30 0 Td (\\001) Tj /F 10 Tf 6 0 Td (le is printed.) Tj ET ' +
      'BT /F 10 Tf 70 120 Td (A pro le is printed.) Tj ET' });
    expect(repeated.pages[0].text).toBe('A proﬁle is printed.\nA pro le is printed.');
    const [first, second] = buildPdfLayout(repeated).blocks;
    expect(first.pdfOriginalText).toBe(second.text);
    expect(second.pdfOriginalText).toBeUndefined();

    for (const options of [
      { unicode: '0020' }, { unicode: 'FB02' }, { glyph: 'space' },
      { body: 'BT /F 10 Tf 70 160 Td (A pro le is printed.) Tj /G 10 Tf 30 -80 Td (\\001) Tj ET' },
      { body: 'BT /F 10 Tf 70 160 Td (A pro le is printed.) Tj ET' },
    ]) {
      expect(fixture(options).pages[0].originalText).toBeUndefined();
    }
    const outside = ligaturePdf().replace('range <01> <03>', 'range <02> <03>');
    writeFileSync(join(tmp, 'test.pdf'), outside);
    expect(extract().pages[0].originalText).toBeUndefined();
  });

  it('measures displayed text direction independently of page rotation and source order (#697)', () => {
    function extractTurned(rotation: number, content: string, landscape = false) {
      const box = landscape ? '620 420' : '420 620';
      writePdf([
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 640 640] /CropBox [20 20 ' + box + '] ' +
          '/Rotate ' + rotation + ' /Resources << ' + fonts + ' >> /Contents 5 0 R >>',
        face, stream(content),
      ]);
      return extract().pages[0];
    }
    const normal = 'BT /F 12 Tf 60 220 Td (The second line ends here.) Tj ' +
      '0 24 Td (The first line is longer than the second.) Tj ET';
    const turned = 'BT /F 12 Tf 0 1 -1 0 340 80 Tm (Vertical sample text.) Tj ' +
      '0 -24 Td (Another printed line.) Tj ET';
    for (const angle of [0, 90, 180, 270]) {
      const page = extractTurned(angle, normal);
      expect(page.textRotation).toBe(angle || undefined);
      expect(page.lines).toHaveLength(2);
      expect(page.lines.map(l => page.text.slice(l.start, l.end)).sort()).toEqual([
        'The first line is longer than the second.', 'The second line ends here.',
      ]);
      const sideways = angle === 90 || angle === 270;
      expect([page.width, page.height]).toEqual(sideways ? [600, 400] : [400, 600]);
      expect(page.lines.every(l => l.height > l.width)).toBe(sideways);
    }
    expect(extractTurned(90, turned).textRotation).toBeUndefined();
    expect(extractTurned(0, turned).textRotation).toBe(270);
    expect(extractTurned(0, normal, true).textRotation).toBeUndefined();
    expect(extractTurned(90, normal + ' ' + turned).textRotation).toBeUndefined();
  });
});
