import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Alert, Modal, Pressable, type PressableInstance, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import WebView from 'react-native-webview';
import { DEBUG_MODE } from '../debug/mode';
import { hlog, useHarnessCommands } from './walkthrough-harness';
import { Icon } from './icon';
import type { IllustrationAction } from './illustration-actions';
import { illustrationPngScript, illustrationScript } from './illustration-page';

export interface OpenIllustration {
  page: string;
  root: string;
  src: string;
  background: string;
}

export function IllustrationView({ image, onClose }: { image: OpenIllustration; onClose(): void }) {
  const source = useMemo(() => ({ uri: image.page }), [image.page]);
  const script = useMemo(() => illustrationScript(image.src, image.background), [image.src, image.background]);
  const view = useRef<WebView<unknown>>(null);
  const shareButton = useRef<PressableInstance>(null);
  const insets = useSafeAreaInsets();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<IllustrationAction | null>(null);
  const working = useRef(false);
  const open = useRef(true);
  const sequence = useRef(0);
  const pending = useRef<{ id: number; finish(png: string): void } | null>(null);
  const reset = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const retire = useCallback(() => {
    open.current = false;
    pending.current?.finish('');
    clearTimeout(reset.current);
  }, []);
  useLayoutEffect(() => {
    open.current = true;
    return retire;
  }, [retire]);

  function close() {
    if (!open.current) return;
    // Preparation can finish before the parent unmounts this viewer (#827).
    retire();
    onClose();
  }

  function renderPng(uri: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const id = ++sequence.current;
      function finish(png: string) {
        clearTimeout(timeout);
        pending.current = null;
        if (png) resolve(png);
        else reject(new Error('The picture could not be prepared.'));
      }
      const timeout = setTimeout(() => finish(''), 30000);
      pending.current = { id, finish };
      view.current?.injectJavaScript(illustrationPngScript(uri, id));
    });
  }

  // Rotation or a window resize can move the button while the picture is prepared.
  function shareAnchor() {
    const bounds = shareButton.current?.getBoundingClientRect();
    if (!bounds || !bounds.width || !bounds.height) return undefined;
    const { x, y, width, height } = bounds;
    return { x, y, width, height };
  }

  async function operate(action: IllustrationAction) {
    if (working.current || !ready) return;
    working.current = true;
    setBusy(true);
    setChecked(null);
    clearTimeout(reset.current);
    try {
      const { actOnIllustration } = await import('./illustration-actions');
      if (!open.current) return;
      await actOnIllustration(action, image.src, renderPng, () => open.current, shareAnchor);
      if (action !== 'share' && open.current) {
        setChecked(action);
        AccessibilityInfo.announceForAccessibility(action === 'save' ? 'Saved' : 'Copied');
        reset.current = setTimeout(() => setChecked(null), 1400);
      }
    } catch (error) {
      if (open.current) Alert.alert('Could not ' + action + ' illustration',
        error instanceof Error && error.message.startsWith('Allow OpenReader') ? error.message : 'Please try again.');
    } finally {
      working.current = false;
      if (open.current) setBusy(false);
    }
  }

  // WALKTHROUGH-HARNESS: a pinch request alone cannot establish the resulting zoom.
  useHarnessCommands(command => {
    if (command.do !== 'illustrationstate') return;
    view.current?.injectJavaScript(`(function () {
      const v = window.visualViewport, img = document.querySelector('img');
      window.ReactNativeWebView.postMessage('geometry ' + JSON.stringify({
        scale: v.scale, x: v.pageLeft, y: v.pageTop, width: v.width, height: v.height,
        imageWidth: img?.naturalWidth, imageHeight: img?.naturalHeight
      }));
    })(); true;`);
  }, 'illustration', () => ready);
  return (
    <Modal visible animationType="fade" presentationStyle="fullScreen" onRequestClose={close}
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}>
      <WebView<unknown> ref={view} webviewDebuggingEnabled={DEBUG_MODE} source={source} style={styles.page} allowingReadAccessToURL={image.root}
        originWhitelist={['file://*']} injectedJavaScript={script} bounces={false}
        automaticallyAdjustContentInsets={false} contentInsetAdjustmentBehavior="never"
        onShouldStartLoadWithRequest={request => request.url === image.page}
        onError={close} onContentProcessDidTerminate={close}
        onMessage={event => {
          const value = event.nativeEvent.data;
          if (value === 'close') close();
          else if (value === 'ready') setReady(true);
          else if (pending.current && value.startsWith('png ' + pending.current.id + ' ')) {
            pending.current.finish(value.slice(value.indexOf(' ', 4) + 1));
          } else if (DEBUG_MODE && value.startsWith('geometry ')) hlog('illustration ' + value.slice(0, 300));
        }} />
      <View style={[styles.actions, { bottom: insets.bottom + 12, right: insets.right + 16 }]}>
        {(['share', 'save', 'copy'] as const).map(action => (
          <Pressable key={action} ref={action === 'share' ? shareButton : undefined}
            accessibilityRole="button" accessibilityLabel={{ share: 'Share illustration', save: 'Save illustration', copy: 'Copy illustration' }[action]}
            disabled={!ready || busy} onPress={() => { void operate(action); }}
            style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
            <Icon name={checked === action ? 'check' : action === 'save' ? 'download' : action}
              size={23} color="white" strokeWidth={2.1} />
          </Pressable>
        ))}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: 'black' },
  actions: { position: 'absolute', flexDirection: 'row', gap: 12 },
  button: { width: 44, height: 44, borderRadius: 22, backgroundColor: '#323232', alignItems: 'center', justifyContent: 'center' },
  pressed: { backgroundColor: '#555' },
});
