import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PurchaseCache } from '../../src/purchase/cache';
import type { StoreEntitlement, StoreTransaction } from '../../src/purchase/store';

const START = Date.UTC(2026, 9, 17, 12);
const UNLOCK = 'top.xujialiu.openreader.unlock';
const TRIAL = 'top.xujialiu.openreader.trial';
const phone = vi.hoisted(() => ({
  files: new Map<string, string>(),
  directories: new Set<string>(),
  refuseListing: false,
  refusedReads: 0,
  refusedWrites: 0,
  writes: 0,
  failAfterOpen: false,
  atomicWriter: true,
  hiddenRecord: false,
  environment: 'sandbox', account: 'internal', sourceKnown: true,
  owned: [] as StoreEntitlement[],
  revoked: [] as string[],
  revokedTransactions: [] as StoreTransaction[],
  alerts: [] as string[], nativeReads: 0,
  transaction: null as ((event: StoreTransaction) => void) | null,
}));

function save(path: string, text: string, atomic: boolean) {
  phone.writes++;
  if (phone.refusedWrites > 0) {
    phone.refusedWrites--;
    throw new Error('purchase file write refused');
  }
  if (phone.failAfterOpen) {
    if (!atomic) phone.files.set(path, '');
    throw new Error('write failed after opening the file');
  }
  phone.files.set(path, text);
}

vi.mock('../../modules/open-reader-offline', () => ({
  offlineNative: phone.atomicWriter ? { writeJson: (uri: string, text: string) => save(uri, text, true) } : null,
}));

vi.mock('expo-file-system', () => {
  class Directory {
    readonly path: string;
    constructor(...parts: (string | { path: string })[]) { this.path = parts.map((part) => typeof part === 'string' ? part : part.path).join('/'); }
    get exists() { return phone.directories.has(this.path); }
    create() { phone.directories.add(this.path); }
    list() {
      if (phone.refuseListing) throw new Error('directory temporarily unreadable');
      const prefix = this.path + '/';
      return [...phone.files.keys()].filter((path) => path.startsWith(prefix))
        .map((path) => ({ name: path.slice(prefix.length) }));
    }
  }
  class File {
    readonly path: string;
    constructor(directory: { path: string }, name: string) { this.path = `${directory.path}/${name}`; }
    get uri() { return this.path; }
    get exists() { return !phone.hiddenRecord && phone.files.has(this.path); }
    textSync() {
      if (phone.refusedReads > 0) {
        phone.refusedReads--;
        throw new Error('purchase file temporarily unavailable');
      }
      return phone.files.get(this.path)!;
    }
    writeSync(text: string) { save(this.path, text, false); }
  }
  return { Directory, File, Paths: { document: { parentDirectory: new Directory('Container') } } };
});
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  Alert: { alert(title: string, _message: string, buttons: { text: string; onPress(): void }[]) {
    phone.alerts.push(title);
    (buttons.find((button) => button.text === 'Not Now') ?? buttons[0]).onPress();
  } },
}));
vi.mock('../../modules/open-reader-store', () => ({ storeNative: {
  products: async () => [
    { id: TRIAL, displayName: '30-day Trial', displayPrice: '$0.00' },
    { id: UNLOCK, displayName: 'Unlock', displayPrice: '$4.99' },
  ],
  purchase: async () => ({ outcome: 'cancelled' }),
  snapshot: async () => {
    phone.nativeReads++;
    const source = phone.sourceKnown ? { environment: phone.environment, appTransactionId: phone.account } : null;
    return {
      source, owned: phone.owned.map(item => ({ source, revoked: false, ...item })),
      revoked: phone.revoked, revokedTransactions: phone.revokedTransactions,
    };
  },
  environment: async () => phone.sourceKnown ? phone.environment : 'unavailable',
  sync: async () => 'restored',
  addListener: (_name: string, listener: (event: StoreTransaction) => void) => {
    phone.transaction = listener;
    return { remove() { phone.transaction = null; } };
  },
} }));
vi.mock('../../src/purchase/mode', () => ({ PURCHASE_LOCK: true }));
vi.mock('../../src/debug/mode', () => ({ DEBUG_MODE: false }));

const RECORD = 'Container/Library/Application Support/purchase.json';
let stop = () => {};
async function launch(environment: string, account = 'internal') {
  stop();
  phone.environment = environment;
  phone.account = account;
  phone.alerts = [];
  vi.resetModules();
  const setup = await import('../../src/app/purchase-setup');
  const { purchases } = await import('../../src/app/purchase');
  stop = setup.startPurchases();
  await purchases.ready();
  return purchases;
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  phone.files.clear();
  phone.directories.clear();
  phone.refuseListing = false;
  phone.refusedReads = 0;
  phone.refusedWrites = 0;
  phone.writes = 0;
  phone.failAfterOpen = false;
  phone.atomicWriter = true;
  phone.hiddenRecord = false;
  phone.sourceKnown = true;
  phone.nativeReads = 0;
  phone.owned = [];
  phone.revoked = [];
  phone.revokedTransactions = [];
});
afterEach(() => { stop(); vi.useRealTimers(); });

it.each(['not-started', 'unlocked', 'ended'] as const)('free copies leave the formal %s purchase and app data untouched (#324)', async (kind) => {
  phone.owned = kind === 'unlocked' ? [{ productId: UNLOCK, purchaseDate: START }]
    : kind === 'ended' ? [{ productId: TRIAL, purchaseDate: START - 40 * 86400000 }] : [];
  expect((await launch('production')).access()?.kind).toBe(kind);
  phone.files.set('Container/Documents/library.json', 'keep documents');
  phone.files.set('Container/Library/settings.json', 'keep settings and positions');
  stop(); stop = () => {};
  const kept = [...phone.files];
  const reads = phone.nativeReads;
  vi.resetModules();
  const { purchases: free } = await import('../../src/app/purchase-free');
  const { startPurchases } = await import('../../src/app/purchase-setup-free');
  const finish = startPurchases();
  expect(await free.askForSpeech()).toBe(true);
  expect(free.access()).toEqual({ kind: 'off' });
  expect(await free.unlock()).toBe(false);
  finish();
  expect([...phone.files]).toEqual(kept);
  expect(phone.nativeReads).toBe(reads);
  phone.owned = []; // Apple's same-source empty read must retain only genuine previous ownership.
  expect((await launch('production')).access()?.kind).toBe(kind);
  expect(phone.files.get('Container/Documents/library.json')).toBe('keep documents');
  expect(phone.files.get('Container/Library/settings.json')).toBe('keep settings and positions');
});

it('does not carry a verified sandbox Unlock into production across fresh JS runtimes', async () => {
  phone.owned = [{ productId: UNLOCK, purchaseDate: START }];
  expect((await launch('sandbox')).allowsSpeech()).toBe(true);
  phone.owned = [];
  const production = await launch('production');
  expect(production.allowsSpeech()).toBe(false);
  expect(production.access()).toEqual({ kind: 'not-started' });
  await production.askForSpeech();
  expect(phone.alerts).toEqual(['Read Aloud Free for 30 Days']);
});

it('does not count an expired sandbox Trial in production', async () => {
  phone.owned = [{ productId: TRIAL, purchaseDate: START - 40 * 86400000 }];
  expect((await launch('sandbox')).access()).toEqual({ kind: 'ended' });
  phone.owned = [];
  expect((await launch('production')).access()).toEqual({ kind: 'not-started' });
});

it('does not carry a Trial to a different verified app transaction identity', async () => {
  phone.owned = [{ productId: TRIAL, purchaseDate: START - 40 * 86400000 }];
  await launch('production', 'first');
  phone.owned = [];
  expect((await launch('production', 'second')).access()).toEqual({ kind: 'not-started' });
});

/** What 1.0.0 (7), the first App Store copy, keeps: one record naming no source (#316). */
const unscoped = (record: { unlocked: boolean; trialStartedAt: number | null }) => phone.files.set(RECORD, JSON.stringify(record));

it('counts the Unlock of an unscoped record once in production, without its Trial date or touching other app data (#316)', async () => {
  unscoped({ unlocked: true, trialStartedAt: START - 40 * 86400000 });
  phone.files.set('Container/Documents/library.json', 'keep this');
  const app = await launch('production');
  expect(app.access()).toEqual({ kind: 'unlocked' });
  expect(phone.files.get('Container/Documents/library.json')).toBe('keep this');
  expect(JSON.parse(phone.files.get(RECORD)!)).toEqual({ version: 2, records: [{ version: 2,
    source: { environment: 'production', appTransactionId: 'internal' }, record: { unlocked: true, trialStartedAt: null } }] });
  // Counted once: it is now that source's record, and nobody else's.
  expect((await launch('production')).access()).toEqual({ kind: 'unlocked' });
  expect((await launch('production', 'second')).access()).toEqual({ kind: 'not-started' });
});

it('does not count an unscoped Unlock under TestFlight or Xcode (#162, #316)', async () => {
  for (const environment of ['sandbox', 'xcode']) {
    phone.files.clear();
    unscoped({ unlocked: true, trialStartedAt: null });
    const app = await launch(environment);
    expect(app.access()).toEqual({ kind: 'not-started' });
    expect(JSON.parse(phone.files.get(RECORD)!).records).toEqual([{ version: 2,
      source: { environment, appTransactionId: 'internal' }, record: { unlocked: false, trialStartedAt: null } }]);
  }
});

it('does not count an unscoped Trial date in production (#316)', async () => {
  unscoped({ unlocked: false, trialStartedAt: START - 40 * 86400000 });
  const app = await launch('production');
  expect(app.access()).toEqual({ kind: 'not-started' });
  await app.askForSpeech();
  expect(phone.alerts).toEqual(['Read Aloud Free for 30 Days']);
});

it('lets a refund StoreKit reports in production clear an unscoped Unlock (#316)', async () => {
  unscoped({ unlocked: true, trialStartedAt: null });
  phone.revoked = [UNLOCK];
  expect((await launch('production')).access()).toEqual({ kind: 'not-started' });
  phone.revoked = [];
  expect((await launch('production')).access()).toEqual({ kind: 'not-started' });
});

it('keeps an unscoped Unlock unused and on disk until a production source is verified (#316)', async () => {
  unscoped({ unlocked: true, trialStartedAt: null });
  const kept = phone.files.get(RECORD);
  phone.sourceKnown = false;
  expect((await launch('production')).allowsSpeech()).toBe(false);
  expect(phone.files.get(RECORD)).toBe(kept);
  phone.sourceKnown = true;
  expect((await launch('production')).access()).toEqual({ kind: 'unlocked' });
});

it.each([UNLOCK, TRIAL])('uses a live %s without its own source only for this session (#810)', async productId => {
  phone.owned = [{ productId, purchaseDate: START, source: null }];
  expect((await launch('production')).allowsSpeech()).toBe(true);
  expect(phone.files.has(RECORD)).toBe(false);
  phone.owned = [];
  expect((await launch('production')).allowsSpeech()).toBe(false);
});

it('does not combine an unscoped Trial with the app’s kept Unlock (#810)', async () => {
  phone.owned = [{ productId: UNLOCK, purchaseDate: START }];
  await launch('production');
  const kept = phone.files.get(RECORD);
  phone.owned = [{ productId: TRIAL, purchaseDate: START, source: null }];
  expect((await launch('production')).access()?.kind).toBe('trial');
  expect(phone.files.get(RECORD)).toBe(kept);
  phone.owned = [];
  expect((await launch('production')).access()?.kind).toBe('unlocked');
});

it('does not give an unscoped Unlock the identity of a concurrent Trial (#810)', async () => {
  phone.owned = [{ productId: TRIAL, purchaseDate: START }];
  await launch('production');
  phone.owned.push({ productId: UNLOCK, purchaseDate: START, source: null });
  expect((await launch('production')).access()?.kind).toBe('unlocked');
  phone.owned = [];
  expect((await launch('production')).access()?.kind).toBe('trial');
});

it('rejects a conflicting identified transaction in the native reply (#810)', async () => {
  phone.owned = [{ productId: UNLOCK, purchaseDate: START, source: { environment: 'sandbox', appTransactionId: 'other' } }];
  expect((await launch('production')).access()?.kind).toBe('unavailable');
  expect(phone.files.has(RECORD)).toBe(false);
});

it.each([
  { days: 40, access: 'ended', allowed: false },
  { days: 1, access: 'trial', allowed: true },
])('honors an Unlock refund alongside a $days-day-old Trial with no source (#879)', async ({ days, access, allowed }) => {
  const unlock = { productId: UNLOCK, transactionId: '42', purchaseDate: START };
  phone.owned = [unlock, { productId: TRIAL, transactionId: '11', purchaseDate: START - days * 86400000, source: null }];
  phone.revoked = [UNLOCK];
  phone.revokedTransactions = [{ ...unlock, revoked: true, source: { environment: 'production', appTransactionId: 'internal' } }];
  const app = await launch('production');
  expect(app.access()?.kind).toBe(access);
  expect(app.canStartSpeech()).toBe(allowed);
  expect(phone.files.has(RECORD)).toBe(false);
});

it.each([
  { refund: 'an earlier purchase', transactionId: '41', purchaseDate: START - 1000, account: 'internal' },
  { refund: 'another source', transactionId: '42', purchaseDate: START, account: 'other' },
])('keeps the live Unlock alongside an unscoped Trial and a refund for $refund (#879)', async ({ transactionId, purchaseDate, account }) => {
  phone.owned = [
    { productId: UNLOCK, transactionId: '42', purchaseDate: START },
    { productId: TRIAL, transactionId: '11', purchaseDate: START - 40 * 86400000, source: null },
  ];
  phone.revoked = [UNLOCK];
  phone.revokedTransactions = [{
    productId: UNLOCK, transactionId, purchaseDate, revoked: true, source: { environment: 'production', appTransactionId: account },
  }];
  const app = await launch('production');
  expect(app.access()?.kind).toBe('unlocked');
  expect(app.canStartSpeech()).toBe(true);
  expect(phone.files.has(RECORD)).toBe(false);
});

it.each(['direct', 'after live-only check', 'other transaction'])(
  'keeps a verified Unlock refund through an unidentified Trial and restart, %s (#965)', async scenario => {
    const unlock = { productId: UNLOCK, transactionId: '42', purchaseDate: START };
    phone.owned = [unlock];
    const app = await launch('production');
    expect(app.canStartSpeech()).toBe(true);
    const trial = { productId: TRIAL, purchaseDate: START - 40 * 86400000, source: null };
    if (scenario !== 'direct') {
      phone.owned = [unlock, trial];
      await app.restore();
      expect(app.canStartSpeech()).toBe(true);
    }
    phone.owned = [trial];
    phone.revoked = [UNLOCK];
    phone.revokedTransactions = [{
      ...unlock, revoked: true, source: { environment: 'production', appTransactionId: 'internal' },
      transactionId: scenario === 'other transaction' ? '41' : '42',
    }];
    await app.restore();
    expect(app.access()?.kind).toBe('ended');
    phone.owned = [];
    phone.revoked = [];
    phone.revokedTransactions = [];
    expect((await launch('production')).access()?.kind).toBe(scenario === 'other transaction' ? 'unlocked' : 'not-started');
  },
);

it('keeps verified production ownership through an empty read from the same source', async () => {
  phone.owned = [{ productId: UNLOCK, purchaseDate: START }];
  await launch('production');
  phone.owned = [];
  expect((await launch('production')).allowsSpeech()).toBe(true);
});

it('keeps each verified source record when switching away and back', async () => {
  phone.owned = [{ productId: UNLOCK, purchaseDate: START }];
  await launch('production');
  phone.owned = [];
  expect((await launch('sandbox')).allowsSpeech()).toBe(false);
  expect((await launch('production')).allowsSpeech()).toBe(true);
});

it('does not use or erase a kept purchase when the current source is unavailable, and retries', async () => {
  phone.owned = [{ productId: UNLOCK, purchaseDate: START }];
  await launch('production');
  const kept = phone.files.get(RECORD);
  phone.owned = [];
  phone.sourceKnown = false;
  const app = await launch('production');
  expect(app.allowsSpeech()).toBe(false);
  expect(app.access()).toEqual({ kind: 'unavailable' });
  await app.askForSpeech();
  expect(phone.alerts).toEqual(['Purchases Unavailable']);
  expect(phone.files.get(RECORD)).toBe(kept);
  phone.sourceKnown = true;
  expect(await app.askForSpeech()).toBe(true);
  expect(app.access()).toEqual({ kind: 'unlocked' });
});

it('a failed first save does not leave an unreadable file blocking the next Trial offer (#549)', async () => {
  phone.failAfterOpen = true;
  expect((await launch('production')).access()?.kind).toBe('not-started');
  phone.failAfterOpen = false;
  const restarted = await launch('production');
  expect(restarted.access()?.kind).toBe('not-started');
  await restarted.askForSpeech();
  expect(phone.alerts).toEqual(['Read Aloud Free for 30 Days']);
});

it.each(['refused', 'missing'])('preserves all purchase records when the atomic writer is %s (#549)', async failure => {
  phone.owned = [{ productId: UNLOCK, purchaseDate: START }];
  await launch('production');
  const kept = phone.files.get(RECORD);
  phone.atomicWriter = failure !== 'missing';
  phone.failAfterOpen = true;
  phone.owned = [{ productId: TRIAL, purchaseDate: START }];
  expect((await launch('sandbox')).access()?.kind).toBe('trial');
  expect(phone.files.get(RECORD)).toBe(kept);
  phone.atomicWriter = true;
  phone.failAfterOpen = false;
  phone.owned = [];
  expect((await launch('production')).access()?.kind).toBe('unlocked');
});

it.each(['first save', 'expired Trial'])('retries a refused Unlock save after storage recovers (%s, #543)', async prior => {
  if (prior === 'expired Trial') {
    phone.owned = [{ productId: TRIAL, purchaseDate: START - 40 * 86400000 }];
    expect((await launch('production')).access()?.kind).toBe('ended');
  }
  const before = phone.files.get(RECORD);
  phone.owned = [{ productId: UNLOCK, purchaseDate: START }];
  phone.refusedWrites = 2;
  const app = await launch('production');
  expect(app.access()?.kind).toBe('unlocked');
  expect(await app.restore()).toBe(true);
  expect(phone.files.get(RECORD)).toBe(before);
  const attempts = phone.writes;
  phone.refusedWrites = 0;
  expect(await app.restore()).toBe(true);
  expect(await app.restore()).toBe(true);
  phone.owned = [];
  expect((await launch('production')).access()?.kind).toBe('unlocked');
  expect(phone.writes - attempts).toBe(1);
});

it('retries a refused refund save so an empty read cannot restore the refunded Unlock (#543)', async () => {
  phone.owned = [{ productId: UNLOCK, purchaseDate: START }];
  const app = await launch('production');
  phone.owned = [];
  phone.revoked = [UNLOCK];
  phone.refusedWrites = 1;
  expect(await app.restore()).toBe(false);
  expect(app.access()?.kind).toBe('not-started');
  expect(await app.restore()).toBe(false);
  phone.revoked = [];
  expect((await launch('production')).access()?.kind).toBe('not-started');
});

it('keeps the verified Unlock through a refused purchase-file read and a clean restart (#459)', async () => {
  phone.owned = [{ productId: UNLOCK, purchaseDate: START }];
  expect((await launch('production')).access()?.kind).toBe('unlocked');

  phone.owned = [];
  phone.refusedReads = 1;
  const afterFault = (await launch('production')).access()?.kind;
  const afterRestart = (await launch('production')).access()?.kind;
  expect([afterFault, afterRestart]).toEqual(['unlocked', 'unlocked']);
});

it('keeps every source when Expo reports an inaccessible purchase file as absent (#459)', async () => {
  phone.owned = [{ productId: UNLOCK, purchaseDate: START }];
  await launch('production');
  phone.owned = [{ productId: TRIAL, purchaseDate: START }];
  await launch('sandbox');

  phone.owned = [];
  phone.hiddenRecord = true;
  phone.refusedReads = Infinity;
  const before = phone.files.get(RECORD);
  const app = await launch('production');
  expect(app.access()?.kind).toBe('unavailable');
  expect(app.allowsSpeech()).toBe(false);
  expect(await app.restore()).toBe(false);
  expect(phone.files.get(RECORD)).toBe(before);

  phone.hiddenRecord = false;
  phone.refusedReads = 0;
  expect(await app.restore()).toBe(true);
  expect(app.access()?.kind).toBe('unlocked');
  expect((await launch('sandbox')).access()?.kind).toBe('trial');
});

it('applies the verified refund on recovery without discarding the Trial or another buyer’s Unlock (#459)', async () => {
  phone.owned = [{ productId: UNLOCK, purchaseDate: START }];
  await launch('production', 'other');
  phone.owned = [...phone.owned, { productId: TRIAL, purchaseDate: START - 40 * 86400000 }];
  await launch('production');

  phone.owned = [];
  phone.revoked = [UNLOCK];
  phone.refusedReads = Infinity;
  const before = phone.files.get(RECORD);
  const app = await launch('production');
  expect(app.access()?.kind).toBe('unavailable');
  expect(phone.files.get(RECORD)).toBe(before);

  phone.refusedReads = 0;
  await app.restore();
  expect(app.access()?.kind).toBe('ended');
  phone.revoked = [];
  expect((await launch('production')).access()?.kind).toBe('ended');
  expect((await launch('production', 'other')).access()?.kind).toBe('unlocked');
});

it.each(['purchase', 'refund'])('keeps a verified %s through an empty read at file recovery (#548)', async change => {
  const unlock = { productId: UNLOCK, purchaseDate: START };
  const trial = { productId: TRIAL, purchaseDate: START - 40 * 86400000 };
  phone.owned = [unlock];
  await launch('production', 'other');
  phone.owned = change === 'purchase' ? [trial] : [trial, unlock];
  await launch('production');
  const before = phone.files.get(RECORD);

  phone.refusedReads = Infinity;
  phone.owned = change === 'purchase' ? [unlock] : [];
  phone.revoked = change === 'refund' ? [UNLOCK] : [];
  const app = await launch('production');
  expect(app.access()?.kind).toBe(change === 'purchase' ? 'unlocked' : 'unavailable');
  phone.owned = [];
  phone.revoked = [];
  expect(await app.restore()).toBe(false);
  expect(phone.files.get(RECORD)).toBe(before);

  phone.refusedReads = 0;
  await app.restore();
  const expected = change === 'purchase' ? 'unlocked' : 'ended';
  expect(app.access()?.kind).toBe(expected);
  expect((await launch('production')).access()?.kind).toBe(expected);
  expect((await launch('production', 'other')).access()?.kind).toBe('unlocked');
  phone.revoked = [UNLOCK];
  expect((await launch('production')).access()?.kind).toBe('ended');
});

it.each(['purchase', 'refund'])('keeps a verified %s on disk when another source recovers the file (#791)', async change => {
  const unlock = { productId: UNLOCK, purchaseDate: START };
  const trial = { productId: TRIAL, purchaseDate: START - 40 * 86400000 };
  phone.owned = change === 'purchase' ? [trial] : [trial, unlock];
  await launch('production');
  // Make the second source the last saved entry. Its own facts will not change.
  phone.owned = [];
  await launch('production', 'other');
  const before = phone.files.get(RECORD);

  phone.refusedReads = Infinity;
  phone.owned = change === 'purchase' ? [unlock] : [];
  phone.revoked = change === 'purchase' ? [] : [UNLOCK];
  const app = await launch('production');
  phone.refusedReads = 0;
  phone.refusedWrites = 1;
  phone.account = 'other';
  phone.owned = [];
  phone.revoked = [];
  await app.restore();
  expect(app.access()?.kind).toBe('not-started');
  expect(phone.files.get(RECORD)).toBe(before);
  await app.restore();
  expect(app.access()?.kind).toBe('not-started');

  expect((await launch('production')).access()?.kind).toBe(change === 'purchase' ? 'unlocked' : 'ended');
  phone.revoked = [UNLOCK];
  expect((await launch('production')).access()?.kind).toBe('ended');
});

it.each(['internal', 'other'])('checks the source of an overlapping live-only Trial (%s, #1102)', async account => {
  const source = { environment: 'production', appTransactionId: 'internal' } as const;
  const unlock = { productId: UNLOCK, transactionId: 'first', purchaseDate: START };
  phone.owned = [unlock];
  const app = await launch('production');
  phone.account = account;
  phone.owned = [{ productId: TRIAL, purchaseDate: START, source: null }];
  const restore = app.restore();
  await Promise.resolve();
  expect(phone.nativeReads).toBe(2);
  phone.transaction!({ ...unlock, source, revoked: true });
  await restore;
  expect(app.access()?.kind).toBe(account === 'internal' ? 'trial' : 'not-started');
  phone.owned = [];
  expect((await launch('production')).access()?.kind).toBe('not-started');
});

it.each(['before refund', 'after refund', 'another source', 'other transaction', 'reinstated'])(
  'matches a live-only refund to the Unlock awaiting file recovery (%s, #1094)', async scenario => {
    const source = { environment: 'production', appTransactionId: 'internal' } as const;
    const unlock = { productId: UNLOCK, transactionId: 'current', purchaseDate: START };
    const trial = { productId: TRIAL, purchaseDate: START - 40 * 86400000 };
    phone.owned = [trial];
    await launch('production');
    phone.refusedReads = Infinity;
    phone.owned = [unlock];
    const app = await launch('production');
    expect(app.access()?.kind).toBe('unlocked');

    if (scenario === 'before refund') phone.refusedReads = 0;
    phone.owned = [{ ...trial, purchaseDate: START - 50 * 86400000, source: null }];
    phone.revoked = [UNLOCK];
    phone.revokedTransactions = [{ ...unlock, revoked: true, source,
      transactionId: scenario === 'other transaction' ? 'previous' : unlock.transactionId }];
    await app.restore();
    expect(app.canStartSpeech()).toBe(false);

    phone.refusedReads = 0;
    phone.owned = scenario === 'reinstated' ? [unlock] : [];
    phone.revoked = [];
    phone.revokedTransactions = [];
    if (scenario === 'another source') phone.account = 'other';
    await app.restore();
    const owned = scenario === 'other transaction' || scenario === 'reinstated';
    expect(app.canStartSpeech()).toBe(owned);
    phone.owned = [];
    expect((await launch('production')).access()?.kind).toBe(owned ? 'unlocked' : 'ended');
    const stored: PurchaseCache[] = JSON.parse(phone.files.get(RECORD)!).records;
    expect(stored.find(entry => entry.source.appTransactionId === 'internal')?.record)
      .toEqual({ unlocked: owned, trialStartedAt: trial.purchaseDate });
    expect(phone.files.get(RECORD)).not.toContain('current');
  },
);

it('saves an exact refund before restart even after another source became current (#1094)', async () => {
  const source = { environment: 'production', appTransactionId: 'internal' } as const;
  const unlock = { productId: UNLOCK, transactionId: 'first', purchaseDate: START };
  phone.owned = [unlock];
  const app = await launch('production');
  phone.account = 'other';
  phone.owned = [{ ...unlock, transactionId: 'second' }, { productId: TRIAL, purchaseDate: START }];
  expect(await app.restore()).toBe(true);

  phone.account = 'internal';
  phone.owned = [{ productId: TRIAL, purchaseDate: START - 40 * 86400000, source: null }];
  phone.revoked = [UNLOCK];
  phone.revokedTransactions = [{ ...unlock, revoked: true, source }];
  await app.restore();
  expect(app.access()?.kind).toBe('ended');
  phone.owned = [];
  phone.revoked = [];
  phone.revokedTransactions = [];
  expect((await launch('production')).access()?.kind).toBe('not-started');
  expect((await launch('production', 'other')).access()?.kind).toBe('unlocked');
  phone.revoked = [UNLOCK];
  expect((await launch('production', 'other')).access()?.kind).toBe('trial');
});

it.each(['unreadable', 'recovered', 'source switch'])(
  'ignores a late refund of the earlier purchase while preserving the verified repurchase (%s, #1094)', async scenario => {
    const source = { environment: 'production', appTransactionId: 'internal' } as const;
    const current = { source, productId: UNLOCK, transactionId: 'new', purchaseDate: START };
    const previous = { ...current, transactionId: 'old', purchaseDate: START - 1000, revoked: true };
    phone.directories.add('Container/Library/Application Support');
    phone.refuseListing = scenario !== 'source switch';
    phone.owned = [current];
    const app = await launch('production');
    expect(app.access()?.kind).toBe('unlocked');
    phone.owned = [];
    if (scenario === 'unreadable') {
      phone.transaction!(previous);
      await app.ready();
    }
    phone.refuseListing = false;
    if (scenario === 'source switch') {
      phone.account = 'other';
      await app.restore();
      expect(app.canStartSpeech()).toBe(false);
      phone.account = 'internal';
    }
    await app.restore();
    if (scenario !== 'unreadable') phone.transaction!(previous);
    expect(app.access()?.kind).toBe('unlocked');
    expect(await app.restore()).toBe(true);
    phone.transaction!({ ...current, revoked: true });
    expect(app.canStartSpeech()).toBe(false);
    expect((await launch('production')).canStartSpeech()).toBe(false);
  },
);

it.each(['internal', 'other'])('waits for a source after storage recovers with an expired Trial pending (%s, #973)', async account => {
  phone.directories.add('Container/Library/Application Support');
  phone.refuseListing = true;
  phone.owned = [{ productId: TRIAL, purchaseDate: START - 40 * 86400000 }];
  const app = await launch('production');
  expect(app.access()?.kind).toBe('unavailable');

  phone.refuseListing = false;
  phone.owned = [];
  phone.sourceKnown = false;
  await app.restore();
  expect(app.access()?.kind).toBe('unavailable');
  phone.alerts = [];
  expect(await app.askForSpeech()).toBe(false);
  expect(phone.alerts).toEqual(['Purchases Unavailable']);
  expect(phone.files.has(RECORD)).toBe(false);

  phone.sourceKnown = true;
  phone.account = account;
  await app.restore();
  expect(app.access()?.kind).toBe(account === 'internal' ? 'ended' : 'not-started');
  expect((await launch('production')).access()?.kind).toBe('ended');
});

it('still offers a first Trial when storage recovers without pending ownership (#973)', async () => {
  phone.directories.add('Container/Library/Application Support');
  phone.refuseListing = true;
  const app = await launch('production');
  phone.refuseListing = false;
  phone.sourceKnown = false;
  await app.askForSpeech();
  expect(phone.alerts).toEqual(['Read Aloud Free for 30 Days']);
});

it('limits a purchase seen during a read outage to its source and honors a newer refund (#548)', async () => {
  phone.owned = [{ productId: TRIAL, purchaseDate: START }];
  await launch('production');
  phone.refusedReads = Infinity;
  phone.owned = [{ productId: UNLOCK, purchaseDate: START }];
  const app = await launch('production');
  expect(app.access()?.kind).toBe('unlocked');
  phone.owned = [];
  phone.refusedReads = 0;
  phone.account = 'other';
  await app.restore();
  expect(app.access()?.kind).toBe('not-started');
  phone.account = 'internal';
  phone.revoked = [UNLOCK];
  await app.restore();
  expect(app.access()?.kind).toBe('trial');
});

it('uses a recovered Unlock only for its verified source (#459)', async () => {
  phone.owned = [{ productId: UNLOCK, purchaseDate: START }];
  await launch('production');
  const kept = phone.files.get(RECORD);
  phone.owned = [];
  phone.sourceKnown = false;
  phone.refusedReads = 1;
  expect((await launch('production')).access()?.kind).toBe('unavailable');
  expect(phone.files.get(RECORD)).toBe(kept);

  phone.sourceKnown = true;
  phone.refusedReads = 1;
  expect((await launch('production', 'other')).access()?.kind).toBe('not-started');
  expect((await launch('production')).access()?.kind).toBe('unlocked');
});

it.each([UNLOCK, TRIAL])('honors a live verified product while its local backup remains unreadable (#459)', async (productId) => {
  phone.owned = [{ productId: UNLOCK, purchaseDate: START }];
  await launch('production', 'other');
  const before = phone.files.get(RECORD);
  phone.owned = [{ productId, purchaseDate: START }];
  phone.refusedReads = Infinity;
  const app = await launch('production');
  expect(app.access()?.kind).toBe(productId === UNLOCK ? 'unlocked' : 'trial');
  expect(app.allowsSpeech()).toBe(true);
  expect(phone.files.get(RECORD)).toBe(before);
});

it.each(['another source', 'live-only', 'unknown', 'file recovery', 'older refund', 'reinstated'])(
  'matches an Unlock refund callback to established ownership after %s (#1120)', async scenario => {
    const source = { environment: 'production', appTransactionId: 'internal' } as const;
    const unlock = { productId: UNLOCK, transactionId: 'current', purchaseDate: START, source };
    const trial = { productId: TRIAL, purchaseDate: START - 40 * 86400000 };
    phone.owned = [unlock, trial];
    await launch('production');
    if (scenario === 'file recovery') phone.refusedReads = Infinity;
    const app = await launch('production');
    expect(app.access()?.kind).toBe('unlocked');

    if (scenario === 'live-only' || scenario === 'file recovery') {
      phone.owned = [{ ...trial, purchaseDate: START, source: null }];
    } else if (scenario === 'unknown') {
      phone.sourceKnown = false;
      phone.owned = [];
    } else {
      phone.account = 'other';
      phone.owned = [{ productId: UNLOCK, transactionId: 'other', purchaseDate: START }];
    }
    await app.restore();
    const before = app.access();
    phone.refusedReads = 0;
    phone.transaction!({ ...unlock, revoked: true, ...(scenario === 'older refund'
      ? { transactionId: 'previous', purchaseDate: START - 1 } : {}) });
    await app.ready();
    expect(app.access()).toEqual(before);

    phone.sourceKnown = true;
    phone.account = 'internal';
    if (scenario === 'reinstated') {
      phone.owned = [unlock];
      expect(await app.restore()).toBe(true);
    }
    phone.owned = [];
    const restarted = await launch('production');
    const owns = scenario === 'older refund' || scenario === 'reinstated';
    expect(restarted.access()?.kind).toBe(owns ? 'unlocked' : 'ended');
    expect(await restarted.restore()).toBe(owns);
    if (before?.kind === 'unlocked') expect((await launch('production', 'other')).access()?.kind).toBe('unlocked');
  },
);

it('applies an exact Trial refund while another source recovers the backup (#1120)', async () => {
  const source = { environment: 'production', appTransactionId: 'internal' } as const;
  const trial = { productId: TRIAL, transactionId: 'trial', purchaseDate: START, source };
  phone.directories.add('Container/Library/Application Support');
  phone.refuseListing = true;
  phone.owned = [trial];
  const app = await launch('production');
  expect(app.access()?.kind).toBe('trial');
  phone.account = 'other';
  phone.owned = [];
  phone.transaction!({ ...trial, revoked: true });
  await app.ready();
  phone.refuseListing = false;
  await app.restore();
  expect((await launch('production')).access()?.kind).toBe('not-started');
});
