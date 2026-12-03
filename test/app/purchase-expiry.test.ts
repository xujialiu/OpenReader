import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { configurePurchases, purchaseValue } from '../../src/app/purchase';
import { usePurchases } from '../../src/app/use-purchases';
import { createFakeStore, FAKE_UNLOCKED } from '../../src/purchase/fake-store';
import { DAY_MS, TRIAL_MS } from '../../src/purchase/products';
import { createPurchases } from '../../src/purchase/purchases';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('updates an open Settings row at each remaining-day boundary and expiry (#466)', async () => {
  vi.useFakeTimers();
  const now = Date.UTC(2026, 10, 1);
  vi.setSystemTime(now);
  const trialStartedAt = now - TRIAL_MS + DAY_MS + 1000;
  const store = createFakeStore({ ...FAKE_UNLOCKED, unlocked: false, trialStartedAt }, { now: Date.now });
  const controller = createPurchases({
    lockOn: true, store, record: { load: () => null, save() {} }, now: Date.now, log() {},
    ask: { canAsk: () => true, trial: async () => 'not-now', ended: async () => 'not-now', unavailable: async () => {}, nothingToRestore: async () => {} },
  });
  function Row() {
    const { access, now } = usePurchases();
    return createElement('row', {}, purchaseValue(access, now));
  }
  let page: ReactTestRenderer | undefined;
  const value = () => page!.root.findByType('row' as never).props.children;
  try {
    configurePurchases(controller);
    await controller.ready();
    await act(async () => { page = create(createElement(Row)); });
    expect(value()).toBe('2 days left');
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(value()).toBe('1 day left');
    await act(async () => { await vi.advanceTimersByTimeAsync(DAY_MS); });
    expect(value()).toBe('Trial ended');
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await act(async () => { page?.unmount(); });
    configurePurchases(null);
    vi.useRealTimers();
  }
});
