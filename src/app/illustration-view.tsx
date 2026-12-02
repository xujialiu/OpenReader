import { useMemo, useRef } from 'react';
import { Modal, StyleSheet } from 'react-native';
import WebView from 'react-native-webview';
import { DEBUG_MODE } from '../debug/mode';
import { hlog, useHarnessCommands } from './walkthrough-harness';
import { illustrationScript } from './illustration-page';

export interface OpenIllustration {
  page: string;
  root: string;
  src: string;
}

export function IllustrationView({ image, onClose }: { image: OpenIllustration; onClose(): void }) {
  const source = useMemo(() => ({ uri: image.page }), [image.page]);
  const script = useMemo(() => illustrationScript(image.src), [image.src]);
  const view = useRef<WebView<unknown>>(null);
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
  });
  return (
    <Modal visible animationType="fade" presentationStyle="fullScreen" onRequestClose={onClose}
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape-left', 'landscape-right']}>
      <WebView<unknown> ref={view} webviewDebuggingEnabled={DEBUG_MODE} source={source} style={styles.page} allowingReadAccessToURL={image.root}
        originWhitelist={['file://*']} injectedJavaScript={script} bounces={false}
        automaticallyAdjustContentInsets={false} contentInsetAdjustmentBehavior="never"
        onShouldStartLoadWithRequest={request => request.url === image.page}
        onError={onClose} onContentProcessDidTerminate={onClose}
        onMessage={event => {
          const value = event.nativeEvent.data;
          if (value === 'close') onClose();
          else if (DEBUG_MODE && value.startsWith('geometry ')) hlog('illustration ' + value.slice(0, 300));
        }} />
    </Modal>
  );
}

const styles = StyleSheet.create({ page: { flex: 1, backgroundColor: 'black' } });
