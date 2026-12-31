/**
 * One page of the Library: the root, or one Folder pushed over the page of the
 * Folder it is in (#317). Immediate child folders, then Documents in their
 * existing recency order (#121).
 */

import { highlightDeletionNotice } from './saved-highlight-store';
import { useIsFocused } from '@react-navigation/native';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { type LibraryKey, LibraryKeys } from '../../modules/open-reader-library-keys';
import { asDocumentId, type LibraryEntry } from '../core/document';
import { needsReadingCopy } from '../core/document/identity';
import { debugLog, shortId } from '../debug/debug-log';
import { browsedTree, directFolderCounts, type FolderId, folderAt, folderPath, folderSubtree, type LibraryTarget, targetKey } from '../core/folders';
import { formatBytes, occupied, removeDownloads, requestInventory } from '../offline/runtime';
import { DocumentRow, FolderRow, HeaderButton, INK, Note } from './controls';
import { discardEpubPublication } from './epub-publication';
import { pickDocument } from './document';
import { useDocumentCover } from './document-cover';
import { useReadingPercentage } from './document-progress';
import { Drawer } from './drawer';
import { AddDrawer, confirmFolderDeletion, FolderActions, useMovePage } from './folder-actions';
import { importDocument } from './import-document';
import { LAYOUT_WIDTH } from './layout-widths';
import { documentFile } from './library';
import { folderSummary } from './library-row-layout';
import { libraryQuery, libraryRows, type LibraryRow as Row } from './library-search';
import { LibrarySearchField } from './library-search-field';
import { LibrarySelectionAction } from './library-selection-actions';
import { ReaderActions } from './reader-actions';
import { READING_BUTTON_PLACE, ReadingButton } from './reading-button';
import { useHeldReading } from './reading-host';
import type { ScreenProps } from './routes';
import { useShell } from './routes';
import { NO_PROVIDER_SENTENCE } from './settings';
import { TEXT_EMPHASIZED } from './text-styles';
import { useLibrarySearch } from './use-library-search';
import { useLibrarySelection } from './use-library-selection';
import { useRowSweep } from './use-sweep';

function documentSubtitle(entry: LibraryEntry, format: string | undefined, path: string | undefined, percentage: number | null) {
  if (path !== undefined) return format ? path : `${path} · File not on this device`;
  if (!format) return 'The file for this book is not on this device any more. The place it was left is kept; add the book again to read it.';
  const position = percentage !== null ? entry.pdfCandidate ?? entry.position : entry.position;
  if (!position) return `Not started · ${format}`;
  const at = position.stamp.at;
  const saved = new Date(at);
  const two = (value: number) => String(value).padStart(2, '0');
  const date = at > 0 && Number.isFinite(saved.getTime())
    ? `${saved.getFullYear()}/${two(saved.getMonth() + 1)}/${two(saved.getDate())} ${two(saved.getHours())}:${two(saved.getMinutes())}`
    : '';
  return [percentage === null ? '' : `${percentage}%`, date, format].filter(Boolean).join(' · ');
}

export function LibraryScreen({ navigation, route }: ScreenProps<'Library' | 'Folder'>) {
  const { settings, library, sync } = useShell();
  const { tree, busy, problem } = library.folderSnapshot;
  /** The Folder this page shows, for as long as the page is open; `null` is the Library root. */
  const folder = route.params?.id ?? null;
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const [actionHeight, setActionHeight] = useState(52);
  const actionBottom = Math.max(insets.bottom, 12);
  const reading = useHeldReading();
  // Back reveals the Library before the Reader unmounts. A paused Reading will
  // end on exit, but one paused after it was parked still needs a way back.
  const held = reading.current?.shown && !reading.current.playing ? null : reading.current;
  const [picking, setPicking] = useState(false);
  const [adding, setAdding] = useState(false);
  const [actions, setActions] = useState<LibraryEntry | null>(null);
  const [folderActions, setFolderActions] = useState<FolderId | null>(null);
  // The Drawer can change subject or close while the inventory is loading.
  const pendingDelete = useRef<symbol | null>(null);
  useLayoutEffect(() => () => { pendingDelete.current = null; }, [actions, folderActions, adding]);
  const closeActions = useCallback(() => {
    setAdding(false);
    setActions(null);
    setFolderActions(null);
  }, []);
  useEffect(() => navigation.addListener('blur', closeActions), [navigation, closeActions]);
  const importLocation = useRef<FolderId | null>(null);
  /**
   * `null` at the root, and for the moment between removal of this
   * page's Folder and the shell taking the page away
   * (`reconcileFolderStack`): the page then shows nothing, under the name it
   * had, rather than throwing.
   */
  const currentFolder = folder === null ? null : tree.folders.find((one) => one.id === folder) ?? null;
  const reportDeletion = (error: unknown) => library.report(error instanceof Error ? error.message : String(error), 'delete');

  const removeDocument = async (id: string) => {
    const document = asDocumentId(id);
    if (!document) throw new Error('Invalid document identity.');
    library.assertWritable();
    reading.end(document);
    await removeDownloads(document);
    if (library.current(document)?.format === 'pdf') {
      const { removeLibraryPdf } = await import('./pdf');
      return removeLibraryPdf(library, document);
    }
    await discardEpubPublication(document);
    library.remove(document);
  };
  /**
   * Search's results while it has a query, the Folder's own rows otherwise
   * (design 0090). A selection is made of the rows on show, so a selection of
   * results holds Documents from any Folders, and Move opens where search began.
   */
  const search = useLibrarySearch(navigation, route.key);
  const searching = !!libraryQuery(search.query);
  const rows = libraryRows(tree, library.entries, folder, searching ? search.query : '');
  const scope = searching ? 'results' : 'folder';
  const selection = useLibrarySelection(navigation, rows.map(rowTarget), removeDocument, scope);
  const move = useMovePage({ targets: selection.selected, from: folder, scope }, { onMoved: selection.moved });
  const selectionRef = useRef(selection);
  useLayoutEffect(() => { selectionRef.current = selection; }, [selection]);
  const selecting = selection.active;
  const selectedCount = selection.selected.length;
  const working = selection.working;
  const selectedKeys = new Set(selection.selected.map(targetKey));
  const selectionLocked = busy || selection.working || selection.moving || selection.confirming;
  const sweepIds = rows.map((row) => targetKey(rowTarget(row)));
  const sweep = useRowSweep<Row>({
    ids: sweepIds, values: sweepIds.map((id) => [id]), selected: selectedKeys,
    enabled: focused && !selectionLocked && !adding && !actions && !folderActions && !picking && !library.loading && !problem,
    scope: folder ?? 'root', bottomInset: actionBottom + actionHeight + 12,
  }, selection.sweepTo);
  // Selecting locks search's query: the keyboard goes and the field greys (design 0090).
  // A drawer opened from the bar or a row puts the keyboard away too: it rises to its
  // half height under the keyboard, which would cover its lower rows (Select, Move,
  // Delete) and take the first press on a row above it (#339).
  const searchField = search.field;
  const drawerOpen = adding || !!actions || folderActions !== null;
  useEffect(() => { if (selecting || drawerOpen) searchField.current?.blur(); }, [selecting, drawerOpen, searchField]);
  /** Command-F opens search or returns to its field, never while selecting; Escape ends selection first, then search. */
  const pressKey = ({ nativeEvent: { key } }: { nativeEvent: { key: LibraryKey } }) => {
    const now = selectionRef.current;
    if (key === 'escape') {
      if (now.active) now.cancel();
      else search.exit();
    } else if (!now.active) search.start();
  };
  const remove = (entry: LibraryEntry) => {
    const request = Symbol();
    pendingDelete.current = request;
    const current = () => pendingDelete.current === request && navigation.isFocused() && library.current(entry.id);
    void requestInventory(entry.id).then(() => {
      if (!current()) return;
      Alert.alert('Delete this book?',
        `Local downloaded audio will also be deleted, freeing ${formatBytes(occupied(entry.id))}. The original file is kept.${highlightDeletionNotice([entry.id])}`, [
          { text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => {
            if (!current()) return;
            pendingDelete.current = null;
            setActions(null);
            const complete = library.beginOperation('delete');
            // A single row can be a search result from any Folder. Hold the
            // same lock as a selection until its asynchronous removal ends.
            void library.folders.deleteEntries([{ kind: 'document', id: entry.id }], [entry.id],
              removeDocument, complete, 'results').catch(reportDeletion);
          } },
        ]);
    }).catch(error => { if (current()) reportDeletion(error); });
  };
  const removeFolder = (id: FolderId) => {
    const snapshot = library.folders.getSnapshot().tree;
    const subtree = folderSubtree(snapshot, id);
    const documents = library.entries.filter((entry) => subtree.has(snapshot.documents[entry.id]));
    let notice: string;
    try { notice = highlightDeletionNotice(documents.map((entry) => entry.id)); }
    catch (error) { reportDeletion(error); return; }
    confirmFolderDeletion(folderAt(snapshot, id).name, subtree.size - 1, documents.length, () => {
      try { library.assertWritable(); } catch (error) { reportDeletion(error); return; }
      if (library.folders.getSnapshot().tree !== snapshot) {
        library.report('The folder contents changed. Review them and confirm deletion again.', 'delete');
        return;
      }
      setFolderActions(null);
      const complete = library.beginOperation('delete');
      void library.folders.deleteTree(id, documents.map((entry) => entry.id), removeDocument)
        .then(complete)
        .catch((error: unknown) => library.report(`The folder could not be completely deleted. Remaining contents have been kept. ${error instanceof Error ? error.message : String(error)}`, 'delete'));
    }, notice);
  };

  const add = useCallback(async () => {
    setPicking(true);
    try {
      const picked = await pickDocument();
      if (!picked) return;
      const sourceName = picked.name;
      try {
        await importDocument(library, picked, { move: true, folder: importLocation.current, onSuccess: () => sync.poke('add') }, (id) => {
          navigation.navigate('Reader', { id });
        });
      } catch (refused) {
        library.report(`“${sourceName}” was not added: ${refused instanceof Error ? refused.message : String(refused)}`, 'import');
      }
    } catch (error) {
      library.report(error instanceof Error ? error.message : String(error), 'import');
    } finally { setPicking(false); }
  }, [library, navigation, sync]);

  /**
   * The Folder being browsed is the focused page's (#317), remembered for a
   * relaunch and for a Document arriving from another app (design 0069). Not
   * while a deletion holds the store: the page can be left during one, and the
   * place is written once it ends.
   */
  const shown = folder === null || currentFolder !== null;
  const browsed = browsedTree(library.folderSnapshot).current;
  const { folders, beginOperation, report } = library;
  useEffect(() => {
    if (!focused || busy || problem || !shown || browsed === folder) return;
    const complete = beginOperation('visit');
    try { folders.visit(folder); complete(); }
    catch (error) { report(error instanceof Error ? error.message : String(error), 'visit'); }
  }, [focused, busy, problem, shown, browsed, folder, folders, beginOperation, report]);
  const title = selecting ? `${selectedCount} selected` : folder === null ? 'Library' : currentFolder?.name;
  useLayoutEffect(() => {
    const allLabel = selectedCount === rows.length && rows.length > 0 ? 'Deselect all' : 'Select all';
    const actionsLabel = picking ? 'Adding…' : 'Library actions';
    const actionsDisabled = picking || busy || working || library.loading || !!problem;
    const openActions = () => { importLocation.current = folder; setAdding(true); };
    const openSettings = () => navigation.navigate('Settings');
    navigation.setOptions({
      ...(title === undefined ? {} : { title }),
      // Select all stands where the back arrow was, so leaving waits for Cancel, as in Files.
      gestureEnabled: !selecting,
      // Every button in this bar is one the phone draws (#339, ADR 0090). A press on a
      // React Native view in the bar is also a touch on the bar, which UIKit answers by
      // scrolling the list to its top: a scrolled Library jumped there whenever `…` or
      // Settings was pressed, so search could not return to where browsing was.
      // Native items also size their own labels at accessibility text sizes, where
      // custom RN text can outgrow UIKit's bar. `headerLeft`/`headerRight` are the
      // same buttons for a platform without native items.
      unstable_headerLeftItems: selecting ? () => [{ type: 'button', label: allLabel,
        onPress: () => selectionRef.current.selectAll(), disabled: selectionLocked || !rows.length, tintColor: INK.text,
      }]
        // Inside a Folder the phone's own back arrow, which goes back as the swipe does (#317).
        : folder !== null ? undefined
        : () => [{ type: 'button', label: 'Settings', icon: { type: 'sfSymbol', name: 'slider.horizontal.3' },
          onPress: openSettings, tintColor: INK.text }],
      unstable_headerRightItems: selecting ? () => [{ type: 'button', label: 'Cancel',
        onPress: () => selectionRef.current.cancel(), disabled: selectionLocked, tintColor: INK.text,
      }] : () => [{ type: 'button', label: actionsLabel, icon: { type: 'sfSymbol', name: 'ellipsis' },
        onPress: openActions, disabled: actionsDisabled, tintColor: INK.text }],
      headerLeft: () => selecting
        ? <HeaderButton label={allLabel} onPress={() => selectionRef.current.selectAll()} disabled={selectionLocked || !rows.length} />
        : folder !== null ? undefined
        : <HeaderButton icon="settings" label="Settings" onPress={openSettings} />,
      headerRight: () => selecting
        ? <HeaderButton label="Cancel" onPress={() => selectionRef.current.cancel()} disabled={selectionLocked} />
        : <HeaderButton icon="more" label={actionsLabel} onPress={openActions} disabled={actionsDisabled} />,
    });
  }, [navigation, folder, title, picking, busy, library, problem, selecting, selectedCount, working, selectionLocked, rows.length]);

  const localFormats = useMemo(() => {
    const found = new Map<string, string>();
    for (const entry of library.entries) {
      try {
        if (!documentFile(entry.id, entry.format).exists) continue;
        if (needsReadingCopy(entry.format) && !documentFile(entry.id, 'epub').exists) continue;
        found.set(entry.id, entry.format.toUpperCase());
        // Only illustrated manuscripts have a per-Document ZIP. An unavailable
        // picture archive must not hide an otherwise readable manuscript.
        if (entry.format === 'md' && documentFile(entry.id, 'zip').exists) found.set(entry.id, 'MD · Images');
      }
      catch { /* Unreadable stays visible with a failure rather than silently disappearing. */ }
    }
    return found;
  }, [library.entries]);
  const counts = useMemo(() => directFolderCounts(tree, library.entries.map((entry) => entry.id)), [tree, library.entries]);
  // Native side margins follow the first rotation layout, before the inset
  // event reaches React (#759). Absolute controls share the same bounds.
  return <SafeAreaView mode="margin" edges={['left', 'right']} style={styles.screen}>
    <LibraryKeys style={styles.keys} onKey={pressKey}
      find={focused && !selecting && !busy && !picking && !adding && !actions && !folderActions && !library.loading && !problem}
      escape={focused && (selecting ? !selectionLocked : search.active)} />
    <LibrarySearchField style={styles.column} open={search.active} animate={navigation.isFocused()} field={search.field} query={search.query}
      locked={selecting} onChangeText={search.change} onClose={search.exit} />
    <GestureDetector gesture={sweep.gesture}>
    <View style={[styles.list, styles.column]} collapsable={false}>
    <GestureDetector gesture={sweep.nativeGesture}>
    <FlatList<Row>
      {...sweep.list}
      ref={(node) => { sweep.list.ref(node); search.attachList(node); }}
      onScroll={(event) => { sweep.list.onScroll(event); search.onScroll(event); }}
      onScrollBeginDrag={search.onScrollBeginDrag}
      onContentSizeChange={(width, height) => { sweep.list.onContentSizeChange(width, height); search.onContentSizeChange(); }}
      // The room under the home indicator is the content's own rather than UIKit's
      // adjusted inset (#339, ADR 0090): a list position is restored with React
      // Native's scroll-to-offset, which stops short of the bottom by any inset UIKit
      // adds itself, 34 pt on an iPhone, where a finger reaches it. The title bar is
      // opaque, so nothing above the list asks for an inset.
      contentInsetAdjustmentBehavior="never"
      scrollIndicatorInsets={{ bottom: insets.bottom }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      style={styles.list}
      contentContainerStyle={{ paddingTop: 12, paddingBottom: insets.bottom + (held ? READING_BUTTON_ROOM : 12) + (selection.active ? actionBottom + actionHeight + 12 : 0) }}
      data={rows}
      keyExtractor={(row) => targetKey(rowTarget(row))}
      renderItem={({ item }) => item.kind === 'folder'
        ? <FolderRow title={item.folder.name} summary={folderSummary(counts.get(item.folder.id)?.documents ?? 0, counts.get(item.folder.id)?.folders ?? 0)} disabled={selectionLocked} selected={selection.active ? selectedKeys.has(targetKey(rowTarget(item))) : undefined}
          onPress={sweep.guard(() => selection.active ? selection.toggle(rowTarget(item)) : navigation.push('Folder', { id: item.folder.id }))} onActions={() => setFolderActions(item.folder.id)} />
        : <LibraryDocument entry={item.entry} focused={focused} format={localFormats.get(item.entry.id)} disabled={selectionLocked}
          path={searching ? folderPath(tree, tree.documents[item.entry.id] ?? null) : undefined}
          selected={selection.active ? selectedKeys.has(targetKey(rowTarget(item))) : undefined}
          onPress={sweep.guard((event: GestureResponderEvent) => {
            if (selection.active) selection.toggle(rowTarget(item));
            else {
              if (item.entry.format === 'pdf') debugLog('probe',
                `pdf-open ${shortId(item.entry.id)} library-row held=${reading.current?.id === item.entry.id} touchUptimeMs=${event?.nativeEvent?.timestamp}`);
              closeActions();
              search.openingResult(item.entry.id);
              navigation.navigate('Reader', { id: item.entry.id });
            }
          })} onActions={() => setActions(item.entry)} />}
      ListHeaderComponent={problem || library.note || busy ? <View style={styles.banner}>
        {problem ? <Note attention>{problem}</Note> : null}
        {library.note ? <View style={styles.message}>
          <View style={styles.messageText}><Note attention>{library.note}</Note></View>
          {library.dismissNote ? <HeaderButton icon="close" label="Dismiss Library message" onPress={library.dismissNote} /> : null}
        </View> : null}
        {busy && !selection.working ? <Note>Deleting…</Note> : null}
      </View> : undefined}
      ListEmptyComponent={library.loading ? undefined : <View style={styles.empty}>
        <Text style={styles.emptyTitle}>{searching ? 'No documents found' : folder !== null ? 'No documents or folders yet' : 'Library is empty'}</Text>
        {!searching && settings.enabledProviders.length === 0 ? <Note attention>{NO_PROVIDER_SENTENCE}</Note> : null}
      </View>}
    />
    </GestureDetector>
    </View>
    </GestureDetector>
    {selection.active ? <View pointerEvents="box-none" style={[styles.selectionRoom, { bottom: actionBottom }]}>
    <View pointerEvents="box-none" style={styles.selectionActions}
      onLayout={(event) => setActionHeight(event.nativeEvent.layout.height)}>
      <LibrarySelectionAction action="Move" disabled={!selection.selected.length || selectionLocked || !!problem} onPress={() => { move.restart(); selection.openMove(); }} />
      <LibrarySelectionAction action="Delete" disabled={!selection.selected.length || selectionLocked || !!problem} working={selection.working} onPress={selection.deleteSelected} />
    </View>
    </View> : null}
    {held ? <View style={[styles.reading, selection.active && { bottom: actionBottom + actionHeight + 12 }]} pointerEvents="box-none">
      <ReadingButton playing={held.playing} buffering={held.buffering} label="Return to the reading"
        onPress={() => navigation.navigate('Reader', { id: held.id })} />
    </View> : null}
    <AddDrawer visible={adding} folder={folder} onClose={() => setAdding(false)} onImport={() => void add()}
      onSearch={search.start} onSelect={selection.begin} />
    <Drawer visible={selection.moving} {...move.header} onClose={selection.closeMove}>
      {selection.moving ? move.body : null}
    </Drawer>
    {actions ? <ReaderActions document={actions.id} movable onClose={() => setActions(null)} onDelete={() => remove(actions)}
      onSelect={() => { setActions(null); selection.begin({ kind: 'document', id: actions.id }); }} /> : null}
    {folderActions ? <FolderActions id={folderActions} onClose={() => setFolderActions(null)} onDelete={removeFolder}
      onSelect={(id) => { setFolderActions(null); selection.begin({ kind: 'folder', id }); }} /> : null}
  </SafeAreaView>;
}
function rowTarget(row: Row): LibraryTarget { return { kind: row.kind, id: row.kind === 'folder' ? row.folder.id : row.entry.id }; }
function LibraryDocument({ entry, focused, format, path, onPress, onActions, disabled, selected }: { entry: LibraryEntry; focused: boolean; format?: string; path?: string; onPress(event: GestureResponderEvent): void; onActions(): void; disabled?: boolean; selected?: boolean }) {
  const present = format !== undefined;
  const cover = useDocumentCover(entry, present);
  // Back can reveal these rows before focus returns. Pause PDF work without hiding verified progress.
  const percentage = useReadingPercentage(entry.id, present && path === undefined ? entry.pdfCandidate ?? entry.position : null, focused);
  const progress = documentSubtitle(entry, format, path, percentage);
  return <DocumentRow title={entry.title} progress={progress} cover={cover} wholePage={entry.format === 'pdf'} onPress={onPress} onLongPress={onActions} onActions={onActions} disabled={disabled} selected={selected} />;
}
const READING_BUTTON_ROOM = READING_BUTTON_PLACE.bottom + 52 + 12;
const styles = StyleSheet.create({
  list: { flex: 1 },
  keys: { position: 'absolute', width: 0, height: 0 },
  column: { width: '100%', maxWidth: LAYOUT_WIDTH.library, alignSelf: 'center' },
  selectionRoom: { position: 'absolute', left: 0, right: 0 },
  selectionActions: { width: '100%', maxWidth: LAYOUT_WIDTH.library, alignSelf: 'center', paddingHorizontal: 22, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  reading: { alignItems: 'flex-end', ...READING_BUTTON_PLACE },
  banner: { paddingHorizontal: 16, paddingTop: 12 },
  message: { flexDirection: 'row', alignItems: 'flex-start' },
  messageText: { flex: 1 },
  empty: { alignItems: 'flex-start', gap: 12, padding: 24 },
  emptyTitle: { ...TEXT_EMPHASIZED.title3, color: INK.text },
  screen: { backgroundColor: INK.page, flex: 1 },
});
