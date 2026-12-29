import * as Clipboard from 'expo-clipboard';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { readLocator, type DocumentId, type ReadingPosition, type ReadingSpineItem } from '../core/document';
import { needsReadingCopy, type ConvertedFormat } from '../core/document/identity';
import { documentNameProblem } from '../core/folders';
import { localStamp } from '../debug/debug-log';
import { debugNoteCopy, writeDebugNote } from '../debug/debug-note';
import { spineIndexOf } from '../renderer';
import { AppearanceControls, type AppearanceEdit, FontList } from './appearance-sheet';
import { INK } from './controls';
import { DebugNoteAlert } from './debug-note-alert';
import { Drawer, DrawerChevron, DrawerFooter, DrawerRow, DrawerRowText, DrawerScroll, type DrawerAction } from './drawer';
import { DownloadContent } from './download-sheet';
import { HighlightPage } from './highlight-section';
import { useHeldReading } from './reading-host';
import type { SamplePage } from './reading-view';
import { RenameAlert } from './rename-alert';
import { useMovePage } from './folder-actions';
import { useShell } from './routes';
import { PROVIDER_LABELS } from './settings';
import { hasMarkdownZip, shareDocument } from './share-document';
import type { ShareFormat } from './share-name';
import { knownVoice } from './voice-catalog';

/** The drawer's pages, and the page each goes back to. The menu is the first, and goes back to nothing. */
const BACK = { menu: null, appearance: 'menu', fonts: 'appearance', highlight: 'appearance', download: 'menu', manage: 'download', move: 'menu' } as const;
type Page = keyof typeof BACK;
/** Move's header is its own (`useMovePage`). */
const TITLES: Record<Exclude<Page, 'menu' | 'move'>, string> = { appearance: 'Appearance', fonts: 'Fonts', highlight: 'Highlight', download: 'Download', manage: 'Manage' };

function chooseShareFormat(source: ConvertedFormat, id: DocumentId): Promise<ShareFormat | null> {
  return new Promise(resolve => {
    Alert.alert('Share as', undefined, [
      { text: source === 'md' ? 'Markdown' : source.toUpperCase(), onPress: () => resolve(source) },
      { text: 'EPUB', onPress: () => resolve('epub') },
      ...(source === 'md' && hasMarkdownZip(id) ? [{ text: 'ZIP', onPress: () => resolve('zip') }] : []),
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(null) },
    ], { cancelable: true, onDismiss: () => resolve(null) });
  });
}

/**
 * A Document's actions, as one drawer wherever it is asked for.
 *
 * `onDelete` is optional because the caller, not this component, knows whether
 * deleting is on offer. The Library passes one; the reader does not, because the
 * document is on screen behind the drawer and a `Delete` row there would offer to
 * throw away the book being read. Asking the component to work that out itself
 * would mean teaching it which screen it is on, which the caller already knows.
 *
 * `appearance` is granted the same way and for the mirror reason (#22): only the
 * reader has a page behind the drawer, so only there does changing the font or
 * its size show anything. From the Library the row changed a setting the owner
 * could not see, and it is not the book's to begin with — it is the owner's, for
 * every Document (CONTEXT.md, **Appearance**).
 *
 * **Share** (#95) is the icon beside the Document's name (#97), on the menu
 * page only: the other pages are titled with their own names, and the button
 * shares the book the title names. Both the Library and the reader offer the
 * source format or EPUB for converted imports (#478), plus ZIP for Markdown
 * with local pictures (#903). EPUB and PDF open the
 * system share sheet directly. Cancelling returns to the open drawer. A sharing
 * failure appears there under the rows.
 *
 * **Pages** (#117). The menu's rows are the drawer's plain list; a row that
 * opens a page has a chevron. Every page has a back button to the page it was
 * opened from (`BACK`), and a swipe down closes the drawer from any of them.
 * Rename is not a page but the phone's alert over the menu (`RenameAlert`). A
 * name another Document in the same Folder has is refused there, as a Folder's
 * is (#227).
 *
 * **Select** (#136) is granted like `onDelete`: only the Library has a list to
 * select in, so only it passes `onSelect`, and the row sits directly above Delete.
 *
 * **Another Document** (#151). The Library stays live behind the drawer, so a
 * touch on another row's `…` hands this drawer a new `document`. It starts at
 * that Document's menu rather than keeping the page it was on.
 *
 * **Debug** (#305, ADR 0082) is granted like `appearance`: the reader passes
 * `debugNote` in Debug Mode, and nothing else does. It is the menu's last row.
 * The tap fixes the Debug Note's time; the phone's alert over the drawer
 * (`DebugNoteAlert`) takes the comment. Save and Copy writes the note, copies
 * the time and the comment, and closes the drawer; a copy that fails leaves the
 * note written and the drawer open, with the failure under the rows, as a
 * failed Share is. Cancel writes nothing and leaves the menu as it was.
 */
export function ReaderActions({ document, onClose, onDelete, onSelect, onHighlights, onOpenVoice, samplePage, appearance = false, movable = false, debugNote = false }: {
  document: DocumentId; onClose(): void; onDelete?(): void; onSelect?(): void; onHighlights?(): void; onOpenVoice?(): void;
  samplePage?: SamplePage; appearance?: boolean; movable?: boolean; debugNote?: boolean;
}) {
  const { library, settings, setSettings } = useShell();
  const entry = library.entries.find((e) => e.id === document);
  const reading = useHeldReading();
  const held = reading.current;
  // Download follows speech. Before the first sentence the open Reader can
  // measure its page. Library actions still use the stored position (#574).
  const current = held?.id === document ? held : null;
  const place = current?.place ?? (samplePage || entry?.format === 'pdf' ? null : placeOf(entry?.position ?? null));
  const [page, setPage] = useState<Page>('menu');
  const [openVoiceAfterDismissal, setOpenVoiceAfterDismissal] = useState<(() => void) | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [sharing, setSharing] = useState(false);
  /** The Debug Note's time while its alert is up (#305), or null. */
  const [noting, setNoting] = useState<string | null>(null);
  // A Library Drawer can change subjects while an annotated copy is being
  // written. Closing it also retires a pending Share as choice immediately.
  const pendingShare = useRef<AbortController | null>(null);
  const withdrawShare = useCallback(() => {
    pendingShare.current?.abort();
    pendingShare.current = null;
  }, []);
  const shareMenu = !!entry && page === 'menu' && !renaming && !noting && !openVoiceAfterDismissal;
  useLayoutEffect(() => withdrawShare, [document, shareMenu, withdrawShare]);
  if (sharing && !shareMenu) setSharing(false);
  /** The menu page's one failure line: a Share that failed, or a name that could not be written (#215). */
  const [failure, setFailure] = useState<string | null>(null);
  // Download's Select all, which only Download knows the rows for.
  const [selectAll, setSelectAll] = useState<DrawerAction | null>(null);
  const move = useMovePage({ target: { kind: 'document', id: document } }, { onMoved: onClose, onLeave: () => setPage(BACK.move) });
  // Another Document's `…`, touched in the Library behind the open drawer, opens that Document's menu afresh: a page kept from the last one, a move page above all, would act on the new Document unnoticed (#151).
  const [shown, setShown] = useState(document);
  if (shown !== document) {
    setSharing(false);
    setOpenVoiceAfterDismissal(null);
    setShown(document); setPage('menu'); setRenaming(false); setFailure(null); setSelectAll(null); move.restart();
  }
  // The one Voice (ADR 0089): what Download writes, and what its checks are about.
  const { provider, voice: id } = settings;
  const fallback = provider === 'openrouter' ? '' : `${PROVIDER_LABELS[provider]} · ${id}`;
  const voice = { provider, voice: id, label: id ? knownVoice(settings)?.label ?? fallback : '' };
  if (!entry) return null;
  const share = async () => {
    if (pendingShare.current) return;
    const request = new AbortController();
    pendingShare.current = request;
    setSharing(true);
    setFailure(null);
    try {
      const format = needsReadingCopy(entry.format) ? await chooseShareFormat(entry.format, entry.id) : entry.format;
      if (format && !request.signal.aborted) await shareDocument(entry, settings.shareHighlights, format, request.signal);
    } catch (problem) {
      if (!request.signal.aborted) setFailure(problem instanceof Error ? problem.message : String(problem));
    } finally {
      if (!request.signal.aborted) {
        pendingShare.current = null;
        setSharing(false);
      }
    }
  };
  const saveNote = (time: string, comment: string) => {
    setNoting(null);
    writeDebugNote({ time, document: { id: document, title: entry.title }, comment,
      voice: { ...voice, ...(voice.provider === 'fish' ? { model: settings.fish.model } : {}) } });
    Clipboard.setStringAsync(debugNoteCopy(time, comment))
      .then(onClose, (problem: unknown) => setFailure(`The Debug Note is saved, but it could not be copied: ${problem instanceof Error ? problem.message : String(problem)}`));
  };
  const back = BACK[page];
  const onAppearance = (edit: AppearanceEdit) => setSettings((was) => ({ ...was, appearance: edit(was.appearance) }));
  const header = page === 'menu'
    ? { titleLeft: true as const, title: entry.title, action: { icon: 'share' as const, label: 'Share', onPress: share, disabled: sharing } }
    : page === 'move' ? move.header : { title: TITLES[page], onBack: back ? () => setPage(back) : undefined, action: (page === 'download' || page === 'manage') && selectAll ? selectAll : undefined };
  return <Drawer visible={!openVoiceAfterDismissal} onClose={() => {
    withdrawShare();
    if (!openVoiceAfterDismissal) onClose();
  }}
    onDismiss={openVoiceAfterDismissal ? () => { onClose(); openVoiceAfterDismissal(); } : undefined}
    selectionFooter={page === 'download' || page === 'manage'} {...header}>
    {page === 'menu' ? <DrawerScroll>
      {appearance ? <DrawerRow icon="appearance" onPress={() => setPage('appearance')} accessory={<DrawerChevron />}>
        <DrawerRowText>Appearance</DrawerRowText>
      </DrawerRow> : null}
      {onOpenVoice ? <DrawerRow icon="speaker" onPress={() => setOpenVoiceAfterDismissal(() => onOpenVoice)} accessory={<DrawerChevron />}>
        <DrawerRowText>Voice</DrawerRowText>
      </DrawerRow> : null}
      {onHighlights ? <DrawerRow icon="highlights" onPress={onHighlights} accessory={<DrawerChevron />}>
        <DrawerRowText>Highlights</DrawerRowText>
      </DrawerRow> : null}
      <DrawerRow icon="rename" onPress={() => { setFailure(null); setRenaming(true); }}><DrawerRowText>Rename</DrawerRowText></DrawerRow>
      {movable ? <DrawerRow icon="folder" onPress={() => { move.restart(); setPage('move'); }} accessory={<DrawerChevron />}>
        <DrawerRowText>Move to…</DrawerRowText>
      </DrawerRow> : null}
      <DrawerRow icon="download" onPress={() => setPage('download')} accessory={<DrawerChevron />}>
        <DrawerRowText>Download</DrawerRowText>
      </DrawerRow>
      {onSelect ? <DrawerRow icon="check" onPress={onSelect}><DrawerRowText>Select</DrawerRowText></DrawerRow> : null}
      {onDelete ? <DrawerRow icon="trash" iconColour={INK.attention} onPress={onDelete}>
        <DrawerRowText style={{ color: INK.attention }}>Delete</DrawerRowText>
      </DrawerRow> : null}
      {debugNote ? <DrawerRow icon="bug" onPress={() => { setFailure(null); setNoting(localStamp(Date.now())); }}>
        <DrawerRowText>Debug</DrawerRowText>
      </DrawerRow> : null}
      {failure ? <DrawerFooter attention>{failure}</DrawerFooter> : null}
    </DrawerScroll> : null}
    {page === 'move' ? move.body : null}
    {page === 'appearance' && entry.format !== 'pdf' ? <AppearanceControls appearance={settings.appearance} onFonts={() => setPage('fonts')}
      onHighlight={() => setPage('highlight')} onChange={onAppearance} /> : null}
    {page === 'fonts' ? <FontList appearance={settings.appearance} onChange={onAppearance} /> : null}
    {page === 'highlight' || (page === 'appearance' && entry.format === 'pdf')
      ? <HighlightPage appearance={settings.appearance} onChange={onAppearance} /> : null}
    {/* One element for both pages, so the selection and the list's place survive going to Manage and back. */}
    {page === 'download' || page === 'manage' ? <DownloadContent document={document} title={entry.title} voice={voice} playing={current?.playing} place={place} samplePage={samplePage}
      manage={page === 'manage'} onManage={(open) => setPage(open ? 'manage' : 'download')} onSelectAll={setSelectAll}
      onVoice={(next) => reading.chooseVoice(next.provider, next.voice)} /> : null}
    {renaming ? <RenameAlert name={entry.title} onCancel={() => setRenaming(false)}
      validate={(name) => documentNameProblem(library.folderSnapshot.tree, library.entries, name, library.folderSnapshot.tree.documents[document] ?? null, document)}
      onSave={(name) => {
        // A name that cannot be written, as with the phone's storage full, is said under the rows, as a Folder's is (#215).
        setRenaming(false);
        try { library.rename(document, name); onClose(); }
        catch (problem) { setFailure(problem instanceof Error ? problem.message : String(problem)); }
      }} /> : null}
    {noting ? <DebugNoteAlert time={noting} onCancel={() => setNoting(null)} onSave={(comment) => saveNote(noting, comment)} /> : null}
  </Drawer>;
}
/** The spine item a stored Reading Position is in, read off its locator (`spineIndexOf`), or null for none. */
function placeOf(position: ReadingPosition | null): ReadingSpineItem | null {
  const cfi = position ? readLocator(position.locator, 'epub') : null;
  const section = cfi ? spineIndexOf(cfi) : null;
  return section === null ? null : { sectionIndex: section };
}
