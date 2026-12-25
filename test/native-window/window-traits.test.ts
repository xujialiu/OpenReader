import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({ os: 'ios', view: vi.fn(() => 'NativeWindowTraits') }));
vi.mock('expo', () => ({ requireNativeView: native.view, requireNativeModule: () => ({ isIOSAppOnMac: true }) }));
vi.mock('react-native', () => ({ Platform: { get OS() { return native.os; } } }));
beforeEach(() => {
  vi.resetModules();
  native.os = 'ios';
  native.view.mockClear();
});

describe('the window-trait observation boundary (#362)', () => {
  it('loads only the local native view and forwards the actual window event', async () => {
    const { WindowTraitsObserver, isIOSAppOnMac } = await import('../../modules/open-reader-window');
    expect(isIOSAppOnMac).toBe(true);
    const onVerticalBarChange = vi.fn();
    const element = WindowTraitsObserver({ onVerticalBarChange, watchPhoneEdge: true, pointerEvents: 'none' });
    expect(native.view).toHaveBeenCalledExactlyOnceWith('OpenReaderWindow');
    expect(element?.props.onVerticalBarChange).toBe(onVerticalBarChange);
    expect(element?.props.pointerEvents).toBe('none');
    expect(element?.props.watchPhoneEdge).toBe(true);
  });

  it('requires no Apple view on another platform', async () => {
    native.os = 'android';
    const { WindowTraitsObserver, isIOSAppOnMac } = await import('../../modules/open-reader-window');
    expect(isIOSAppOnMac).toBe(false);
    expect(WindowTraitsObserver({ onVerticalBarChange: vi.fn() })).toBeNull();
    expect(native.view).not.toHaveBeenCalled();
  });
});
