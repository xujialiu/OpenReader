/**
 * The Trial and the Unlock as the app asks about them (#148, ADR 0075;
 * CONTEXT.md), and the words they are put in.
 *
 * The rule is `src/purchase/purchases.ts`. This file holds the one controller
 * the shell configures as the app starts (`purchase-setup.ts`), so that the
 * Reading, the downloads and Settings ask the same one, and the words, which
 * stay platform-free like `consent.ts` so that a test reaches all of them. The
 * alert itself is `purchase-alert.ts`.
 *
 * Until the shell has configured it, a build with the lock lets nothing speak
 * and asks nothing, as the consent gate does; a build without the lock speaks.
 *
 * Nothing here, nor anywhere in the app, names a free way to get read-aloud:
 * not TestFlight, not building from source (Guidelines 2.2 and 2.3.1(a), DPLA
 * 7.4; ADR 0075).
 */
import { daysLeft, type Access } from '../purchase/access';
import { PURCHASE_LOCK } from '../purchase/mode';
import type { Purchases } from '../purchase/purchases';

/** Before the Trial, in the words the owner approved on 2026-10-09: its length, what stops, and the price (Guideline 3.1.1). */
export function trialQuestion(price: string): { title: string; message: string; start: string; notNow: string } {
  return {
    title: 'Read Aloud Free for 30 Days',
    message: `After 30 days, reading aloud and offline narration need a one-time purchase of ${price}. Reading documents stays free.`,
    start: 'Start Free Trial',
    notNow: 'Not Now',
  };
}

/** After the Trial, without the Unlock, in the words the owner approved on 2026-10-09. */
export function endedQuestion(price: string): { title: string; message: string; unlock: string; restore: string; notNow: string } {
  return {
    title: 'Your Free Trial Has Ended',
    message: `Unlock reading aloud and offline narration for good with a one-time purchase of ${price}.`,
    unlock: `Unlock for ${price}`,
    restore: 'Restore Purchase',
    notNow: 'Not Now',
  };
}

/** No product loads: offline, the App Store down, or a bundle ID with nothing to sell (decision of 2026-10-09). */
export const UNAVAILABLE = { title: 'Purchases Unavailable', message: "The App Store can't be reached right now.", ok: 'OK' } as const;

/** An unavailable source must not be presented as an expired Trial or a lost purchase (#162). */
export const VERIFICATION_UNAVAILABLE = { title: 'Purchases Unavailable', message: 'Your purchase could not be verified. Try again or restore your purchase.', ok: 'OK' } as const;

/** Restore finished and found no Unlock for this Apple Account (decision of 2026-10-09). */
export const NOTHING_TO_RESTORE = { title: 'No Purchase Found', message: "There's no purchase to restore for this Apple Account.", ok: 'OK' } as const;

/** The Settings row's label, and the title of the page it opens (the owner's wording, 2026-10-09). */
export const PURCHASE = 'Purchase';
export const CHECKING_PURCHASES = 'Checking purchases…';

/**
 * What the Purchase row says on its right: the days left, that the Trial has
 * ended, or that the Unlock is owned. Nothing before the Trial, which has no
 * state yet to report, and no row at all without the lock.
 */
export function purchaseValue(access: Access | null, now: number): string | undefined {
  if (!access) return undefined;
  if (access.kind === 'trial') {
    const left = daysLeft(access.endsAt, now);
    return `${left} ${left === 1 ? 'day' : 'days'} left`;
  }
  if (access.kind === 'ended') return 'Trial ended';
  if (access.kind === 'unlocked') return 'Unlocked';
  if (access.kind === 'unavailable') return 'Unavailable';
  return undefined;
}

let current: Purchases | null = null;
let detach: (() => void) | null = null;
const listeners = new Set<() => void>();
const notify = () => { for (const listener of [...listeners]) listener(); };

/** The one controller, set as the app starts and replaced only by the Debug harness (`purchase-setup.ts`). */
export function configurePurchases(next: Purchases | null): void {
  detach?.();
  detach = null;
  current?.stop();
  current = next;
  if (next) {
    detach = next.subscribe(notify);
    next.start();
  }
  notify();
}

/**
 * What the rest of the app calls. `allowsSpeech` asks nothing and answers at
 * once; `askForSpeech` is the gate in front of a press (`purchases.ts`).
 */
export const purchases = {
  allowsSpeech: (): boolean => (current ? current.allowsSpeech() : !PURCHASE_LOCK),
  canStartSpeech: (): boolean => (current ? current.canStartSpeech() : !PURCHASE_LOCK),
  /** Settles once what is owned has first been read; at once while nothing is configured. */
  ready: (): Promise<void> => current?.ready() ?? Promise.resolve(),
  /**
   * Whether what is owned has been read, so that "locked" is known. Before
   * then a download is held back but never paused for the lock (#148).
   * Unconfigured, a build without the lock is settled, and one with it is not.
   */
  settled: (): boolean => (current ? current.settled() : !PURCHASE_LOCK),
  /** How long the running Trial has left, in milliseconds; null outside a Trial. */
  trialLeft: (): number | null => current?.trialLeft() ?? null,
  askForSpeech: (): Promise<boolean> => (current ? current.askForSpeech() : Promise.resolve(!PURCHASE_LOCK)),
  access: (): Access | null => (current ? current.access() : PURCHASE_LOCK ? null : { kind: 'off' }),
  price: (): string | null => current?.price() ?? null,
  unavailable: (): boolean => current?.unavailable() ?? false,
  startTrial: (): Promise<boolean> => current?.startTrial() ?? Promise.resolve(!PURCHASE_LOCK),
  unlock: (): Promise<boolean> => current?.unlock() ?? Promise.resolve(!PURCHASE_LOCK),
  restore: (): Promise<boolean> => current?.restore() ?? Promise.resolve(!PURCHASE_LOCK),
  /** Told of every change: something bought, restored or revoked, the products loaded or not. */
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};
