import { createElement, Fragment, useState, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FieldRow, Footnote, SwitchRow } from '../../src/app/controls';
import type { Shell } from '../../src/app/routes';
import { DEFAULT_SETTINGS } from '../../src/app/settings';
import { SyncScreen } from '../../src/app/sync-screen';
import type { Library } from '../../src/app/use-library';
import { useSync, type SyncDeps } from '../../src/app/use-sync';
import { planAdoption } from '../../src/app/sync-items';
import type { DocumentId, LibraryEntry } from '../../src/core/document';
import { serializePositionsFile, type PositionsItem } from '../../src/core/sync/positions-file';
import { WebDAVError } from '../../src/core/sync/webdav';

/** Real screen, hook and transport; only platform controls, credentials and the server are doubled. */
const phone = vi.hoisted(() => ({
  shell: null as Pick<Shell, 'settings' | 'setSettings' | 'sync' | 'syncLast'> | null,
  lines: [] as string[],
}));
vi.mock('../../src/app/routes', () => ({ useShell: () => phone.shell }));
const storage = vi.hoisted(() => ({
  value: null as string | null,
  read: vi.fn<() => Promise<string | null>>(),
  remove: vi.fn<() => Promise<void>>(),
  write: vi.fn<(name: string, value: string) => Promise<void>>(),
}));
vi.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: storage.read, setItemAsync: storage.write, deleteItemAsync: storage.remove,
}));
vi.mock('../../src/debug/debug-log', () => ({
  cutAddress: (url: string) => url,
  debugLog: (_area: string, line: string) => phone.lines.push(line),
}));
vi.mock('../../src/app/controls', () => ({
  SettingsPage: ({ children }: { children: ReactNode }) => createElement(Fragment, null, children),
  SettingsGroup: ({ children, footer }: { children: ReactNode; footer?: ReactNode }) => createElement(Fragment, null, children, footer),
  Footnote: ({ children }: { children: ReactNode }) => createElement(Fragment, null, children),
  FieldRow: () => null,
  SwitchRow: () => null,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const position: PositionsItem = {
  id: `sha256:${'a'.repeat(64)}`, format: 'epub', publicationId: null,
  locator: 'epubcfi(/6/2!/4/4)', anchor: { exact: 'The sentence.', prefix: '', suffix: '' },
  stamp: { at: 1, device: 'phone' },
};
const settings = { ...DEFAULT_SETTINGS, sync: { url: 'https://dav.example/reading', username: 'owner', enabled: true } };

async function open(remote: string | null, {
  local = [position], adopt = () => [], uploadFails = false, replyLost = false, legacy, markComplete,
}: {
  local?: PositionsItem[]; adopt?: Library['adopt']; uploadFails?: boolean; replyLost?: boolean; legacy?: string;
  markComplete?(): void;
} = {}) {
  let text = remote;
  const uploads: string[] = [];
  let migrated = false;
  const library = { device: 'phone', positionsItems: () => local, adopt, adoptedAt: {} } as unknown as Library;
  const deps: SyncDeps = {
    now: () => 1_000_000,
    pendingLegacyMerge: () => legacy === undefined || migrated ? undefined : () => { markComplete?.(); migrated = true; },
    client: () => ({
      check: async () => {},
      download: async (name) => {
        if (name === 'xujialiu-positions.json' && legacy !== undefined) return legacy;
        if (text === null) throw new WebDAVError('not-found', 'No file yet', 404);
        return text;
      },
      upload: async (_name, value) => {
        if (uploadFails) throw new WebDAVError('network', 'Upload refused');
        uploads.push(value);
        text = value;
        if (replyLost) throw new WebDAVError('network', 'Upload reply lost');
      },
    }),
  };
  function App() {
    const { sync, last } = useSync(settings, library, deps);
    phone.shell = { settings, setSettings: vi.fn(), sync, syncLast: last };
    return createElement(SyncScreen);
  }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(App)); });
  return {
    uploads,
    get text() { return text; },
    get line() { return tree.root.findAllByType(Footnote).map((note) => note.props.children).join(' '); },
    get logs() { return phone.lines.join('\n'); },
    sync: () => act(async () => { await phone.shell!.sync.wait('play'); }),
    close: () => act(async () => { tree.unmount(); }),
  };
}

beforeEach(() => {
  phone.shell = null;
  phone.lines = [];
  storage.value = null;
  storage.read.mockReset().mockImplementation(async () => storage.value);
  storage.remove.mockReset().mockImplementation(async () => { storage.value = null; });
  storage.write.mockReset().mockImplementation(async (_name, value) => { storage.value = value; });
});

it('counts a restored position without attributing this phone’s own place to another device (#966)', async () => {
  const reimport: LibraryEntry = {
    id: position.id as DocumentId, title: 'Book', format: 'epub', publicationId: null, publicationIdSource: 'none',
    position: null, stamp: { at: 2, device: 'phone' },
  };
  const app = await open(serializePositionsFile([position]), {
    local: [], adopt: items => planAdoption([reimport], items).adopted,
  });
  try {
    await app.sync();
    expect(app.line).toContain('1 place updated');
    expect(app.line).not.toContain('other devices');
  } finally { await app.close(); }
});

describe('an unreadable Positions File is not an ordinary first sync (#178)', () => {
  it.each(['{not json', '', '<html>Sign in</html>', '{"format":"foreign","version":1,"items":[]}'])('says the unreadable file was replaced: %s', async (remote) => {
    const app = await open(remote);
    try {
      await app.sync();
      expect(app.uploads).toHaveLength(1);
      expect(app.line).toMatch(/could not be read/i);
      expect(app.line).toMatch(/replaced/i);
      expect(app.logs).toMatch(/could not be read/i);
      expect(app.logs).toMatch(/replaced/i);
    } finally { await app.close(); }
  });

  it('keeps an absent file an ordinary successful first sync', async () => {
    const app = await open(null);
    try {
      await app.sync();
      expect(app.uploads).toHaveLength(1);
      expect(app.line).toMatch(/^Synced at /);
      expect(app.line).not.toMatch(/could not be read|replaced/i);
    } finally { await app.close(); }
  });

  it('says the file was not replaced when the phone has no positions', async () => {
    const app = await open('{not json', { local: [] });
    try {
      await app.sync();
      expect(app.uploads).toHaveLength(0);
      expect(app.text).toBe('{not json');
      expect(app.line).toMatch(/could not be read/i);
      expect(app.line).toMatch(/not replaced/i);
      expect(app.logs).toMatch(/not replaced/i);
    } finally { await app.close(); }
  });

  it('does not claim replacement succeeded if the upload failed', async () => {
    const app = await open('{not json', { uploadFails: true });
    try {
      await app.sync();
      expect(app.uploads).toHaveLength(0);
      expect(app.text).toBe('{not json');
      expect(app.line).toContain('Upload refused');
      expect(app.line).toMatch(/could not be read/i);
      expect(app.line).toMatch(/replacement was not confirmed/i);
      expect(app.logs).toMatch(/replacement was not confirmed/i);
    } finally { await app.close(); }
  });

  it.each([false, true])('reports a confirmed repair before a failed marker write, legacy source = %s (#1101)', async fromLegacy => {
    const markComplete = vi.fn().mockImplementationOnce(() => { throw new Error('Marker write refused.'); });
    const app = await open('not JSON', {
      local: fromLegacy ? [] : [position], legacy: serializePositionsFile(fromLegacy ? [position] : []), markComplete,
    });
    try {
      await app.sync();
      expect(app.uploads).toEqual([serializePositionsFile([position])]);
      for (const text of [app.line, app.logs]) {
        expect(text).toContain('Marker write refused.');
        expect(text).toContain(fromLegacy ? 'was replaced with the merged' : "was replaced with this device's");
      }
      expect(app.line).not.toContain('still writing only');
      await app.sync();
      expect(markComplete).toHaveBeenCalledTimes(2);
      expect(app.uploads).toHaveLength(1);
      expect(app.line).toContain('still writing only');
      expect(app.line).not.toContain('was replaced');
    } finally { await app.close(); }
  });

  it('does not promise the old file survived when only the upload reply was lost', async () => {
    const app = await open('{not json', { replyLost: true });
    try {
      await app.sync();
      expect(app.text).toBe(serializePositionsFile([position]));
      expect(app.line).toContain('Upload reply lost');
      expect(app.line).toMatch(/replacement was not confirmed/i);
      expect(app.line).not.toMatch(/was not replaced|was replaced/i);
    } finally { await app.close(); }
  });

  it('explains old-device writes after the final merge and reports an unreadable legacy file truthfully', async () => {
    const app = await open(null, { legacy: 'damaged old file' });
    try {
      await app.sync();
      expect(app.line).toContain('The old positions file could not be read');
      expect(app.line).toContain('It remains in the Sync Folder');
      expect(app.line).toContain('still writing only to xujialiu-positions.json');
      await app.sync();
      expect(app.line).not.toContain('old positions file');
      expect(app.line).not.toContain('xujialiu-positions.json');
    } finally { await app.close(); }
  });

  it('reports a replacement from the old file when the Library is empty (#784)', async () => {
    const legacy = serializePositionsFile([{ ...position, stamp: { at: 2, device: 'other' } }]);
    const app = await open('damaged', { local: [], legacy });
    try {
      await app.sync();
      expect(app.uploads).toEqual([legacy]);
      for (const text of [app.line, app.logs]) {
        expect(text).toContain('was replaced');
        expect(text).not.toContain("this device's reading positions");
      }
      await app.sync();
      expect(app.line).not.toContain('was replaced');
    } finally { await app.close(); }
  });

  it('reports both unreadable files and their separate outcomes (#784)', async () => {
    const app = await open('damaged', { legacy: '[]' });
    try {
      await app.sync();
      expect(app.uploads).toEqual([serializePositionsFile([position])]);
      for (const text of [app.line, app.logs]) {
        expect(text).toContain('could not be read (not JSON)');
        expect(text).toContain('was replaced');
        expect(text).toContain('The old positions file could not be read (not an object). It remains in the Sync Folder.');
      }
      await app.sync();
      expect(app.line).not.toContain('could not be read');
    } finally { await app.close(); }
  });

  it('still leaves a newer version alone', async () => {
    const remote = '{"format":"xujialiu-positions","version":2,"items":[]}';
    const app = await open(remote);
    try {
      await app.sync();
      expect(app.uploads).toHaveLength(0);
      expect(app.text).toBe(remote);
      expect(app.line).toMatch(/version 2/);
      expect(app.line).toMatch(/left alone/);
      expect(app.line).not.toMatch(/replaced/i);
    } finally { await app.close(); }
  });

  it('describes the next ordinary sync without the earlier repair warning', async () => {
    const app = await open('{not json');
    try {
      await app.sync();
      expect(app.line).toMatch(/could not be read/i);
      expect(app.text).toBe(serializePositionsFile([position]));
      await app.sync();
      expect(app.uploads).toHaveLength(1);
      expect(app.line).toMatch(/^Synced at /);
      expect(app.line).not.toMatch(/could not be read|replaced/i);
    } finally { await app.close(); }
  });
});

it.each([false, true])('enables only the checked configuration after leaving the screen = %s (#396)', async leave => {
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  const check = vi.fn(async () => { await waiting; return { ok: true as const, folderMissing: false }; });
  function App({ visit }: { visit: number }) {
    const [current, setSettings] = useState({ ...DEFAULT_SETTINGS, sync: { ...settings.sync, enabled: false } });
    phone.shell = { settings: current, setSettings, syncLast: null, sync: { check, poke: vi.fn(), wait: vi.fn() } };
    return createElement(SyncScreen, { key: visit });
  }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(createElement(App, { visit: 0 })); });
  try {
    await act(async () => { tree.root.findByType(SwitchRow).props.onChange(true); });
    if (leave) {
      await act(async () => { tree.update(createElement(App, { visit: 1 })); });
      const address = tree.root.findAllByType(FieldRow).find(row => row.props.label === 'Address')!;
      await act(async () => { address.props.onChangeText('https://b.invalid/'); });
    }
    await act(async () => { finish(); });
    expect(check).toHaveBeenCalledExactlyOnceWith(settings.sync.url, settings.sync.username, '');
    expect(phone.shell!.settings.sync.enabled).toBe(!leave);
  } finally { await act(async () => { tree.unmount(); }); }
});

it.each([false, true])('counts unkeyable rows without claiming an unconfirmed rewrite, refused = %s (#451)', async uploadFails => {
  const original = JSON.parse(serializePositionsFile([position]));
  original.items.push({ format: 'epub' }, { id: null, format: 'epub' });
  const input = JSON.stringify(original);
  const app = await open(input, { uploadFails });
  try {
    await app.sync();
    expect(app.line).toContain('2 entries without a Document ID');
    expect(app.logs).toContain('2 entries without a Document ID');
    if (uploadFails) {
      expect(app.line).toContain('Upload refused');
      expect(app.line).not.toContain('omitted');
      expect(app.text).toBe(input);
    } else {
      expect(app.line).toContain('omitted');
      expect(app.text).toBe(serializePositionsFile([position]));
    }
  } finally { await app.close(); }
});

describe('checking and enabling the Sync Folder (#539)', () => {
  async function editing({ client, checkReply, local = [] }: {
    client?: SyncDeps['client']; checkReply?: Promise<void>; local?: PositionsItem[];
  } = {}) {
    const sent: string[] = [];
    const library = { positionsItems: () => local, adopt: () => [] } as unknown as Library;
    const deps: SyncDeps = {
      now: Date.now,
      client: client ?? ((_config, password) => ({
        check: async () => {
          sent.push(password === (storage.value ?? '') ? 'checked saved' : 'checked draft');
          if (checkReply) await checkReply;
        },
        download: async () => {
          sent.push(password === 'replacement' ? 'download with edit' : 'download with other');
          return serializePositionsFile([]);
        },
        upload: async () => {},
      })),
    };
    function App({ visit }: { visit: number }) {
      const [current, setSettings] = useState({ ...DEFAULT_SETTINGS, sync: { ...settings.sync, enabled: false } });
      const { sync, last } = useSync(current, library, deps);
      phone.shell = { settings: current, setSettings, syncLast: last, sync };
      return createElement(SyncScreen, { key: visit });
    }
    let tree!: ReactTestRenderer;
    let visit = 0;
    await act(async () => { tree = create(createElement(App, { visit })); });
    const control = () => tree.root.findByType(SwitchRow).props;
    const field = (label = 'Password') => tree.root.findAllByType(FieldRow).find(row => row.props.label === label)!.props;
    return {
      sent, control, field,
      get line() { return tree.root.findAllByType(Footnote).map(row => row.props.children).join(' '); },
      reopen: () => act(async () => { tree.update(createElement(App, { visit: ++visit })); }),
      disable: () => act(async () => { control().onChange(false); }),
      edit: (value: string) => act(async () => { field().onChangeText(value); }),
      enable: () => act(async () => { control().onChange(true); }),
      close: () => act(async () => { tree.unmount(); }),
    };
  }

  it.each([false, true])('relates missing folder creation to the first upload, local position = %s (#1137)', async hasPosition => {
    const response = Promise.withResolvers<void>();
    const missing = new WebDAVError('not-found', 'Missing', 404);
    const upload = vi.fn(async () => {});
    const screen = await editing({
      local: hasPosition ? [position] : [],
      client: () => ({
        check: async () => { throw missing; },
        download: async () => { await response.promise; throw missing; },
        upload,
      }),
    });
    try {
      await screen.enable();
      expect(screen.control().value).toBe(true);
      expect(screen.line).toContain('first upload');
      await act(async () => { response.resolve(); });
      expect(upload).toHaveBeenCalledTimes(hasPosition ? 1 : 0);
      expect(screen.line).toMatch(/^Synced/);
      expect(screen.line).not.toContain('first upload');
    } finally { response.resolve(); await screen.close(); }
  });

  it.each(['success', 'failure'])('retires the previous folder’s %s before the new download finishes (#1136)', async result => {
    const next = Promise.withResolvers<string>();
    const download = vi.fn(async (url: string) => {
      if (url !== settings.sync.url) return next.promise;
      if (result === 'failure') throw new WebDAVError('auth', 'HTTP 401');
      return serializePositionsFile([]);
    });
    const screen = await editing({ client: ({ url }) => ({
      check: async () => {}, download: () => download(url), upload: async () => {},
    }) });
    try {
      await screen.enable();
      expect(screen.line).toMatch(result === 'success' ? /Synced/ : /401/);
      await screen.disable();
      await act(async () => { screen.field('Address').onChangeText('https://dav.example/other'); });
      await screen.reopen();
      expect(screen.line).toBe('');
      await screen.enable();
      expect(download).toHaveBeenLastCalledWith('https://dav.example/other');
      expect(screen.line).toBe('');
      await act(async () => { next.resolve(serializePositionsFile([])); });
      expect(screen.line).toMatch(/Synced/);
      await screen.reopen();
      expect(screen.line).toMatch(/Synced/);
      expect(download).toHaveBeenCalledTimes(2);
    } finally { next.resolve(''); await screen.close(); }
  });

  it.each(['Address', 'Username', 'Password'])('expires a refused check after editing %s (#1136)', async label => {
    const check = vi.fn(async () => {}).mockRejectedValueOnce(new WebDAVError('auth', 'HTTP 401'));
    const screen = await editing({ client: () => ({
      check, download: async () => serializePositionsFile([]), upload: async () => {},
    }) });
    try {
      await screen.enable();
      expect(screen.line).toContain('401');
      await act(async () => {
        screen.field(label).onChangeText(label === 'Address' ? 'https://dav.example/other' : 'replacement');
      });
      expect(screen.line).toBe('');
      expect(check).toHaveBeenCalledOnce();
      await screen.enable();
      expect(screen.control().value).toBe(true);
      expect(screen.line).toMatch(/Synced/);
    } finally { await screen.close(); }
  });

  it.each(['Password', 'Address', 'Username'])('checks only a settled %s edit made alongside a switch press (#1097)', async label => {
    const screen = await editing();
    try {
      const edit = screen.field(label).onChangeText;
      const value = label === 'Address' ? 'https://dav.example/other' : 'replacement';
      await act(async () => {
        edit(value);
        screen.control().onChange(true);
      });
      expect(screen.sent).toEqual([]);
      expect(screen.control().value).toBe(false);
      expect(screen.field(label).value).toBe(value);
      await screen.enable();
      expect(screen.control().value).toBe(true);
      expect(screen.sent).toEqual(['checked saved', label === 'Password' ? 'download with edit' : 'download with other']);
      await act(async () => { edit('late'); });
      expect(screen.field(label).value).toBe(value);
      if (label === 'Password') expect(storage.value).toBe(value);
    } finally { await screen.close(); }
  });

  it.each([false, true])('retires a check on a Password edit before the next render, delayed reply = %s (#1097)', async delayed => {
    const reply = Promise.withResolvers<void>();
    const screen = await editing({ checkReply: delayed ? reply.promise : undefined });
    try {
      await act(async () => {
        screen.control().onChange(true);
        screen.field().onChangeText('replacement');
      });
      await act(async () => { reply.resolve(); });
      expect(screen.sent).toEqual(['checked saved']);
      expect(screen.control().value).toBe(false);
      expect(screen.control().disabled).toBe(false);
      await screen.enable();
      expect(screen.control().value).toBe(true);
      expect(screen.sent.slice(1)).toEqual(['checked saved', 'download with edit']);
    } finally { reply.resolve(); await screen.close(); }
  });

  it.each(['read', 'remove', 'write'] as const)('keeps Sync off after a refused %s until a successful edit', async fault => {
    storage.value = 'previous';
    storage[fault].mockRejectedValueOnce(new Error('Keychain refused'));
    const screen = await editing();
    try {
      if (fault !== 'read') await screen.edit(fault === 'write' ? 'draft' : '');
      expect(screen.field().editable).toBe(true);
      expect(screen.control().disabled).toBe(true);
      await screen.enable();
      expect(phone.shell!.settings.sync.enabled).toBe(false);
      expect(screen.sent).toEqual([]);
      await screen.edit('replacement');
      expect(screen.control().disabled).toBe(false);
      await screen.enable();
      expect(phone.shell!.settings.sync.enabled).toBe(true);
      expect(screen.sent).toEqual(['checked saved', 'download with edit']);
    } finally { await screen.close(); }
  });

  it('waits for the last edit even after an earlier write succeeds', async () => {
    const pending = Promise.withResolvers<void>();
    storage.write.mockResolvedValueOnce().mockImplementationOnce(async (_name, value) => {
      await pending.promise;
      storage.value = value;
    });
    const screen = await editing();
    try {
      await act(async () => {
        screen.field().onChangeText('first');
        screen.field().onChangeText('replacement');
      });
      expect(screen.control().disabled).toBe(true);
      await act(async () => { pending.resolve(); });
      expect(screen.control().disabled).toBe(false);
      await screen.enable();
      expect(screen.sent).toEqual(['checked saved', 'download with edit']);
    } finally { pending.resolve(); await screen.close(); }
  });
});
