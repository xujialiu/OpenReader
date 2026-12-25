import { requireNativeModule, requireNativeView } from 'expo';
import { createElement } from 'react';
import { type NativeSyntheticEvent, Platform, type ViewProps } from 'react-native';

export type VerticalBarEdge = 'none' | 'leading' | 'trailing';
export type PhoneLandscapeEdge = 'left' | 'right';
export interface WindowTraits {
  edge: VerticalBarEdge;
  phoneLandscapeEdge?: PhoneLandscapeEdge | null;
}

/** The iPad app can run on a Mac without being a Mac Catalyst build. */
export const isIOSAppOnMac = Platform.OS === 'ios' &&
  requireNativeModule<{ isIOSAppOnMac: boolean }>('OpenReaderWindow').isIOSAppOnMac;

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
