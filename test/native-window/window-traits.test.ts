import type { TextInputInstance } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  os: 'ios', view: vi.fn(() => 'NativeWindowTraits'), tag: vi.fn<() => number | undefined>(), reveal: vi.fn(),
}));
vi.mock('expo', () => ({ requireNativeView: native.view, requireNativeModule: () => ({ isIOSAppOnMac: true, revealNoteCaret: native.reveal }) }));
vi.mock('react-native', () => ({ findNodeHandle: native.tag, Platform: { get OS() { return native.os; } } }));
beforeEach(() => {
  vi.resetModules();
  native.os = 'ios';
  native.view.mockClear();
  native.tag.mockReset();
  native.reveal.mockClear();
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

  it('sends the mounted Note field tag to the iOS caret command', async () => {
    const { revealNoteCaret } = await import('../../modules/open-reader-window');
    const input = {} as TextInputInstance;
    native.tag.mockReturnValueOnce(43);
    revealNoteCaret(input);
    expect(native.tag).toHaveBeenCalledWith(input);
    revealNoteCaret(input); // detached
    expect(native.reveal).toHaveBeenCalledExactlyOnceWith(43);
  });

  it('requires no Apple view on another platform', async () => {
    native.os = 'android';
    const { WindowTraitsObserver, isIOSAppOnMac } = await import('../../modules/open-reader-window');
    expect(isIOSAppOnMac).toBe(false);
    const { revealNoteCaret } = await import('../../modules/open-reader-window');
    revealNoteCaret({} as TextInputInstance);
    expect(native.tag).not.toHaveBeenCalled();
    expect(WindowTraitsObserver({ onVerticalBarChange: vi.fn() })).toBeNull();
    expect(native.view).not.toHaveBeenCalled();
  });
});
