import { useEffect, useReducer } from 'react';
import { daysLeft } from '../purchase/access';
import { DAY_MS } from '../purchase/products';
import { purchases } from './purchase';

const readClock = () => ({ now: Date.now() });

/** Refresh Settings on store notifications, foreground verification and Trial day boundaries. */
export function usePurchases() {
  const [{ now }, redraw] = useReducer(readClock, undefined, readClock);
  useEffect(() => {
    const unsubscribe = purchases.subscribe(redraw);
    redraw(); // Catch a verification that completed between render and subscription.
    return unsubscribe;
  }, []);
  const access = purchases.access();
  const endsAt = access?.kind === 'trial' ? access.endsAt : null;
  useEffect(() => {
    if (endsAt === null) return;
    const nextBoundary = endsAt - (daysLeft(endsAt, now) - 1) * DAY_MS;
    const delay = Math.min(DAY_MS, Math.max(0, nextBoundary - Date.now()));
    const timer = setTimeout(redraw, delay);
    return () => clearTimeout(timer);
  }, [endsAt, now]);
  return { access, price: purchases.price(), unavailable: purchases.unavailable(), checking: !purchases.settled(), now };
}
