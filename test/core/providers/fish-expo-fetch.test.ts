import { expect, it, vi } from 'vitest';
import { FetchResponse } from '../../../node_modules/expo/src/winter/fetch/FetchResponse';
import { createFishProvider, MODEL_FREE } from '../../../src/core/providers/fish';

// Keep Expo's actual lazy ReadableStream. Only the native queue is doubled.
const start = vi.hoisted(() => vi.fn<() => Promise<Uint8Array | null>>());
vi.mock('expo-modules-core', async () => {
  const { EventEmitter } = await import('node:events');
  return { requireNativeModule: () => ({
    NativeResponse: class extends EventEmitter {
      get status() { return 200; }
      get _rawHeaders() { return [['content-type', 'text/event-stream']]; }
      startStreaming = start;
    },
  }) };
});

function download(response: FetchResponse) {
  const provider = createFishProvider({ apiKey: 'fixture', model: MODEL_FREE, voices: '' },
    { fetch: async () => response });
  const progress = vi.fn();
  const result = provider.synthesize('Café', { voice: 'zh/' + 'a'.repeat(32),
    signal: new AbortController().signal, onAudioProgress: progress });
  return { result, progress };
}

it('propagates a rejected Expo startStreaming instead of waiting for another native event (#900)', async () => {
  start.mockRejectedValueOnce(new Error('transfer already lost'));
  const { result, progress } = download(new FetchResponse(() => {}));
  await expect(result).rejects.toMatchObject({ kind: 'network', message: expect.stringContaining('transfer already lost') });
  expect(progress).not.toHaveBeenCalled();
});

it('reads completed and live Expo responses identically across a split UTF-8 word (#900)', async () => {
  const event = { audio_base64: '//uQAQ==', alignment: { segments: [{ text: 'Café', start: 0, end: 1 }] } };
  const bytes = new TextEncoder().encode('data: ' + JSON.stringify(event) + '\r\n\r\n');
  start.mockResolvedValueOnce(bytes);
  const completed = await download(new FetchResponse(() => {})).result;
  expect(completed.timestamps).toEqual([{ start: 0, end: 1, charStart: 0, charEnd: 4 }]);

  const response = new FetchResponse(() => {});
  const split = bytes.indexOf(0xc3) + 1;
  start.mockImplementationOnce(async () => {
    response.emit('didReceiveResponseData', bytes.slice(0, split));
    response.emit('didReceiveResponseData', bytes.slice(split));
    return null;
  });
  const { result, progress } = download(response);
  await vi.waitFor(() => expect(progress).toHaveBeenCalledOnce());
  response.emit('didComplete');
  response.emit('readyForJSFinalization');
  await expect(result).resolves.toEqual(completed);
});
