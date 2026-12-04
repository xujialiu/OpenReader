import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS, type AppSettings } from '../../src/app/settings';
import { useReading, type Reading } from '../../src/app/use-reading';
import type { ReportedBlock } from '../../src/renderer/messages';

interface BufferSource {
  queue: string[];
  onBufferEnded?: (event: { bufferId: string; isLastBufferInQueue: boolean }) => void;
  onPositionChanged?: (event: { value: number }) => void;
}

const page = vi.hoisted(() => ({
  report: null as null | ((blocks: ReportedBlock[], section: { index: number; href: string; spine: number }) => void),
}));
const audio = vi.hoisted(() => ({
  source: null as BufferSource | null,
  requests: [] as { voice: string; text: string }[],
}));

vi.mock('react-native-audio-api', () => ({
  AudioManager: {
    setAudioSessionOptions() {}, setAudioSessionActivity: async () => {}, observeAudioInterruptions() {},
    addSystemEventListener: () => ({ remove() {} }),
  },
  AudioContext: class {
    sampleRate = 24_000;
    destination = {};
    createBufferQueueSource() {
      let next = 0;
      const source = {
        queue: [] as string[],
        playbackRate: { value: 1 },
        enqueueBuffer() { const id = String(++next); this.queue.push(id); return id; },
        dequeueBuffer(id: string) { this.queue = this.queue.filter((item) => item !== id); },
        stop() { this.queue = []; },
        node: { start() {} }, connect() {}, disconnect() {}, pause() {},
      };
      audio.source = source;
      return source;
    }
    createBuffer() { return { copyToChannel() {} }; }
    async resume() {}
    async suspend() {}
    async close() {}
  },
}));
vi.mock('react-native', () => ({ useColorScheme: () => 'light' }));
vi.mock('../../src/renderer', async () => ({
  ...await vi.importActual<typeof import('../../src/renderer/cursor')>('../../src/renderer/cursor'),
  useReaderBridge: (options: { onBlocks: typeof page.report }) => {
    page.report = options.onBlocks;
    return {
      clock: { onClip() {}, onPosition() {} }, prepareSection() {}, show() {}, hold() {}, clear() {},
      setUtterances() {}, setAppearance() {}, setTheme() {}, setLinePosition() {}, setScrolling() {},
      resumeFollowing() {}, snapshot() {},
    };
  },
}));
vi.mock('../../src/offline/runtime', () => ({
  inventoryReady: () => true,
  hasSavedVoice: () => false,
  offlineProvider: () => ({
    id: 'local', capabilities: { wordTimestamps: false },
    synthesize: async (text: string, { voice }: { voice: string }) => {
      audio.requests.push({ voice, text });
      return { audio: 'pcm', samples: new Uint8Array(4800), sampleRate: 24_000 };
    },
  }),
}));
vi.mock('../../src/now-playing', () => ({ lockScreenPosition() {}, restateNowPlaying() {} }));
vi.mock('../../src/app/body-text-sizes', () => ({ readBodyTextSize: () => null, writeBodyTextSize() {} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const settings: AppSettings = {
  ...DEFAULT_SETTINGS, provider: 'local', enabledProviders: ['local'], voice: 'af_bella',
  pauses: { sentenceMs: 0, paragraphMs: 0 },
};
const sections = ['First chapter.', 'Middle chapter.', 'Last chapter.'].map((text, index): ReportedBlock => ({
  id: `${index}.0`, text, role: 'paragraph', section: `s${index}.xhtml`, sectionIndex: index,
  cfi: `epubcfi(/6/${2 * (index + 1)}[s${index}]!/4/2)`,
}));

it.each([true, false])('Voice handover reads contiguous chapters in order (middle chapter reported late: %s) (#431)', async (late) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  audio.requests.length = 0;
  let reading!: Reading;
  function Reader() {
    reading = useReading(settings, { hasKey: false, writtenAt: 0 }, null, 'sha256:' + 'f'.repeat(64));
    return null;
  }
  let tree!: ReactTestRenderer;
  const report = async (index: number, known: number[]) => act(async () => {
    page.report!(known.map((at) => sections[at]!), { index, href: sections[index]!.section, spine: sections.length });
  });
  const spoken: (number | null)[] = [];
  let contentPosition = 0;
  // Drain the native output tail, then allow the chapter's 100 ms pause to pass.
  const hear = async () => {
    const source = audio.source!;
    expect(source.queue).toHaveLength(1);
    await act(async () => { source.onPositionChanged?.({ value: contentPosition }); });
    spoken.push(reading.status.section);
    const id = source.queue.shift()!;
    await act(async () => { source.onBufferEnded?.({ bufferId: id, isLastBufferInQueue: true }); });
    contentPosition += 0.1;
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
  };
  const selected = vi.fn();
  try {
    await act(async () => { tree = create(createElement(Reader)); });
    await report(0, [0]);
    if (!late) await report(1, [0, 1]);
    await report(2, late ? [0, 2] : [0, 1, 2]);
    await act(async () => { reading.play(); });
    await act(async () => { reading.chooseVoice('local', 'replacement', selected); });
    await hear();

    if (late) {
      expect(audio.requests.map(({ text }) => text)).not.toContain('Last chapter.');
      expect(audio.source!.queue).toEqual([]);
      expect(reading.status.section).toBe(0);
      expect(selected).not.toHaveBeenCalled();
      await report(1, [0, 1, 2]);
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    }

    await hear();
    await hear();
    expect(spoken).toEqual([0, 1, 2]);
    expect(selected).toHaveBeenCalledTimes(1);
    expect(audio.requests.filter(({ voice }) => voice === 'replacement').map(({ text }) => text))
      .toContain('Middle chapter.');
    expect(reading.status.playing).toBe(false);
  } finally {
    await act(async () => { tree.unmount(); });
    vi.useRealTimers();
  }
});
