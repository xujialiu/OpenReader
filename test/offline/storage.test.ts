import { File } from 'expo-file-system';
import { deleteAsync } from 'expo-file-system/legacy';
import { beforeEach, expect, it, vi } from 'vitest';
import type { SynthesisResult } from '../../src/core/providers/types';
import { openRouterVoiceId } from '../../src/core/providers/openrouter';
import { audioFiles } from '../../src/offline/audio-files';
import { OfflineRepository } from '../../src/offline/repository';
import { testCatalog } from './sqlite';
import { audioKey,documentKey,voiceKey } from '../../src/offline/catalog-keys';

const fake = vi.hoisted(() => ({ files: new Map<string, Uint8Array>(), compress: vi.fn(), excluded: vi.fn(), hasNative: true,
  hidden: '', sizeRefused: '' }));
vi.mock('expo-file-system/legacy', () => ({
  deleteAsync: vi.fn(async (uri: string) => {
    for (const key of fake.files.keys()) if (key.startsWith(uri + '/')) fake.files.delete(key);
  }),
}));
vi.mock('expo-file-system', () => {
  const uriOf = (parts: ({ uri: string } | string)[]) => parts.map((p) => typeof p === 'string' ? p : p.uri).join('/');
  class File {
    uri: string;
    constructor(...parts: ({ uri: string } | string)[]) { this.uri = uriOf(parts); }
    get exists() { return this.uri !== fake.hidden && fake.files.has(this.uri); }
    get size() { return this.uri === fake.sizeRefused ? 0 : fake.files.get(this.uri)?.length ?? 0; }
    info() {
      if (this.uri === fake.hidden || this.uri === fake.sizeRefused) throw new Error('Access refused');
      return { exists: this.exists, size: this.size };
    }
    writeSync(value: string | Uint8Array) { fake.files.set(this.uri, typeof value === 'string' ? new TextEncoder().encode(value) : value); }
    textSync() { return new TextDecoder().decode(fake.files.get(this.uri)); }
    async text() {return this.textSync();}
    async bytes() { return fake.files.get(this.uri); }
    delete() { fake.files.delete(this.uri); }
    moveSync(target: File) {
      const bytes = fake.files.get(this.uri);
      if (!bytes) throw new Error(`Nothing to move at ${this.uri}`);
      fake.files.set(target.uri, bytes); fake.files.delete(this.uri); this.uri = target.uri;
    }
    // Async moves do not finish before their promise settles (#15); publication uses moveSync.
    move(target: File) { return new Promise((resolve) => setTimeout(resolve)).then(() => this.moveSync(target)); }
  }
  class Directory {
    uri: string;
    constructor(...parts: ({ uri: string } | string)[]) { this.uri = uriOf(parts); }
    create() {}
    get exists() { return true; }
    delete() { for (const key of fake.files.keys()) if (key.startsWith(this.uri + '/')) fake.files.delete(key); }
  }
  return { File, Directory, Paths: { document: 'file://documents', availableDiskSpace: 1e9 } };
});
vi.mock('../../modules/open-reader-offline', () => {
  const native = {
    excludeFromBackup: fake.excluded,
    writeJson: (uri: string, value: string) => fake.files.set(uri, new TextEncoder().encode(value)),
    compress: (...args: unknown[]) => fake.compress(...args),
  };
  return { get offlineNative() { return fake.hasNative ? native : null; } };
});
const voice = { provider: 'fish' as const, voice: 'A', label: 'A' };
const address=(v=voice)=>({document:documentKey('book'),voice:voiceKey(v),key:audioKey('Hi')});
const clip: SynthesisResult = { audio: 'pcm', samples: new Uint8Array([0, 1, 0, 2]), sampleRate: 24000,
  timestamps: [{ start: 0, end: 0.2, charStart: 0, charEnd: 2 }] };
beforeEach(() => {
  fake.files.clear();
  fake.hidden = ''; fake.sizeRefused = '';
  fake.hasNative = true;
  fake.compress.mockReset().mockImplementation(async (input: string, output: string) => {
    // SDK 58 write() is async: compression must never see a pending PCM write.
    expect(fake.files.get(input)).toEqual(clip.samples);
    fake.files.set(output, new Uint8Array([7, 8, 9]));
  });
});
it('commits audio before metadata and does not delete the target when the move rewrites its URI', async () => {
  await audioFiles.write('book', voice, 'Hi', clip,()=>true);
  const saved=await audioFiles.lookup(address());
  expect(saved?.size).toBe(3);
  expect(await audioFiles.read(saved!)).toEqual({ audio: 'encoded', bytes: new Uint8Array([7, 8, 9]), mediaType: 'audio/mp4', timestamps: clip.timestamps });
  expect([...fake.files.keys()].some((key) => key.includes('.pending'))).toBe(false);
  expect(fake.excluded).toHaveBeenCalled();
});

it('keeps Word Timing with only the OpenRouter Clip that supplied it after reopening (#899)', async () => {
  const { catalog, close } = testCatalog();
  const sarah = (model: string) => ({ provider: 'openrouter' as const, voice: openRouterVoiceId(model, 'sarah'), label: 'Sarah' });
  const timed = sarah('elevenlabs/multilingual-v2');
  const untimed = sarah('elevenlabs/multilingual-v2:free');
  try {
    await catalog.initialize();
    const repository = new OfflineRepository(catalog, audioFiles);
    await repository.saveClip('book', timed, 'Hi', clip, () => true);
    await repository.saveClip('book', untimed, 'Hi', { ...clip, timestamps: undefined }, () => true);
    const reopened = new OfflineRepository(catalog, audioFiles);
    expect((await reopened.readClip('book', timed, 'Hi')).clip?.timestamps).toEqual(clip.timestamps);
    const free = await reopened.readClip('book', untimed, 'Hi');
    expect(free.clip).not.toBeNull();
    expect(free.clip?.timestamps).toBeUndefined();
    expect(await reopened.savedVoices('book')).toEqual(expect.arrayContaining([timed, untimed]));
  } finally { close(); }
});

it.each(['.m4a', '.json'])('retries a Clip deletion when its %s file was inaccessible (#612)', async suffix => {
  const { catalog, close } = testCatalog();
  try {
    await catalog.initialize();
    const repository = new OfflineRepository(catalog, audioFiles);
    await repository.saveClip('book', voice, 'Hi', clip, () => true);
    fake.hidden = [...fake.files.keys()].find(file => file.endsWith(suffix))!;
    await expect(repository.removeOtherVoices('book', { ...voice, voice: 'B' })).rejects.toThrow('Access refused');
    expect(fake.files.has(fake.hidden)).toBe(true);
    expect(await catalog.pendingDeletes()).toHaveLength(1);
    fake.hidden = '';
    const reopened = new OfflineRepository(catalog, audioFiles);
    await reopened.recover();
    await reopened.cleanup;
    expect(fake.files.size).toBe(0);
    expect(await catalog.pendingDeletes()).toEqual([]);
  } finally { close(); }
});

it('retries a refused directory removal on recovery before retiring its intent (#585)', async () => {
  const { catalog, close } = testCatalog();
  try {
    await catalog.initialize();
    const repository = new OfflineRepository(catalog, audioFiles);
    await repository.saveClip('book', voice, 'Hi', clip, () => true);
    vi.mocked(deleteAsync).mockRejectedValueOnce(new Error('Removal refused'));
    await expect(repository.removeDocument('book')).rejects.toThrow('Removal refused');
    expect(await catalog.removals()).toEqual([documentKey('book')]);
    expect(fake.files.size).toBe(2);
    const reopened = new OfflineRepository(catalog, audioFiles);
    await reopened.recover();
    await reopened.cleanup;
    expect(fake.files.size).toBe(0);
    expect(await catalog.removals()).toEqual([]);
  } finally { close(); }
});

it.each(['readClip', 'hasClip'] as const)('a delayed %s reuses a replacement Clip without losing its record (#519)', async (operation) => {
  const { catalog, close } = testCatalog();
  const repository = new OfflineRepository(catalog, audioFiles);
  const replacement = { audio: 'encoded' as const, bytes: Uint8Array.of(8, 9, 10, 11), mediaType: 'audio/mp4' };
  const listed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    await catalog.initialize();
    await repository.saveClip('book', voice, 'Hi', { ...replacement, bytes: Uint8Array.of(1, 2) }, () => true);
    const getClip = catalog.getClip.bind(catalog);
    vi.spyOn(catalog, 'getClip').mockImplementationOnce(async (...args) => {
      const previous = await getClip(...args);
      listed.resolve();
      await release.promise;
      return previous;
    });
    const pending = repository[operation]('book', voice, 'Hi');
    await listed.promise;
    await repository.removeOtherVoices('book', { ...voice, voice: 'B' });
    expect(await repository.saveClip('book', voice, 'Hi', replacement, () => true)).toBe(true);
    release.resolve();
    const result = await pending;
    if (operation === 'readClip') expect(result).toMatchObject({ clip: replacement, dropped: false });
    else expect(result).toBe(true);
    expect((await repository.inventory('book'))[0]?.bytes).toBe(4);
    expect((await repository.readClip('book', voice, 'Hi')).clip).toMatchObject(replacement);
  } finally { release.resolve(); close(); }
});

it('leaves a concurrent deletion to cleanup when a Clip appears missing (#519)', async () => {
  const { catalog, close } = testCatalog();
  const repository = new OfflineRepository(catalog, audioFiles);
  const a = address();
  const check = vi.spyOn(audioFiles, 'present').mockImplementationOnce(async () => {
    await catalog.beginOtherVoicesRemoval(a.document, voiceKey({ ...voice, voice: 'B' }));
    return false;
  });
  try {
    await catalog.initialize();
    await repository.saveClip('book', voice, 'Hi', clip, () => true);
    expect(await repository.hasClip('book', voice, 'Hi')).toBe(false);
    expect(await catalog.pendingDeletes()).toHaveLength(1);
    await repository.recover();
    await repository.cleanup;
    expect(fake.files.size).toBe(0);
  } finally { check.mockRestore(); close(); }
});

async function pendingClip() {
  const database = testCatalog();
  await database.catalog.initialize();
  const writer = new OfflineRepository(database.catalog, audioFiles);
  const commit = vi.spyOn(database.catalog, 'commitWrite').mockRejectedValueOnce(new Error('Interrupted'));
  await expect(writer.saveClip('book', voice, 'Hi', clip, () => true)).rejects.toThrow('Interrupted');
  commit.mockRestore();
  expect(await audioFiles.lookup(address())).toMatchObject({ size: 3 });
  return { ...database, writer, repository: new OfflineRepository(database.catalog, audioFiles) };
}

it.each(['read', 'download', 'inventory', 'cancel'] as const)(
  'recovers a refused ready commit on the next %s in the same session (#573)', async action => {
    const { writer, catalog, close } = await pendingClip();
    try {
      if (action === 'cancel') {
        await writer.removeOtherVoices('book', { ...voice, voice: 'B' });
        expect((await writer.readClip('book', voice, 'Hi')).clip).toBeNull();
        expect(fake.files.size).toBe(0);
      } else {
        if (action === 'download') expect(await writer.hasClip('book', voice, 'Hi')).toBe(true);
        if (action === 'inventory') expect(await writer.inventory('book')).toMatchObject([{ count: 1, bytes: 3 }]);
        expect((await writer.readClip('book', voice, 'Hi')).clip).toMatchObject({ bytes: Uint8Array.of(7, 8, 9) });
      }
      expect(await catalog.pendingWrites()).toEqual([]);
      expect(fake.compress).toHaveBeenCalledTimes(1);
    } finally { close(); }
  },
);

it('retains the intent until the sidecar is readable and joins concurrent retries (#573)', async () => {
  const { catalog, close } = testCatalog();
  const repository = new OfflineRepository(catalog, audioFiles);
  const read = vi.spyOn(File.prototype, 'text').mockRejectedValue(new Error('Read refused'));
  const commit = vi.spyOn(catalog, 'commitWrite');
  try {
    await catalog.initialize();
    await expect(repository.saveClip('book', voice, 'Hi', clip, () => true)).rejects.toThrow('Read refused');
    await expect(repository.hasClip('book', voice, 'Hi')).rejects.toThrow('Read refused');
    expect(await catalog.pendingWrites()).toHaveLength(1);
    expect(fake.files.size).toBe(2);
    read.mockRestore();
    const [saved, present, inventory] = await Promise.all([
      repository.readClip('book', voice, 'Hi'), repository.hasClip('book', voice, 'Hi'), repository.inventory('book'),
    ]);
    expect(saved.clip).toMatchObject({ bytes: Uint8Array.of(7, 8, 9) });
    expect(present).toBe(true);
    expect(inventory).toMatchObject([{ bytes: 3, count: 1 }]);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(await catalog.pendingWrites()).toEqual([]);
  } finally { read.mockRestore(); close(); }
});

it('retries failed temporary file cleanup and keeps the published Clip in this session (#573)', async () => {
  const { catalog, close } = testCatalog();
  const repository = new OfflineRepository(catalog, audioFiles);
  const erase = vi.spyOn(File.prototype, 'delete').mockImplementationOnce(() => { throw new Error('Cleanup refused'); });
  try {
    await catalog.initialize();
    await expect(repository.saveClip('book', voice, 'Hi', clip, () => true)).rejects.toThrow('Cleanup refused');
    expect(await catalog.pendingWrites()).toHaveLength(1);
    expect((await repository.readClip('book', voice, 'Hi')).clip).toMatchObject({ bytes: Uint8Array.of(7, 8, 9) });
    expect([...fake.files.keys()].some(path => path.includes('.pending'))).toBe(false);
    expect(await catalog.pendingWrites()).toEqual([]);
  } finally { erase.mockRestore(); close(); }
});

it('confirms a zero size before writing recovery metadata (#573)', async () => {
  const measure = vi.spyOn(File.prototype, 'size', 'get').mockReturnValueOnce(0);
  try {
    expect(await audioFiles.write('book', voice, 'Hi', clip, () => true)).toBe(true);
    expect(await audioFiles.lookup(address())).toMatchObject({ size: 3 });
    // A genuinely empty replacement must leave the earlier Clip intact.
    fake.compress.mockImplementationOnce(async (_input: string, output: string) => {
      fake.files.set(output, new Uint8Array());
    });
    await expect(audioFiles.write('book', voice, 'Hi', clip, () => true)).rejects.toThrow();
    expect(await audioFiles.lookup(address())).toMatchObject({ size: 3 });
  } finally { measure.mockRestore(); }
});

it('recovers a published Clip after one rejected metadata read (#505)', async () => {
  const { repository, catalog, close } = await pendingClip();
  const read = vi.spyOn(File.prototype, 'text').mockRejectedValueOnce(new Error('Read refused'));
  try {
    await repository.recover();
    await repository.cleanup;
    expect((await repository.readClip('book', voice, 'Hi')).clip).toMatchObject({ bytes: Uint8Array.of(7, 8, 9) });
    expect(read).toHaveBeenCalledTimes(2);
    expect(await catalog.pendingWrites()).toEqual([]);
  } finally { read.mockRestore(); close(); }
});

it.each(['sidecar', 'payload', 'size'] as const)('defers recovery while the %s is inaccessible (#505)', async fault => {
  const { repository, catalog, close } = await pendingClip();
  try {
    const suffix = fault === 'sidecar' ? '.json' : '.m4a';
    const path = [...fake.files.keys()].find(file => file.endsWith(suffix))!;
    if (fault === 'size') fake.sizeRefused = path;
    else fake.hidden = path;
    await repository.recover();
    await repository.cleanup;
    expect(fake.files.size).toBe(2);
    expect(await catalog.pendingWrites()).toHaveLength(1);
    fake.hidden = ''; fake.sizeRefused = '';
    expect((await repository.readClip('book', voice, 'Hi')).clip).toMatchObject({ bytes: Uint8Array.of(7, 8, 9) });
    expect(await catalog.pendingWrites()).toEqual([]);
  } finally { close(); }
});

it('keeps a ready Clip when presence is unknown, removing it only on a confirmed miss (#505)', async () => {
  const { repository, close } = await pendingClip();
  try {
    await repository.recover();
    const audio = [...fake.files.keys()].find(file => file.endsWith('.m4a'))!;
    fake.hidden = audio;
    await expect(repository.hasClip('book', voice, 'Hi')).rejects.toThrow('Access refused');
    await expect(repository.readClip('book', voice, 'Hi')).rejects.toThrow('Access refused');
    fake.hidden = '';
    expect(await repository.hasClip('book', voice, 'Hi')).toBe(true);
    fake.files.delete(audio);
    expect(await repository.readClip('book', voice, 'Hi')).toEqual({ clip: null, dropped: true });
  } finally { close(); }
});

it.each(['read', 'download', 'cancel'] as const)('keeps an unreadable write pending until the next %s (#505)', async (action) => {
  const { repository, catalog, close } = await pendingClip();
  await repository.saveClip('other', voice, 'Hi', clip, () => true);
  const read = vi.spyOn(File.prototype, 'text').mockRejectedValue(new Error('Read refused'));
  try {
    await repository.recover();
    await repository.cleanup;
    expect(read).toHaveBeenCalledTimes(2);
    expect(await catalog.pendingWrites()).toHaveLength(1);
    expect(await repository.hasClip('other', voice, 'Hi')).toBe(true);
    await expect(repository.hasClip('book', voice, 'Hi')).rejects.toThrow('Read refused');
    expect(await catalog.pendingWrites()).toHaveLength(1);
    if (action === 'cancel') await repository.removeOtherVoices('book', { ...voice, voice: 'B' });
    read.mockRestore();
    if (action === 'download') expect(await repository.hasClip('book', voice, 'Hi')).toBe(true);
    const saved = await repository.readClip('book', voice, 'Hi');
    if (action === 'cancel') {
      expect(saved.clip).toBeNull();
      expect(await audioFiles.lookup(address())).toBeNull();
    } else {
      expect(saved.clip).toMatchObject({ bytes: Uint8Array.of(7, 8, 9) });
    }
    expect(await catalog.pendingWrites()).toEqual([]);
  } finally { read.mockRestore(); close(); }
});

it('discards a malformed recovery sidecar without failing the store (#13, #505)', async () => {
  const { repository, catalog, close } = await pendingClip();
  const metadata = [...fake.files.keys()].find((path) => path.endsWith('.json'))!;
  fake.files.set(metadata, new TextEncoder().encode('{'));
  try {
    await repository.recover();
    await repository.cleanup;
    expect(await catalog.pendingWrites()).toEqual([]);
    expect(fake.files.size).toBe(0);
  } finally { close(); }
});

it('never publishes a clip after its selection was deleted during compression', async () => {
  let wanted = true;
  fake.compress.mockImplementation(async (_input: string, output: string) => { fake.files.set(output, new Uint8Array([7])); wanted = false; });
  expect(await audioFiles.write('book', voice, 'Hi', clip, () => wanted)).toBe(false);
  expect(await audioFiles.lookup(address())).toBeNull();
  expect(fake.files.size).toBe(0);
});
it('does not report a truncated payload as downloaded and deletes only the selected voice', async () => {
  const other = { ...voice, voice: 'B' };
  await audioFiles.write('book', voice, 'Hi', clip,()=>true); await audioFiles.write('book', other, 'Hi', clip,()=>true);
  await audioFiles.remove(address());
  expect(await audioFiles.lookup(address())).toBeNull();
  expect((await audioFiles.lookup(address(other)))?.size).toBe(3);
  const audio = [...fake.files.keys()].find((key) => key.endsWith('.m4a'))!;
  fake.files.set(audio, new Uint8Array([1]));
  expect(await audioFiles.lookup(address(other))).toBeNull();
});
it('without the native module, a saved clip is found and reads back as the samples it was given', async () => {
  fake.hasNative = false;
  await audioFiles.write('book', voice, 'Hi', clip, () => true);
  const saved = await audioFiles.lookup(address());
  expect(saved?.format).toBe('gzip-pcm');
  expect(await audioFiles.read(saved!)).toEqual({ audio: 'pcm', samples: new Uint8Array([0, 1, 0, 2]), sampleRate: 24000, timestamps: clip.timestamps });
  expect([...fake.files.keys()].some((key) => key.includes('.pending'))).toBe(false);
});

it.each(['cancelled', 'temporary'] as const)(
  'keeps unrelated audio available while a %s file cannot be cleaned on launch (#813)', async mode => {
    const { writer, catalog, repository, close } = await pendingClip();
    try {
      await writer.saveClip('other', voice, 'Other', clip, () => true);
      const payload = [...fake.files.keys()].find(file => file.endsWith('.m4a'))!;
      if (mode === 'cancelled') {
        await writer.removeOtherVoices('book', { ...voice, voice: 'B' });
        fake.hidden = payload;
      } else {
        fake.hidden = payload.replace('.m4a', '.pending.pcm');
        fake.files.set(fake.hidden, clip.samples);
      }
      const denied = fake.hidden;
      await repository.recover();
      await repository.cleanup;
      expect(await repository.hasClip('other', voice, 'Other')).toBe(true);
      expect(await catalog.pendingWrites()).toHaveLength(1);
      expect(fake.files.has(denied)).toBe(true);
      fake.hidden = '';
      expect(await repository.hasClip('book', voice, 'Hi')).toBe(mode === 'temporary');
      expect(fake.files.has(denied)).toBe(false);
      expect(await catalog.pendingWrites()).toEqual([]);
      expect(fake.compress).toHaveBeenCalledTimes(2);
    } finally { close(); }
  },
);

it('retains the write intent when temporary PCM is inaccessible after compression (#813)', async () => {
  const { catalog, close } = testCatalog();
  try {
    await catalog.initialize();
    const repository = new OfflineRepository(catalog, audioFiles);
    fake.compress.mockImplementationOnce(async (input: string, output: string) => {
      fake.files.set(output, new Uint8Array([7, 8, 9]));
      fake.hidden = input;
    });
    await expect(repository.saveClip('book', voice, 'Hi', clip, () => true)).rejects.toThrow('Access refused');
    expect(await catalog.pendingWrites()).toHaveLength(1);
    const denied = fake.hidden;
    fake.hidden = '';
    expect(await repository.hasClip('book', voice, 'Hi')).toBe(true);
    expect(fake.files.has(denied)).toBe(false);
    expect(await catalog.pendingWrites()).toEqual([]);
    expect(fake.compress).toHaveBeenCalledOnce();
  } finally { close(); }
});
