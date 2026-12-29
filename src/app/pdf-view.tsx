import { requireNativeView } from 'expo';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type Ref } from 'react';
import { Button, View, type NativeSyntheticEvent, type ViewProps } from 'react-native';
import type { DocumentId } from '../core/document';
import { debugLog, shortId } from '../debug/debug-log';
import { DEBUG_MODE } from '../debug/mode';
import type { PdfLayout, PdfSource } from '../core/document/pdf';
import type { PdfEvent, PdfInsets, PdfReader, PdfViewHandle } from '../renderer/pdf-reader';
import { loadPdf, openPdfPageWriter, readPdfPage } from './pdf';
import { nativePdf } from './pdf-native';

type NativePdfEvent = PdfEvent & { tappedAtMs?: number };

interface PdfProps extends ViewProps {
  uri: string;
  measureOpeningTiles?: boolean;
  initialPage: number;
  initialInsets: PdfInsets;
  ref: Ref<PdfViewHandle>;
  onPdfEvent(event: NativeSyntheticEvent<NativePdfEvent | {
    kind: 'openingTiles'; page: number; pages?: number[]; images?: number; complete: boolean;
    lastImageAtMs?: number; dragAtMs: number;
  } | { kind: 'openingMovement'; deltaY: number; movedAtMs: number }>): void;
}

const NativePage = requireNativeView<PdfProps>('OpenReaderPdf');

interface Props {
  id: DocumentId;
  hasPosition?: boolean;
  uri: string;
  reader: PdfReader;
  receive(message: unknown): void;
  opened(language: string): void;
  ready(layout: PdfLayout): void;
  original?(source: PdfSource): void;
  onPage(page: number): void;
  onSkip(pages: number[]): void;
  error(reason: string): void;
}

export default function PdfView({ id, uri, hasPosition, reader, receive, opened, ready, original, onPage, onSkip, error }: Props) {
  const view = useRef<PdfViewHandle>(null);
  const [localPage] = useState(() => readPdfPage(id));
  // The native prop applies on first layout and whenever either bar changes.
  const insets = useSyncExternalStore(reader.subscribeInsets, reader.getInsets);
  const openingPage = useRef<number | null>(null);
  const installed = useRef(false);
  const browsed = useRef(false);
  const missedTap = useRef<Extract<NativePdfEvent, { kind: 'tap' }> | null>(null);
  const active = useRef(true);
  const current = useRef<number | null>(null);
  const save = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writer = useRef<ReturnType<typeof openPdfPageWriter> | null>(null);
  const layout = useRef<PdfLayout | null>(null);
  const sourceOnly = useRef(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  function changed(page: number) {
    if (current.current === page || !active.current) return;
    current.current = page;
    onPage(page);
    if (save.current) clearTimeout(save.current);
    const activeWriter = writer.current;
    save.current = setTimeout(() => activeWriter?.save(page), 300);
  }

  function install() {
    if (!view.current || !active.current || openingPage.current === null || !layout.current) return;
    const data = layout.current;
    layout.current = null;
    installed.current = true;
    const restore = !browsed.current;
    const fallback = sourceOnly.current ? openingPage.current : localPage;
    const page = current.current ?? (data.source.pages[fallback] ? fallback : 0);
    if (!sourceOnly.current) opened(data.language);
    const attachStart = DEBUG_MODE ? performance.now() : 0;
    reader.attach(view.current, data, page, receive, changed, onSkip, error, restore, openingPage.current, sourceOnly.current);
    if (DEBUG_MODE) {
      debugLog('probe', `pdf-open ${shortId(id)} attached page=${current.current} restore=${restore} attachMs=${Math.round(performance.now() - attachStart)} resolving=${reader.resolving}`);
    }
    if (sourceOnly.current) {
      onPage(current.current ?? page);
      original?.(data.source);
    } else ready(data);
  }

  const bind = useCallback((handle: PdfViewHandle | null) => {
    view.current = handle && {
      command: json => handle.command(json),
      multipleLookupWords: text => nativePdf().multipleLookupWords?.(text),
    };
    if (!handle) reader.detach();
  }, [reader]);

  useEffect(() => {
    active.current = true;
    writer.current = openPdfPageWriter(id);
    return () => {
      active.current = false;
      if (save.current) clearTimeout(save.current);
      writer.current?.close(current.current);
      writer.current = null;
    };
  }, [id]);

  useEffect(() => {
    const controller = new AbortController();
    let receivedSource = false;
    void loadPdf(id, { signal: controller.signal, original(source) {
      if (controller.signal.aborted) return;
      receivedSource = true;
      sourceOnly.current = true;
      layout.current = { source, language: source.language?.trim() || 'en', blocks: [], runs: [], pages: [], anchors: new Map() };
      install();
    } }).then(data => {
      if (controller.signal.aborted) return;
      sourceOnly.current = false;
      layout.current = data;
      install();
    }).catch(e => {
      if (controller.signal.aborted) return;
      setFailed(true);
      if (!receivedSource) error(e instanceof Error ? e.message : String(e));
    });
    return () => controller.abort();
    // Each view belongs to exactly one Document. Changing a callback must
    // never reload the document or move the reader to the opening page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reader, id, attempt]);

  return <>
    {failed && <View style={{ paddingTop: insets.top, alignItems: 'center' }}>
      <Button title="Retry PDF preparation" onPress={() => { setFailed(false); setAttempt(n => n + 1); }} />
    </View>}
    <NativePage key="original" ref={bind} uri={uri} initialPage={hasPosition ? 0 : localPage} measureOpeningTiles={DEBUG_MODE}
    initialInsets={failed ? { ...insets, top: 0 } : insets} style={{ flex: 1 }} onPdfEvent={({ nativeEvent }) => {
    if (!active.current) return;
    if (nativeEvent.kind === 'openingTiles') {
      debugLog('probe', `pdf-open ${shortId(id)} first-drag ${JSON.stringify(nativeEvent)}`);
    } else if (nativeEvent.kind === 'openingMovement') {
      debugLog('probe', `pdf-open ${shortId(id)} moved ${JSON.stringify(nativeEvent)}`);
    } else if (nativeEvent.kind === 'error') error(nativeEvent.detail);
    else if (nativeEvent.kind === 'ready') {
      debugLog('probe', `pdf-open ${shortId(id)} native-ready ${JSON.stringify(nativeEvent)}`);
      openingPage.current = nativeEvent.page;
      install();
    } else {
      // The canvas can already be interactive while loadPdf is pending.
      // A drag within the opening page need not emit a page change.
      if (nativeEvent.kind === 'browse' || (!installed.current && nativeEvent.kind === 'page' && openingPage.current !== null)) {
        browsed.current = true;
      }
      if (!installed.current && openingPage.current !== null) {
        if (nativeEvent.kind === 'page') changed(nativeEvent.page);
        if (nativeEvent.kind === 'browse' && current.current === null) changed(openingPage.current);
      }
      if (nativeEvent.kind === 'tap') {
        // A miss breaks a pair only if another tap follows. It must never
        // displace a completed choice still waiting for text extraction.
        if (nativeEvent.offset < 0) {
          missedTap.current = nativeEvent;
          return;
        }
        if (missedTap.current) reader.event(missedTap.current, missedTap.current.tappedAtMs);
        missedTap.current = null;
      }
      reader.event(nativeEvent, nativeEvent.tappedAtMs);
    }
  }} />
  </>;
}
