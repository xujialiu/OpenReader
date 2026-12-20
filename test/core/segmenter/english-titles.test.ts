import { describe, expect, it } from 'vitest';

import { segmentNarration, splitWithSentencex } from '../../../src/core/segmenter/sentencex';
import { sectionChapters } from '../../../src/offline/model';

describe('English personal titles after punctuation (#662)', () => {
  it.each([
    ['en', '‘Mr. Vale came home. The lamp was lit.', ['‘Mr. Vale came home.', 'The lamp was lit.']],
    ['en-GB', 'Only one person—Mrs. Lake arrived. We left.', ['Only one person—Mrs. Lake arrived.', 'We left.']],
    ['eng', 'I knew—Dr. Fields was right.', ['I knew—Dr. Fields was right.']],
  ] as const)('keeps %s titles with the name in Reading and Download', (language, text, expected) => {
    expect(splitWithSentencex(language, text)).toEqual(expected);
    const blocks = [{ text }];
    expect(segmentNarration(blocks, language).map(u => u.text)).toEqual(expected);
    expect(sectionChapters(0, blocks, [], language).flatMap(c => c.texts)).toEqual(expected);
  });

  it('maps repeated titles with different original whitespace to the right offsets', () => {
    const text = '‘Mr.  Vale walked. ‘Mr.\tVale walked. So did I.';
    const utterances = segmentNarration([{ text }], 'en');
    expect(utterances.map(u => u.text)).toEqual(['‘Mr.  Vale walked.', '‘Mr.\tVale walked.', 'So did I.']);
    for (const { text: spoken, spans } of utterances) {
      expect(spans).toHaveLength(1);
      expect(text.slice(spans[0].start, spans[0].end)).toBe(spoken);
    }
  });

  it('leaves ordinary English sentences, abbreviations, and separate Blocks alone', () => {
    expect(splitWithSentencex('en', 'It was May. Mr. Lake arrived. She said no. We left.')).toEqual([
      'It was May.', 'Mr. Lake arrived.', 'She said no.', 'We left.',
    ]);
    expect(segmentNarration([{ text: '‘Mr.' }, { text: 'Vale arrived.' }], 'en').map(u => u.text))
      .toEqual(['‘Mr.', 'Vale arrived.']);
  });

  it.each(['fr', 'de-DE'])('respects the original %s boundaries', language => {
    expect(splitWithSentencex(language, '‘Mr. Vale arrived.')).toEqual(['‘Mr.', 'Vale arrived.']);
  });
});
