import { requireNativeView } from 'expo';
import { useCallback, useEffect, useRef, useState, type Ref } from 'react';
import type { NativeSyntheticEvent, ViewProps } from 'react-native';
import type { DocumentId } from '../core/document';
import type { PdfLayout } from '../core/document/pdf';
import type { PdfEvent, PdfInsets, PdfReader, PdfViewHandle } from '../renderer/pdf-reader';
import { loadPdf, openPdfPageWriter, readPdfPage } from './pdf';

interface PdfProps extends ViewProps {
  uri: string;
  initialPage: number;
  initialInsets: PdfInsets;
  ref: Ref<PdfViewHandle>;
  onPdfEvent(event: NativeSyntheticEvent<PdfEvent>): void;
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
  onPage(page: number): void;
  onSkip(pages: number[]): void;
  error(reason: string): void;
}

export default function PdfView({ id, uri, hasPosition, reader, receive, opened, ready, onPage, onSkip, error }: Props) {
  const view = useRef<PdfViewHandle>(null);
  const [localPage] = useState(() => readPdfPage(id));
  // Native can lay out the saved page before a command sent at mount
  // reaches the view. Bind the known measurements with the opening props.
  const [initialInsets, setInitialInsets] = useState(() => reader.insets);
  const openingPage = useRef<number | null>(null);
  const installed = useRef(false);
  const active = useRef(true);
  const current = useRef<number | null>(null);
  const save = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writer = useRef<ReturnType<typeof openPdfPageWriter> | null>(null);
  const layout = useRef<PdfLayout | null>(null);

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
    const restore = current.current === null;
    const page = current.current ?? (data.source.pages[localPage] ? localPage : 0);
    opened(data.language);
    reader.attach(view.current, data, page, receive, changed, onSkip, error, restore, openingPage.current);
    ready(data);
  }

  const bind = useCallback((handle: PdfViewHandle | null) => {
    view.current = handle;
    if (!handle) return reader.detach();
    reader.mount(handle);
    // A measurement can also arrive between the first render and mount.
    const now = reader.insets;
    setInitialInsets(first => first.top === now.top && first.bottom === now.bottom && first.openBottom === now.openBottom
      ? first : now);
  }, [reader]);

  useEffect(() => {
    active.current = true;
    const controller = new AbortController();
    writer.current = openPdfPageWriter(id);
    void loadPdf(id, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      layout.current = data;
      install();
    }).catch(e => { if (!controller.signal.aborted) error(e instanceof Error ? e.message : String(e)); });
    return () => {
      active.current = false;
      controller.abort();
      if (save.current) clearTimeout(save.current);
      writer.current?.close(current.current);
      writer.current = null;
    };
    // Each view belongs to exactly one Document. Changing a callback must
    // never reload the document or move the reader to the opening page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reader, id]);

  return <NativePage ref={bind} uri={uri} initialPage={hasPosition ? 0 : localPage}
    initialInsets={initialInsets} style={{ flex: 1 }} onPdfEvent={({ nativeEvent }) => {
    if (!active.current) return;
    if (nativeEvent.kind === 'error') error(nativeEvent.detail);
    else if (nativeEvent.kind === 'ready') {
      openingPage.current = nativeEvent.page;
      install();
    } else {
      // The canvas can already be interactive while loadPdf is pending.
      // A drag within the opening page need not emit a page change.
      if (!installed.current && openingPage.current !== null) {
        if (nativeEvent.kind === 'page') changed(nativeEvent.page);
        if (nativeEvent.kind === 'browse' && current.current === null) changed(openingPage.current);
      }
      reader.event(nativeEvent);
    }
  }} />;
}
