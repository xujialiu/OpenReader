import { describe, expect, it } from 'vitest';
import { decodePublicationText, textEncodingChoices } from '../../../src/core/document/text-encoding';

const bytes = (...values: number[]) => Uint8Array.from(values);
const utf8 = (text: string) => new TextEncoder().encode(text);

describe('text import encodings', () => {
  it('decodes UTF-8, with and without its BOM, and removes only the signature', () => {
    for (const prefix of ['', '\ufeff']) {
      const source = utf8(prefix + '书 📚\r\n下一页\fEnd');
      expect(textEncodingChoices(source)).toEqual([{ encoding: 'UTF-8', preview: '书 📚\n下一页\nEnd' }]);
      expect(decodePublicationText(source, 'utf-8')).toBe('书 📚\n下一页\nEnd');
    }
  });

  it.each([
    ['UTF-16LE', bytes(0xff, 0xfe, 0x2d, 0x4e, 0x3d, 0xd8, 0xda, 0xdc)],
    ['UTF-16BE', bytes(0xfe, 0xff, 0x4e, 0x2d, 0xd8, 0x3d, 0xdc, 0xda)],
  ] as const)('accepts BOM-marked %s including supplementary characters', (encoding, source) => {
    expect(textEncodingChoices(source)).toEqual([{ encoding, preview: '中📚' }]);
    expect(decodePublicationText(source, encoding)).toBe('中📚');
    expect(() => decodePublicationText(source, 'Big5')).toThrow();
  });

  it('auto-selects GB18030 when the four-byte sequence is invalid in Big5', () => {
    expect(textEncodingChoices(bytes(0x94, 0x39, 0xfc, 0x36))).toEqual([{ encoding: 'GB18030', preview: '😀' }]);
  });

  it('offers each distinct reading when GB18030 and Big5 bytes also form strict UTF-8 (#489)', () => {
    expect(textEncodingChoices(bytes(0xc9, 0xbd))).toEqual([
      { encoding: 'UTF-8', preview: 'ɽ' },
      { encoding: 'GB18030', preview: '山' },
      { encoding: 'Big5', preview: '刓' },
    ]);
    const long = bytes(...utf8('Title '.repeat(50)), 0xc9, 0xbd);
    expect(textEncodingChoices(long).map(c => c.preview.at(-1))).toEqual(['ɽ', '山', '刓']);
    expect(textEncodingChoices(bytes(0xef, 0xbb, 0xbf, 0xc9, 0xbd))).toEqual([{ encoding: 'UTF-8', preview: 'ɽ' }]);
    expect(textEncodingChoices(utf8('Chapter 1'))).toEqual([{ encoding: 'UTF-8', preview: 'Chapter 1' }]);
  });

  it('keeps a readable GB18030 option when the UTF-8 result is only a non-breaking space (#489)', () => {
    expect(textEncodingChoices(bytes(0xc2, 0xa0))).toEqual([{ encoding: 'GB18030', preview: '聽' }]);
  });

  it('exposes both interpretations of an ambiguous file, even after a long ASCII prefix', () => {
    const source = bytes(...utf8('Title '.repeat(50)), 0xa4, 0xa4, 0xa4, 0xe5);
    const choices = textEncodingChoices(source);
    expect(choices.map(c => c.encoding)).toEqual(['GB18030', 'Big5']);
    expect(choices[1].preview).toContain('中文');
    expect(choices[0].preview).not.toBe(choices[1].preview);
    expect(decodePublicationText(source, 'big5')).toBe('Title '.repeat(50) + '中文');
  });

  it.each([
    bytes(), utf8(' \n\t'), utf8('a\x00b'), bytes(0xff), bytes(0x81, 0x30),
    bytes(0xef, 0xbb, 0xbf, 0xb0, 0xb0), bytes(0xff, 0xfe, 0x41), bytes(0xfe, 0xff, 0xd8, 0x00),
  ])('rejects empty, binary, truncated or malformed input', source => {
    expect(() => textEncodingChoices(source)).toThrow();
  });

  it('rejects unsupported explicit encodings and unmarked UTF-16', () => {
    expect(() => decodePublicationText(utf8('abc'), 'latin1')).toThrow();
    expect(() => decodePublicationText(bytes(0x61, 0), 'utf-16le')).toThrow();
  });
});
