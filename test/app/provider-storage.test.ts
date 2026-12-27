import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, DRAWER_HEIGHTS, engineIdentity, LINE_POSITIONS, SCROLLING_LABELS, SCROLLINGS, SENTENCES_AT_ONCE, selectVoice } from '../../src/app/settings';
import { parseSettings, readSettings, writeSettings } from '../../src/app/settings-storage';
import { saveProviderEdit, flushProviderEdits } from '../../src/app/provider-edits';
import { DEFAULT_HIGHLIGHT_COLOURS, HIGHLIGHT_PRESETS } from '../../src/renderer/highlight-colours';
const disk = vi.hoisted(() => new Map<string, string>());
vi.mock('expo-file-system', () => ({ Paths: { document: 'test' }, File: class {
  constructor(_directory: string, private name: string) {}
  get uri() { return this.name; }
  get exists() { return disk.has(this.name); }
  textSync() { return disk.get(this.name); }
  writeSync(value: string) { disk.set(this.name, value); }
} }));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: {
  writeJson: (uri: string, text: string) => { disk.set(uri, text); },
} }));

describe('local settings persistence', () => {
  it('keeps separate configured and active OpenRouter Models and per-variant sources without secrets (#899)', () => {
    const model = 'fish-audio/s2-pro';
    const variant = model + ':free';
    expect(parseSettings({}).openrouter).toEqual({ model: '', activeModel: '', sources: {} });
    const stored = parseSettings({ version: 1, settings: {
      provider: 'local', enabledProviders: ['openrouter'], voice: 'af_bella',
      openrouter: { model: variant, activeModel: model, apiKey: 'secret', sources: {
        [model]: { includeManual: true, includeOwn: true, voices: 'id', apiKey: 'secret' },
        [variant]: { includeOfficial: false, includeManual: false, voices: 'kept while off' },
        'another/service': { voices: 'ignored' }, invalid: 1,
      } },
    } });
    expect(stored.openrouter).toEqual({ model: variant, activeModel: model, sources: {
      [model]: { includeOfficial: true, includeManual: true, voices: 'id' },
      [variant]: { includeOfficial: false, includeManual: false, voices: 'kept while off' },
    } });
    writeSettings(stored);
    expect(readSettings()).toEqual(stored);
    expect(readSettings().enabledProviders).toEqual(['openrouter']);
    expect(disk.get('settings.json')).not.toContain('secret');
  });

  it('includes highlights in a shared EPUB by default and remembers an explicit opt-out', () => {
    expect(parseSettings({ version: 1, settings: {} }).shareHighlights).toBe(true);
    for (const shareHighlights of [false, true]) {
      writeSettings({ ...DEFAULT_SETTINGS, shareHighlights });
      expect(readSettings().shareHighlights).toBe(shareHighlights);
    }
  });
  it('keeps double tapping off on upgrade and remembers a local choice without restarting speech (#555)', () => {
    expect(DEFAULT_SETTINGS.doubleTapToChooseSentence).toBe(false);
    for (const value of [undefined, null, 'true', 'false', 1, 0, {}, []]) {
      expect(parseSettings({ version: 1, settings: { doubleTapToChooseSentence: value } }).doubleTapToChooseSentence).toBe(false);
    }
    for (const doubleTapToChooseSentence of [true, false]) {
      const settings = { ...DEFAULT_SETTINGS, doubleTapToChooseSentence };
      writeSettings(settings);
      expect(readSettings()).toEqual(settings);
      expect(engineIdentity(settings)).toBe(engineIdentity(DEFAULT_SETTINGS));
    }
  });

  it('defaults paused position saving on and preserves either saved boolean (#591)', () => {
    expect(DEFAULT_SETTINGS.savePositionWhilePaused).toBe(true);
    for (const value of [undefined, null, 'true', 'false', 1, 0, {}, []]) {
      expect(parseSettings({ version: 1, settings: { savePositionWhilePaused: value } }).savePositionWhilePaused).toBe(true);
    }
    for (const savePositionWhilePaused of [true, false]) {
      const settings = { ...DEFAULT_SETTINGS, savePositionWhilePaused };
      writeSettings(settings);
      expect(readSettings().savePositionWhilePaused).toBe(savePositionWhilePaused);
      expect(engineIdentity(settings)).toBe(engineIdentity(DEFAULT_SETTINGS));
    }
  });

  it('upgrades the fixed free Fish Model, retains a selected Model and gives the engine a new identity', () => {
    const read = (fish: unknown) => parseSettings({ version: 1, settings: { fish } });
    for (const value of [undefined, '', '  ', null, 42]) expect(read({ model: value }).fish.model).toBe('s2.1-pro-free');
    expect(read({}).fish.model).toBe('s2.1-pro-free');
    for (const model of ['drama-3', 's2.1-pro', 'unlisted-model']) {
      const settings = { ...read({ model }), provider: 'fish' as const };
      writeSettings(settings);
      expect(readSettings().fish.model).toBe(model);
      expect(engineIdentity(settings)).not.toBe(engineIdentity({ ...settings, fish: DEFAULT_SETTINGS.fish }));
    }
  });
  it('retains configuration but never enables migrated settings', () => {
    const migrated = parseSettings({ ...DEFAULT_SETTINGS, enabledProviders: ['fish'], local: { engine: 'kokoro', baseURL: 'https://owner.example' } });
    expect(migrated.enabledProviders).toEqual([]);
    expect(migrated.local.baseURL).toBe('https://owner.example');
  });
  it('roundtrips enablement, voice history, sources and appearance across reloads', () => {
    const settings = selectVoice({ ...DEFAULT_SETTINGS, enabledProviders: ['fish', 'azure'], azure: { region: 'East Asia' },
      appearance: { font: 'helvetica', size: 20, lineSpacing: 1.75, removeBookIndents: true, margins: 5, marginsUnit: 'percent', textAlignment: 'left', highlight: HIGHLIGHT_PRESETS.amber }, fish: { ...DEFAULT_SETTINGS.fish, includeOfficial: false, includeOwn: true, includeManual: true, voices: 'model-id' } }, 'fish', 'en/model-id');
    writeSettings(settings);
    expect(readSettings()).toEqual(settings);
  });
  it('projects known fields so credentials cannot leak into the settings file', () => {
    const settings = { ...DEFAULT_SETTINGS, apiKey: 'secret', fish: { ...DEFAULT_SETTINGS.fish, apiKey: 'secret' }, local: { ...DEFAULT_SETTINGS.local, headers: 'secret' },
      azure: { region: 'eastasia', apiKey: 'secret' }, mimo: { apiKey: 'secret' }, cloudflare: { accountId: 'account', apiToken: 'secret' } };
    writeSettings(settings);
    expect(disk.get('settings.json')).not.toContain('secret');
  });
  it('keeps both pauses across a reload, and reads a file without them as 0 and 200 ms (#60)', () => {
    const settings = { ...DEFAULT_SETTINGS, pauses: { sentenceMs: 300, paragraphMs: 1500 } };
    writeSettings(settings);
    expect(readSettings().pauses).toEqual({ sentenceMs: 300, paragraphMs: 1500 });
    expect(parseSettings({ version: 1, settings: {} }).pauses).toEqual({ sentenceMs: 0, paragraphMs: 200 });
  });
  it('offers the Line Position from 20 to 80 % a tenth at a time, and starts in the middle (#71)', () => {
    expect(LINE_POSITIONS).toEqual([20, 30, 40, 50, 60, 70, 80]);
    expect(DEFAULT_SETTINGS.following.linePosition).toBe(50);
  });
  it('keeps the Line Position across a reload, and reads a file without one as the middle (#71)', () => {
    writeSettings({ ...DEFAULT_SETTINGS, following: { ...DEFAULT_SETTINGS.following, linePosition: 30 } });
    expect(readSettings().following.linePosition).toBe(30);
    expect(parseSettings({ version: 1, settings: {} }).following.linePosition).toBe(50);
  });
  it('reads a Line Position General does not offer as the middle rather than keeping it (#71)', () => {
    // A value the menu cannot show as chosen would leave the row saying nothing;
    // a share written as 0.3, a string and one past the ends are none of the offered ones.
    for (const linePosition of [0.3, '30', 10, 90, 55, null]) {
      expect(parseSettings({ version: 1, settings: { following: { linePosition } } }).following.linePosition).toBe(50);
    }
  });
  it('offers the Drawer Height from 40 to 90 % a tenth at a time, and starts at half (#117)', () => {
    expect(DRAWER_HEIGHTS).toEqual([40, 50, 60, 70, 80, 90]);
    expect(DEFAULT_SETTINGS.drawerHeight).toBe(50);
  });
  it('keeps the Drawer Height across a reload, and reads a file without one as half (#117)', () => {
    writeSettings({ ...DEFAULT_SETTINGS, drawerHeight: 70 });
    expect(readSettings().drawerHeight).toBe(70);
    expect(parseSettings({ version: 1, settings: {} }).drawerHeight).toBe(50);
  });
  it('reads a Drawer Height General does not offer as half rather than keeping it (#117)', () => {
    // A value the menu cannot show as chosen would leave the row saying nothing:
    // a share written as 0.4, a string, one past either end and one between steps.
    for (const drawerHeight of [0.4, '40', 30, 100, 55, null]) {
      expect(parseSettings({ version: 1, settings: { drawerHeight } }).drawerHeight).toBe(50);
    }
  });
  it('does not rebuild the engine for a Drawer Height (#117)', () => {
    expect(engineIdentity({ ...DEFAULT_SETTINGS, drawerHeight: 90 })).toBe(engineIdentity(DEFAULT_SETTINGS));
  });
  it('offers By line and Continuous, in that order, and starts By line (#71)', () => {
    expect(SCROLLINGS).toEqual(['line', 'continuous']);
    expect(SCROLLINGS.map((way) => SCROLLING_LABELS[way])).toEqual(['By line', 'Continuous']);
    expect(DEFAULT_SETTINGS.following).toEqual({ scrolling: 'line', linePosition: 50 });
  });
  it('keeps Continuous across a reload beside the Line Position, and reads a file without it as By line (#71)', () => {
    writeSettings({ ...DEFAULT_SETTINGS, following: { scrolling: 'continuous', linePosition: 40 } });
    expect(readSettings().following).toEqual({ scrolling: 'continuous', linePosition: 40 });
    // A file written by batch 2, with a Line Position and no way of scrolling.
    expect(parseSettings({ version: 1, settings: { following: { linePosition: 30 } } }).following).toEqual({ scrolling: 'line', linePosition: 30 });
  });
  it('reads a way of scrolling General does not offer as By line rather than keeping it (#71)', () => {
    // Nothing is converted, as nothing else here is: the app is unreleased.
    for (const scrolling of ['Continuous', 'smooth', 'byLine', true, 1, null]) {
      expect(parseSettings({ version: 1, settings: { following: { scrolling, linePosition: 60 } } }).following).toEqual({ scrolling: 'line', linePosition: 60 });
    }
  });
  it('reads a pause General does not offer as that pause’s default rather than keeping it', () => {
    // A value the menu cannot show as chosen would leave the row saying nothing.
    // 1500 is a paragraph pause and not a sentence one; strings and negatives are not pauses.
    expect(parseSettings({ version: 1, settings: { pauses: { sentenceMs: 1500, paragraphMs: 250 } } }).pauses)
      .toEqual({ sentenceMs: 0, paragraphMs: 200 });
    expect(parseSettings({ version: 1, settings: { pauses: { sentenceMs: '300', paragraphMs: -200 } } }).pauses)
      .toEqual({ sentenceMs: 0, paragraphMs: 200 });
  });
  it('starts Fish Audio at five sentences at once and every other Provider at one, and keeps a choice across a reload (#64)', () => {
    expect(parseSettings({ version: 1, settings: {} }).sentencesAtOnce)
      .toEqual({ compatible: 1, azure: 1, speechify: 1, fish: 5, mimo: 1, cloudflare: 1, local: 1, openrouter: 1 });
    const settings = { ...DEFAULT_SETTINGS, sentencesAtOnce: { ...DEFAULT_SETTINGS.sentencesAtOnce, fish: 8, azure: 2 } };
    writeSettings(settings);
    expect(readSettings().sentencesAtOnce).toEqual(settings.sentencesAtOnce);
  });
  it('reads a number of sentences the menu does not offer as that Provider’s default', () => {
    // Zero would stop every download; eleven and a string are not on the menu, and a Provider this build lacks is dropped.
    const read = parseSettings({ version: 1, settings: { sentencesAtOnce: { fish: 0, azure: 11, local: '3', compatible: 2.5, retired: 4 } } }).sentencesAtOnce;
    expect(read).toEqual({ compatible: 1, azure: 1, speechify: 1, fish: 5, mimo: 1, cloudflare: 1, local: 1, openrouter: 1 });
    expect(SENTENCES_AT_ONCE).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
  it('starts with 24-point text and 5% Margins, without changing saved choices', () => {
    expect(readSettings().appearance).toMatchObject({ size: 24, margins: 5, marginsUnit: 'percent' });
    const settings = { ...DEFAULT_SETTINGS, appearance: { ...DEFAULT_SETTINGS.appearance, size: 26 as const, margins: 24 as const } };
    writeSettings(settings);
    expect(readSettings().appearance).toEqual(settings.appearance);
  });
  it('keeps a Font Size on the ladder and drops anything else, including the percentages of the build before', () => {
    // The app has not been released, so a percentage saved by the previous build is
    // not converted: it is dropped and the owner starts at the default, 24 (#17).
    expect(parseSettings({ version: 1, settings: { appearance: { font: 'georgia', size: 20 } } }).appearance)
      .toEqual({ font: 'georgia', size: 20, lineSpacing: 1.25, removeBookIndents: true, margins: 5, marginsUnit: 'percent', textAlignment: 'justify', highlight: DEFAULT_HIGHLIGHT_COLOURS });
    expect(parseSettings({ version: 1, settings: { appearance: { font: 'georgia', scale: 150 } } }).appearance)
      .toEqual({ font: 'georgia', size: 24, lineSpacing: 1.25, removeBookIndents: true, margins: 5, marginsUnit: 'percent', textAlignment: 'justify', highlight: DEFAULT_HIGHLIGHT_COLOURS });
    for (const size of [25, 17.5, '18', 0, -1, null]) {
      expect(parseSettings({ version: 1, settings: { appearance: { size } } }).appearance.size).toBe(24);
    }
    // A size already saved is kept, the first default among them.
    expect(parseSettings({ version: 1, settings: { appearance: { size: 16 } } }).appearance.size).toBe(16);
  });
  it('retains every Line Spacing choice, including Original, and uses 1.25× for missing or invalid settings', () => {
    for (const lineSpacing of ['original', 1, 1.25, 1.5, 1.75, 2] as const) {
      writeSettings({ ...DEFAULT_SETTINGS, appearance: { ...DEFAULT_SETTINGS.appearance, lineSpacing } });
      expect(readSettings().appearance.lineSpacing).toBe(lineSpacing);
    }
    for (const lineSpacing of [undefined, null, 1.3, '1.5', 0]) {
      expect(parseSettings({ appearance: { lineSpacing, size: 20 } }).appearance).toMatchObject({ lineSpacing: 1.25, size: 20 });
    }
  });
  it('removes book indents by default and remembers a saved opt-out', () => {
    for (const value of [undefined, null, 'false', 1, true]) {
      expect(parseSettings({ appearance: { removeBookIndents: value } }).appearance.removeBookIndents).toBe(true);
    }
    writeSettings({ ...DEFAULT_SETTINGS, appearance: { ...DEFAULT_SETTINGS.appearance, removeBookIndents: false } });
    expect(readSettings().appearance.removeBookIndents).toBe(false);
  });
  it('keeps a Text Alignment of the two and reads anything else, or nothing, as Justify', () => {
    // A settings file written before ADR 0034 has no alignment in it, and is read
    // the way a new install starts: justified. Nothing is migrated, since the app
    // has not been released.
    expect(parseSettings({ version: 1, settings: { appearance: { textAlignment: 'left' } } }).appearance.textAlignment).toBe('left');
    expect(parseSettings({ version: 1, settings: { appearance: { textAlignment: 'justify' } } }).appearance.textAlignment).toBe('justify');
    for (const textAlignment of [undefined, null, 'center', 'right', 'start', 'Left', 'justify;}', 1, true]) {
      expect(parseSettings({ version: 1, settings: { appearance: { textAlignment } } }).appearance.textAlignment).toBe('justify');
    }
    expect(parseSettings({}).appearance.textAlignment).toBe('justify');
  });
  it('keeps legacy point choices explicitly marked until a reader measures their conversion', () => {
    for (const margins of [8, 16, 24, 28, 36, 48]) {
      expect(parseSettings({ version: 1, settings: { appearance: { margins } } }).appearance)
        .toMatchObject({ margins, marginsUnit: 'points' });
    }
    for (const margins of [undefined, null, 0, 4, 18, 52, '16', 16.5, true]) {
      expect(parseSettings({ version: 1, settings: { appearance: { margins } } }).appearance)
        .toMatchObject({ margins: 5, marginsUnit: 'percent' });
    }
    expect(parseSettings({}).appearance.margins).toBe(5);
  });
  it('keeps the Highlight Colours with the Appearance, Blue for a file written before #118', () => {
    expect(parseSettings({ version: 1, settings: {} }).appearance.highlight).toEqual(DEFAULT_HIGHLIGHT_COLOURS);
    expect(parseSettings({ version: 1, settings: { appearance: { highlight: HIGHLIGHT_PRESETS.amber } } }).appearance.highlight)
      .toEqual(HIGHLIGHT_PRESETS.amber);
  });
  it('defaults missing sources to official only and rejects unknown enabled ids', () => {
    expect(parseSettings({ version: 1, settings: { sync: { url: 'https://dav.example/or', username: 'ann', enabled: true } } }).sync)
      .toEqual({ url: 'https://dav.example/or', username: 'ann', enabled: true });
    // Never a password in the settings file, and the switch is off unless it was written on.
    expect(parseSettings({ version: 1, settings: { sync: { url: 'x', password: 'secret', enabled: 'yes' } } }).sync)
      .toEqual({ url: 'x', username: '', enabled: false });
    expect(parseSettings({ version: 1, settings: { enabledProviders: ['fish', 'other', 'fish'] } })).toMatchObject({
      enabledProviders: ['fish'], fish: { includeOfficial: true, includeOwn: false, includeManual: false },
    });
  });
});

describe('credential autosaves', () => {
  it('serializes rapid edits and waits for the final value before testing', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const saved: string[] = [];
    const first = saveProviderEdit('fish', 'key', async () => { await gate; saved.push('first'); return null; });
    const second = saveProviderEdit('fish', 'key', async () => { saved.push('last'); return null; });
    let flushed = false;
    const flush = flushProviderEdits('fish').then(() => { flushed = true; });
    await Promise.resolve();
    expect(flushed).toBe(false);
    release();
    await Promise.all([first, second, flush]);
    expect(saved).toEqual(['first', 'last']);
  });
  it('does not hide a failed key save behind a successful header save', async () => {
    await saveProviderEdit('compatible', 'key', async () => 'failed');
    await saveProviderEdit('compatible', 'headers', async () => null);
    await expect(flushProviderEdits('compatible')).rejects.toThrow('could not be saved');
    await saveProviderEdit('compatible', 'key', async () => null);
    await expect(flushProviderEdits('compatible')).resolves.toBeUndefined();
  });
});
