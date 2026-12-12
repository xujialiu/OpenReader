import { describe, expect, it } from 'vitest';

import { segmentDocument } from '../../src/app/segment';
import { createMemoryCache } from '../../src/core/memory-cache';
import type { SynthesisResult, TTSProvider } from '../../src/core/providers/types';
import { prepareSpeechText, restoreSpeechOffsets } from '../../src/core/speech-text';
import { sectionChapters } from '../../src/offline/model';
import { downloadSpeech } from '../../src/offline/speech';
import type { StoredClip } from '../../src/playback/clip-cache';
import { createClipFetcher } from '../../src/playback/clips';
import { anchoredRangesOf } from '../../src/renderer/cursor';

/**
 * #183: a bracket group with a sentence end inside it, such as a game novel's
 * `<Level Up!>`, reaches the Provider without its brackets in Play and in a
 * Download. The brackets are stripped one Utterance at a time, so this holds
 * only while the splitter keeps the group in one Utterance.
 */
async function played(text: string, pairs: string, language: string): Promise<string[]> {
  const asked: string[] = [];
  const provider: TTSProvider = {
    id: 'speechify',
    capabilities: { wordTimestamps: false },
    listVoices: async () => [],
    synthesize: async (t) => {
      asked.push(t);
      return { audio: 'pcm', samples: new Uint8Array(48), sampleRate: 24_000 } as SynthesisResult;
    },
  };
  const fetcher = createClipFetcher({ provider, voice: 'ava', cache: createMemoryCache<StoredClip>({ maxBytes: 1_000_000 }), brackets: { strip: true, pairs } });
  const utterances = segmentDocument([{ text }], language);
  for (let i = 0; i < utterances.length; i++) await fetcher.fetch(i, utterances[i].text, utterances[i].speakable);
  return asked;
}

function downloaded(text: string, pairs: string, language: string): string[] {
  const texts = sectionChapters(0, [{ text, role: 'paragraph' }], [], language).flatMap((chapter) => chapter.texts);
  return texts.map((t) => downloadSpeech(t, { stripBrackets: true, bracketPairs: pairs }));
}

const CASES: [text: string, pairs: string, language: string, sent: string[]][] = [
  ['<Level Up!>', '<> []', 'en', ['Level Up!']],
  ['<You have absorbed enough Qi for a breakthrough!>', '<> []', 'en', ['You have absorbed enough Qi for a breakthrough!']],
  ['<Quest complete!> <Reward: 100 gold.>', '<> []', 'en', ['Quest complete! Reward: 100 gold.']],
  ['[Unique Ability(2): Requires level 3 to activate. Deals more damage.]', '<> []', 'en', ['Unique Ability(2): Requires level 3 to activate. Deals more damage.']],
  ['[10 points spent. [Haste] obtained.]', '<> []', 'en', ['10 points spent. Haste obtained.']],
  ['【恭喜你升级了。】', '【】', 'zh', ['恭喜你升级了。']],
];

describe('a bracket group with a sentence end inside it (#183)', () => {
  it.each(CASES)('Play sends %j without its brackets', async (text, pairs, language, sent) => {
    expect(await played(text, pairs, language)).toEqual(sent);
  });

  it.each(CASES)('a Download sends %j without its brackets', (text, pairs, language, sent) => {
    expect(downloaded(text, pairs, language)).toEqual(sent);
  });
});

describe('a short group at the 4,096-unit cut (#559)', () => {
  it.each([
    ['en', 'walk '.repeat(818), '[Your health has increased.]', 'Your health has increased.'],
    ['en', 'walk '.repeat(818), '<New skill: Fireball.>', 'New skill: Fireball.'],
    ['zh', '甲'.repeat(4093), '[好呀]', '好呀'],
    ['zh', '甲'.repeat(4093), '【完成！】', '完成！'],
  ])('keeps both brackets for filtering in Reading and Download, case %#', async (language, prefix, group, word) => {
    const pairs = '<> [] 【】';
    const text = prefix + group;
    const expected = [prefix.trimEnd(), word];
    expect(await played(text, pairs, language)).toEqual(expected);
    expect(downloaded(text, pairs, language)).toEqual(expected);
    expect(segmentDocument([{ text }], language).map((u) => u.text)).toEqual([prefix.trimEnd(), group]);
  });

  it('keeps the exact limit in one request', async () => {
    const prefix = '甲'.repeat(4092);
    expect(await played(prefix + '[好呀]', '[]', 'zh')).toEqual([prefix + '好呀']);
  });

  it('maps a Word Timing past both a floated initial and the cut (#484)', () => {
    const text = 'T\n his ' + 'walk '.repeat(817) + '[Your health increased.]';
    const [first, last] = segmentDocument([{ text, dropCapEnd: 1 }], 'en');
    expect(first.text.startsWith('This ')).toBe(true);
    const speech = prepareSpeechText(last.text, true);
    expect(speech.text).toBe('Your health increased.');
    const [word] = restoreSpeechOffsets([{ start: 0, end: 1, charStart: 5, charEnd: 11 }], speech.removed);
    const start = text.indexOf('health');
    expect(anchoredRangesOf(last, ['body'], word.charStart, word.charEnd)).toEqual([
      { block: 'body', start, end: start + 6, text: 'health' },
    ]);
  });
});
