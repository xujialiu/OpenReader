import { describe, expect, it } from 'vitest';

import type { PdfLayout, PdfPage } from '../../../src/core/document/pdf';
import { buildPdfLayout, pdfHit, pdfRanges } from '../../../src/core/document/pdf-layout';
import { selectionOrder } from '../../../src/core/document/pdf-passage';
import { segmentNarration } from '../../../src/core/segmenter/sentencex';
import { pdfPlan } from '../../../src/offline/pdf-plan';

type Row = [text: string, x?: number, width?: number, height?: number, y?: number];

function page(...rows: Row[]): PdfPage {
  const data: PdfPage = { text: '', width: 320, height: 460, label: '', lines: [] };
  for (const [i, [text, x = 32, width = 240, height = 12.8, y = 75 + i * 12]] of rows.entries()) {
    if (i) data.text += '\n';
    const start = data.text.length;
    data.text += text;
    data.lines.push({ start, end: data.text.length, x, width, height, y });
  }
  return data;
}

function read(...pages: PdfPage[]) {
  return buildPdfLayout({ pages, outline: [] });
}

function narration(layout: PdfLayout) {
  return segmentNarration(layout.blocks, layout.language).map(u => u.text);
}

function checkRanges(layout: PdfLayout) {
  for (const [block, runs] of layout.runs.entries()) {
    for (const { page, start, end, offset } of runs) {
      const raw = layout.source.pages[page].text.slice(start, end);
      expect(layout.blocks[block].text.slice(offset, offset + raw.length)).toBe(raw);
      expect(pdfRanges(layout, block, offset, offset + raw.length)).toEqual([{ page, start, end }]);
      expect(pdfHit(layout, page, start)).toEqual({ block, offset });
      expect(pdfHit(layout, page, end - 1)).toEqual({ block, offset: offset + raw.length - 1 });
    }
  }
}

describe('English PDF paragraphs (#641)', () => {
  it('separates short replies even when consecutive paragraphs have the same inset', () => {
    const p = page(
      ['‘Do you remember the long road', 42.4, 230],
      ['that wound along the coast and over the'],
      ['hill to the old mill?’', 32, 193],
      ['‘No.’', 42.4, 30],
      ['‘Shall we take it again?’', 42.4, 133],
      ['He nodded.', 44, 54],
    );
    const layout = read(p);
    const texts = [
      '‘Do you remember the long road that wound along the coast and over the hill to the old mill?’',
      '‘No.’', '‘Shall we take it again?’', 'He nodded.',
    ];
    expect(layout.blocks.map(b => b.text)).toEqual(texts);
    expect(narration(layout)).toEqual(texts);
    expect(pdfHit(layout, 0, p.text.indexOf('‘No.'))).toEqual({ block: 1, offset: 0 });
    checkRanges(layout);
  });

  it('keeps flush wraps but starts the indented quotation after a colon', () => {
    const layout = read(page(
      ['Rain fell on the harbour.'],
      ['She turned to the crew and called:', 32, 211],
      ['‘Set sail now,’ she said, ‘while', 42, 230],
      ['the tide is high.’', 32, 96],
    ));
    expect(layout.blocks.map(b => b.text)).toEqual([
      'Rain fell on the harbour. She turned to the crew and called:',
      '‘Set sail now,’ she said, ‘while the tide is high.’',
    ]);
  });

  it('does not split an inline quotation, a lowercase continuation or aligned full lines', () => {
    const layout = read(page(
      ['On the hill a weathered sign said'],
      ['‘Keep away.’ Below it was a warning'],
      ['in faded ink that was', 42, 230],
      ['hard to read.'],
      ['We walked on.'],
    ));
    expect(layout.blocks).toHaveLength(1);
  });

  it('keeps a hanging indent in one paragraph', () => {
    const layout = read(page(
      ['Earlier text.'],
      ['The earlier paragraph ends here.', 32, 178],
      ['The first line begins at the margin and'],
      ['the remaining lines are inset.', 44, 228],
      ['This is still part of the note.', 44, 188],
    ));
    expect(layout.blocks.at(-1)?.text).toBe(
      'The first line begins at the margin and the remaining lines are inset. This is still part of the note.',
    );
  });

  it('sees the paragraph inset even after two lines beside a drop capital', () => {
    const layout = read(page(
      ['One morning they lit a fire in the', 31, 241, 36, 70],
      ['courtyard behind the house.', 40.5, 224, 12.8, 87],
      ['In the evening they brought the', 44, 228, 12.8, 99],
      ['remaining wood back indoors and'],
      ['closed the front door.', 32, 122],
    ));
    expect(layout.blocks.map(b => b.text)).toEqual([
      'One morning they lit a fire in the courtyard behind the house.',
      'In the evening they brought the remaining wood back indoors and closed the front door.',
    ]);
  });
});

describe('Oversized PDF prose lines (#645)', () => {
  it('keeps the rest of a broken word on a line enlarged by a raised number', () => {
    const p = page(
      ['We followed the wooded path', 32, 240, 10.6, 90],
      ['until we found the missing com-', 32, 240, 10.6, 101.5],
      ['pass.¹', 32, 31, 14.4, 109.2],
      ['We turned east.', 43, 92, 10.6, 124.5],
    );
    const layout = read(p);
    expect(layout.blocks.map(b => b.text)).toEqual([
      'We followed the wooded path until we found the missing compass.¹', 'We turned east.',
    ]);
    expect(pdfHit(layout, 0, p.text.indexOf('-'))).toBeNull();
    expect(p.lines[2].height).toBe(14.4);
    checkRanges(layout);
  });

  it('follows the centres of successive overlapping boxes with regular body spacing', () => {
    const layout = read(page(
      ['At dawn the temperature', 32, 240, 9.5, 70],
      ['fell below 3 °C and', 32, 240, 9.5, 83],
      ['the first ice covered a sur-', 32, 240, 42.6, 79.45],
      ['face of about 10 m² in the', 32, 240, 42.6, 92.45],
      ['shade of the mountain.', 32, 124, 9.5, 122],
      ['We waited.', 42, 88, 9.5, 135],
    ));
    expect(narration(layout)).toEqual([
      'At dawn the temperature fell below 3 °C and the first ice covered a surface of about 10 m² in the shade of the mountain.',
      'We waited.',
    ]);
    checkRanges(layout);
  });

  it('keeps a separate larger heading and an explicitly outlined overlapping title', () => {
    const p = page(
      ['Our path ended.', 32, 186, 10.6, 75],
      ['The Return Journey', 32, 200, 14.4, 90],
      ['We returned by boat.', 32, 147, 10.6, 112],
      ['A New Beginning', 32, 178, 14.4, 119.7],
      ['We started again.', 32, 163, 10.6, 136],
    );
    const layout = buildPdfLayout({
      pages: [p], outline: [{ title: 'A New Beginning', page: 0, depth: 0 }],
    });
    expect(layout.blocks.filter(b => b.role === 'heading').map(b => b.text)).toEqual([
      'The Return Journey', 'A New Beginning',
    ]);
  });

  it('does not flatten display lettering on a title page', () => {
    const layout = read(page(
      ['Proceedings of the', 32, 200, 14, 100],
      ['RIVER SURVEY', 32, 256, 29, 111],
      ['Autumn meeting', 32, 158, 14, 160],
    ));
    expect(layout.blocks[1]).toMatchObject({ text: 'RIVER SURVEY', role: 'heading' });
  });

  it('follows aligned body margins across repeated tall boxes with a normal top-to-top advance', () => {
    const layout = read(page(
      ['We walked all the way to the', 32, 236, 9.6, 70],
      ['bridge before the first morn-', 32, 236, 9.6, 82],
      ['ing train came into the sta-', 32, 236, 17.4, 94],
      ['tion beside the old stream', 32, 236, 17.4, 106],
      ['near our house.', 32, 112, 9.6, 118],
    ));
    expect(narration(layout)).toEqual([
      'We walked all the way to the bridge before the first morning train came into the station beside the old stream near our house.',
    ]);
    checkRanges(layout);
  });

  it('keeps ordinary body type after numerous small chart labels', () => {
    const labels = Array.from({ length: 12 }, (_, i): Row => ['Region ' + (i + 1), 32, 48, 5, 65 + i * 7]);
    const layout = read(page(
      ...labels,
      ['The walk', 32, 104, 16, 167],
      ['The crew walked through a large for-', 47, 225, 10, 192],
      ['est before reaching the outer boundary', 32, 240, 10, 204],
      ['of the quiet village, where they saw', 32, 240, 10, 216],
      ['a family waiting for them near the old', 32, 240, 10, 228],
      ['ferry landing on the eastern side of the', 32, 240, 10, 240],
      ['river crossing that led them into town.', 32, 221, 10, 252],
      ['Figure 5. The trail to a small vil-', 32, 240, 10, 367],
      ['lage.', 32, 27, 10, 379],
    ));
    expect(layout.blocks.slice(-2).map(b => b.role)).toEqual(['heading', 'paragraph']);
    expect(layout.blocks.at(-1)?.text).toContain('large forest before');
    expect(narration(layout).join(' ')).not.toContain('The trail');
    checkRanges(layout);
  });

  it('does not extend bibliography filtering over a later set of plates', () => {
    const labels = Array.from({ length: 12 }, (_, i): Row => ['District ' + (i + 1), 32, 48, 5, 201 + i * 7]);
    const prose = Array.from({ length: 6 }, (_, i): Row => [
      'The routes shown include minor roads.', 32, 240, 10, 98 + i * 12,
    ]);
    const layout = read(
      page(['References'], ['1. North, J. A map.']),
      page(['Maps and charts', 32, 132, 10, 60], ['Figure 5. The road network.', 32, 174, 10, 86], ...prose, ...labels),
    );
    expect(narration(layout)).toContain('The routes shown include minor roads.');
    expect(layout.blocks.some(b => b.text.includes('North, J.'))).toBe(false);
  });
});

describe('PDF display headings (#649)', () => {
  it('ends a modestly enlarged centered heading before its opening sentence', () => {
    const layout = read(page(
      ['We still had time.', 32, 115, 10.6, 72],
      ['The Last Boat', 99, 106, 11.7, 96],
      ['At six the fog lifted and the', 32, 240, 10.6, 114],
      ['light returned.', 32, 92, 10.6, 125.5],
    ));
    expect(layout.blocks[1]).toMatchObject({ text: 'The Last Boat', role: 'heading' });
    expect(narration(layout)).toEqual(['We still had time.', 'The Last Boat', 'At six the fog lifted and the light returned.']);
    checkRanges(layout);
  });

  it('keeps the two centered title lines together below a separate chapter label', () => {
    const layout = read(page(
      ['Chapter 4', 116, 72, 18, 50],
      ['CROSSING THE', 86, 132, 17.6, 103],
      ['RIVER', 124, 56, 17.6, 123],
      ['A gull called.', 32, 92, 10.6, 174],
      ['Soon another bird arrived and', 43, 229, 10.6, 186],
      ['settled on the rail.', 32, 107, 10.6, 198],
      ['We watched.', 43, 65, 10.6, 210],
    ));
    expect(narration(layout).slice(0, 3)).toEqual(['Chapter 4', 'CROSSING THE RIVER', 'A gull called.']);
    expect(layout.blocks[1].role).toBe('heading');
    checkRanges(layout);
  });

  it('joins the two printed lines of a numbered title while preserving separate outline entries', () => {
    const p = page(
      ['Exploring the Northern', 32, 224, 15.9, 70],
      ['Coast', 32, 53, 15.9, 90],
      ['Map', 32, 47, 15.9, 130],
      ['Locations', 32, 96, 15.9, 150],
      ['We started here.', 32, 119, 10, 180],
      ['The road was narrow and', 43, 229, 10, 192],
      ['the day was long.', 32, 93, 10, 204],
      ['We turned back and found', 43, 229, 10, 216],
      ['the harbour again.', 32, 100, 10, 228],
    );
    const layout = buildPdfLayout({
      pages: [p],
      outline: ['2. Exploring the Northern Coast', 'Map', 'Locations'].map(title => ({ title, page: 0, depth: 0 })),
    });
    expect(layout.blocks.slice(0, 3).map(b => b.text)).toEqual(['Exploring the Northern Coast', 'Map', 'Locations']);
    expect(layout.anchors.get('h1')).toBe(1);
    expect(layout.anchors.get('h2')).toBe(2);
  });

  it('ends the outlined heading after both same-baseline fragments', () => {
    const p = page(
      ['An earlier paragraph.'],
      ['2.3.1', 32, 26, 10, 128],
      ['The voyage', 70, 100, 10, 128],
      ['A new story begins.', 32, 160, 9, 146],
      ['The sea was calm.', 43, 130, 9, 158],
    );
    const layout = buildPdfLayout({
      pages: [p], outline: [{ title: '2.3.1 The voyage', page: 0, depth: 0 }],
    });
    expect(layout.blocks[layout.anchors.get('h0')!]).toMatchObject({ role: 'heading', text: '2.3.1 The voyage' });
    expect(layout.blocks.at(-2)?.text).toBe('A new story begins.');
    checkRanges(layout);
  });

  it('uses an outline hyphen as evidence for a typographic hyphen at a title wrap', () => {
    const p = page(
      ['Journal notes.', 32, 122, 10, 65],
      ['A Long‐', 32, 235, 25, 107],
      ['distance Voyage', 32, 216, 17, 136],
      ['The crew assembled.', 32, 144, 10, 176],
      ['We gathered rope.', 43, 123, 10, 188],
    );
    const layout = buildPdfLayout({
      pages: [p], outline: [{ title: 'A Long-distance Voyage', page: 0, depth: 0 }],
    });
    expect(layout.anchors.get('h0')).toBe(1);
    expect(layout.blocks[1]).toMatchObject({ text: 'A Long‐distance Voyage', role: 'heading' });
    expect(pdfHit(layout, 0, p.text.indexOf('‐'))?.block).toBe(1);
    checkRanges(layout);
  });

  it('keeps flush body lines and a centered line in ordinary type within the paragraph', () => {
    const layout = read(page(
      ['We continued', 32, 240, 11.7, 75],
      ['up a winding path', 32, 240, 10.6, 90],
      ['to the lake', 106, 92, 10.6, 106],
      ['near our village.', 32, 240, 10.6, 122],
    ));
    expect(layout.blocks).toHaveLength(1);
  });
});

describe('English PDF spelling at a wrap (#653)', () => {
  it('joins attested words in capitals and mixed case while retaining unfamiliar names', () => {
    const first = page(['We expected sunshine in RiverTown.', 32, 204], ['They promised SUN-']);
    const second = page(['SHINE over River-'], ['Town and North-'], ['East Harbor.']);
    const layout = read(first, second);
    expect(narration(layout)).toEqual([
      'We expected sunshine in RiverTown.', 'They promised SUNSHINE over RiverTown and North-East Harbor.',
    ]);
    expect(pdfHit(layout, 0, first.text.length - 1)).toBeNull();
    expect(pdfHit(layout, 1, 0)?.block).toBe(layout.blocks.length - 1);
    checkRanges(layout);
  });

  it('preserves the suspended hyphen and puts an unmapped space before the conjunction', () => {
    const p = page(['We offer two-'], ['or three-day walks.']);
    const layout = read(p);
    expect(narration(layout)).toEqual(['We offer two- or three-day walks.']);
    const hyphen = p.text.indexOf('-');
    expect(pdfHit(layout, 0, hyphen)).toEqual({ block: 0, offset: hyphen });
    expect(pdfRanges(layout, 0, hyphen + 1, hyphen + 2)).toEqual([]);
    expect(pdfHit(layout, 0, p.text.indexOf('or'))).toEqual({ block: 0, offset: hyphen + 2 });
    checkRanges(layout);
  });

  it('keeps tens, corroborated multi-part compounds and typographic hyphens', () => {
    const layout = read(page(
      ['The well‐lit shop offered fixed-rate and half-price deals.'],
      ['The first forty-'], ['seven buyers found well-'],
      ['lit and fixed-'], ['price stalls in a state-of-'], ['the-art hall.'],
    ));
    expect(narration(layout)).toEqual([
      'The well‐lit shop offered fixed-rate and half-price deals.',
      'The first forty-seven buyers found well-lit and fixed-price stalls in a state-of-the-art hall.',
    ]);
    checkRanges(layout);
  });

  it('uses evidence from both parts without guessing from standalone words alone', () => {
    const layout = read(page(
      ['We saw cream-colored walls and warm-looking rooms.'],
      ['The cream-'], ['looking paint was fresh.'],
      ['The news was printed on paper. The news-'], ['paper arrived today.'],
      ['One drawing showed a fire and a place by the fireplace.'],
      ['The fire-'], ['place was cold.'],
    ));
    expect(narration(layout).slice(1)).toEqual([
      'The cream-looking paint was fresh.', 'The news was printed on paper.', 'The newspaper arrived today.',
      'One drawing showed a fire and a place by the fireplace.', 'The fireplace was cold.',
    ]);
  });
});

describe('PDF word evidence (#653)', () => {
  it('leaves URL hyphens alone even when the prose uses a closed spelling', () => {
    const layout = read(page(['The MoonLight project lives at https://example.org/Moon-'], ['Light.']));
    expect(layout.blocks[0].text).toBe('The MoonLight project lives at https://example.org/Moon-Light.');
  });

  it('matches a ligature for spelling only and maps the original glyph', () => {
    const layout = read(page(['A ﬁsh tank was for sale.'], ['Two F-'], ['ISH swam inside.']));
    expect(layout.blocks[0].text).toBe('A ﬁsh tank was for sale. Two FISH swam inside.');
    checkRanges(layout);
  });

  it('keeps a connecting word in an extended modifier', () => {
    const layout = read(page(['We watched the out-of-'], ['town visitors arrive.']));
    expect(layout.blocks[0].text).toBe('We watched the out-of-town visitors arrive.');
  });
});

describe('Floated PDF figures (#656)', () => {
  it('finishes the interrupted prose before a leading label and wrapped caption', () => {
    const p = page(['Our boat passed a cluster of', 32, 240, 10, 346]);
    const q = page(
      ['FIGURE 2.5', 32, 62, 10, 175],
      ['The southern shore as seen from', 32, 240, 10, 188],
      ['the water.', 32, 65, 10, 201],
      ['small green islands.', 32, 126, 10, 234],
      ['Next we found a pier.', 32, 150, 10, 260],
    );
    const layout = read(p, q);
    const full = 'Our boat passed a cluster of small green islands.';
    expect(layout.blocks.map(b => b.text)).toEqual([
      full, 'Next we found a pier.',
    ]);
    expect(narration(layout)[0]).toBe(full);
    expect(pdfHit(layout, 1, q.text.indexOf('small'))?.block).toBe(0);
    expect(pdfHit(layout, 1, 0)).toBeNull();
    const plan = pdfPlan(layout, pdfRanges);
    expect(plan.chapters[0].texts).toEqual([full]);
    expect(plan.chapters[1].texts).toEqual(narration(layout));
    expect(selectionOrder(layout.source)[1].map(r => r.start)).toEqual(q.lines.map(l => l.start));
    checkRanges(layout);
  });

  it('recognizes a same-baseline figure label and a caption on a separate band', () => {
    const layout = read(page(['The wind carried the']), page(
      ['\ufffc', 48, 224, 50, 20],
      ['Figure 3.', 32, 48, 11, 81],
      ['Two paths through', 84, 174, 11, 81],
      ['the trees.', 32, 104, 11, 92],
      ['smoke away.', 32, 90, 11, 127],
    ));
    expect(narration(layout)).toEqual(['The wind carried the smoke away.']);
    checkRanges(layout);
  });

  it('skips a trailing caption without interrupting the last paragraph', () => {
    const p = page(
      ['We waited.', 32, 90, 10, 80],
      ['Clouds were gathering on the', 32, 240, 10, 106],
      ['horizon and we could see', 32, 240, 10, 119],
      ['Figure 3. The view from the pier.', 32, 216, 10, 356],
    );
    const layout = read(p, page(['rain in the distance.']));
    const full = 'Clouds were gathering on the horizon and we could see rain in the distance.';
    expect(layout.blocks.map(b => b.text)).toEqual(['We waited.', full]);
    const plan = pdfPlan(layout, pdfRanges);
    expect(plan.chapters[0].texts).toEqual(narration(layout));
    expect(plan.chapters[1].texts).toEqual([full]);
    expect(pdfHit(layout, 0, p.text.indexOf('Clouds'))?.block).toBe(1);
    expect(pdfHit(layout, 1, 0)?.block).toBe(1);
    checkRanges(layout);
  });

  it('keeps the paragraph following a figure ahead of the next page', () => {
    const layout = read(page(
      ['The first report included', 32, 240, 10, 100],
      ['Figure 3. A route map.', 32, 136, 10, 164],
      ['The road continued to the', 32, 240, 10, 204],
      ['lake beyond the hill.', 32, 130, 10, 217],
    ), page(['a separate note.']));
    expect(layout.blocks[0].text).toBe('The first report included');
    expect(layout.blocks[1].text).toBe('The road continued to the lake beyond the hill.');
  });

  it('keeps prose after a caption across a full stop or page gap and retains ordinary references', () => {
    const p = page(
      ['Figure 4. A hidden bay.', 32, 140, 10, 150],
      ['a short line of prose.', 32, 160, 10, 185],
    );
    for (const layout of [read(page(['The tide rose.']), p), read(page(['The tide rose']), page(), p)]) {
      expect(layout.blocks.map(b => b.text)).toEqual([layout.source.pages[0].text, 'a short line of prose.']);
    }
    const layout = read(page(['We compared the boats in']), page(
      ['Figure 4 with those that were'],
      ['already at sea.'],
    ));
    expect(layout.blocks.map(b => b.text).join(' ')).toBe('We compared the boats in Figure 4 with those that were already at sea.');
  });
});

describe('Personal titles across PDF breaks (#661)', () => {
  it('maps a sentence to both pages when the surname starts the second page', () => {
    const a = page(['We waited. The door opened and Mrs.']);
    const b = page(['Vale came in. The room fell silent.']);
    const layout = read(a, b);
    const full = 'The door opened and Mrs. Vale came in.';
    expect(narration(layout)).toEqual(['We waited.', full, 'The room fell silent.']);
    expect(pdfHit(layout, 1, 0)?.block).toBe(pdfHit(layout, 0, a.text.indexOf('Mrs.'))?.block);
    expect(pdfPlan(layout, pdfRanges).chapters.map(c => c.texts)).toEqual([
      ['We waited.', full], [full, 'The room fell silent.'],
    ]);
    checkRanges(layout);
  });

  it('joins the two columns at an honorific', () => {
    const layout = read(page(['I saw Mr.', 18, 119], ['Lake there.', 176, 124, 12.8, 75]));
    expect(narration(layout)).toEqual(['I saw Mr. Lake there.']);
  });

  it('respects real endings, headings and skipped pages', () => {
    const a = page(['I saw Mr.']);
    expect(read(a, page(), page(['Lake House.'])).blocks).toHaveLength(2);
    expect(read(a, page(['Introduction'])).blocks).toHaveLength(2);
    expect(read(page(['It was May.']), page(['Lake House.'])).blocks).toHaveLength(2);
  });
});

describe('Physical PDF wraps (#663)', () => {
  it('rejoins a double-spaced word at its original offsets', () => {
    const p = page(
      ['Our route through the coun-', 47, 225, 8.5, 100],
      ['tryside took all morning.', 32, 240, 8.5, 118],
    );
    const layout = read(p);
    expect(narration(layout)).toEqual(['Our route through the countryside took all morning.']);
    expect(pdfHit(layout, 0, p.text.indexOf('-'))).toBeNull();
    checkRanges(layout);
  });

  it('keeps a narrower centered final line directly under the first', () => {
    const layout = read(page(
      ['Preface.', 32, 60, 10, 56],
      ['All beginnings are uncer-', 32, 256, 10, 90],
      ['tain.', 148, 24, 10, 102],
      ['The day continued', 32, 256, 10, 150],
      ['until dusk.', 32, 58, 10, 162],
    ));
    expect(narration(layout)).toEqual(['Preface.', 'All beginnings are uncertain.', 'The day continued until dusk.']);
    checkRanges(layout);
  });

  it('does not separate the parts of a caption when its final line is centered', () => {
    const layout = read(page(
      ['Earlier text.', 32, 60, 10, 56],
      ['Figure 8. A view of the road from the', 32, 256, 10, 90],
      ['other side.', 133, 54, 10, 102],
      ['The day continued', 32, 256, 10, 150],
      ['until dusk.', 32, 58, 10, 162],
    ));
    expect(narration(layout)).toEqual(['Earlier text.', 'The day continued until dusk.']);
  });

  it('reads both parts of a line around an inline object and finishes its last word', () => {
    const p = page(
      ['A short note.', 32, 60, 10, 56],
      ['We marked the first', 32, 177, 10, 94],
      ['\ufffc', 211, 14, 7, 95],
      ['route care-', 227, 64, 10, 94],
      ['fully.', 32, 42, 10, 106],
      ['Another note.', 32, 69, 10, 170],
    );
    const layout = read(p);
    expect(narration(layout)).toEqual(['A short note.', 'We marked the first route carefully.', 'Another note.']);
    expect(pdfHit(layout, 0, p.text.indexOf('\ufffc'))).toBeNull();
    checkRanges(layout);
  });

  it('keeps a real gap and a title separate from an unfinished body line', () => {
    expect(read(page(['Heading-', 32, 210, 10, 90], ['new text', 32, 200, 10, 129])).blocks).toHaveLength(2);
    const layout = read(page(['Previous text.'], ['An open line-'], ['introduction']));
    expect(layout.blocks.at(-1)).toMatchObject({ role: 'heading', text: 'introduction' });
  });
});

it('keeps a sentence together between two captioned plots on consecutive pages (#734)', () => {
  const p = page(
    ['A', 176, 6, 11, 105],
    ['B', 176, 6, 11, 242],
    ['C', 176, 6, 11, 352],
    ['We came to a clearing.', 26, 120, 12, 360],
    ['• The road was narrow', 26, 124, 12, 372],
    ['and the bridge ahead', 38, 112, 12, 384],
    ['Fig. 1.4 Crossings.', 170, 136, 10, 378],
    ['(A) Old. (B) New. (C) Both.', 170, 128, 10, 388],
  );
  const q = page(
    ['A', 42, 6, 11, 147], ['B', 177, 6, 11, 147],
    ['Fig. 1.5 (A) Road. (B) Bridge.', 62, 154, 10, 168],
    ['could barely be seen.', 26, 118, 12, 185],
    ['We stopped.', 26, 89, 12, 220],
  );
  const layout = read(p, q);
  const full = '• The road was narrow and the bridge ahead could barely be seen.';
  expect(narration(layout)).toContain(full);
  const plan = pdfPlan(layout, pdfRanges);
  for (const chapter of plan.chapters) expect(chapter.texts).toContain(full);
  expect(pdfHit(layout, 0, p.text.indexOf('bridge'))?.block).toBe(pdfHit(layout, 1, q.text.indexOf('could'))?.block);
  for (const [index, sheet] of [p, q].entries()) {
    const ranges = selectionOrder(layout.source)[index];
    expect(ranges).toHaveLength(sheet.lines.length);
    for (const l of sheet.lines.filter(l => l.width === 6)) expect(pdfHit(layout, index, l.start)).toBeNull();
    expect(pdfHit(layout, index, sheet.text.indexOf('Fig.'))).toBeNull();
  }
  expect(narration(layout)).toEqual(['We came to a clearing.', full, 'We stopped.']);
  expect(plan.chapters.flatMap(c => c.texts)).toEqual(['We came to a clearing.', full, full, 'We stopped.']);
  checkRanges(layout);
});
