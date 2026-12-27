import { beforeEach, describe, expect, it, vi } from 'vitest';
import { displayNames, forgetDisplayName, saveDisplayName } from '../../src/app/display-names';

/** `display-names.json` over an in-memory file (ADR 0027, "Display names"). */

const disk = vi.hoisted(() => ({ files: new Map<string, string>() }));
vi.mock('expo-file-system', () => ({
  Paths: { document: 'doc' },
  File: class {
    uri: string;
    constructor(_directory: string, name: string) { this.uri = name; }
    get exists() { return disk.files.has(this.uri); }
    get name() { return this.uri; }
    get parentDirectory() { return { list: () => [...disk.files.keys()].map(name => ({ name })) }; }
    textSync() { return disk.files.get(this.uri)!; }
    writeSync(text: string) { disk.files.set(this.uri, text); }
  },
}));
vi.mock('../../modules/open-reader-offline', () => ({ offlineNative: null }));

beforeEach(() => { disk.files.clear(); });

describe('display names', () => {
  it.each(['Rename', 'reimport'])('preserves unrelated file fields on %s (#606)', (action) => {
    const file = { version: 1, names: { a: 'First', b: 'Second' }, extra: { a: ['kept'] } };
    disk.files.set('display-names.json', JSON.stringify(file));
    if (action === 'Rename') saveDisplayName('a', 'New title');
    else forgetDisplayName('a');
    const names = action === 'Rename' ? { a: 'New title', b: 'Second' } : { b: 'Second' };
    expect(JSON.parse(disk.files.get('display-names.json')!)).toEqual({ ...file, names });
  });

  it('keeps unreadable rows through unrelated renames and removals until explicitly repaired (#508)', () => {
    const damaged = { a: 42, b: { title: 'Wrong shape' }, c: ['Book'], d: '   ', e: null };
    disk.files.set('display-names.json', JSON.stringify({ version: 1, names: { ...damaged, f: 'Saved' } }));
    expect(displayNames()).toEqual({ f: 'Saved' });
    saveDisplayName('g', 'Another');
    forgetDisplayName('f');
    expect(JSON.parse(disk.files.get('display-names.json')!).names).toEqual({ ...damaged, g: 'Another' });
    saveDisplayName('a', 'Repaired');
    expect(displayNames()).toEqual({ a: 'Repaired', g: 'Another' });
  });

  it('forgetting one name keeps the others, in the same file format (#180)', () => {
    saveDisplayName('sha256:a', 'Emma');
    saveDisplayName('sha256:b', 'Persuasion');
    forgetDisplayName('sha256:a');
    expect(displayNames()).toEqual({ 'sha256:b': 'Persuasion' });
    expect(JSON.parse(disk.files.get('display-names.json')!)).toEqual({ version: 1, names: { 'sha256:b': 'Persuasion' } });
  });

  it('forgetting a name that is not there leaves the names as they were', () => {
    saveDisplayName('sha256:b', 'Persuasion');
    forgetDisplayName('sha256:a');
    expect(displayNames()).toEqual({ 'sha256:b': 'Persuasion' });
  });
});
