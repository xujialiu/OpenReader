import { describe, expect, it } from 'vitest';

import { segmentDocument } from '../../src/app/segment';
import { createMemoryCache } from '../../src/core/memory-cache';
import { prepareSpeechText } from '../../src/core/speech-text';
import { sectionChapters } from '../../src/offline/model';
import type { StoredClip } from '../../src/playback/clip-cache';
import { createClipFetcher } from '../../src/playback/clips';
import { anchoredRangesOf, utteranceAt } from '../../src/renderer/cursor';
import { standInPage } from './stand-in-page';

function paragraph(markup: string) {
  const page = standInPage();
  const section = page.addSection(3, '<p>' + markup + '</p>');
  page.sweep();
  const blocks = page.blocks(section);
  return { page, blocks, utterances: segmentDocument(blocks, 'en') };
}

describe('whitespace following a floated initial (#484)', () => {
  it('joins the opening word for Reading and Download without changing the source text', async () => {
    const { page, blocks, utterances } = paragraph('\n<span style="float:left">T</span>\n his is important. Next sentence.');
    expect(blocks.map(b => b.text)).toEqual(['\nT\n his is important. Next sentence.']);
    const offline = await page.prepare(3);
    const expected = ['This is important.', 'Next sentence.'];
    expect(utterances.map(u => prepareSpeechText(u.text, true).text)).toEqual(expected);
    for (const locate of [false, true]) {
      expect(sectionChapters(3, offline.blocks, [], 'en', locate)[0].texts).toEqual(expected);
    }
  });

  it('maps both pieces of This, subsequent words, and taps to the original characters', () => {
    const { blocks, utterances } = paragraph('<b><span style="float:left">T</span></b>\n <em>his</em> matters. Again.');
    const id = blocks[0].id;
    expect(anchoredRangesOf(utterances[0], [id], 0, 4)).toEqual([
      { block: id, start: 0, end: 1, text: 'T' }, { block: id, start: 3, end: 6, text: 'his' },
    ]);
    expect(anchoredRangesOf(utterances[0], [id], 5, 12)).toEqual([{ block: id, start: 7, end: 14, text: 'matters' }]);
    for (const offset of [0, 1, 4, 13]) expect(utteranceAt(utterances, [id], id, offset)).toBe(0);
    expect(utteranceAt(utterances, [id], id, 16)).toBe(1);
    expect(anchoredRangesOf(utterances[1], [id], 0, 5)).toEqual([{ block: id, start: 16, end: 21, text: 'Again' }]);
  });

  it('sends the complete word once to the Provider and maps the returned timing across the gap', async () => {
    const { blocks, utterances: [u] } = paragraph('<span style="float:left">T</span> his is important.');
    const asked: string[] = [];
    const fetcher = createClipFetcher({
      voice: 'test', cache: createMemoryCache<StoredClip>({ maxBytes: 4096 }),
      provider: {
        id: 'speechify', capabilities: { wordTimestamps: true }, listVoices: async () => [],
        async synthesize(text) {
          asked.push(text);
          return { audio: 'pcm', samples: new Uint8Array(24), sampleRate: 24000,
            timestamps: [{ start: 0, end: 0.1, charStart: 0, charEnd: 4 }] };
        },
      },
    });
    const clip = await fetcher.fetch(0, u.text, u.speakable);
    expect(asked).toEqual(['This is important.']);
    const timing = clip.words![0];
    const ranges = anchoredRangesOf(u, [blocks[0].id], timing.charStart, timing.charEnd);
    expect(ranges.map(r => blocks[0].text.slice(r.start, r.end))).toEqual(['T', 'his']);
  });

  it('repairs whitespace across wrappers before a double newline can end the sentence', async () => {
    const { page, utterances } = paragraph('\n<span>\n<span style="float:left">W</span>\n</span>\n <em>hy now?</em>');
    expect(utterances.map(u => u.text)).toEqual(['Why now?']);
    const offline = await page.prepare(3);
    expect(sectionChapters(3, offline.blocks, [], 'en')[0].texts).toEqual(['Why now?']);
  });

  it('keeps later Blocks mapped when a rejoined sentence starts with a drop cap', () => {
    const page = standInPage();
    const section = page.addSection(1, '<p><span style="float:left">T</span> his is</p><p>one sentence.</p>');
    page.sweep();
    const blocks = page.blocks(section);
    const [u] = segmentDocument(blocks, 'en');
    expect(u.text).toBe('This is one sentence.');
    expect(anchoredRangesOf(u, blocks.map(b => b.id), 8, 11)).toEqual([{ block: '1.1', start: 0, end: 3, text: 'one' }]);
    expect(sectionChapters(1, blocks, [], 'en', true)[0].texts).toEqual(['This is ', 'one sentence.']);
  });

  it.each([
    ['T', 'his', 'This'], ['T', 'he', 'The'], ['“W', 'e', '“We'], ['A', 's', 'As'],
    ['I', 'n', 'In'], ['I', '’ll', 'I’ll'], ['A', 'worker', 'A worker'], ['A', 'sign', 'A sign'],
    ['I', 'was', 'I was'], ['“I', 'was', '“I was'], ['O', 'captain', 'O captain'],
    ['T', 'Smith', 'T Smith'], ['T', '42', 'T 42'],
  ])('handles %s followed by %s', (initial, rest, expected) => {
    const { utterances } = paragraph('<span style="float:left">' + initial + '</span> ' + rest + '.');
    expect(utterances.map(u => u.text)).toEqual([expected + '.']);
  });

  it('requires a floated initial in English prose and respects explicit line breaks', () => {
    const cap = '<span style="float:left">T</span>';
    expect(paragraph('<span>T</span> his.').utterances[0].text).toBe('T his.');
    expect(paragraph('See ' + cap + ' his.').utterances[0].text).toBe('See T his.');
    expect(paragraph(cap + '<br/>his.').utterances[0].text).toBe('T\nhis.');
    const { blocks } = paragraph(cap + ' his.');
    expect(segmentDocument(blocks, 'de')[0].text).toBe('T his.');
    expect(segmentDocument(blocks, 'en-GB')[0].text).toBe('This.');
  });
});
