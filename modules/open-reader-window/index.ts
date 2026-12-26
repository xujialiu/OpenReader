import { requireNativeModule, requireNativeView } from 'expo';
import { createElement } from 'react';
import { findNodeHandle, type NativeSyntheticEvent, Platform, type TextInputInstance, type ViewProps } from 'react-native';

export type VerticalBarEdge = 'none' | 'leading' | 'trailing';
export type PhoneLandscapeEdge = 'left' | 'right';
export interface WindowTraits {
  edge: VerticalBarEdge;
  phoneLandscapeEdge?: PhoneLandscapeEdge | null;
}

const nativeWindow = Platform.OS === 'ios'
  ? requireNativeModule<{ isIOSAppOnMac: boolean; revealNoteCaret(tag: number): Promise<void> }>('OpenReaderWindow')
  : null;

export function revealNoteCaret(input: TextInputInstance): void {
  if (!nativeWindow) return;
  const tag = findNodeHandle(input);
  if (typeof tag === 'number') void nativeWindow.revealNoteCaret(tag);
}

/** The iPad app can run on a Mac without being a Mac Catalyst build. */
export const isIOSAppOnMac = nativeWindow?.isIOSAppOnMac ?? false;

interface WindowTraitsProps extends ViewProps {
  /** Subscribe this view to the ordinary iPhone camera edge wherever it is mounted. */
  watchPhoneEdge?: boolean;
  onVerticalBarChange(event: NativeSyntheticEvent<WindowTraits>): void;
}

const NativeObserver = Platform.OS === 'ios'
  ? requireNativeView<WindowTraitsProps>('OpenReaderWindow')
  : null;

/** Reports the hosting window's public trait, not a guessed device or fold state. */
export function WindowTraitsObserver(props: WindowTraitsProps) {
  return NativeObserver ? createElement(NativeObserver, props) : null;
}
