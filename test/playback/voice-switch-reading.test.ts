import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS, selectVoice, type AppSettings } from '../../src/app/settings';
import { useReading, type Reading } from '../../src/app/use-reading';
import { openRouterVoiceId } from '../../src/core/providers/openrouter';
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
  saved: false,
  gate: null as Promise<void> | null,
  pending: null as { voice: string; reply: Promise<void> } | null,
  frames: new Map<string, number>(),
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
        enqueueBuffer(buffer: { length: number }) {
          const id = String(++next);
          audio.frames.set(id, buffer.length);
          this.queue.push(id);
          return id;
        },
        dequeueBuffer(id: string) { this.queue = this.queue.filter((item) => item !== id); },
        stop() { this.queue = []; },
        node: { start() {} }, connect() {}, disconnect() {}, pause() {},
      };
      audio.source = source;
      return source;
    }
    createBuffer(_channels: number, length: number) { return { length, copyToChannel() {} }; }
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
  hasSavedVoice: () => audio.saved,
  offlineProvider: (_document: string, current: AppSettings) => ({
    id: current.provider, capabilities: { wordTimestamps: false },
    ensureConsent: current.provider === 'compatible' || current.provider === 'openrouter' ? async () => { await audio.gate; } : undefined,
    synthesize: async (text: string, { voice }: { voice: string }) => {
      audio.requests.push({ voice, text });
      if (audio.pending?.voice === voice) await audio.pending.reply;
      if (current.provider === 'openrouter' && voice === refusedVoice) throw new Error('No credit');
      if (current.provider === 'openrouter' && voice === paidVoice) {
        return { audio: 'pcm', samples: new Uint8Array(9600), sampleRate: 24_000,
          timestamps: [{ charStart: 0, charEnd: text.length, start: 0.01, end: 0.18 }] };
      }
      if (current.provider === 'fish' && current.fish.model === 'refused') throw new Error('No credit');
      const changed = current.provider === 'fish' && current.fish.model === 'drama-3' || current.provider === 'compatible' &&
        (current.compatible.model === 'second' || current.compatible.baseURL === 'https://second.invalid');
      return { audio: 'pcm', samples: new Uint8Array(changed ? 9600 : 4800), sampleRate: 24_000 };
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
const freeModel = 'elevenlabs/multilingual-v2:free';
const paidModel = 'elevenlabs/multilingual-v2';
const freeVoice = openRouterVoiceId(freeModel, 'sarah');
const paidVoice = openRouterVoiceId(paidModel, 'sarah');
const refusedVoice = openRouterVoiceId('elevenlabs/refused', 'sarah');
const sections = ['First chapter.', 'Middle chapter.', 'Last chapter.'].map((text, index): ReportedBlock => ({
  id: `${index}.0`, text, role: 'paragraph', section: `s${index}.xhtml`, sectionIndex: index,
  cfi: `epubcfi(/6/${2 * (index + 1)}[s${index}]!/4/2)`,
}));

it.each(['ready', 'refused', 'paused', 'cancelled', 'queued then cancelled', 'same pair'])('hands over the same OpenRouter speaker by complete pair, %s (#899)', async scenario => {
  audio.requests.length = 0;
  let current: AppSettings = {
    ...settings, provider: 'openrouter', enabledProviders: ['openrouter'], voice: freeVoice,
    openrouter: { model: 'configured/model', activeModel: freeModel, sources: {} },
  };
  let reading!: Reading;
  let tree!: ReactTestRenderer;
  function Reader() {
    reading = useReading(current, { hasKey: true, writtenAt: 0 }, null, 'sha256:' + 'b'.repeat(64));
    return null;
  }
  const apply = vi.fn((id: string) => {
    current = selectVoice(current, 'openrouter', id);
    tree.update(createElement(Reader));
  });
  const choose = (id: string) => act(async () => reading.chooseVoice('openrouter', id, () => apply(id)));
  const wait = Promise.withResolvers<void>();
  try {
    await act(async () => { tree = create(createElement(Reader)); });
    await act(async () => {
      page.report!([{ ...sections[0]!, text: 'Opening. Middle. Ending.' }], { index: 0, href: 's0.xhtml', spine: 1 });
    });
    if (scenario === 'paused') {
      await choose(paidVoice);
      expect(current).toMatchObject({ voice: paidVoice, openrouter: { model: paidModel, activeModel: paidModel } });
      expect(audio.requests).toEqual([]);
      expect(reading.status.playing).toBe(false);
      return;
    }
    await act(async () => reading.play());
    const source = audio.source!;
    const first = source.queue[0];
    expect(audio.frames.get(first)).toBe(2400);
    expect(reading.status.level).toBe('utterance');
    audio.requests.length = 0;
    if (scenario === 'same pair') {
      await choose(freeVoice);
      expect(current.openrouter.model).toBe(freeModel);
      expect(audio.requests).toEqual([]);
      expect(audio.source).toBe(source);
      return;
    }
    audio.gate = wait.promise;
    const target = scenario === 'refused' ? refusedVoice : paidVoice;
    await choose(target);
    expect(reading.status.pendingVoice?.voice).toBe(target);
    expect(source.queue[0]).toBe(first);
    expect(current.openrouter).toMatchObject({ model: 'configured/model', activeModel: freeModel });
    expect(apply).not.toHaveBeenCalled();
    if (scenario === 'ready') {
      await act(async () => source.onBufferEnded!({ bufferId: source.queue.shift()!, isLastBufferInQueue: false }));
      expect(reading.status).toMatchObject({ playing: true, utterance: 1, pendingVoice: { voice: paidVoice } });
      expect(audio.frames.get(source.queue[0]!)).toBe(2400);
    }
    if (scenario === 'cancelled') await choose(freeVoice);
    await act(async () => wait.resolve());
    if (scenario === 'ready') expect(audio.requests).toEqual([{ voice: paidVoice, text: 'Ending.' }]);
    if (scenario === 'queued then cancelled') {
      expect(audio.requests.some(request => request.voice === paidVoice)).toBe(true);
      await choose(freeVoice);
    }
    if (scenario === 'cancelled') expect(audio.requests).toEqual([]);
    if (scenario === 'refused') expect(reading.status.voiceError).toContain('No credit');
    expect(apply).not.toHaveBeenCalled();
    expect(current.voice).toBe(freeVoice);
    await act(async () => source.onBufferEnded!({ bufferId: source.queue.shift()!, isLastBufferInQueue: false }));
    const switched = scenario === 'ready';
    expect(apply).toHaveBeenCalledTimes(switched ? 1 : 0);
    expect(current.voice).toBe(switched ? paidVoice : freeVoice);
    expect(current.openrouter).toMatchObject(switched ? { model: paidModel, activeModel: paidModel }
      : { model: 'configured/model', activeModel: freeModel });
    expect(audio.source).toBe(source);
    // The timed Clip's first native buffer ends at the supplied word boundary.
    expect(audio.frames.get(source.queue[0]!)).toBe(switched ? 0.18 * 24_000 : 2400);
    expect(reading.status).toMatchObject({ playing: true, pendingVoice: null, level: switched ? 'word' : 'utterance' });
  } finally {
    wait.resolve();
    audio.gate = null;
    await act(async () => tree.unmount());
  }
});

it('keeps saved OpenRouter audio playing through key setup and Enable, using fresh settings on the next Play (#899)', async () => {
  const offline: AppSettings = { ...settings, provider: 'openrouter', voice: freeVoice, enabledProviders: [],
    openrouter: { activeModel: freeModel, model: paidModel, sources: {} } };
  let reading!: Reading;
  function Reader({ current, writtenAt }: { current: AppSettings; writtenAt: number }) {
    reading = useReading(current, { hasKey: !!writtenAt, writtenAt }, null, 'sha256:' + 'b'.repeat(64));
    return null;
  }
  let tree!: ReactTestRenderer;
  audio.saved = true;
  audio.requests.length = 0;
  try {
    await act(async () => { tree = create(createElement(Reader, { current: offline, writtenAt: 0 })); });
    await act(async () => {
      page.report!([{ ...sections[0]!, text: 'Opening. Ending.' }], { index: 0, href: 's0.xhtml', spine: 1 });
    });
    await act(async () => reading.play());
    const source = audio.source!;
    const queue = [...source.queue];
    audio.requests.length = 0;
    await act(async () => tree.update(createElement(Reader, { current: offline, writtenAt: 1 })));
    expect(reading.status.playing).toBe(true);
    await act(async () => tree.update(createElement(Reader, { current: { ...offline, enabledProviders: ['openrouter'] }, writtenAt: 1 })));
    expect(reading.status.playing).toBe(true);
    expect(audio.source).toBe(source);
    expect(source.queue).toEqual(queue);
    expect(audio.requests).toEqual([]);
    await act(async () => reading.pause());
    await act(async () => reading.play());
    expect(audio.source).not.toBe(source);
    expect(reading.status.playing).toBe(true);
  } finally {
    audio.saved = false;
    await act(async () => tree.unmount());
  }
});

it.each(['fish', 'openrouter'] as const)('keeps the %s Reading and prepared Clips through Voice source edits (#899)', async provider => {
  audio.requests.length = 0;
  const model = 'fish-audio/s2-pro:free';
  const speaker = 'b'.repeat(32);
  const voice = provider === 'openrouter' ? openRouterVoiceId(model, speaker) : speaker;
  const sources = { includeOfficial: false, includeManual: true, voices: speaker };
  const initial: AppSettings = { ...settings, provider, voice, enabledProviders: [provider],
    fish: { ...settings.fish, ...sources }, openrouter: { activeModel: model, model, sources: { [model]: sources } } };
  let reading!: Reading;
  function Reader({ current }: { current: AppSettings }) {
    reading = useReading(current, { hasKey: true, writtenAt: 0 }, null, 'sha256:' + 'b'.repeat(64));
    return null;
  }
  let tree!: ReactTestRenderer;
  try {
    await act(async () => { tree = create(createElement(Reader, { current: initial })); });
    await act(async () => {
      page.report!([{ ...sections[0]!, text: 'Opening. Ending.' }], { index: 0, href: 's0.xhtml', spine: 1 });
    });
    await act(async () => reading.play());
    const source = audio.source!;
    const queue = [...source.queue];
    const off = { ...sources, includeManual: false, voices: '' };
    const current = { ...initial, fish: { ...initial.fish, ...off },
      openrouter: { ...initial.openrouter, model: 'different/model', sources: { [model]: off } } };
    await act(async () => tree.update(createElement(Reader, { current })));
    expect(audio.source).toBe(source);
    expect(source.queue).toEqual(queue);
    await act(async () => source.onBufferEnded!({ bufferId: source.queue.shift()!, isLastBufferInQueue: false }));
    expect(reading.status).toMatchObject({ playing: true, utterance: 1 });
    expect(audio.requests).toEqual([{ voice, text: 'Opening.' }, { voice, text: 'Ending.' }]);
  } finally { await act(async () => tree.unmount()); }
});

it('retires a pending Voice before Consent clears when its Provider is disabled (#785)', async () => {
  audio.requests.length = 0;
  const initial: AppSettings = { ...settings, enabledProviders: ['local', 'compatible'] };
  let reading!: Reading;
  function Reader({ current }: { current: AppSettings }) {
    reading = useReading(current, { hasKey: false, writtenAt: 0 }, null, 'sha256:' + 'b'.repeat(64));
    return null;
  }
  let tree!: ReactTestRenderer;
  let allow!: () => void;
  audio.gate = new Promise<void>(resolve => { allow = resolve; });
  try {
    await act(async () => { tree = create(createElement(Reader, { current: initial })); });
    await act(async () => {
      page.report!([{ ...sections[0]!, text: 'Opening. Ending.' }], { index: 0, href: 's0.xhtml', spine: 1 });
    });
    await act(async () => { reading.play(); });
    const selected = vi.fn();
    await act(async () => { reading.chooseVoice('compatible', 'nova', selected); });
    expect(reading.status.pendingVoice?.voice).toBe('nova');
    await act(async () => { tree.update(createElement(Reader, { current: settings })); });
    await act(async () => { allow(); });
    expect(audio.requests.filter(({ voice }) => voice === 'nova')).toEqual([]);
    expect(reading.status).toMatchObject({ playing: true, pendingVoice: null });
    expect(selected).not.toHaveBeenCalled();
  } finally {
    allow();
    audio.gate = null;
    await act(async () => { tree.unmount(); });
  }
});

it.each(['disable', 'Model', 'Address', 'speed'] as const)('rechecks a pending Voice after a Settings change (%s) (#785)', async change => {
  audio.requests.length = 0;
  let current: AppSettings = {
    ...settings, enabledProviders: ['local', 'compatible'],
    compatible: { baseURL: 'https://first.invalid', model: 'first' },
  };
  let reading!: Reading;
  function Reader() {
    reading = useReading(current, { hasKey: false, writtenAt: 0 }, null, 'sha256:' + 'b'.repeat(64));
    return null;
  }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Reader)); });
  try {
    await act(async () => {
      page.report!([{ ...sections[0]!, text: 'Opening. Middle. Ending.' }], { index: 0, href: 's0.xhtml', spine: 1 });
    });
    await act(async () => { reading.play(); });
    const source = audio.source!;
    const selected = vi.fn(() => { current = selectVoice(current, 'compatible', 'nova'); });
    await act(async () => { reading.chooseVoice('compatible', 'nova', selected); });
    expect(audio.requests.filter(({ voice }) => voice === 'nova')).toEqual([{ voice: 'nova', text: 'Middle.' }]);
    expect(reading.status.pendingVoice?.voice).toBe('nova');
    audio.requests.length = 0;
    if (change === 'disable') current = { ...current, enabledProviders: ['local'] };
    if (change === 'Model') current = { ...current, compatible: { ...current.compatible, model: 'second' } };
    if (change === 'Address') current = { ...current, compatible: { ...current.compatible, baseURL: 'https://second.invalid' } };
    if (change === 'speed') current = { ...current, rate: 2 };
    await act(async () => { tree.update(createElement(Reader)); });
    await act(async () => { source.onBufferEnded!({ bufferId: source.queue.shift()!, isLastBufferInQueue: false }); });
    expect(audio.requests.filter(({ voice }) => voice === 'nova').map(({ text }) => text))
      .toEqual(change === 'speed' ? ['Ending.'] : []);
    expect(selected).toHaveBeenCalledTimes(change === 'speed' ? 1 : 0);
    expect(current.voice).toBe(change === 'speed' ? 'nova' : settings.voice);
    expect(reading.status).toMatchObject({ playing: true, pendingVoice: null, utterance: 1 });
    expect(audio.source).toBe(source);
  } finally { await act(async () => { tree.unmount(); }); }
});

it.each(['Model', 'Address', 'neither'] as const)('a cancelled Voice is chosen again after changing %s (#526)', async (change) => {
  audio.requests.length = 0;
  const initial: AppSettings = {
    ...settings, enabledProviders: ['local', 'compatible'],
    compatible: { baseURL: 'https://first.invalid', model: 'first' },
  };
  let reading!: Reading;
  function Reader({ current }: { current: AppSettings }) {
    reading = useReading(current, { hasKey: false, writtenAt: 0 }, null, 'sha256:' + 'b'.repeat(64));
    return null;
  }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Reader, { current: initial })); });
  try {
    await act(async () => {
      page.report!([{ ...sections[0]!, text: 'Opening. Ending.' }], { index: 0, href: 's0.xhtml', spine: 1 });
    });
    await act(async () => { reading.play(); });
    const source = audio.source!;
    const cancelled = vi.fn();
    await act(async () => { reading.chooseVoice('compatible', 'nova', cancelled); });
    expect(audio.requests.filter(({ voice }) => voice === 'nova')).toEqual([{ voice: 'nova', text: 'Ending.' }]);
    await act(async () => { reading.chooseVoice('local', initial.voice, cancelled); });

    await act(async () => { tree.update(createElement(Reader, { current: { ...initial, enabledProviders: ['local'] } })); });
    const updated = { ...initial, compatible: {
      baseURL: change === 'Address' ? 'https://second.invalid' : initial.compatible.baseURL,
      model: change === 'Model' ? 'second' : initial.compatible.model,
    } };
    await act(async () => { tree.update(createElement(Reader, { current: updated })); });
    expect(reading.status.playing).toBe(true);
    expect(audio.source).toBe(source);
    audio.requests.length = 0;
    const selected = vi.fn();
    await act(async () => { reading.chooseVoice('compatible', 'nova', selected); });
    await act(async () => { source.onBufferEnded!({ bufferId: source.queue.shift()!, isLastBufferInQueue: false }); });
    expect(cancelled).not.toHaveBeenCalled();
    expect(selected).toHaveBeenCalledOnce();
    expect(audio.frames.get(source.queue[0]!)).toBe(change === 'neither' ? 2400 : 4800);
    expect(audio.requests.map(({ text }) => text)).toEqual(change === 'neither' ? [] : ['Ending.']);
  } finally { await act(async () => { tree.unmount(); }); }
});

it.each(['success', 'refusal', 'superseded', 'next chapter'])(
  'carries a pending Voice across an earlier section, %s (#292, #1072)', async scenario => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    audio.requests.length = 0;
    const held = Promise.withResolvers<void>();
    audio.pending = { voice: 'nova', reply: held.promise };
    let current: AppSettings = { ...settings, enabledProviders: ['local', 'compatible'],
      compatible: { baseURL: 'https://first.invalid', model: 'second' } };
    let reading!: Reading;
    let tree!: ReactTestRenderer;
    function Reader() {
      reading = useReading(current, { hasKey: false, writtenAt: 0 }, null, 'sha256:' + 'b'.repeat(64));
      return null;
    }
    const save = vi.fn((voice: string) => {
      current = selectVoice(current, 'compatible', voice);
      tree.update(createElement(Reader));
    });
    const choose = (voice: string) => act(async () => reading.chooseVoice('compatible', voice, () => save(voice)));
    const chapter = scenario === 'next chapter';
    const here = chapter ? sections.slice(1) : [{ ...sections[1], text: 'Middle chapter. Last chapter.' }];
    const report = (all: ReportedBlock[], index: number) => act(async () => {
      page.report!(all, { index, href: sections[index].section, spine: chapter ? 3 : 2 });
    });
    const finish = (source: BufferSource) => act(async () => {
      const bufferId = source.queue.shift()!;
      source.onBufferEnded!({ bufferId, isLastBufferInQueue: !source.queue.length });
      await vi.advanceTimersByTimeAsync(120); // Includes the chapter pause.
    });
    try {
      await act(async () => { tree = create(createElement(Reader)); });
      await report(here.slice(0, 1), 1);
      if (chapter) await report(here, 2);
      await act(async () => reading.play());
      const old = audio.source!;
      const staleEnd = old.onBufferEnded!;
      const stalePosition = old.onPositionChanged!;
      const bufferId = old.queue[0];
      await choose('nova');
      const requests = () => audio.requests.filter(request => request.voice === 'nova').map(request => request.text);
      expect(requests()).toEqual(['Last chapter.']);
      await report([sections[0], ...here], 0);
      const source = audio.source!;
      expect(source).not.toBe(old);
      expect(reading.status).toMatchObject({ utterance: 1, playing: true, pendingVoice: { voice: 'nova' } });
      if (scenario === 'superseded') await choose('echo');
      await act(async () => {
        if (scenario === 'refusal') held.reject(new Error('No credit'));
        else held.resolve();
      });
      // Buffer IDs can repeat on the replacement source. Only that source
      // can confirm the Voice even if the previous callbacks arrive late.
      await act(async () => {
        staleEnd({ bufferId, isLastBufferInQueue: false });
        stalePosition({ value: 0.15 });
      });
      expect(save).not.toHaveBeenCalled();
      expect(current.voice).toBe(settings.voice);
      expect(reading.status.utterance).toBe(1);
      const winner = scenario === 'superseded' ? 'echo' : 'nova';
      if (scenario === 'refusal') expect(reading.status.voiceError).toBe('No credit');
      else expect(reading.status.pendingVoice?.voice).toBe(winner);
      await finish(source);
      expect(audio.frames.get(source.queue[0])).toBe(scenario === 'refusal' ? 2400 : 4800);
      if (chapter) {
        expect(save).not.toHaveBeenCalled();
        await act(async () => source.onPositionChanged!({ value: 0.11 }));
      }
      expect(reading.status).toMatchObject({ utterance: 2, playing: true, pendingVoice: null });
      if (scenario !== 'refusal') expect(save).toHaveBeenCalledExactlyOnceWith(winner);
      await finish(source);
      expect(current.voice).toBe(scenario === 'refusal' ? settings.voice : winner);
      expect(save).toHaveBeenCalledTimes(scenario === 'refusal' ? 0 : 1);
      expect(requests()).toEqual(['Last chapter.']);
    } finally {
      held.resolve();
      audio.pending = null;
      await act(async () => tree.unmount());
      vi.useRealTimers();
    }
  },
);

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

it.each(['ready', 'refused', 'paused', 'cancelled'])('same Fish Voice, another Model while %s (#587)', async (scenario) => {
  audio.requests.length = 0;
  const initial: AppSettings = { ...settings, provider: 'fish', enabledProviders: ['fish'], voice: 'en/ava' };
  let reading!: Reading;
  function Reader({ current }: { current: AppSettings }) {
    reading = useReading(current, { hasKey: true, writtenAt: 0 }, null, 'sha256:' + 'b'.repeat(64));
    return null;
  }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(Reader, { current: initial })); });
  try {
    await act(async () => {
      page.report!([{ ...sections[0]!, text: 'Opening. Ending.' }], { index: 0, href: 's0.xhtml', spine: 1 });
    });
    const model = scenario === 'refused' ? 'refused' : 'drama-3';
    const selected = vi.fn(() => {
      tree.update(createElement(Reader, { current: selectVoice(initial, 'fish', initial.voice, model) }));
    });
    if (scenario === 'paused') {
      await act(async () => reading.chooseVoice('fish', initial.voice, selected, model));
      expect(selected).toHaveBeenCalledOnce();
      expect(audio.requests).toHaveLength(0);
      expect(reading.status.playing).toBe(false);
      return;
    }
    await act(async () => { reading.play(); });
    const source = audio.source!;
    expect(audio.frames.get(source.queue[0]!)).toBe(2400);
    await act(async () => reading.chooseVoice('fish', initial.voice, selected, model));
    expect(selected).not.toHaveBeenCalled();
    if (scenario === 'refused') {
      expect(reading.status.voiceError).toContain('No credit');
    } else {
      expect(reading.status.pendingVoice?.fishModel).toBe(model);
    }
    if (scenario === 'cancelled') {
      await act(async () => reading.chooseVoice('fish', initial.voice, selected, initial.fish.model));
    }
    await act(async () => source.onBufferEnded!({ bufferId: source.queue.shift()!, isLastBufferInQueue: false }));
    expect(selected).toHaveBeenCalledTimes(scenario === 'ready' ? 1 : 0);
    expect(audio.source).toBe(source);
    expect(audio.frames.get(source.queue[0]!)).toBe(scenario === 'ready' ? 4800 : 2400);
    expect(reading.status.playing).toBe(true);
    expect(reading.status.pendingVoice).toBeNull();
  } finally { await act(async () => tree.unmount()); }
});
