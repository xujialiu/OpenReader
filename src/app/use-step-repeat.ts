import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { AppState } from 'react-native';

/** Hold cadence, not step size, accelerates. Ordinary presses commit on release,
 * so a gesture cancelled before the hold threshold changes nothing. */
export function useStepRepeat<T extends number>(value: T, step: (value: T, direction: 1 | -1) => T | null,
  onStep: (edit: (previous: T) => T) => void, repeat: boolean, active: boolean) {
  const latest = useRef({ value, step, onStep, active, stepped: false });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef<1 | -1 | null>(null);
  const repeated = useRef(false);
  const stop = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    held.current = null;
  }, []);
  useLayoutEffect(() => {
    latest.current = { value, step, onStep, active, stepped: false };
    if (!active) stop();
  }, [value, step, onStep, active, stop]);
  useEffect(() => {
    if (!repeat) return;
    const subscription = AppState.addEventListener('change', (state) => { if (state !== 'active') stop(); });
    return () => { stop(); subscription.remove(); };
  }, [repeat, stop]);

  // The first press steps the value on screen, even if storage recovers
  // during that edit (#427). Later presses before the next render build on
  // the last successful edit rather than counting speculative steps (#1076).
  const advance = (direction: 1 | -1) => {
    const now = latest.current;
    if (!now.active) return null;
    const next = now.step(now.value, direction);
    if (next === null) return null;
    const first = !now.stepped;
    now.stepped = true;
    now.onStep(previous => first ? next : now.step(previous, direction) ?? previous);
    return next;
  };

  return (direction: 1 | -1) => ({
    onPressIn: repeat ? () => {
      stop();
      held.current = direction;
      repeated.current = false;
      const began = Date.now();
      const tick = () => {
        timer.current = null;
        const next = advance(direction);
        if (next === null) return;
        repeated.current = true;
        if (latest.current.step(next, direction) !== null) timer.current = setTimeout(tick, Date.now() - began < 1200 ? 200 : 75);
      };
      if (latest.current.active) timer.current = setTimeout(tick, 400);
    } : undefined,
    // Pressability can deliver the opposite button's delayed release after this hold starts.
    onPressOut: repeat ? () => { if (held.current === direction) stop(); } : undefined,
    onPress: () => {
      if (!repeat || !repeated.current) advance(direction);
    },
  });
}
