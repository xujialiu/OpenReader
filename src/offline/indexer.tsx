import { Reader, ReaderProvider, useReader } from '@epubjs-react-native/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { prepareEpubPublication } from '../app/epub-publication';
import { documentFile } from '../app/library';
import { useReaderFileSystem } from '../app/reader-file-system';
import { asDocumentId } from '../core/document';
import type { Block } from '../core/segmenter';
import { DEBUG_MODE } from '../debug/mode';
import { highlighterSource } from '../renderer/highlighter';
import { EMPTY_LOCATIONS } from '../renderer/reader-locations';
import { type NavPoint, sectionChapters } from './model';
import { failPreparation, finishPreparation, indexDocument, type PreparationRequest, planOf, preparationRequest, useDownloads } from './runtime';

const source = highlighterSource();

/** Remains mounted while the selected document is synthesized, but renders
 * another section only when the scheduler asks for selected text. */
export function DownloadIndexer() {
  useDownloads();
  const document = indexDocument();
  const size = useWindowDimensions();
  if (!document) return null;
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={{ position: 'absolute', left: -size.width * 2, top: 0, width: size.width, height: size.height, opacity: 0 }}>
    <ReaderProvider><Indexer key={document} document={document} request={preparationRequest()} /></ReaderProvider>
  </View>;
}
function Indexer({ document, request }: { document: string; request: PreparationRequest | null }) {
  const size = useWindowDimensions();
  const id = asDocumentId(document);
  const fileSystem = useReaderFileSystem('offline', id ?? undefined);
  const [packageUri, setPackageUri] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const { injectJavascript } = useReader();
  const latest = useRef(request);
  const [initialLocation] = useState(() => request ? planOf(document)?.sections?.[request.section]?.href : undefined);
  useEffect(() => { latest.current = request; }, [request]);
  const token = request?.token;
  useEffect(() => {
    if (!id || packageUri) return;
    let alive = true;
    void prepareEpubPublication(id, documentFile(id, 'epub')).then((uri) => { if (alive) setPackageUri(uri); }, (error) => {
      if (alive && token !== undefined) failPreparation(token, String(error));
    });
    return () => { alive = false; };
  }, [id, packageUri, token]);
  useEffect(() => {
    if (!request || !packageUri) return;
    const timer = setTimeout(() => failPreparation(request.token, 'Chapter preparation timed out. Continue to try again.'), 60_000);
    if (ready) injectJavascript(`window.openreaderOfflineSection(${request.section}, ${JSON.stringify(request.points)}, ${request.token}); true;`);
    return () => clearTimeout(timer);
  }, [request, ready, packageUri, injectJavascript]);
  const receive = useCallback((event: unknown) => {
    const message = event as { type: string; token: number; index: number; blocks: Block[]; points: NavPoint[]; language: string; detail: string };
    if (message.type === 'openreader:document') { setReady(true); return; }
    if (message.type === 'openreader:offline-error') { failPreparation(message.token, message.detail); return; }
    if (message.type !== 'openreader:offline-section') return;
    try { finishPreparation(message.token, sectionChapters(message.index, message.blocks, message.points, message.language, latest.current?.locatePreparedText)); }
    catch (error) { failPreparation(message.token, String(error)); }
  }, []);
  if (!packageUri) return null;
  return <Reader src={packageUri} fileSystem={() => fileSystem} width={size.width} height={size.height}
    manager="default" flow="scrolled-doc" initialLocations={EMPTY_LOCATIONS} initialLocation={initialLocation} injectedJavascript={source} onWebViewMessage={receive}
    onDisplayError={(error) => { if (latest.current) failPreparation(latest.current.token, error); }}
    renderLoadingFileComponent={() => null} renderOpeningBookComponent={() => null}
    // Safari's Web Inspector reaches this WebView in Debug Mode (ADR 0054).
    webviewDebuggingEnabled={DEBUG_MODE} />;
}
