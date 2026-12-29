import { afterEach, expect, it, vi } from 'vitest';
import { purchaseCache, purchaseCacheStore, parseCache, type PurchaseCache } from '../../src/purchase/cache';
import { createFakeStore, FAKE_PRODUCTS, FAKE_SOURCE, FAKE_UNLOCKED, fakeStateFor } from '../../src/purchase/fake-store';
import { PRODUCTS, TRIAL_MS, TRIAL_PRODUCT, UNLOCK_PRODUCT } from '../../src/purchase/products';
import { createPurchases, type Purchases } from '../../src/purchase/purchases';
import { EMPTY_RECORD } from '../../src/purchase/record';
import type { Store, StorePurchase, StoreSnapshot, StoreTransaction } from '../../src/purchase/store';

const SOURCE = { environment: 'production', appTransactionId: 'owner' } as const;
const EMPTY: StoreSnapshot = { source: SOURCE, owned: [], revoked: [] };
const NOW = Date.UTC(2026, 9, 17);
const controllers: Purchases[] = [];
afterEach(() => { controllers.splice(0).forEach((controller) => controller.stop()); vi.useRealTimers(); });

function setup(options: { cache?: PurchaseCache; snapshot?: () => Promise<StoreSnapshot>; store?: Partial<Store> } = {}) {
  let saved: PurchaseCache | null = options.cache ?? null;
  let listener: (event: StoreTransaction) => void = () => {};
  const asked: string[] = [];
  const store: Store = {
    ...createFakeStore({ ...FAKE_UNLOCKED, unlocked: false }, { now: () => NOW }),
    snapshot: options.snapshot ?? (async () => EMPTY),
    listen: (next) => { listener = next; return () => {}; },
    ...options.store,
  };
  const controller = createPurchases({
    lockOn: true, store, record: { load: () => saved, save: (next) => { saved = next; } },
    now: () => NOW, log: () => {}, verificationTimeoutMs: 100,
    ask: {
      canAsk: () => true, trial: async () => { asked.push('trial'); return 'start'; }, ended: async () => 'not-now',
      unavailable: async (reason) => { asked.push(reason ?? 'products'); }, nothingToRestore: async () => { asked.push('nothing'); },
    },
  });
  controllers.push(controller);
  controller.start();
  return { controller, asked, saved: () => saved, event: (event: StoreTransaction) => listener(event) };
}

it('offers an unscoped Unlock only to a verified production source, and only until a record is saved (#316)', () => {
  let file: unknown = { unlocked: true, trialStartedAt: NOW };
  const store = purchaseCacheStore(() => file, (next) => { file = next; });
  expect(store.load()).toBeNull();
  expect(store.load({ environment: 'sandbox', appTransactionId: 'tester' })).toBeNull();
  expect(store.load({ environment: 'xcode', appTransactionId: 'developer' })).toBeNull();
  expect(store.load(SOURCE)).toEqual(purchaseCache(SOURCE, { unlocked: true, trialStartedAt: null }));
  store.save(purchaseCache({ environment: 'sandbox', appTransactionId: 'tester' }, EMPTY_RECORD));
  expect(store.load(SOURCE)).toBeNull();
  expect(purchaseCacheStore(() => file, () => {}).load(SOURCE)).toBeNull();
});

it('offers nothing from an unscoped record without the Unlock, or from anything else that is not 1.0.0 (7)\'s record (#316)', () => {
  for (const value of [null, 'unlocked', {}, { unlocked: false, trialStartedAt: NOW }, { unlocked: 'true', trialStartedAt: null },
    { version: 1, unlocked: true, trialStartedAt: null }, { version: 2, unlocked: true, records: [] }]) {
    expect(purchaseCacheStore(() => value, () => {}).load(SOURCE)).toBeNull();
  }
});

it('rejects legacy, malformed and unknown-version caches instead of assigning them a production source', () => {
  const good = purchaseCache(SOURCE, { unlocked: true, trialStartedAt: null });
  expect(parseCache(JSON.parse(JSON.stringify(good)))).toEqual(good);
  for (const value of [null, {}, { unlocked: true, trialStartedAt: null }, { ...good, version: 3 },
    { ...good, source: { ...SOURCE, environment: 'unavailable' } }, { ...good, source: { ...SOURCE, appTransactionId: '' } },
    { ...good, record: { unlocked: true, trialStartedAt: 'never' } }]) expect(parseCache(value)).toBeNull();
});

it('never authorizes a kept Unlock before the first source read finishes', async () => {
  let answer!: (value: StoreSnapshot) => void;
  const { controller } = setup({ cache: purchaseCache(SOURCE, { unlocked: true, trialStartedAt: null }),
    snapshot: () => new Promise((resolve) => { answer = resolve; }) });
  expect(controller.allowsSpeech()).toBe(false);
  expect(controller.settled()).toBe(false);
  answer(EMPTY);
  await controller.ready();
  expect(controller.allowsSpeech()).toBe(true);
});

it.each([
  { productId: UNLOCK_PRODUCT, revoked: false, purchaseDate: NOW, expected: 'unlocked' },
  { productId: UNLOCK_PRODUCT, revoked: true, purchaseDate: NOW, expected: 'not-started' },
  { productId: TRIAL_PRODUCT, revoked: false, purchaseDate: NOW, expected: 'trial' },
  { productId: TRIAL_PRODUCT, revoked: false, purchaseDate: NOW - TRIAL_MS, expected: 'ended' },
])('an early transaction leaves access $expected once an empty snapshot confirms its source (#546)', async ({
  productId, revoked, purchaseDate, expected,
}) => {
  const cache = purchaseCache(SOURCE, { ...EMPTY_RECORD, unlocked: revoked });
  const { controller, event, saved } = setup({ cache });
  event({ productId, revoked, purchaseDate, source: SOURCE });
  expect(controller.settled()).toBe(false);
  expect(controller.allowsSpeech()).toBe(false);
  expect(saved()).toBe(cache);
  await controller.ready();
  expect(controller.access().kind).toBe(expected);
  expect(saved()?.record).toEqual({
    unlocked: expected === 'unlocked',
    trialStartedAt: productId === TRIAL_PRODUCT ? purchaseDate : null,
  });
});

it('a later snapshot can revoke an early Unlock while preserving an early Trial (#546)', async () => {
  const { controller, event } = setup({ snapshot: async () => ({ ...EMPTY, revoked: [UNLOCK_PRODUCT] }) });
  event({ productId: TRIAL_PRODUCT, revoked: false, purchaseDate: NOW, source: SOURCE });
  event({ productId: UNLOCK_PRODUCT, revoked: false, purchaseDate: NOW, source: SOURCE });
  await controller.refresh();
  expect(controller.access().kind).toBe('trial');
});

it('an early transaction cannot choose a source or unlock a different source (#546)', async () => {
  const { controller, event, saved } = setup();
  event({ productId: UNLOCK_PRODUCT, revoked: false, purchaseDate: NOW, source: FAKE_SOURCE });
  await controller.ready();
  expect(controller.access().kind).toBe('not-started');
  expect(saved()).toEqual(purchaseCache(SOURCE, EMPTY_RECORD));
});

it.each([
  { productId: UNLOCK_PRODUCT, revoked: false, expected: 'unlocked' },
  { productId: UNLOCK_PRODUCT, revoked: true, expected: 'not-started' },
  { productId: TRIAL_PRODUCT, revoked: false, expected: 'trial' },
])('keeps an early transaction through a failed verification until its source confirms $expected (#546)', async ({
  productId, revoked, expected,
}) => {
  let offline = true;
  const cache = revoked ? purchaseCache(SOURCE, { ...EMPTY_RECORD, unlocked: true }) : undefined;
  const { controller, event, saved } = setup({ cache, snapshot: async () => {
    if (offline) throw new Error('offline');
    return EMPTY;
  } });
  event({ productId, revoked, purchaseDate: NOW, source: SOURCE });
  await controller.ready();
  expect(controller.access().kind).toBe('unavailable');
  expect(saved()).toBe(cache ?? null);
  offline = false;
  await controller.refresh();
  expect(controller.access().kind).toBe(expected);
  expect(saved()?.record).toEqual({ unlocked: expected === 'unlocked', trialStartedAt: expected === 'trial' ? NOW : null });
});

it('waits for the source after a timeout and a missing identity without offering another purchase (#546)', async () => {
  vi.useFakeTimers();
  const held = Promise.withResolvers<StoreSnapshot>();
  let answer = held.promise;
  const { controller, event, asked, saved } = setup({ snapshot: () => answer });
  event({ productId: UNLOCK_PRODUCT, revoked: false, purchaseDate: NOW, source: SOURCE });
  await vi.advanceTimersByTimeAsync(100);
  await controller.ready();
  held.resolve({ ...EMPTY, revoked: [UNLOCK_PRODUCT] });
  answer = Promise.resolve({ ...EMPTY, source: null });
  await controller.refresh();
  expect(controller.access().kind).toBe('unavailable');
  expect(await controller.askForSpeech()).toBe(false);
  expect(asked).toEqual(['verification']);
  expect(saved()).toBeNull();
  answer = Promise.resolve(EMPTY);
  expect(await controller.askForSpeech()).toBe(true);
  expect(asked).toEqual(['verification']);
  expect(controller.access().kind).toBe('unlocked');
});

it.each([true, false])('keeps each pending product up to the retry, with Trial revocation %s (#546)', async revoked => {
  let answer: StoreSnapshot = { ...EMPTY, source: null };
  const { controller, event, saved } = setup({ snapshot: async () => answer });
  const unlock = { productId: UNLOCK_PRODUCT, revoked: false, purchaseDate: NOW, source: SOURCE };
  event(unlock);
  await controller.ready();
  event({ ...unlock, revoked: true });
  event({ ...unlock, productId: TRIAL_PRODUCT });
  await controller.ready();
  answer = { ...EMPTY, revoked: revoked ? [TRIAL_PRODUCT] : [] };
  await controller.refresh();
  expect(saved()).toEqual(purchaseCache(SOURCE, { unlocked: false, trialStartedAt: revoked ? null : NOW }));
  event(unlock);
  answer = EMPTY;
  await controller.refresh();
  expect(controller.access().kind).toBe('unlocked');
});

it('retires an unmatched event when a different source is verified after a failed read (#546)', async () => {
  let answer: StoreSnapshot | undefined;
  const { controller, event } = setup({ snapshot: async () => {
    if (!answer) throw new Error('offline');
    return answer;
  } });
  event({ productId: UNLOCK_PRODUCT, revoked: false, purchaseDate: NOW, source: SOURCE });
  await controller.ready();
  answer = { ...EMPTY, source: FAKE_SOURCE };
  await controller.refresh();
  expect(controller.allowsSpeech()).toBe(false);
  answer = EMPTY;
  await controller.refresh();
  expect(controller.allowsSpeech()).toBe(false);
});

it('startup waits for the applicable snapshot when a foreground read supersedes it (#268)', async () => {
  const answers: ((value: StoreSnapshot) => void)[] = [];
  const { controller } = setup({ snapshot: () => new Promise(resolve => answers.push(resolve)) });
  const locked: boolean[] = [];
  controller.subscribe(() => { if (controller.settled()) locked.push(!controller.allowsSpeech()); });
  const refresh = controller.refresh();
  answers[0](EMPTY);
  await new Promise(resolve => setImmediate(resolve));
  expect(controller.settled()).toBe(false);
  answers[1]({ ...EMPTY, owned: [{ productId: UNLOCK_PRODUCT, purchaseDate: NOW }] });
  await refresh;
  expect(controller.settled()).toBe(true);
  expect(controller.allowsSpeech()).toBe(true);
  expect(locked).not.toContain(true);
});

it('Restore follows the foreground snapshot even when the superseded lookup is still pending (#268)', async () => {
  const answers: ((value: StoreSnapshot) => void)[] = [];
  const { controller, asked } = setup({ snapshot: () => new Promise(resolve => answers.push(resolve)) });
  answers[0](EMPTY);
  await controller.ready();
  const restore = controller.restore();
  await new Promise(resolve => setImmediate(resolve));
  const foreground = controller.refresh();
  expect(answers).toHaveLength(3);
  answers[2]({ ...EMPTY, owned: [{ productId: UNLOCK_PRODUCT, purchaseDate: NOW }] });
  await foreground;
  const result = vi.fn();
  void restore.then(result);
  await new Promise(resolve => setImmediate(resolve));
  expect(result).toHaveBeenCalledWith(true);
  answers[1](EMPTY);
  expect(asked).toEqual([]);
});

it('Restore waits for the Unlock result when a Trial update arrives during its read (#460)', async () => {
  let answer!: (value: StoreSnapshot) => void;
  const { controller, event, asked } = setup({ snapshot: () => new Promise(resolve => { answer = resolve; }) });
  answer(EMPTY);
  await controller.ready();
  const restore = controller.restore();
  await new Promise(resolve => setImmediate(resolve));
  event({ productId: TRIAL_PRODUCT, purchaseDate: NOW, revoked: false, source: SOURCE });
  await new Promise(resolve => setImmediate(resolve));
  expect(asked).toEqual([]);
  // The snapshot started before the update, so its Trial revocation is stale.
  answer({ ...EMPTY, owned: [{ productId: UNLOCK_PRODUCT, purchaseDate: NOW }], revoked: [TRIAL_PRODUCT] });
  expect(await restore).toBe(true);
  expect(asked).toEqual([]);
  event({ productId: UNLOCK_PRODUCT, purchaseDate: NOW, revoked: true, source: SOURCE });
  expect(controller.access().kind).toBe('trial');
});

it.each([
  { started: NOW - 1000, expected: 'trial' },
  { started: NOW - TRIAL_MS, expected: 'ended' },
])('an Unlock refund during verification leaves the Trial in state $expected (#535)', async ({ started, expected }) => {
  let answer!: (value: StoreSnapshot) => void;
  const { controller, event, saved } = setup({ snapshot: () => new Promise(resolve => { answer = resolve; }) });
  const unlock = { productId: UNLOCK_PRODUCT, purchaseDate: NOW };
  answer({ ...EMPTY, owned: [unlock] });
  await controller.ready();
  const locked: string[] = [];
  controller.subscribe(() => {
    if (controller.settled() && !controller.allowsSpeech()) locked.push(controller.access().kind);
  });
  const check = controller.refresh();
  event({ ...unlock, revoked: true, source: SOURCE });
  expect(controller.canStartSpeech()).toBe(false);
  answer({ ...EMPTY, owned: [unlock, { productId: TRIAL_PRODUCT, purchaseDate: started }] });
  await check;
  expect(controller.access().kind).toBe(expected);
  expect(controller.canStartSpeech()).toBe(expected === 'trial');
  expect(locked).not.toContain('not-started');
  expect(locked.includes('ended')).toBe(expected === 'ended');
  expect(saved()?.record).toEqual({ unlocked: false, trialStartedAt: started });
});

it.each([
  { scenario: 'active Trial', expected: 'trial' },
  { scenario: 'expired Trial', expected: 'ended' },
  { scenario: 'refund in both replies', expected: 'trial' },
  { scenario: 'later Trial refund', expected: 'not-started' },
  { scenario: 'later Unlock approval', expected: 'unlocked' },
  { scenario: 'different source', expected: 'not-started' },
  { scenario: 'newer repurchase', expected: 'unlocked' },
])('retains an independent live-only Trial after an Unlock refund ($scenario, #1102)', async ({ scenario, expected }) => {
  const unlock = { productId: UNLOCK_PRODUCT, transactionId: 'first', purchaseDate: NOW - 1000, source: SOURCE };
  const refund = { ...unlock, revoked: true };
  const repurchase = { ...unlock, transactionId: 'new', purchaseDate: NOW, revoked: false };
  const check = Promise.withResolvers<StoreSnapshot>();
  let answer = Promise.resolve<StoreSnapshot>({ ...EMPTY, owned: [unlock] });
  const { controller, event, saved } = setup({ snapshot: () => answer });
  await controller.ready();
  answer = check.promise;
  const locks: string[] = [];
  controller.subscribe(() => {
    if (controller.settled() && !controller.allowsSpeech()) locks.push(controller.access().kind);
  });
  const reading = controller.refresh();
  event(refund);
  expect(controller.canStartSpeech()).toBe(false);
  const trial = { productId: TRIAL_PRODUCT, transactionId: 'trial', source: null,
    purchaseDate: scenario === 'expired Trial' ? NOW - TRIAL_MS : NOW };
  if (scenario === 'later Trial refund') event({ ...trial, source: SOURCE, revoked: true });
  if (scenario === 'later Unlock approval') event(repurchase);
  const refunds = scenario === 'refund in both replies' ? [refund] : [];
  check.resolve({
    source: scenario === 'different source' ? FAKE_SOURCE : null,
    owned: scenario === 'different source' ? [{ ...trial, source: FAKE_SOURCE }]
      : [trial, scenario === 'newer repurchase' ? repurchase : unlock],
    revoked: refunds.map(item => item.productId), revokedTransactions: refunds,
  });
  await reading;
  await new Promise(resolve => setImmediate(resolve));
  expect(controller.access().kind).toBe(expected);
  expect(controller.canStartSpeech()).toBe(expected === 'trial' || expected === 'unlocked');
  if (expected !== 'not-started') expect(locks).not.toContain('not-started');
  const kept = scenario === 'later Unlock approval';
  expect(saved()?.record).toEqual({ unlocked: kept, trialStartedAt: null });
  answer = Promise.resolve(EMPTY);
  await controller.refresh();
  expect(controller.canStartSpeech()).toBe(kept);
});

it('a Trial found by Restore survives a concurrent Unlock approval and later refund (#535)', async () => {
  let answer!: (value: StoreSnapshot) => void;
  const { controller, event, asked } = setup({ snapshot: () => new Promise(resolve => { answer = resolve; }) });
  answer(EMPTY);
  await controller.ready();
  const restore = controller.restore();
  await new Promise(resolve => setImmediate(resolve));
  const unlock = { productId: UNLOCK_PRODUCT, purchaseDate: NOW, source: SOURCE };
  event({ ...unlock, revoked: false });
  expect(await restore).toBe(true);
  expect(asked).toEqual([]);
  answer({ ...EMPTY, owned: [{ productId: TRIAL_PRODUCT, purchaseDate: NOW }], revoked: [UNLOCK_PRODUCT] });
  await new Promise(resolve => setImmediate(resolve));
  expect(controller.access().kind).toBe('unlocked');
  event({ ...unlock, revoked: true });
  expect(controller.access().kind).toBe('trial');
});

it('a Settings Unlock pressed during launch waits for ownership and skips a verified buyer (#461)', async () => {
  let answer!: (value: StoreSnapshot) => void;
  const purchase = vi.fn(async () => ({ outcome: 'cancelled' as const }));
  const { controller } = setup({ snapshot: () => new Promise(resolve => { answer = resolve; }), store: { purchase } });
  const press = controller.unlock();
  await new Promise(resolve => setImmediate(resolve));
  expect(purchase).not.toHaveBeenCalled();
  answer({ ...EMPTY, owned: [{ productId: UNLOCK_PRODUCT, purchaseDate: NOW }] });
  expect(await press).toBe(true);
  expect(purchase).not.toHaveBeenCalled();
});

it('a foreground check starting during product loading keeps a buyer out of the Trial alert (#542)', async () => {
  const products = Promise.withResolvers<void>();
  const check = Promise.withResolvers<StoreSnapshot>();
  const purchase = vi.fn(async () => ({ outcome: 'cancelled' as const }));
  let initial = true;
  const { controller, asked } = setup({
    snapshot: () => initial ? Promise.resolve(EMPTY) : check.promise,
    store: { purchase, products: async () => { await products.promise; return [...FAKE_PRODUCTS]; } },
  });
  await controller.ready();
  initial = false;
  const play = controller.askForSpeech();
  await new Promise(resolve => setImmediate(resolve));
  const refresh = controller.refresh();
  products.resolve();
  await new Promise(resolve => setImmediate(resolve));
  check.resolve({ ...EMPTY, owned: [{ productId: UNLOCK_PRODUCT, purchaseDate: NOW }] });
  await refresh;
  expect(asked).toEqual([]);
  expect(await play).toBe(true);
  expect(purchase).not.toHaveBeenCalled();
});

it('unavailable verification keeps a Settings Unlock press out of the store (#461)', async () => {
  const purchase = vi.fn(async () => ({ outcome: 'cancelled' as const }));
  const { controller, asked } = setup({ snapshot: async () => { throw new Error('offline'); }, store: { purchase } });
  await controller.ready();
  expect(await controller.unlock()).toBe(false);
  expect(purchase).not.toHaveBeenCalled();
  expect(asked).toEqual(['verification']);
});

it('Restore waits for a newer verification failure before prompting (#268)', async () => {
  const answers: ((value: StoreSnapshot) => void)[] = [];
  const errors: ((error: Error) => void)[] = [];
  const { controller, asked } = setup({ snapshot: () => new Promise((resolve, reject) => {
    answers.push(resolve);
    errors.push(reject);
  }) });
  answers[0](EMPTY);
  await controller.ready();
  const restore = controller.restore();
  await new Promise(resolve => setImmediate(resolve));
  const foreground = controller.refresh();
  answers[1](EMPTY);
  await new Promise(resolve => setImmediate(resolve));
  expect(asked).toEqual([]);
  errors[2](new Error('offline'));
  await foreground;
  expect(await restore).toBe(false);
  expect(asked).toEqual(['verification']);
});

it('a failed verification preserves the cache, does not call it Trial ended, and can recover on Restore', async () => {
  const cache = purchaseCache(SOURCE, { unlocked: true, trialStartedAt: null });
  let fails = true;
  const { controller, saved, asked } = setup({ cache, snapshot: async () => { if (fails) throw new Error('offline'); return EMPTY; } });
  await controller.ready();
  expect(controller.access()).toEqual({ kind: 'unavailable' });
  expect(await controller.askForSpeech()).toBe(false);
  expect(asked).toEqual(['verification']);
  expect(saved()).toEqual(cache);
  fails = false;
  expect(await controller.restore()).toBe(true);
  expect(controller.access()).toEqual({ kind: 'unlocked' });
});

it('bounds verification and ignores the late result after timing out', async () => {
  vi.useFakeTimers();
  let answer!: (value: StoreSnapshot) => void;
  const cache = purchaseCache(SOURCE, { unlocked: true, trialStartedAt: null });
  const { controller, saved } = setup({ cache, snapshot: () => new Promise((resolve) => { answer = resolve; }) });
  await vi.advanceTimersByTimeAsync(100);
  await controller.ready();
  expect(controller.access()).toEqual({ kind: 'unavailable' });
  answer({ ...EMPTY, source: { ...SOURCE, appTransactionId: 'other' } });
  await Promise.resolve();
  expect(saved()).toEqual(cache);
  expect(controller.allowsSpeech()).toBe(false);
});

it('a verified current entitlement can authorize without a reusable identity, but is never cached', async () => {
  const { controller, saved } = setup({ snapshot: async () => ({ source: null, owned: [{ productId: UNLOCK_PRODUCT, purchaseDate: NOW }], revoked: [] }) });
  await controller.ready();
  expect(controller.allowsSpeech()).toBe(true);
  expect(saved()).toBeNull();
});

it('a new verified purchase carries its signed date and source, without relying on a later entitlement read', async () => {
  const date = NOW - 5000;
  const { controller, saved } = setup({ store: { purchase: async () => ({ outcome: 'purchased', transaction: {
    productId: TRIAL_PRODUCT, purchaseDate: date, revoked: false, source: SOURCE,
  } }) } });
  await controller.ready();
  expect(await controller.startTrial()).toBe(true);
  expect(saved()?.record.trialStartedAt).toBe(date);
  expect(saved()?.source).toEqual(SOURCE);
});

it.each(['rejected', 'unscoped'])('an older %s check cannot lock a newly purchased Trial (#545)', async result => {
  const purchase = Promise.withResolvers<StorePurchase>();
  const check = Promise.withResolvers<StoreSnapshot>();
  let first = true;
  const { controller } = setup({
    snapshot: () => first ? Promise.resolve(EMPTY) : check.promise,
    store: { purchase: () => purchase.promise },
  });
  await controller.ready();
  first = false;
  const press = controller.startTrial();
  await new Promise(resolve => setImmediate(resolve));
  const foreground = controller.refresh();
  const date = NOW - 5000;
  purchase.resolve({ outcome: 'purchased', transaction: {
    productId: TRIAL_PRODUCT, purchaseDate: date, revoked: false, source: SOURCE,
  } });
  expect(await press).toBe(true);
  if (result === 'rejected') check.reject(new Error('offline'));
  else check.resolve({ ...EMPTY, source: null });
  await foreground;
  expect(controller.access()).toEqual({ kind: 'trial', endsAt: date + TRIAL_MS });
  expect(controller.canStartSpeech()).toBe(true);
  // A new check has no intervening proof. It cannot reuse the previous Trial.
  await controller.refresh();
  expect(controller.access().kind).toBe('unavailable');
});

it.each(['same', 'other', 'unavailable', 'stopped'])('Play waits for a source recheck across a successful Trial purchase (%s, #801)', async result => {
  const purchase = Promise.withResolvers<StorePurchase>();
  const check = Promise.withResolvers<StoreSnapshot>();
  let first = true;
  const { controller } = setup({
    snapshot: () => first ? Promise.resolve(EMPTY) : check.promise,
    store: { purchase: () => purchase.promise },
  });
  await controller.ready();
  const play = controller.askForSpeech();
  const answered = vi.fn();
  void play.then(answered);
  await new Promise(resolve => setImmediate(resolve));
  first = false;
  const refresh = controller.refresh();
  purchase.resolve({ outcome: 'purchased', transaction: {
    productId: TRIAL_PRODUCT, purchaseDate: NOW, source: SOURCE, revoked: false,
  } });
  await new Promise(resolve => setImmediate(resolve));
  expect(controller.canStartSpeech()).toBe(false);
  const early = answered.mock.calls.length;
  if (result === 'stopped') controller.stop();
  if (result === 'unavailable') check.reject(new Error('offline'));
  else check.resolve({ ...EMPTY, source: result === 'other' ? FAKE_SOURCE : SOURCE });
  await refresh;
  expect(early).toBe(0);
  expect(await play).toBe(result === 'same' || result === 'unavailable');
});

it('a Trial update keeps speech available without claiming Restore verified the Unlock (#545)', async () => {
  const check = Promise.withResolvers<StoreSnapshot>();
  let first = true;
  const { controller, event, asked } = setup({ snapshot: () => first ? Promise.resolve(EMPTY) : check.promise });
  await controller.ready();
  first = false;
  const restore = controller.restore();
  await new Promise(resolve => setImmediate(resolve));
  event({ productId: TRIAL_PRODUCT, purchaseDate: NOW, revoked: false, source: SOURCE });
  check.reject(new Error('offline'));
  expect(await restore).toBe(false);
  expect(asked).toEqual(['verification']);
  expect(controller.canStartSpeech()).toBe(true);
  expect(await controller.askForSpeech()).toBe(true);
});

it('an older asynchronous read cannot overwrite a newer verified purchase', async () => {
  let answer!: (value: StoreSnapshot) => void;
  let reads = 0;
  let finishPurchase!: () => void;
  const { controller, saved } = setup({ snapshot: () => ++reads === 1 ? Promise.resolve(EMPTY) : new Promise((resolve) => { answer = resolve; }),
    store: { purchase: () => new Promise(resolve => { finishPurchase = () => resolve({ outcome: 'purchased', transaction: {
      productId: UNLOCK_PRODUCT, purchaseDate: NOW, revoked: false, source: SOURCE,
    } }); }) } });
  await controller.ready();
  const press = controller.unlock();
  await new Promise(resolve => setImmediate(resolve));
  const old = controller.refresh();
  finishPurchase();
  expect(await press).toBe(true);
  answer({ ...EMPTY, revoked: [UNLOCK_PRODUCT] });
  await old;
  expect(controller.allowsSpeech()).toBe(true);
  expect(saved()?.record.unlocked).toBe(true);
});

it.each([
  { productId: UNLOCK_PRODUCT, via: 'update' },
  { productId: TRIAL_PRODUCT, via: 'update' },
  { productId: UNLOCK_PRODUCT, via: 'snapshot' },
])('a refund via $via wins over a late $productId purchase result (#795)', async ({ productId, via }) => {
  const purchase = Promise.withResolvers<StorePurchase>();
  const transaction = { productId, purchaseDate: NOW, transactionId: 'original', source: SOURCE, revoked: false };
  const refund = { ...transaction, revoked: true };
  let answer = EMPTY;
  const { controller, event, saved } = setup({
    snapshot: async () => answer, store: { purchase: () => purchase.promise },
  });
  await controller.ready();
  const press = productId === TRIAL_PRODUCT ? controller.startTrial() : controller.unlock();
  await new Promise(resolve => setImmediate(resolve));
  if (via === 'update') event(refund);
  else {
    answer = { ...EMPTY, revoked: [productId], revokedTransactions: [refund] };
    await controller.refresh();
  }
  purchase.resolve({ outcome: 'purchased', transaction });
  expect(await press).toBe(false);
  expect(controller.canStartSpeech()).toBe(false);
  answer = EMPTY;
  await controller.refresh();
  expect(saved()?.record).toEqual(EMPTY_RECORD);
});

it.each(['other source', 'repurchase', 'other product'])('a refund for a different transaction leaves the purchase intact (%s, #795)', async kind => {
  const purchase = Promise.withResolvers<StorePurchase>();
  const transaction = { productId: UNLOCK_PRODUCT, purchaseDate: NOW, transactionId: 'new', source: SOURCE, revoked: false };
  const { controller, event } = setup({ store: { purchase: () => purchase.promise } });
  await controller.ready();
  const press = controller.unlock();
  await new Promise(resolve => setImmediate(resolve));
  event({ ...transaction, revoked: true,
    source: kind === 'other source' ? FAKE_SOURCE : SOURCE,
    transactionId: kind === 'repurchase' ? 'old' : 'new',
    productId: kind === 'other product' ? TRIAL_PRODUCT : UNLOCK_PRODUCT,
  });
  await controller.ready();
  purchase.resolve({ outcome: 'purchased', transaction });
  expect(await press).toBe(true);
  expect(controller.access().kind).toBe('unlocked');
});

it.each([true, false])('matches the latest refund against a snapshot entitlement by transaction ID (same purchase %s, #795)', async same => {
  const item = { productId: UNLOCK_PRODUCT, purchaseDate: NOW, transactionId: 'new' };
  const refund = { ...item, source: SOURCE, revoked: true, transactionId: same ? 'new' : 'old' };
  const { controller } = setup({ snapshot: async () => ({
    ...EMPTY, owned: [item], revoked: [UNLOCK_PRODUCT], revokedTransactions: [refund],
  }) });
  await controller.ready();
  expect(controller.allowsSpeech()).toBe(!same);
});

it.each([true, false])('a check finishing after approval can revoke only that same transaction (%s, #795)', async same => {
  const check = Promise.withResolvers<StoreSnapshot>();
  let first = true;
  const { controller, event, saved } = setup({ snapshot: () => first ? Promise.resolve(EMPTY) : check.promise });
  await controller.ready();
  first = false;
  const refresh = controller.refresh();
  const grant = { productId: UNLOCK_PRODUCT, purchaseDate: NOW, transactionId: 'new', source: SOURCE, revoked: false };
  event(grant);
  check.resolve({ ...EMPTY, revoked: [UNLOCK_PRODUCT],
    revokedTransactions: [{ ...grant, transactionId: same ? 'new' : 'old', revoked: true }] });
  await refresh;
  await new Promise(resolve => setImmediate(resolve));
  expect(saved()?.record.unlocked).toBe(!same);
});

it.each([
  { order: 'before', active: false, expected: 'ended' },
  { order: 'during', active: false, expected: 'ended' },
  { order: 'during', active: true, expected: 'trial' },
])('applies an exact refund to an approval $order a live-only check with Trial $expected (#965)', async ({
  order, active, expected,
}) => {
  const grant = { productId: UNLOCK_PRODUCT, transactionId: 'current', source: SOURCE, purchaseDate: NOW, revoked: false };
  const check = Promise.withResolvers<StoreSnapshot>();
  let answer = Promise.resolve(EMPTY);
  const { controller, event, saved } = setup({ snapshot: () => answer });
  await controller.ready();
  if (order === 'before') event(grant);
  answer = check.promise;
  const refresh = controller.refresh();
  if (order === 'during') event(grant);
  const locks: string[] = [];
  controller.subscribe(() => {
    if (controller.settled() && !controller.allowsSpeech()) locks.push(controller.access().kind);
  });
  check.resolve({
    source: null, owned: [{ productId: TRIAL_PRODUCT, source: null, purchaseDate: active ? NOW : NOW - TRIAL_MS }],
    revoked: [UNLOCK_PRODUCT], revokedTransactions: [{ ...grant, revoked: true }],
  });
  await refresh;
  // A verified Unlock can release refresh() before the outstanding Trial read.
  await new Promise(resolve => setImmediate(resolve));
  expect(controller.access().kind).toBe(expected);
  expect(controller.canStartSpeech()).toBe(active);
  expect(locks).not.toContain('not-started');
  expect(saved()?.record).toEqual(EMPTY_RECORD);
  answer = Promise.resolve(EMPTY);
  await controller.refresh();
  expect(controller.canStartSpeech()).toBe(false);
});

it('keeps a Download authorized while reconciling a Trial refund and live-only Unlock (#965)', async () => {
  const trial = { productId: TRIAL_PRODUCT, transactionId: 'trial', source: SOURCE, purchaseDate: NOW, revoked: false };
  let answer: StoreSnapshot = { ...EMPTY, owned: [trial] };
  const { controller, saved } = setup({ snapshot: async () => answer });
  await controller.ready();
  const locks: string[] = [];
  controller.subscribe(() => {
    if (controller.settled() && !controller.allowsSpeech()) locks.push(controller.access().kind);
  });
  answer = {
    source: null, owned: [{ productId: UNLOCK_PRODUCT, source: null, purchaseDate: NOW }],
    revoked: [TRIAL_PRODUCT], revokedTransactions: [{ ...trial, revoked: true }],
  };
  await controller.refresh();
  expect(locks).toEqual([]);
  expect(controller.access().kind).toBe('unlocked');
  expect(saved()?.record).toEqual(EMPTY_RECORD);
});

it.each(['repurchase', 'other source'])('a live-only refund leaves a different approval intact (%s, #965)', async kind => {
  const grant = { productId: UNLOCK_PRODUCT, transactionId: 'current', source: SOURCE, purchaseDate: NOW, revoked: false };
  let answer = EMPTY;
  const { controller, event, saved } = setup({ snapshot: async () => answer });
  await controller.ready();
  answer = {
    source: null, owned: [{ productId: TRIAL_PRODUCT, source: null, purchaseDate: NOW - TRIAL_MS }],
    revoked: [UNLOCK_PRODUCT], revokedTransactions: [{ ...grant, revoked: true,
      transactionId: kind === 'repurchase' ? 'previous' : 'current',
      source: kind === 'other source' ? FAKE_SOURCE : SOURCE,
    }],
  };
  const refresh = controller.refresh();
  event(grant);
  await refresh;
  await new Promise(resolve => setImmediate(resolve));
  expect(controller.access().kind).toBe('unlocked');
  expect(saved()?.record.unlocked).toBe(true);
});

it.each(['matching', 'cached', 'repurchase', 'other source', 'reinstated'])(
  'reconciles a live-only refund before confirming a pending Unlock source (%s, #965)', async scenario => {
    const grant = { productId: UNLOCK_PRODUCT, transactionId: 'current', source: SOURCE, purchaseDate: NOW, revoked: false };
    const refund = { ...grant, revoked: true, transactionId: scenario === 'repurchase' ? 'previous' : grant.transactionId,
      source: scenario === 'other source' ? FAKE_SOURCE : SOURCE };
    let answer: StoreSnapshot = {
      source: null, owned: [{ productId: TRIAL_PRODUCT, source: null, purchaseDate: NOW - TRIAL_MS }],
      revoked: [UNLOCK_PRODUCT], revokedTransactions: [refund],
    };
    const cache = scenario === 'cached' ? purchaseCache(SOURCE, { ...EMPTY_RECORD, unlocked: true }) : undefined;
    const { controller, event, saved } = setup({ cache, snapshot: async () => answer });
    event(grant);
    await controller.ready();
    expect(controller.access().kind).toBe('ended');
    expect(saved()).toBe(cache ?? null);

    answer = scenario === 'reinstated' ? { ...EMPTY, owned: [grant] } : EMPTY;
    await controller.refresh();
    const unlocked = scenario !== 'matching' && scenario !== 'cached';
    expect(controller.canStartSpeech()).toBe(unlocked);
    expect(saved()?.record).toEqual({ ...EMPTY_RECORD, unlocked });
    answer = EMPTY;
    await controller.refresh();
    expect(controller.canStartSpeech()).toBe(unlocked);
  },
);

it('keeps a verified repurchase when an older approval awaits source confirmation during a live-only refund (#965, #977)', async () => {
  const current = { productId: UNLOCK_PRODUCT, transactionId: 'current', source: SOURCE, purchaseDate: NOW, revoked: false };
  const earlier = { ...current, transactionId: 'earlier', purchaseDate: NOW - 1000 };
  const trial = { productId: TRIAL_PRODUCT, source: null, purchaseDate: NOW - TRIAL_MS };
  let answer: StoreSnapshot = { ...EMPTY, owned: [current] };
  const { controller, event, saved } = setup({ snapshot: async () => answer });
  await controller.ready();
  answer = { source: null, owned: [trial], revoked: [] };
  await controller.refresh();
  expect(controller.canStartSpeech()).toBe(false);
  answer = { ...answer, revoked: [UNLOCK_PRODUCT], revokedTransactions: [{ ...earlier, revoked: true }] };
  event(earlier);
  await controller.ready();
  expect(controller.canStartSpeech()).toBe(false);
  answer = EMPTY;
  await controller.refresh();
  expect(controller.canStartSpeech()).toBe(true);
  expect(saved()?.record).toEqual({ ...EMPTY_RECORD, unlocked: true });
  event({ ...current, revoked: true });
  expect(controller.canStartSpeech()).toBe(false);
});

it.each([UNLOCK_PRODUCT, TRIAL_PRODUCT])('a late %s approval cannot undo its completed refund check (#949)', async productId => {
  const transaction = { productId, purchaseDate: NOW, transactionId: 'original', source: SOURCE, revoked: false };
  let answer: StoreSnapshot = { ...EMPTY, revoked: [productId], revokedTransactions: [{ ...transaction, revoked: true }] };
  const { controller, event, saved } = setup({ snapshot: async () => answer });
  await controller.ready();
  expect(controller.canStartSpeech()).toBe(false);

  answer = EMPTY;
  event(transaction);
  expect(controller.allowsSpeech()).toBe(false);
  await controller.ready();
  await controller.refresh();
  expect(controller.canStartSpeech()).toBe(false);
  expect(saved()?.record).toEqual(EMPTY_RECORD);

  event({ ...transaction, transactionId: 'repurchase' });
  expect(controller.canStartSpeech()).toBe(true);
});

it('confirms a previously refunded transaction when the store reports it as current again (#949)', async () => {
  const transaction = { productId: UNLOCK_PRODUCT, purchaseDate: NOW, transactionId: 'original', source: SOURCE, revoked: false };
  let answer = EMPTY;
  const { controller, event, saved } = setup({ snapshot: async () => answer });
  await controller.ready();
  event({ ...transaction, revoked: true });
  answer = { ...EMPTY, owned: [transaction] };
  event(transaction);
  expect(controller.canStartSpeech()).toBe(false);
  await controller.ready();
  expect(controller.canStartSpeech()).toBe(true);
  expect(saved()?.record.unlocked).toBe(true);
});

it('keeps approval independent of an identified refund in another source (#949)', async () => {
  const transaction = { productId: UNLOCK_PRODUCT, purchaseDate: NOW, transactionId: 'original', source: SOURCE, revoked: false };
  const { controller, event } = setup();
  await controller.ready();
  event({ ...transaction, source: FAKE_SOURCE, revoked: true });
  await controller.ready();
  event(transaction);
  expect(controller.canStartSpeech()).toBe(true);
});

it.each(['during', 'after'])('an earlier purchase refund arriving %s a repurchase check leaves the new Unlock intact (#818)', async order => {
  const check = Promise.withResolvers<StoreSnapshot>();
  let answer = Promise.resolve(EMPTY);
  const { controller, event, saved } = setup({ snapshot: () => answer });
  await controller.ready();
  answer = check.promise;
  const refresh = controller.refresh();
  const current = { productId: UNLOCK_PRODUCT, purchaseDate: NOW, transactionId: 'current' };
  const previous = { ...current, source: SOURCE, transactionId: 'previous', purchaseDate: NOW - 1000, revoked: true };
  if (order === 'during') event(previous);
  check.resolve({ ...EMPTY, owned: [current] });
  await refresh;
  if (order === 'after') event(previous);
  expect(controller.access().kind).toBe('unlocked');
  expect(saved()?.record.unlocked).toBe(true);
  answer = Promise.resolve(EMPTY);
  await controller.refresh();
  event(previous);
  expect(controller.canStartSpeech()).toBe(true);
  event({ ...current, source: SOURCE, revoked: true });
  expect(controller.canStartSpeech()).toBe(false);
  expect(saved()?.record.unlocked).toBe(false);
});

it.each(['after', 'during', 'pending source', 'checkout'])('retains the repurchase across an older approval and refund (%s, #977)', async order => {
  const current = { productId: UNLOCK_PRODUCT, purchaseDate: NOW, transactionId: 'current', source: SOURCE, revoked: false };
  const earlier = { ...current, transactionId: 'earlier', purchaseDate: NOW - 1000 };
  const checkout = Promise.withResolvers<StorePurchase>();
  let answer: StoreSnapshot = order === 'after' ? { ...EMPTY, owned: [current] } : EMPTY;
  const { controller, event, saved } = setup({ snapshot: async () => answer, store: { purchase: () => checkout.promise } });
  if (order === 'pending source') {
    event(current);
    event(earlier);
  } else {
    await controller.ready();
    if (order === 'checkout') {
      const press = controller.unlock();
      await new Promise(resolve => setImmediate(resolve));
      event(current);
      checkout.resolve({ outcome: 'purchased', transaction: earlier });
      expect(await press).toBe(true);
    } else {
      answer = { ...EMPTY, owned: [current] };
      if (order === 'during') void controller.refresh();
      event(earlier);
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  event({ ...earlier, revoked: true });
  await controller.ready();
  expect(controller.canStartSpeech()).toBe(true);
  expect(saved()?.record.unlocked).toBe(true);
  answer = EMPTY;
  await controller.refresh();
  expect(controller.canStartSpeech()).toBe(true);
  event({ ...current, revoked: true });
  expect(controller.canStartSpeech()).toBe(false);
  expect(saved()?.record.unlocked).toBe(false);
});

it('does not recheck an older refunded approval over a verified repurchase while offline (#977)', async () => {
  const current = { productId: UNLOCK_PRODUCT, purchaseDate: NOW, transactionId: 'current', source: SOURCE, revoked: false };
  const earlier = { ...current, transactionId: 'earlier', purchaseDate: NOW - 1000 };
  let offline = false;
  const { controller, event } = setup({ snapshot: async () => {
    if (offline) throw new Error('offline');
    return { ...EMPTY, owned: [current] };
  } });
  await controller.ready();
  offline = true;
  event({ ...earlier, revoked: true });
  event(earlier);
  await controller.ready();
  expect(controller.canStartSpeech()).toBe(true);
});

it('an approval retains its own identity only for its verified source (#818)', async () => {
  let answer = EMPTY;
  const { controller, event } = setup({ snapshot: async () => answer });
  await controller.ready();
  const current = { productId: UNLOCK_PRODUCT, purchaseDate: NOW, transactionId: 'current', source: SOURCE, revoked: false };
  const previous = { ...current, purchaseDate: NOW - 1000, transactionId: 'previous', revoked: true };
  event(current);
  event(previous);
  expect(controller.canStartSpeech()).toBe(true);
  answer = { ...EMPTY, source: FAKE_SOURCE, owned: [{ productId: UNLOCK_PRODUCT, purchaseDate: NOW }] };
  await controller.refresh();
  event({ ...previous, source: FAKE_SOURCE });
  expect(controller.canStartSpeech()).toBe(false);
});

it.each(['startup', 'recovery'])('retains a later purchase while confirming its source during %s (#818)', async order => {
  let unavailable = false;
  const { controller, event, saved } = setup({ snapshot: async () => {
    if (unavailable) throw new Error('offline');
    return EMPTY;
  } });
  const current = { productId: UNLOCK_PRODUCT, purchaseDate: NOW, transactionId: 'current', source: SOURCE, revoked: false };
  if (order === 'recovery') await controller.ready();
  event(current);
  if (order === 'recovery') {
    unavailable = true;
    await controller.refresh();
    unavailable = false;
  }
  event({ ...current, purchaseDate: NOW - 1000, transactionId: 'previous', revoked: true });
  expect(controller.canStartSpeech()).toBe(false);
  await controller.ready();
  expect(controller.canStartSpeech()).toBe(true);
  expect(saved()?.record.unlocked).toBe(true);
});

it('applies a same-source refund and does not apply a different-source refund', async () => {
  const { controller, event } = setup({ cache: purchaseCache(SOURCE, { unlocked: true, trialStartedAt: null }) });
  await controller.ready();
  event({ productId: UNLOCK_PRODUCT, purchaseDate: NOW, revoked: true, source: { ...SOURCE, appTransactionId: 'other' } });
  await controller.refresh();
  expect(controller.allowsSpeech()).toBe(true);
  event({ productId: UNLOCK_PRODUCT, purchaseDate: NOW, revoked: true, source: SOURCE });
  expect(controller.allowsSpeech()).toBe(false);
});

it('a refund discovered at launch clears only the verified source record', async () => {
  const { controller, saved } = setup({ cache: purchaseCache(SOURCE, { unlocked: true, trialStartedAt: null }),
    snapshot: async () => ({ ...EMPTY, revoked: [UNLOCK_PRODUCT] }) });
  await controller.ready();
  expect(controller.access()).toEqual({ kind: 'not-started' });
  expect(saved()?.record).toEqual(EMPTY_RECORD);
});

it('stopping a controller prevents its pending read from saving over the replacement controller', async () => {
  let answer!: (value: StoreSnapshot) => void;
  const { controller, saved } = setup({ snapshot: () => new Promise((resolve) => { answer = resolve; }) });
  controller.stop();
  answer({ ...EMPTY, owned: [{ productId: UNLOCK_PRODUCT, purchaseDate: NOW }] });
  await controller.ready();
  expect(saved()).toBeNull();
});

it('a new Play waits for a foreground source recheck instead of using the old identity', async () => {
  let answer!: (value: StoreSnapshot) => void;
  let reads = 0;
  const { controller } = setup({ cache: purchaseCache(SOURCE, { unlocked: true, trialStartedAt: null }),
    snapshot: () => ++reads === 1 ? Promise.resolve(EMPTY) : reads === 2
      ? new Promise((resolve) => { answer = resolve; }) : Promise.resolve({ ...EMPTY, source: null }) });
  await controller.ready();
  const checking = controller.refresh();
  expect(controller.canStartSpeech()).toBe(false);
  expect(controller.allowsSpeech()).toBe(true); // a Reading already allowed is not revoked mid-read
  let verdict: boolean | undefined;
  const press = controller.askForSpeech().then((yes) => { verdict = yes; });
  await Promise.resolve();
  await Promise.resolve();
  expect(verdict).toBeUndefined();
  answer({ ...EMPTY, source: null });
  await checking;
  await press;
  expect(verdict).toBe(false);
});

it('the device harness can independently exercise unavailable verification and Restore outcomes', async () => {
  const failed = fakeStateFor(FAKE_UNLOCKED, { verification: 'unavailable', restoreOutcome: 'failed' }, NOW)!;
  const fake = createFakeStore(failed, { now: () => NOW });
  await expect(fake.snapshot(PRODUCTS)).rejects.toThrow('verification');
  await expect(fake.sync()).rejects.toThrow('Restore failed');
  fake.set(fakeStateFor(failed, { verification: 'available', restoreOutcome: 'cancelled' }, NOW)!);
  expect((await fake.snapshot(PRODUCTS)).owned).toHaveLength(1);
  expect(await fake.sync()).toBe('cancelled');
  expect(fakeStateFor(failed, { verification: 'invented' }, NOW)).toBeNull();
  expect(fakeStateFor(failed, { restoreOutcome: 'invented' }, NOW)).toBeNull();
});

it('a fake store keeps test-only provenance and never pretends to be production', async () => {
  const fake = createFakeStore(FAKE_UNLOCKED, { now: () => NOW });
  expect((await fake.snapshot(PRODUCTS)).source).toEqual(FAKE_SOURCE);
  expect(FAKE_SOURCE.environment).toBe('xcode');
});
