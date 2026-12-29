import { describe, expect, it, vi } from 'vitest';

import { countWords, fishLanguageHint, HINT_WORDS } from '../../src/core/fish-language-hint';
import { LANGUAGE_NAMES } from '../../src/core/language-names';

/**
 * #23. The plugin counts with `Intl.Segmenter` and names with
 * `Intl.DisplayNames` (xujialiu/Zotero-TTS#98); Hermes has the first not at all
 * (notes/NOTES_2026-09-19.md), so this file holds the hand-written count and
 * the table to Node's real ones, which is the plugin's behavior, wherever they
 * are meant to agree.
 */

const segmenter = new Intl.Segmenter('en', { granularity: 'word' });
const icuWords = (text: string) => [...segmenter.segment(text)].filter((part) => part.isWordLike).length;

describe('countWords', () => {
  it.each([
    '100 exp', ' 100 exp', '2/50 HP', '< 100 exp>', 'Level Up', 'You gained 100 exp.',
    'a:b', 'e.g. this', 'U.S. Army base', 'don’t stop', "rock'n'roll", "It's 5 o'clock", 'O’Brien',
    '3.14 m', '1,000 ms', "1'2000", '1;2', '3,5,7', '1.2.3', 'v1.2.3', 'x.y', '5.', '.5', 'a..b',
    'a.1', '1.a', "a'1", "1'a", 'a;b', 'HP:10', '10:30', 'a_b c', 'e-mail me', 'hello·world', 'a‘b',
    '“Hi”', 'C++ rocks', '$5 off', '50% off', 'A&B', '#hashtag', '@you', 'x=y', 'i.e., that', 'Mr. Smith',
    'café au lait', 'nai\u0308ve', '* * *', '— —', '', '   ',
    'co\u00adoperate now please', 'می\u200cخواهم این را', 'क्\u200dष हम', 'wo\u2060rd', 'a\ufeffb',
    'don\u200c’t', '3.\u200e14', 'two\u200bwords', 'one \u200d two', '\u00ad\u200d',
  ])('counts %j as Intl.Segmenter does', (text) => {
    expect(countWords(text)).toBe(icuWords(text));
  });

  it.each([
    ['第一章', 3],
    ['第十一章', 4],
    ['カタカナ', 4],
    ['한국어', 3],
    ['สวัสดี', 4],
    ['第一章 Level 1', 5],
  ])('counts each letter of a script written without spaces as a word: %s is %i', (text, words) => {
    expect(countWords(text)).toBe(words);
  });

  it.each(['๑๒๓', '໑໒໓', '១២៣', '၁၂၃', '〇', '๒,๕๐๐.๕', '๑๒๓ A B C', '๑ ๒ ๓ ๔ ๕'])(
    'counts numbers in per-letter scripts as numeric runs: %s (#794)', text => {
      expect(countWords(text)).toBe(icuWords(text));
      expect(countWords(text, HINT_WORDS)).toBe(Math.min(HINT_WORDS, icuWords(text)));
    },
  );

  it.each([
    ['ja', '時々雨だ', '[Speak in Japanese] '],
    ['ja', '人々の声', '[Speak in Japanese] '],
    ['ja', 'いすゞ川', '[Speak in Japanese] '],
    ['ja', 'カヽキク', '[Speak in Japanese] '],
    ['th', 'มากๆ', '[Speak in Thai] '],
  ])('keeps the %s hint when a modifier follows a letter in %s (#989)', (locale, text, hint) => {
    expect(countWords(text, HINT_WORDS)).toBe(3);
    expect(fishLanguageHint(text, locale)).toBe(hint);
    expect(fishLanguageHint(text + ' 1', locale)).toBe('');
  });

  it('keeps modifiers with a letter bearing combining marks (#989)', () => {
    for (const text of ['バーガー', 'バーガー'.normalize('NFD')]) {
      expect(countWords(text)).toBe(2);
      expect(fishLanguageHint(text, 'ja')).toBe('[Speak in Japanese] ');
    }
    expect(countWords('ดีๆ')).toBe(1);
  });

  it('still counts separate letters and standalone modifiers (#989)', () => {
    expect(countWords('時時')).toBe(2);
    expect(countWords('時 々')).toBe(2);
    expect(countWords('๑ๆ')).toBe(2);
    expect(countWords('カーテン')).toBe(3);
  });

  it('still counts every letter beside a number (#794)', () => {
    expect(countWords('第１２章')).toBe(3);
    expect(countWords('ก๑๒ข')).toBe(3);
  });

  it.each(['가나', '한국어', '한글', '가나다라'])('counts the same syllables in both spellings of %s (#614)', text => {
    const decomposed = text.normalize('NFD');
    expect(countWords(decomposed)).toBe(text.length);
    expect(fishLanguageHint(decomposed, 'ko')).toBe(fishLanguageHint(text, 'ko'));
  });

  it('counts a final jamo with the preceding syllable (#614)', () => {
    expect(countWords('가\u11a8')).toBe(1);
    expect(countWords('가 \u11a8')).toBe(2);
  });

  it('keeps the Korean hint when Hermes NFC leaves a mixed syllable separate (#614)', () => {
    const normalize = String.prototype.normalize;
    // On iOS, Hermes composed the three jamo but left U+AC00 U+11A8 unchanged.
    const native = vi.spyOn(String.prototype, 'normalize').mockImplementation(function (this: string, form) {
      if (form === 'NFC' && this.includes('가\u11a8')) return String(this);
      return normalize.call(this, form);
    });
    try {
      for (const first of ['각', '가\u11a8', '\u1100\u1161\u11a8']) {
        expect(fishLanguageHint(first + ' 나 다', 'ko')).toBe('[Speak in Korean] ');
        expect(fishLanguageHint(first + ' 나 다 라', 'ko')).toBe('');
      }
      expect(fishLanguageHint('가 \u11a8 나 다', 'ko')).toBe('');
    } finally {
      native.mockRestore();
    }
  });

  it.each([
    'I love you ❤️', '☀️ A sunny day', '🏳️‍🌈', '❤️', '*️⃣', '1️⃣', '\u0301', 'nai\u0308ve',
    '2 _ 3 _ 4', '_', '＿', '_\u0301', '__', 'a_b', '_a', 'I love you ❤️ today',
  ])('counts %j without treating an isolated mark or connector as a word (#622)', text => {
    expect(countWords(text)).toBe(icuWords(text));
    expect(countWords(text, HINT_WORDS)).toBe(Math.min(icuWords(text), HINT_WORDS));
  });

  it('stops counting at the limit', () => {
    expect(countWords('one two three four five six', HINT_WORDS)).toBe(HINT_WORDS);
    expect(countWords('第一二三四五六七八', HINT_WORDS)).toBe(HINT_WORDS);
  });

  it.each([
    'Les 1\u202f000 mètres', '1\u202f234\u202f567,89 € par jour', 'la 2\u202f500e fois',
    '٣٫١٤ متر فقط', 'و׳ארץ אחת כאן', 'Les 1 000 mètres', 'Les 1\u00a0000 mètres',
    'Les 1\u200b000 mètres', 'A \u202f B', 'Un total de 1\u202f000',
  ])('counts %j with the same separators as Intl.Segmenter (#522)', text => {
    expect(countWords(text)).toBe(icuWords(text));
    expect(countWords(text, HINT_WORDS)).toBe(Math.min(icuWords(text), HINT_WORDS));
  });
});

describe('fishLanguageHint', () => {
  it('names the voice’s locale in front of #98’s two stats, as the plugin does', () => {
    expect(fishLanguageHint(' 100 exp', 'en-US')).toBe('[Speak in American English]');
    expect(fishLanguageHint(' 2/50 HP ', 'en-US')).toBe('[Speak in American English]');
    expect(fishLanguageHint('100 exp', 'en-US')).toBe('[Speak in American English] ');
  });

  it('hints one to three words and not four', () => {
    expect(fishLanguageHint('one', 'en')).toBe('[Speak in English] ');
    expect(fishLanguageHint('one two three', 'en')).toBe('[Speak in English] ');
    expect(fishLanguageHint('one two three four', 'en')).toBe('');
  });

  it('gives nothing to a text with no word, or to a locale it cannot name', () => {
    expect(fishLanguageHint('— —', 'en-US')).toBe('');
    expect(fishLanguageHint('100 exp', undefined)).toBe('');
    expect(fishLanguageHint('100 exp', '')).toBe('');
    expect(fishLanguageHint('100 exp', 'mul')).toBe('');
    expect(fishLanguageHint('100 exp', 'qq')).toBe('');
  });

  it('names the languages Fish files its voices under', () => {
    expect(fishLanguageHint('第一章', 'zh')).toBe('[Speak in Chinese] ');
    expect(fishLanguageHint('hola', 'es')).toBe('[Speak in Spanish] ');
    expect(fishLanguageHint('kumusta', 'tl')).toBe('[Speak in Filipino] ');
    expect(fishLanguageHint('hello', 'en-GB')).toBe('[Speak in British English] ');
  });
});

describe('LANGUAGE_NAMES', () => {
  /** The plugin's own naming: the locale canonicalized, then named in English. */
  const displayNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
  const pluginName = (code: string) => {
    const tag = new Intl.Locale(code);
    return displayNames.of(tag.baseName);
  };

  it('says exactly what the plugin says, for every entry', () => {
    for (const [code, name] of Object.entries(LANGUAGE_NAMES)) expect([code, name]).toEqual([code, pluginName(code)]);
  });

  it('covers every two-letter code the plugin can name, and the English regions fish.ts files voices under', () => {
    for (let a = 97; a < 123; a++) {
      for (let b = 97; b < 123; b++) {
        const code = String.fromCharCode(a, b);
        const tag = new Intl.Locale(code);
        const name = displayNames.of(tag.baseName);
        if (name && name !== tag.baseName && !['mul', 'und', 'zxx'].includes(tag.language)) expect([code, LANGUAGE_NAMES[code]]).toEqual([code, name]);
      }
    }
    for (const region of ['en-US', 'en-GB', 'en-CA', 'en-AU', 'en-IN', 'en-NG', 'en-ZA', 'en-NZ', 'en-IE', 'en-SG', 'en-JM', 'en-KE', 'en-PH', 'en-TT']) {
      expect(LANGUAGE_NAMES[region]).toBeDefined();
    }
  });
});

it('keeps double quotes inside Hebrew abbreviations (#441)', () => {
  for (const text of ['ספר תנ"ך חדש', 'ספר תנ״ך חדש', 'ספר תָנָ"ך חדש']) {
    expect(countWords(text)).toBe(icuWords(text));
    expect(fishLanguageHint(text, 'he')).toBe('[Speak in Hebrew] ');
  }
  for (const text of ['a"b', 'א"b', 'b"א']) expect(countWords(text)).toBe(2);
});
