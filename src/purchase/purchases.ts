import { withTimeout } from '../core/timeout';
import { accessOf, speaks, type Access } from './access';
import { applyFacts, purchaseCache, type PendingFacts, type PurchaseCache } from './cache';
import { PRODUCTS, TRIAL_PRODUCT, UNLOCK_PRODUCT } from './products';
import { applyTransaction, EMPTY_RECORD, mergeRecord, sameRecord, type PurchaseRecord } from './record';
import { parseSource, sameSource, type PurchaseSource, type Store, type StoreEntitlement, type StoreProduct, type StorePurchase, type StoreTransaction } from './store';

/**
 * How the person is asked (#148, ADR 0075): the phone's own alert in the app
 * (`src/app/purchase-alert.ts`), a scripted one in a test. The words are
 * `src/app/purchase.ts`'s.
 */
export interface PurchaseAsker {
  /** Whether a question can be put now: only with the app in front, never from the Lock Screen. */
  canAsk(): boolean;
  /** Before the Trial: its length, what stops when it ends, and the price after it (Guideline 3.1.1). */
  trial(price: string): Promise<'start' | 'not-now'>;
  /** After the Trial, without the Unlock. */
  ended(price: string): Promise<'unlock' | 'restore' | 'not-now'>;
  /** No product loads: the App Store is out of reach, or this build's bundle ID sells nothing. */
  unavailable(reason?: 'verification'): Promise<void>;
  /** Restore finished, and the Unlock is still not owned. */
  nothingToRestore(): Promise<void>;
}

export interface PurchaseDeps {
  /** `PURCHASE_LOCK`, handed in so a test can have either. */
  lockOn: boolean;
  store: Store;
  /**
   * Only source-bound versioned records can supply a fallback, and 1.0.0 (7)'s
   * unscoped Unlock once for a production source (#316). Otherwise an unscoped
   * record loads as null.
   */
  record: { load(source?: PurchaseSource): PurchaseCache | null; save(record: PurchaseCache, recovered: readonly PendingFacts[]): void };
  ask: PurchaseAsker;
  now(): number;
  log(line: string): void;
  /** How long the products are waited for before the App Store counts as out of reach. */
  productTimeoutMs?: number;
  verificationTimeoutMs?: number;
}

/**
 * The Trial and the Unlock, as the rest of the app asks about them (#148,
 * ADR 0075; CONTEXT.md).
 *
 * - `allowsSpeech` answers at once, from what is known now, and asks nothing:
 *   for the download scheduler, which may not raise an alert.
 * - `askForSpeech` is the gate in front of a press of Play or a download the
 *   person starts or resumes. It answers true at once when the app may speak.
 *   Otherwise it puts one question (the Trial, or its end, or the App Store out
 *   of reach), makes the purchase the person chose, and answers whether the app
 *   may speak now. Foreground callers share one question; a locked remote
 *   caller is refused immediately, even while that question is open.
 * - `startTrial`, `unlock` and `restore` are the Settings rows.
 *
 * What is owned comes from verified StoreKit reads at startup, on foreground
 * entry and after Restore, and from verified purchase results and updates.
 * A kept fallback is used only after the read identifies a matching source.
 */
export interface Purchases {
  start(): void;
  /** Waits for startup and any source recheck already in progress. */
  ready(): Promise<void>;
  /** Recheck on foreground entry or an explicit retry; no purchase or sign-in is initiated. */
  refresh(): Promise<void>;
  /** Whether a lock is conclusive, including the Trial check after an Unlock refund. */
  settled(): boolean;
  /** How long the running Trial has left, by this controller's clock; null outside a Trial. */
  trialLeft(): number | null;
  access(): Access;
  allowsSpeech(): boolean;
  /** A new intent must wait for any source recheck; already-authorized work need not. */
  canStartSpeech(): boolean;
  /** The Unlock's price in the person's currency, once the products have loaded. */
  price(): string | null;
  /** Whether product loading or purchase verification is unavailable. */
  unavailable(): boolean;
  askForSpeech(): Promise<boolean>;
  startTrial(): Promise<boolean>;
  unlock(): Promise<boolean>;
  restore(): Promise<boolean>;
  subscribe(listener: () => void): () => void;
  stop(): void;
}

const DEFAULT_PRODUCT_TIMEOUT_MS = 15_000;

function revokedBy(item: StoreEntitlement, refunds: readonly StoreTransaction[], snapshotSource: PurchaseSource | null = null): boolean {
  // A different product can make the whole snapshot live-only without changing this transaction's source (#879).
  const { source = snapshotSource } = item;
  return refunds.some(refund => refund.productId === item.productId && refund.revoked
    && (sameSource(source, refund.source) || (!source && !refund.source && !!item.transactionId))
    && (item.transactionId ? item.transactionId === refund.transactionId : item.purchaseDate === refund.purchaseDate));
}

/** Both the approval and refund of a replaced purchase can arrive late (#818, #977). */
function isEarlierPurchase(update: StoreTransaction, current?: StoreEntitlement): boolean {
  return !!current?.transactionId && !!update.transactionId
    && current.transactionId !== update.transactionId && update.purchaseDate < current.purchaseDate;
}

export function createPurchases(deps: PurchaseDeps): Purchases {
  const { store, ask, log } = deps;
  // A refused startup read leaves the backup unknown. Retry inside verification,
  // where another refusal can settle as unavailable without replacing the file.
  let cached: PurchaseCache | null | undefined;
  let savePending = false;
  // Facts verified while the full backup is unreadable. An omitted product
  // must not replace the other half of an as-yet unread record (#548).
  const pendingFacts: PendingFacts[] = [];
  if (deps.lockOn) {
    try {
      cached = deps.record.load();
    } catch (problem) {
      log(`purchase backup could not be read at startup: ${String(problem)}`);
    }
  }
  let record: PurchaseRecord = EMPTY_RECORD;
  let source: PurchaseSource | null = null;
  // Keep transaction identities for each verified source, even across a read
  // outage or a return to that source (#1094). They never grant access alone.
  const livePurchases = new Map<string, StoreEntitlement>();
  function purchaseKey(origin: PurchaseSource, product: string): string {
    return JSON.stringify([origin.environment, origin.appTransactionId, product]);
  }
  function knownPurchase(transaction: StoreTransaction): StoreEntitlement | undefined {
    const origin = parseSource(transaction.source);
    return origin ? livePurchases.get(purchaseKey(origin, transaction.productId)) : undefined;
  }
  // A listener can deliver a transaction after a snapshot has already seen
  // its refund (#949). Keep only identified conflicts, never in the backup.
  let observedRefunds: StoreTransaction[] = [];
  function noteRefund(transaction: StoreTransaction): void {
    if (transaction.revoked && transaction.source && transaction.transactionId && !revokedBy(transaction, observedRefunds))
      observedRefunds.push(transaction);
  }
  let verificationFailure: 'unknown' | 'trial-only' | null = null;
  let revision = 0;
  let stopped = false;
  // Overlapping snapshots share a completion signal. Only the current revision
  // can release callers waiting for the purchase state.
  let checking: Promise<void> | null = null;
  const awaitingSource: StoreTransaction[] = [];
  // A verified Unlock can release callers before the read returns its Trial.
  let updatesDuringRead: Map<string, StoreTransaction> | null = null;
  let finishChecking: (() => void) | null = null;
  let products: StoreProduct[] | null = null;
  let failedProducts = false;
  let loading: Promise<StoreProduct[] | null> | null = null;
  // A result can arrive after its own refund. Keep the evidence only during checkout.
  let checkoutRefunds: StoreTransaction[] | null = null;
  let asking: Promise<boolean> | null = null;
  let started = false;
  let stopListening: (() => void) | null = null;
  let read = !deps.lockOn;
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of [...listeners]) listener(); };

  function access(): Access {
    const current = accessOf({ lockOn: deps.lockOn, unlocked: !verificationFailure && record.unlocked,
      trialStartedAt: record.trialStartedAt, now: deps.now() });
    if (!verificationFailure || (verificationFailure === 'trial-only' && current.kind === 'trial')) return current;
    return { kind: 'unavailable' };
  }

  function trackPurchases(origin: PurchaseSource, next: PurchaseRecord, verified: readonly StoreEntitlement[],
    reported: readonly string[] = PRODUCTS): void {
    for (const item of verified) livePurchases.set(purchaseKey(origin, item.productId), item);
    // During a read outage the unreported half of the record is unknown.
    if (reported.includes(UNLOCK_PRODUCT) && !next.unlocked) livePurchases.delete(purchaseKey(origin, UNLOCK_PRODUCT));
    if (reported.includes(TRIAL_PRODUCT) && next.trialStartedAt === null) livePurchases.delete(purchaseKey(origin, TRIAL_PRODUCT));
    observedRefunds = observedRefunds.filter(refund => {
      const current = livePurchases.get(purchaseKey(origin, refund.productId));
      return !current?.transactionId || !revokedBy(current, [refund], origin);
    });
  }

  function rememberForRecovery(nextSource: PurchaseSource, live: PurchaseRecord,
    verified: readonly StoreEntitlement[], revoked: readonly string[]): void {
    const reported = [...verified.map(item => item.productId), ...revoked];
    if (!reported.length) return;
    trackPurchases(nextSource, live, verified, reported);
    let facts = pendingFacts.find(entry => sameSource(entry.source, nextSource));
    if (!facts) {
      facts = { source: nextSource };
      pendingFacts.push(facts);
    }
    if (reported.includes(UNLOCK_PRODUCT)) facts.unlocked = live.unlocked;
    if (reported.includes(TRIAL_PRODUCT)) facts.trialStartedAt = live.trialStartedAt;
  }

  // A verified refund can retire a known transaction even when its source
  // isn't current. It cannot select that source or revoke a repurchase (#1120).
  function rememberExactRefund(refund: StoreTransaction): boolean {
    if (!refund.source || !refund.revoked) return false;
    const current = knownPurchase(refund);
    if (!current?.transactionId || !revokedBy(current, [refund], refund.source)) return false;
    rememberForRecovery(refund.source, EMPTY_RECORD, [], [refund.productId]);
    return true;
  }

  function prior(nextSource: PurchaseSource | null): PurchaseRecord {
    if (sameSource(source, nextSource)) return record;
    const kept = nextSource ? deps.record.load(nextSource) : null;
    const previous = kept && sameSource(kept.source, nextSource) ? kept.record : EMPTY_RECORD;
    return nextSource ? recover(nextSource, previous) : previous;
  }

  function recover(nextSource: PurchaseSource, previous: PurchaseRecord): PurchaseRecord {
    const index = pendingFacts.findIndex(entry => sameSource(entry.source, nextSource));
    if (index < 0) return previous;
    const [facts] = pendingFacts.splice(index, 1);
    return applyFacts(previous, facts);
  }

  function keepBackup(next: PurchaseRecord, nextSource: PurchaseSource, verified: readonly StoreEntitlement[] = []): void {
    trackPurchases(nextSource, next, verified);
    if (savePending || pendingFacts.length || !cached || !sameSource(cached.source, nextSource) || !sameRecord(cached.record, next)) {
      cached = purchaseCache(nextSource, next);
      try {
        deps.record.save(cached, pendingFacts);
        pendingFacts.length = 0;
        savePending = false;
      } catch (problem) {
        // Keep the verified result live. Even an identical next verification
        // must retry this backup, including a refund (#543).
        savePending = true;
        log(`purchase backup could not be written: ${String(problem)}`);
      }
    }
  }

  function keep(next: PurchaseRecord, nextSource: PurchaseSource | null, verified: readonly StoreEntitlement[] = []): void {
    const changed = verificationFailure !== null || !sameRecord(next, record) || !sameSource(source, nextSource);
    record = next;
    source = nextSource;
    verificationFailure = null;
    if (nextSource) keepBackup(next, nextSource, verified);
    // A source identifier is not a diagnostic; it never enters the Debug Log.
    if (changed) {
      log(`owned: unlocked ${next.unlocked}, trial began ${next.trialStartedAt === null ? 'never' : new Date(next.trialStartedAt).toISOString()}`);
      notify();
    }
  }

  function unavailable(): void {
    // An older failed check cannot invalidate a live Trial received during it.
    // Restore still lacks an answer about the Unlock (#460, #545).
    const trial = updatesDuringRead?.get(TRIAL_PRODUCT);
    verificationFailure = trial && !trial.revoked && sameSource(source, trial.source) ? 'trial-only' : 'unknown';
    notify();
  }

  async function readSnapshot(turn: number): Promise<void> {
    try {
      const answer = await withTimeout(store.snapshot(PRODUCTS), deps.verificationTimeoutMs ?? DEFAULT_PRODUCT_TIMEOUT_MS,
        () => new Error('Purchase verification did not respond.'));
      if (stopped || turn !== revision) return;
      const nextSource = parseSource(answer.source);
      const refunds = answer.revokedTransactions ?? [];
      checkoutRefunds?.push(...refunds);
      refunds.forEach(noteRefund);
      // A live-only check leaves approvals awaiting their source (#546).
      // Keep an exact refund in their place until that source is confirmed.
      if (!nextSource) for (const refund of refunds) {
        const pending = awaitingSource.findIndex(item => item.transactionId && revokedBy(item, [refund]));
        if (pending >= 0) awaitingSource[pending] = refund;
      }
      // A live-only reply cannot supply a fallback, but its identified
      // refund can still revoke an exact transaction we already hold (#965).
      if (!nextSource && refunds.length) {
        let matched = false;
        for (const refund of refunds) {
          if (!rememberExactRefund(refund)) continue;
          if (sameSource(source, refund.source)) updatesDuringRead?.delete(refund.productId);
          matched = true;
        }
        if (matched && cached) {
          // Save the other sources' refunds too, without selecting a new source.
          const remaining = recover(cached.source, cached.record);
          if (source && !sameRecord(remaining, cached.record)) {
            // The other live product may still allow a Download to continue.
            beginChecking();
            read = false;
            keep(remaining, source);
          } else keepBackup(remaining, cached.source);
        }
      }
      const owned = answer.owned.filter(item => PRODUCTS.some(id => id === item.productId)
        && Number.isFinite(item.purchaseDate) && !revokedBy(item, refunds, nextSource));
      const unlock = updatesDuringRead?.get(UNLOCK_PRODUCT);
      if (unlock && !sameSource(source, nextSource)) {
        // A newer approval or a conflicting source wins. After a refund, an
        // independent live-only Trial can still settle this session (#1102).
        if (!unlock.revoked || nextSource || updatesDuringRead?.has(TRIAL_PRODUCT) ||
            (answer.liveOnlySource && !sameSource(source, answer.liveOnlySource))) return;
        const independent = owned.filter(item => item.productId === TRIAL_PRODUCT
          ? !item.source || sameSource(source, item.source)
          : sameSource(source, item.source ?? null) && isEarlierPurchase(unlock, item));
        if (independent.length) keep(mergeRecord(EMPTY_RECORD, independent, []), null);
        return;
      }
      // Only a verified source resolves pending events. A failed or unscoped
      // check must leave them available for the next retry (#546).
      const earlier = nextSource
        ? awaitingSource.splice(0).filter(transaction => sameSource(nextSource, transaction.source))
        : [];
      function reconcile(previous: PurchaseRecord): PurchaseRecord {
        let known = previous;
        for (const transaction of earlier) known = applyTransaction(known, transaction);
        return mergeRecord(known, owned, answer.revoked);
      }
      if (cached === undefined) {
        try {
          cached = deps.record.load();
          // The file may recover on a live-only check. Save only established
          // facts, before an app restart can bring back a refunded product.
          if (!nextSource && cached && pendingFacts.length) keepBackup(recover(cached.source, cached.record), cached.source);
        } catch (problem) {
          // A verified live entitlement can still authorize this session. The
          // full source record must be readable before any backup is replaced.
          const live = reconcile(EMPTY_RECORD);
          if (nextSource) rememberForRecovery(nextSource, live, [...earlier, ...owned], answer.revoked);
          if (!speaks(accessOf({ ...live, lockOn: true, now: deps.now() }))) throw problem;
          keep(live, null);
          return;
        }
      }
      // A verified live entitlement can authorize this run even if no app identity
      // is available. Nothing from such an unscoped read is persisted or inherited.
      if (!nextSource && !owned.length && (awaitingSource.length || pendingFacts.length || cached ||
          record.unlocked || record.trialStartedAt !== null)) return unavailable();
      let next = reconcile(prior(nextSource));
      const verified = [...earlier, ...owned];
      // Each intervening transaction supersedes only its own product (#460, #535).
      for (const update of updatesDuringRead?.values() ?? []) {
        // A later refund of this exact transaction also supersedes the approval.
        if (isEarlierPurchase(update, owned.find(item => item.productId === update.productId))) continue;
        if (sameSource(nextSource, update.source) && !revokedBy(update, refunds)) {
          next = applyTransaction(next, update);
          verified.push(update);
        }
      }
      keep(next, nextSource, verified);
    } catch (problem) {
      if (stopped || turn !== revision || updatesDuringRead?.has(UNLOCK_PRODUCT)) return;
      log(`purchases could not be verified; the kept record is unchanged: ${String(problem)}`);
      return unavailable();
    } finally {
      if (turn === revision) updatesDuringRead = null;
    }
  }

  function settleVerification(turn: number): void {
    if (turn !== revision || stopped || !checking) return;
    read = true;
    finishChecking?.();
    finishChecking = null;
    checking = null;
    notify();
  }

  async function waitForVerification(): Promise<void> {
    while (checking) await checking;
  }

  function beginChecking(): void {
    checking ??= new Promise<void>(resolve => { finishChecking = resolve; });
  }

  async function refresh(): Promise<boolean> {
    if (stopped) return false;
    if (!deps.lockOn) return true;
    beginChecking();
    const turn = ++revision;
    updatesDuringRead = new Map();
    notify();
    void readSnapshot(turn).then(() => settleVerification(turn));
    await waitForVerification();
    return !stopped && !verificationFailure;
  }

  const canStartSpeech = () => !deps.lockOn || read && checking === null && speaks(access());

  function bought(transaction: StoreTransaction): void {
    const nextSource = parseSource(transaction.source);
    if (!sameSource(source, nextSource)) {
      updatesDuringRead = null;
      awaitingSource.length = 0;
    }
    const turn = updatesDuringRead ? revision : ++revision;
    try {
      updatesDuringRead?.set(transaction.productId, transaction);
      if (updatesDuringRead && transaction.productId === UNLOCK_PRODUCT && transaction.revoked) {
        // Gate new presses immediately, but don't pause Downloads on a partial
        // lock. The pending snapshot can still supply an active Trial.
        beginChecking();
        read = false;
      }
      keep(applyTransaction(prior(nextSource), transaction), nextSource, [transaction]);
    } catch (problem) {
      log(`transaction could not be reconciled with the kept record: ${String(problem)}`);
      unavailable();
    }
    // After a refund we still need the Trial to decide whether speech can start.
    if (updatesDuringRead && (transaction.productId === TRIAL_PRODUCT || transaction.revoked)) return;
    settleVerification(turn);
  }

  const hasTrial = (loaded: StoreProduct[] | null) => loaded?.some(product => product.id === TRIAL_PRODUCT);

  /** An Unlock is usable on its own. Retry a missing Trial when it is needed (#970). */
  function loadProducts(needTrial = false): Promise<StoreProduct[] | null> {
    if (products && (!needTrial || hasTrial(products))) return Promise.resolve(products);
    if (loading) return loading;
    const timeout = deps.productTimeoutMs ?? DEFAULT_PRODUCT_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    loading = Promise.race([
      store.products(PRODUCTS),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer in ${timeout} ms`)), timeout); }),
    ]).then((loaded) => {
      if (!loaded.some((product) => product.id === UNLOCK_PRODUCT))
        throw new Error(`the App Store has ${loaded.length ? loaded.map((product) => product.id).join(', ') : 'none of the products'}`);
      products = loaded;
      failedProducts = !hasTrial(loaded);
      log(`products: ${loaded.map((product) => `${product.id} ${product.displayPrice}`).join(', ')}`);
      return loaded;
    }).catch((problem: unknown) => {
      failedProducts = true;
      log(`products did not load: ${String(problem)}`);
      return null;
    }).finally(() => {
      clearTimeout(timer);
      loading = null;
      notify();
    });
    return loading;
  }

  const unlockPrice = (loaded: StoreProduct[] | null) => loaded?.find((product) => product.id === UNLOCK_PRODUCT)?.displayPrice ?? null;

  /** The purchase the person chose. Rejected, it says the App Store could not be reached. */
  async function buy(id: string): Promise<boolean> {
    let result: StorePurchase;
    const refunds: StoreTransaction[] = [];
    checkoutRefunds = refunds;
    try {
      result = await store.purchase(id);
      if (result.outcome === 'purchased' && (result.transaction.productId !== id || result.transaction.revoked ||
          !Number.isFinite(result.transaction.purchaseDate))) throw new Error('The purchase could not be verified.');
    } catch (problem) {
      if (stopped) return false;
      log(`purchase of ${id} failed: ${String(problem)}`);
      await ask.unavailable();
      return false;
    } finally {
      checkoutRefunds = null;
    }
    if (stopped) return false;
    log(`purchase of ${id}: ${result.outcome}`);
    if (result.outcome !== 'purchased') return false;
    if (revokedBy(result.transaction, refunds) ||
        (sameSource(source, result.transaction.source) && isEarlierPurchase(result.transaction, knownPurchase(result.transaction)))) return canStartSpeech();
    bought(result.transaction);
    return speaks(access());
  }

  /**
   * Restore Purchase. When the App Store has answered and the Unlock is still
   * not owned, the person is told there was nothing to restore (decision of
   * 2026-10-09). Only an explicit cancellation is silent; another failure
   * says the App Store could not be reached (#164).
   */
  async function restoring(): Promise<boolean> {
    if (stopped || !ask.canAsk()) return false;
    try {
      if (await store.sync() === 'cancelled') return speaks(access());
    } catch (problem) {
      if (stopped) return false;
      log(`restore did not finish: ${String(problem)}`);
      await ask.unavailable();
      return speaks(access());
    }
    if (!(await refresh())) {
      if (!stopped) await ask.unavailable('verification');
      return false;
    }
    log(`restored: ${access().kind}`);
    if (!record.unlocked) await ask.nothingToRestore();
    return speaks(access());
  }

  async function question(): Promise<boolean> {
    if (!ask.canAsk()) {
      log('locked, and not asked away from the screen');
      return false;
    }
    if (verificationFailure && !(await refresh())) {
      if (!stopped && ask.canAsk()) await ask.unavailable('verification');
      return false;
    }
    if (speaks(access())) return true;
    const loaded = await loadProducts(access().kind === 'not-started');
    const price = unlockPrice(loaded);
    await waitForVerification();
    if (stopped) return false;
    const now = access();
    if (speaks(now)) return true;
    if (!ask.canAsk()) return false;
    if (now.kind === 'unavailable') {
      await ask.unavailable('verification');
      return false;
    }
    if (!price || (now.kind === 'not-started' && !hasTrial(loaded))) {
      await ask.unavailable();
      return false;
    }
    if (now.kind === 'not-started') {
      if ((await ask.trial(price)) !== 'start') return false;
    } else {
      const choice = await ask.ended(price);
      if (choice === 'restore') return restoring();
      if (choice !== 'unlock') return false;
    }

    // The alert can outlive an approval or a foreground recheck (#542).
    // Its answer applies only to the product the person was offered.
    await waitForVerification();
    if (stopped) return false;
    const latest = access();
    if (speaks(latest)) return true;
    if (!ask.canAsk()) return false;
    if (latest.kind === 'unavailable' || cached === undefined) {
      await ask.unavailable('verification');
      return false;
    }
    if (latest.kind !== now.kind) return false;
    return buy(now.kind === 'not-started' ? TRIAL_PRODUCT : UNLOCK_PRODUCT);
  }

  /** One question at a time, shared by every caller while it is open. */
  function once(run: () => Promise<boolean>): Promise<boolean> {
    if (asking) return asking;
    asking = run().catch((problem: unknown) => {
      log(`the question failed: ${String(problem)}`);
      return false;
    }).finally(() => { asking = null; });
    return asking;
  }

  return {
    start() {
      if (started || !deps.lockOn) return;
      started = true;
      stopped = false;
      stopListening = store.listen((transaction) => {
        if (stopped || !PRODUCTS.some((id) => id === transaction.productId)) return;
        log(`transaction: ${transaction.productId} ${transaction.revoked ? 'revoked' : 'owned'}`);
        if (transaction.revoked) {
          checkoutRefunds?.push(transaction);
          noteRefund(transaction);
        }
        const incoming = parseSource(transaction.source);
        const selected = sameSource(source, incoming);
        if (isEarlierPurchase(transaction, knownPurchase(transaction))) {
          if (!selected || verificationFailure === 'unknown') void refresh();
          return;
        }
        if (!transaction.revoked && transaction.transactionId && revokedBy(transaction, observedRefunds)) {
          // An older approval cannot undo a refund. A current entitlement
          // can confirm that the store has reinstated this transaction.
          void refresh();
          return;
        }
        if (verificationFailure !== 'unknown' && selected) bought(transaction);
        else {
          if (rememberExactRefund(transaction) && cached) {
            const remaining = recover(cached.source, cached.record);
            if (sameSource(source, cached.source)) record = remaining;
            keepBackup(remaining, cached.source);
          }
          // The event alone must never select a source, including at launch.
          if (incoming) {
            const index = awaitingSource.findIndex(item => item.productId === transaction.productId && sameSource(item.source, incoming));
            if (index < 0) awaitingSource.push(transaction);
            else if (!isEarlierPurchase(transaction, awaitingSource[index])) awaitingSource[index] = transaction;
          }
          void refresh();
        }
      });
      void refresh();
      void loadProducts();
    },
    ready: waitForVerification,
    refresh: async () => { await refresh(); },
    settled: () => read,
    trialLeft() {
      const now = access();
      return now.kind === 'trial' ? now.endsAt - deps.now() : null;
    },
    access,
    allowsSpeech: () => speaks(access()),
    canStartSpeech,
    price: () => unlockPrice(products),
    unavailable: () => failedProducts || verificationFailure !== null,
    async askForSpeech() {
      if (!deps.lockOn) return true;
      // A remote press never waits for verification or for a foreground question.
      if (!ask.canAsk() && !canStartSpeech()) return false;
      await waitForVerification();
      if (stopped) return false;
      if (!speaks(access())) {
        // A locked remote press must not wait on an unanswered foreground alert (#163).
        if (!ask.canAsk() || !(await once(question))) return false;
      }
      // The store sheet or alert may have overlapped another source check.
      // A successful purchase alone does not settle a new speech intent (#801).
      while (checking) await checking;
      return !stopped && canStartSpeech();
    },
    async startTrial() {
      if (!deps.lockOn) return true;
      await waitForVerification();
      if (stopped) return false;
      if (access().kind !== 'not-started') return speaks(access());
      return once(question);
    },
    unlock() {
      return once(async () => {
        const price = unlockPrice(await loadProducts());
        await waitForVerification();
        if (stopped) return false;
        const state = access().kind;
        if (state === 'unlocked' || state === 'off') return true;
        if (!ask.canAsk()) return false;
        if (!read || cached === undefined || verificationFailure || state === 'unavailable') {
          await ask.unavailable('verification');
          return false;
        }
        if (!price) {
          await ask.unavailable();
          return false;
        }
        return buy(UNLOCK_PRODUCT);
      });
    },
    restore: () => once(restoring),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    stop() {
      stopped = true;
      finishChecking?.();
      finishChecking = null;
      checking = null;
      awaitingSource.length = 0;
      updatesDuringRead = null;
      ++revision;
      stopListening?.();
      stopListening = null;
      listeners.clear();
    },
  };
}
