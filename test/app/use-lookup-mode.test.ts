import { createElement, useEffect, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LookupHandle } from '../../src/app/use-lookup';
import { SELECTION_MESSAGE } from '../../src/renderer/messages';
import type { ReaderBridge } from '../../src/renderer/reader-bridge';
import { DEFAULT_LOOKUP, parseLookupSettings, type LookupMode } from '../../src/translation/settings';

const mock = vi.hoisted(() => ({
  lifecycle: (_state: string) => {},
  lookup: vi.fn(async (request: { text: string }) => ({ source: 'test', text: request.text, pronunciations: [] })),
}));
vi.mock('react-native', () => ({ AppState: { addEventListener: (_event: string, callback: typeof mock.lifecycle) => { mock.lifecycle = callback; return { remove() {} }; } } }));
vi.mock('../../src/debug/debug-log', () => ({ debugLog() {}, cutText: (text: string) => text }));
vi.mock('../../src/debug/requests', () => ({ loggedFetch: (_what: string, _which: string, fetch: typeof globalThis.fetch) => fetch }));
vi.mock('../../src/keys/store', () => ({ readTranslationKey: async () => ({ outcome: 'absent' }) }));
vi.mock('../../src/translation/services', () => ({ lookup: mock.lookup }));
vi.mock('../../src/translation/pronunciation-audio', () => ({ playPronunciation: async () => {} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { useLookup } = await import('../../src/app/use-lookup');
const { configureConsent } = await import('../../src/app/consent');
configureConsent({ kept: () => true, keep() {}, ask: async () => true });

type Selected = Parameters<Parameters<ReaderBridge['onSelection']>[0]>[0];
let select: (message: Selected) => void;
const reading = {
  bridge: { setLookupEnabled() {}, onSelection(callback: typeof select) { select = callback; return () => {}; }, closeLookup() {} } as unknown as ReaderBridge,
  pause() {}, play() {}, carryOn() {}, status: { playing: false },
};
let disk: string;
let writes: LookupMode[];
let handle: LookupHandle;
let tree: ReactTestRenderer | null = null;
function Probe() {
  // Disk serialization/projection is real; the native settings filesystem is not.
  const [settings, setSettings] = useState(() => parseLookupSettings(JSON.parse(disk)));
  const remember = (preferredMode: LookupMode) => {
    const next = parseLookupSettings({ ...settings, preferredMode });
    disk = JSON.stringify(next);
    writes.push(preferredMode);
    setSettings(next);
  };
  const lookup = useLookup(settings, reading, true, reading.pause, remember);
  useEffect(() => { handle = lookup; }, [lookup]);
  return null;
}
async function mount() {
  await act(async () => { tree = create(createElement(Probe)); });
}
async function selected(text: string, multipleWords = false, selecting = false) {
  await act(async () => { select({ type: SELECTION_MESSAGE, text, multipleWords, selecting }); });
}
beforeEach(() => {
  disk = JSON.stringify({ ...DEFAULT_LOOKUP, enabled: true, direction: 'en-zh', target: 'en', preferredMode: 'dictionary' });
  writes = [];
  mock.lookup.mockClear();
});
afterEach(async () => { await act(async () => tree?.unmount()); tree = null; });

describe('explicit lookup preference versus the current result (#323)', () => {
  it('remembers both manual choices across close, new words, and a remount/restart', async () => {
    await mount();
    await selected('give');
    expect(handle.selection?.mode).toBe('dictionary');
    await act(async () => handle.mode('translation'));
    expect(writes).toEqual(['translation']);
    await act(async () => handle.close());
    await selected('other');
    expect(handle.selection?.mode).toBe('translation');
    await act(async () => tree?.unmount());
    await mount();
    await selected('another');
    expect(handle.selection?.mode).toBe('translation');
    await act(async () => handle.mode('dictionary'));
    await act(async () => handle.close());
    await selected('word');
    expect(handle.selection?.mode).toBe('dictionary');
    expect(writes).toEqual(['translation', 'dictionary']);
  });

  it('automatic Translation never writes the preference and shrinking restores it', async () => {
    await mount();
    await selected('give');
    await selected('give up', true);
    expect(handle.selection?.mode).toBe('translation');
    expect(writes).toEqual([]);
    await selected('give', false);
    expect(handle.selection?.mode).toBe('dictionary');
    await selected('other');
    expect(handle.selection?.mode).toBe('dictionary');
    expect(writes).toEqual([]);
  });

  it('preserves the manual override through release and Retry until the selected text changes', async () => {
    await mount();
    await selected('give up', true);
    await act(async () => handle.mode('dictionary'));
    await selected('give up', true, true);
    expect(handle.selection?.mode).toBe('dictionary');
    expect(handle.loading).toBe(false);
    await selected('give up', true, false);
    expect(handle.selection?.mode).toBe('dictionary');
    await act(async () => handle.retry());
    expect(handle.selection?.mode).toBe('dictionary');
    await selected('give up hope', true);
    expect(handle.selection?.mode).toBe('translation');
    await selected('give', false);
    expect(handle.selection?.mode).toBe('dictionary');
    expect(writes).toEqual(['dictionary']);
  });

  it('saving a manual mode does not send a second identical network request', async () => {
    await mount();
    await selected('give');
    const before = mock.lookup.mock.calls.length;
    await act(async () => handle.mode('translation'));
    expect(mock.lookup).toHaveBeenCalledTimes(before + 1);
    expect(writes).toEqual(['translation']);
  });

  it('does not remember a mode click when no lookup is open', async () => {
    await mount();
    await act(async () => handle.mode('translation'));
    expect(writes).toEqual([]);
    expect(handle.selection).toBeNull();
  });
});

it('opens Highlight with lookup off and keeps both colour choices and handle adjustments offline', async () => {
  disk = JSON.stringify({ ...DEFAULT_LOOKUP, enabled: false, pauseReading: true });
  const pause = vi.spyOn(reading, 'pause');
  await mount();
  await selected('cloud');
  expect(pause).toHaveBeenCalledOnce();
  expect(handle.selection?.text).toBe('cloud');
  expect(handle.highlightOnly).toBe(true);
  expect(mock.lookup).not.toHaveBeenCalled();
  await act(async () => handle.editHighlight(12));
  await selected('cloud soil', true);
  expect(mock.lookup).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
  pause.mockRestore();
});

it('keeps the empty Highlight tab through adjustments and opens lookup on a fresh word', async () => {
  await mount();
  const event = (text: string, session: number) => select({
    type: SELECTION_MESSAGE, session, text, multipleWords: text.includes(' '), selecting: false,
    location: { text, cfi: text, section: 0, block: 0, endBlock: 0, offset: 0, inside: null, top: 0, bottom: 20 },
  });
  await act(async () => event('cloud', 1));
  await act(async () => handle.editHighlight(12));
  await act(async () => event('cloud soil', 1));
  expect(handle.selection?.highlight?.id).toBe(12);
  await act(async () => handle.editHighlight(null));
  await act(async () => event('soil', 1));
  expect(handle.selection?.highlight).toEqual({ id: null });
  expect(mock.lookup).toHaveBeenCalledTimes(1);
  await act(async () => event('new', 2));
  expect(handle.selection?.highlight).toBeUndefined();
  expect(handle.selection?.mode).toBe('dictionary');
  expect(mock.lookup).toHaveBeenCalledTimes(2);
  expect(writes).toEqual([]);
});

it.each(['note', 'highlight'] as const)('opens a tapped %s without sending the passage to lookup', async tappedMark => {
  await mount();
  await act(async () => select({ type: SELECTION_MESSAGE, tappedMark, session: 1, text: 'two words',
    multipleWords: true, selecting: false, location: { cfi: 'range', text: 'two words', section: 0, block: 0,
      endBlock: 0, offset: 0, inside: 9, top: 0, bottom: 10 } }));
  expect(handle.selection).toMatchObject({ directNote: tappedMark === 'note', highlight: { id: 9 } });
  expect(mock.lookup).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
});

it.each(['note', 'highlight'] as const)('returns from inactivity with a direct %s session (#452)', async tappedMark => {
  await mount();
  await act(async () => select({ type: SELECTION_MESSAGE, tappedMark, session: 2, text: 'two words',
    multipleWords: true, selecting: false, location: { cfi: 'range', text: 'two words', section: 0, block: 0,
      endBlock: 0, offset: 0, inside: 9, top: 0, bottom: 10 } }));
  const before = handle.selection;
  await act(async () => { mock.lifecycle('inactive'); mock.lifecycle('background'); mock.lifecycle('active'); });
  expect(handle.selection).toBe(tappedMark === 'note' ? before : null);
  await act(async () => handle.close());
  expect(handle.selection).toBeNull();
});
