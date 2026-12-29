import { createElement, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Player, type PlayerProps } from '../../src/app/player';
import { DEFAULT_SETTINGS } from '../../src/app/settings';

const dimensions = vi.hoisted(() => ({ width: 390, height: 844, fontScale: 1, scale: 3 }));
const insets = vi.hoisted(() => ({ top: 0, right: 0, bottom: 34, left: 0 }));
vi.mock('react-native', () => ({
  View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 0.5, absoluteFill: {} },
  useWindowDimensions: () => dimensions,
}));
vi.mock('@expo/ui/swift-ui', () => {
  const host = (name: string) => function Native({ children, ...props }: Record<string, unknown> & { children?: ReactNode }) {
    return createElement(name, props, children);
  };
  return { Host: host('Host'), Group: host('Group'), RNHostView: host('RNHostView'),
    Popover: Object.assign(host('Popover'), { Trigger: host('Trigger'), Content: host('Content') }) };
});
vi.mock('@expo/ui/swift-ui/modifiers', () => ({ frame: (value: unknown) => ({ frame: value }) }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => insets }));
vi.mock('../../src/playback', () => import('../../src/playback/rate'));
vi.mock('../../src/app/controls', () => ({
  INK: {}, useBorders: () => ({ line: 'grey' }), useAccent: () => ({ following: 'orange' }),
}));
vi.mock('../../src/app/icon', () => ({ Icon: 'Icon' }));
vi.mock('../../src/app/loading-spinner', () => ({ LoadingSpinner: 'LoadingSpinner' }));
vi.mock('../../src/app/reading-button', () => ({ ReadingButton: 'ReadingButton', READING_BUTTON_PLACE: {} }));
vi.mock('../../src/app/sleep-timer-button', () => ({ SleepTimerButton: 'SleepTimerButton' }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
beforeEach(() => {
  Object.assign(dimensions, { width: 390, height: 844, fontScale: 1 });
  Object.assign(insets, { top: 0, right: 0, bottom: 34, left: 0 });
});

async function player(overrides: Partial<PlayerProps> = {}) {
  const props: PlayerProps = {
    settings: DEFAULT_SETTINGS, playing: false, collapsed: false, enabled: true,
    voiceInUse: null, notes: [], following: true, barHeight: 0,
    onCollapsed: vi.fn(), onPlay: vi.fn(), onPause: vi.fn(), onSkip: vi.fn(), onRate: vi.fn(),
    onContents: vi.fn(), onVoices: vi.fn(), onReturn: vi.fn(), onHeight: vi.fn(), onOpenHeight: vi.fn(),
    tapLock: false, onTapLock: vi.fn(), sleep: { choice: null, left: 0, since: null, expired: false }, chapterOffered: true, onSleep: vi.fn(),
    ...overrides,
  };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(createElement(Player, props)); });
  const bubble = () => view.root.findAll((node) => String(node.type) === 'Popover')[0];
  return {
    root: () => view.root,
    open: () => bubble().props.isPresented,
    toggle: () => act(async () => view.root.findAll((node) => String(node.type) === 'Pressable' &&
      String(node.props.accessibilityLabel).startsWith('Playback speed,'))[0].props.onPress()),
    dismiss: () => act(async () => bubble().props.onIsPresentedChange(false)),
    update: (next: Partial<typeof dimensions>, changed: Partial<PlayerProps> = {}) => act(async () => {
      Object.assign(dimensions, next);
      Object.assign(props, changed);
      view.update(createElement(Player, { ...props }));
    }),
    unmount: () => act(async () => view.unmount()),
  };
}

describe('the capped Player measures its own width (#319)', () => {
  it('splits crowded controls inside its cap, even with space outside in a wide window', async () => {
    const p = await player();
    const transportLabels = () => {
      const row = p.root().findAll((node) => String(node.type) === 'View' && node.props.style?.flexDirection === 'row')
        .find((node) => node.findAll((child) => String(child.type) === 'Pressable' && child.props.accessibilityLabel === 'Next sentence').length > 0);
      if (!row) throw new Error('No transport row');
      return row.findAll((node) => String(node.type) === 'Pressable').map((node) => node.props.accessibilityLabel);
    };
    expect(transportLabels()).toContain('Contents'); // unchanged 390-pt phone
    await p.update({ width: 1200, fontScale: 3.571 });
    expect(transportLabels()).not.toContain('Contents'); // 600-pt cap, not 1200
    // The card: 600 points, not the window less its margins (#325).
    expect(p.root().findAll((node) => String(node.type) === 'View').some((node) =>
      [node.props.style].flat().some((style) => style?.width === 600))).toBe(true);
    await p.update({ width: 390, fontScale: 1 });
    expect(transportLabels()).toContain('Contents');
    await p.unmount();
  });
});

describe('the speed trigger keeps its full reserved touch area (#348)', () => {
  it.each([{ width: 390, fontScale: 1, right: 0 }, { width: 466, fontScale: 1, right: 84 },
    { width: 466, fontScale: 2.65, right: 84 }])('does not inset the Player-owned Host again at %j', async ({ right, ...size }) => {
    Object.assign(dimensions, size);
    insets.right = right;
    const p = await player();
    try {
      const trigger = p.root().find((node) => String(node.type) === 'Pressable'
        && String(node.props.accessibilityLabel).startsWith('Playback speed,'));
      let host = trigger.parent;
      while (host && String(host.type) !== 'Host') host = host.parent;
      if (!host) throw new Error('The speed trigger has no native Host');
      // Structural guard only: native real-edge taps verify the actual target.
      // The Player already avoids system controls and places the whole card.
      expect(host.props.ignoreSafeArea).toBe('container');
      expect(host.props.style.height).toBeGreaterThanOrEqual(44);
      expect(host.props.style.width).toBeGreaterThanOrEqual(44);
    } finally { await p.unmount(); }
  });
});

describe('a held playback speed control (#841)', () => {
  it.each(['dismiss', 'resize', 'park'] as const)('ends the hold on %s before a delayed release', async exit => {
    vi.useFakeTimers();
    const onRate = vi.fn();
    const p = await player({ playing: true, settings: { ...DEFAULT_SETTINGS, rate: 1.5 }, onRate });
    try {
      await p.toggle();
      const faster = () => p.root().findByProps({ accessibilityLabel: 'Faster' }).props;
      await act(async () => faster().onPressIn());
      expect(onRate).toHaveBeenCalledExactlyOnceWith(1.55);
      await p.update({}, { settings: { ...DEFAULT_SETTINGS, rate: 1.55 } });
      if (exit === 'dismiss') await p.dismiss();
      else if (exit === 'resize') await p.update({ height: 800 });
      else await p.update({}, { shown: false });
      expect.soft(p.open()).toBe(false);
      onRate.mockClear();
      await act(async () => { vi.advanceTimersByTime(1000); });
      expect(onRate).not.toHaveBeenCalled();
      if (exit === 'park') await p.update({}, { shown: true });
      expect(p.open()).toBe(false);
      await p.toggle();
      await act(async () => { vi.advanceTimersByTime(1000); });
      expect(onRate).not.toHaveBeenCalled();
      await act(async () => { faster().onPressIn(); faster().onPressOut(); });
      expect(onRate).toHaveBeenCalledExactlyOnceWith(1.60);
    } finally {
      await p.unmount();
      vi.useRealTimers();
    }
  });

  it.each([
    ['Faster', 'Slower', 1.55, 1.45],
    ['Slower', 'Faster', 1.45, 1.55],
  ] as const)('keeps a hold after a delayed %s release from the opposite tap (#1008)', async (tap, hold, first, next) => {
    vi.useFakeTimers();
    const onRate = vi.fn();
    const p = await player({ settings: { ...DEFAULT_SETTINGS, rate: 1.5 }, onRate });
    const button = (label: string) => p.root().findByProps({ accessibilityLabel: label }).props;
    try {
      await p.toggle();
      await act(async () => button(tap).onPressIn());
      await p.update({}, { settings: { ...DEFAULT_SETTINGS, rate: first } });
      await act(async () => { vi.advanceTimersByTime(100); button(hold).onPressIn(); });
      await p.update({}, { settings: { ...DEFAULT_SETTINGS, rate: 1.5 } });
      // Pressability delays a short tap's release until 130 ms after press-in.
      await act(async () => { vi.advanceTimersByTime(30); button(tap).onPressOut(); });
      await act(async () => { vi.advanceTimersByTime(440); });
      expect(onRate.mock.calls).toEqual([[first], [1.5], [next]]);
      await act(async () => { button(hold).onPressOut(); vi.advanceTimersByTime(1000); });
      expect(onRate).toHaveBeenCalledTimes(3);
    } finally {
      await p.unmount();
      vi.useRealTimers();
    }
  });

  it('repeats while held, then stops on release or dismissal during repeat', async () => {
    vi.useFakeTimers();
    const onRate = vi.fn();
    const p = await player({ settings: { ...DEFAULT_SETTINGS, rate: 1.5 }, onRate });
    try {
      await p.toggle();
      const slower = () => p.root().findByProps({ accessibilityLabel: 'Slower' }).props;
      for (const end of ['release', 'dismiss']) {
        onRate.mockClear();
        await act(async () => { slower().onPressIn(); vi.advanceTimersByTime(470); });
        expect(onRate).toHaveBeenCalledTimes(2);
        if (end === 'release') await act(async () => slower().onPressOut());
        else await p.dismiss();
        await act(async () => { vi.advanceTimersByTime(1000); });
        expect(onRate).toHaveBeenCalledTimes(2);
      }
    } finally {
      await p.unmount();
      vi.useRealTimers();
    }
  });
});

describe('player speed popover geometry (#124)', () => {
  it.each([[0, 84], [84, 0], [20, 44]])('opens toward the Player interior with left=%s right=%s (#346)', async (left, right) => {
    Object.assign(insets, { left, right });
    const p = await player();
    try {
      await p.toggle();
      const bubble = p.root().findAll((node) => String(node.type) === 'Popover')[0];
      expect(bubble.props).toMatchObject({ attachmentAnchor: 'leading', arrowEdge: 'trailing' });
      // At large text size its width is limited by the usable area, not the
      // full display behind the system rail. Native placement is tested on iOS.
      await p.update({ fontScale: 3.571 });
      const content = p.root().find((node) => String(node.type) === 'View' && node.props.accessibilityLabel === 'Playback speed');
      expect(Object.assign({}, ...content.props.style).width).toBe('100%');
      const size = p.root().findAll((node) => String(node.type) === 'Group')[0].props.modifiers[0].frame;
      expect(size).toEqual({ minWidth: 0, idealWidth: 390 - left - right - 48, maxWidth: 390 - left - right - 48 });
    } finally { await p.unmount(); }
  });

  it('lets the native popover constrain the content width instead of overflowing it at large text (#346)', async () => {
    insets.right = 84;
    const p = await player();
    try {
      await p.update({ width: 466, fontScale: 2.65 });
      const content = p.root().findAll((node) => String(node.type) === 'Content')[0];
      const host = content.findAll((node) => String(node.type) === 'RNHostView')[0];
      expect(host.props.matchContents).toEqual({ vertical: true });
      const body = host.find((node) => String(node.type) === 'View' && node.props.accessibilityLabel === 'Playback speed');
      expect(Object.assign({}, ...body.props.style).width).toBe('100%');
      const preferred = content.findAll((node) => String(node.type) === 'Group')[0].props.modifiers[0].frame;
      expect(preferred).toEqual({ minWidth: 0, idealWidth: 302, maxWidth: 302 });
    } finally { await p.unmount(); }
  });

  it('sizes the landscape bubble to the available safe width and closes it on resize', async () => {
    Object.assign(dimensions, { width: 568, height: 320, fontScale: 3.571 });
    Object.assign(insets, { left: 52, right: 52 });
    const p = await player({ phoneLandscape: true });
    try {
      // At the largest text size the label asks for a 361-point bubble.
      const group = () => p.root().find(node => String(node.type) === 'Group');
      expect(group().props.modifiers[0].frame.idealWidth).toBe(361);
      await p.toggle();
      expect(p.open()).toBe(true);
      await p.update({ width: 560 });
      expect(p.open()).toBe(false);
      await p.toggle();
      await p.update({});
      expect(p.open()).toBe(true);
    } finally { await p.unmount(); }
  });

  it('keeps the ordinary phone popover above its existing trigger', async () => {
    const p = await player();
    try {
      const bubble = p.root().findAll((node) => String(node.type) === 'Popover')[0];
      expect(bubble.props).toMatchObject({ attachmentAnchor: 'top', arrowEdge: 'bottom' });
    } finally { await p.unmount(); }
  });
  it('closes when system side space changes or switches sides without a window resize (#346)', async () => {
    const p = await player();
    try {
      await p.toggle();
      insets.right = 84;
      await p.update({});
      expect(p.open()).toBe(false);
      await p.toggle();
      Object.assign(insets, { left: 84, right: 0 });
      await p.update({});
      expect(p.open()).toBe(false);
      await p.toggle();
      await p.update({});
      expect(p.open()).toBe(true);
    } finally { await p.unmount(); }
  });
  it('opens, stays open on unchanged dimensions, and closes via the native dismissal', async () => {
    const p = await player();
    expect(p.open()).toBe(false);
    await p.toggle();
    expect(p.open()).toBe(true);
    await p.update({});
    expect(p.open()).toBe(true);
    await p.dismiss();
    expect(p.open()).toBe(false);
    await p.toggle();
    expect(p.open()).toBe(true);
    await p.toggle();
    expect(p.open()).toBe(false);
    await p.unmount();
  });
  it.each([{ fontScale: 2 }, { width: 320 }, { height: 800 }])('closes on %j, stays closed on returning, and can reopen', async (next) => {
    const p = await player();
    await p.toggle();
    await p.update(next);
    expect(p.open()).toBe(false);
    await p.update({ width: 390, fontScale: 1 });
    expect(p.open()).toBe(false);
    await p.toggle();
    expect(p.open()).toBe(true);
    await p.unmount();
  });
  it('closes for a wide-window resize even when the capped Player width stays the same (#319)', async () => {
    const p = await player();
    await p.update({ width: 1000 });
    await p.toggle();
    await p.update({ width: 1200 });
    expect(p.open()).toBe(false);
    await p.unmount();
  });
});
