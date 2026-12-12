import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildSSML,
  buildTextFrame,
  parseBinaryFrame,
  parseTextFrame,
  parseWordBoundaries,
  pinnedTail,
} from '../../../src/core/providers/azure-ws';

/** A reply recorded from Azure on 2026-09-22: its text frames verbatim, its audio frames as lengths. */
type Recorded = { voice: string; text: string; audioHeader: string; frames: ({ text: string } | { audio: number })[] };
const recorded = (name: string): Recorded => JSON.parse(readFileSync(new URL(`../../fixtures/azure/${name}`, import.meta.url), 'utf8'));
const andrew = recorded('andrew-neural.json');
const textFrames = (reply: Recorded): string[] => reply.frames.flatMap((f) => ('text' in f ? [f.text] : []));

describe('buildTextFrame', () => {
  it('writes header lines, a blank line, then the body', () => {
    const frame = buildTextFrame({ Path: 'ssml', 'X-RequestId': 'abc' }, '<speak/>');
    expect(frame).toBe('Path: ssml\r\nX-RequestId: abc\r\n\r\n<speak/>');
  });
});

describe('parseTextFrame', () => {
  it('splits headers from the body', () => {
    const { headers, body } = parseTextFrame('Path: turn.start\r\nX-RequestId: abc\r\n\r\n{}');
    expect(headers.Path).toBe('turn.start');
    expect(headers['X-RequestId']).toBe('abc');
    expect(body).toBe('{}');
  });

  it('keeps a body that itself contains blank lines intact', () => {
    const { body } = parseTextFrame('Path: x\r\n\r\nline1\r\n\r\nline2');
    expect(body).toBe('line1\r\n\r\nline2');
  });

  // The server writes `Path:turn.end`, with no space after the colon
  // (notes/NOTES_2026-09-22.md, 14:30)
  it('reads the headers as Azure writes them, with no space after the colon', () => {
    const turnEnd = textFrames(andrew).find((frame) => frame.includes('Path:turn.end'))!;
    expect(parseTextFrame(turnEnd)).toEqual({
      headers: { 'X-RequestId': '<requestId>', 'Content-Type': 'application/json; charset=utf-8', Path: 'turn.end' },
      body: '{}',
    });
  });
});

describe('parseBinaryFrame', () => {
  it('reads the two-byte big-endian header length, then headers, then payload', () => {
    const headerText = 'Path: audio\r\n';
    const headerBytes = new TextEncoder().encode(headerText);
    const payload = new Uint8Array([1, 2, 3, 4]);

    const buf = new Uint8Array(2 + headerBytes.length + payload.length);
    new DataView(buf.buffer).setUint16(0, headerBytes.length, false);
    buf.set(headerBytes, 2);
    buf.set(payload, 2 + headerBytes.length);

    const frame = parseBinaryFrame(buf.buffer);
    expect(frame.headers.Path).toBe('audio');
    expect(Array.from(frame.payload)).toEqual([1, 2, 3, 4]);
  });

  it('reads the 129-byte header Azure sends with raw PCM', () => {
    // The fixture keeps `<requestId>` where Azure echoed the 32 hex digits
    const headerBytes = new TextEncoder().encode(andrew.audioHeader.replace('<requestId>', 'f'.repeat(32)));
    expect(headerBytes.length).toBe(129);
    const buf = new Uint8Array(2 + headerBytes.length + 2);
    new DataView(buf.buffer).setUint16(0, headerBytes.length, false);
    buf.set(headerBytes, 2);
    const frame = parseBinaryFrame(buf.buffer);
    expect(frame.headers).toMatchObject({ Path: 'audio', 'Content-Type': 'audio/basic' });
    expect(frame.payload.length).toBe(2);
  });

  it('throws on a buffer too short for the header it announces', () => {
    expect(() => parseBinaryFrame(new ArrayBuffer(1))).toThrow();
    const short = new Uint8Array(4);
    new DataView(short.buffer).setUint16(0, 40, false);
    expect(() => parseBinaryFrame(short.buffer)).toThrow();
  });
});

describe('buildSSML', () => {
  it('wraps the text with the voice, at the natural pace', () => {
    const ssml = buildSSML('Hello', 'en-US-AvaNeural');
    expect(ssml).toContain('<voice name="en-US-AvaNeural">Hello</voice>');
    // No <prosody rate>: every clip is made at the voice's Natural Pace (ADR 0009)
    expect(ssml).not.toContain('<prosody');
  });

  it('escapes characters that would break the XML, in the text and in the voice', () => {
    expect(buildSSML('a < b & c > d', 'v')).toContain('a &lt; b &amp; c &gt; d');
    expect(buildSSML('x', 'a"b')).toContain('<voice name="a&quot;b">');
  });

  it('names the voice verbatim, colon and all', () => {
    expect(buildSSML('x', 'en-US-Ethan:MAI-Voice-2')).toContain('<voice name="en-US-Ethan:MAI-Voice-2">');
  });
});

describe('parseWordBoundaries', () => {
  it('converts 100-nanosecond ticks into seconds', () => {
    const body = JSON.stringify({
      Metadata: [
        {
          Type: 'WordBoundary',
          Data: { Offset: 5_000_000, Duration: 2_500_000, text: { Text: 'Hello', Length: 5 } },
        },
      ],
    });
    expect(parseWordBoundaries(body)).toEqual([{ text: 'Hello', start: 0.5, end: 0.75 }]);
  });

  it('ignores metadata entries that are not word boundaries', () => {
    const body = JSON.stringify({
      Metadata: [
        { Type: 'SentenceBoundary', Data: { Offset: 0, Duration: 10, text: { Text: 'x' } } },
        { Type: 'WordBoundary', Data: { Offset: 0, Duration: 10_000_000, text: { Text: 'ok' } } },
      ],
    });
    expect(parseWordBoundaries(body)).toEqual([{ text: 'ok', start: 0, end: 1 }]);
  });

  it('returns an empty array for a body it cannot understand, rather than throwing', () => {
    expect(parseWordBoundaries('not json')).toEqual([]);
    expect(parseWordBoundaries('{}')).toEqual([]);
  });

  it('skips backwards and non-finite intervals but keeps zero-duration boundaries (#536)', () => {
    const boundary = (Text: string, Offset: number, Duration: number) => ({ Type: 'WordBoundary', Data: { text: { Text }, Offset, Duration } });
    const body = JSON.stringify({ Metadata: [
      boundary('backwards', 5000000, -2000000),
      boundary('overflow', Number.MAX_VALUE, Number.MAX_VALUE),
      boundary('valid', 10000000, 5000000),
      boundary('zero', 15000000, 0),
    ] });
    expect(parseWordBoundaries(body)).toEqual([
      { text: 'valid', start: 1, end: 1.5 },
      { text: 'zero', start: 1.5, end: 1.5 },
    ]);
  });

  it('reads every boundary of a recorded reply, with the number and its unit as one', () => {
    const words = textFrames(andrew)
      .map((frame) => parseTextFrame(frame))
      .filter((frame) => frame.headers.Path === 'audio.metadata')
      .flatMap((frame) => parseWordBoundaries(frame.body));
    expect(words.map((w) => w.text)).toEqual(['The', 'price', 'rose', 'to', '29.83 dollars', 'said', 'Dr.', 'Smith']);
    expect(words[4]).toEqual({ text: '29.83 dollars', start: 0.925, end: 2.925 });
    expect(words[7].end).toBe(4.175);
  });
});

describe('pinnedTail', () => {
  const word = (text: string, start: number, end: number) => ({ text, start, end });

  // What the `:DragonLatestNeural` voices send after about 9.5 s: every
  // remaining boundary at one offset, with no duration (the plugin's #69)
  it('counts the trailing words pinned to one instant with no duration', () => {
    const words = [word('a', 9.1, 9.3), word('b', 9.3, 9.59), word('c', 9.59, 9.59), word('d', 9.59, 9.59), word('e', 9.59, 9.59)];
    expect(pinnedTail(words)).toBe(3);
  });

  it('leaves a single zero-length word at the end alone', () => {
    expect(pinnedTail([word('a', 0, 0.2), word('b', 0.3, 0.3)])).toBe(0);
  });

  it('does not count zero-length words that are at different instants', () => {
    expect(pinnedTail([word('a', 0, 0.2), word('b', 0.3, 0.3), word('c', 0.4, 0.4)])).toBe(0);
  });

  it('finds nothing in timings that end with a word of some length, or in none', () => {
    expect(pinnedTail([word('a', 9.59, 9.59), word('b', 9.59, 9.59), word('c', 9.6, 9.9)])).toBe(0);
    expect(pinnedTail([])).toBe(0);
  });
});
