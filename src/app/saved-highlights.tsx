import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import { currentRow, type Contents } from '../core/document/contents';
import type { PdfSource } from '../core/document/pdf';
import { intersects, selectionRanges } from '../core/document/pdf-passage';
import { HIGHLIGHT_PALETTE, highlightPaintMark, type HighlightColour, type HighlightGroup, type Passage, type SavedHighlight } from '../core/document/saved-highlight';
import type { ReaderBridge } from '../renderer/reader-bridge';
import { INK, useBorders } from './controls';
import { Drawer, DrawerFooter, DrawerList } from './drawer';
import { HighlightExcerpt } from './highlight-excerpt';
import { Icon } from './icon';
import type { HighlightTab } from './lookup-drawer';
import { SelectionButton } from './selection-button';
import { colourHighlight, joinHighlights, orderHighlights, readHighlights, removeHighlights, restoreHighlight, saveHighlightNote } from './saved-highlight-store';
import { TEXT } from './text-styles';
import type { LookupHandle } from './use-lookup';
import { useRowSweep } from './use-sweep';

function Action({ label, onPress }: { label: string; onPress(): void }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={styles.action}>
    <Text style={styles.label}>{label}</Text>
  </Pressable>;
}

function HighlightColours({ selected, choose, inline = false }: {
  selected?: HighlightColour; choose(colour: HighlightColour): void; inline?: boolean;
}) {
  return <View style={styles.palette}>
    {(Object.keys(HIGHLIGHT_PALETTE) as HighlightColour[]).map((colour) => {
      const current = colour === selected;
      return <Pressable key={colour} accessibilityRole="button"
        accessibilityLabel={inline && current ? `Remove ${colour} highlight` : colour}
        accessibilityState={{ selected: current }} style={styles.colourTarget} onPress={() => choose(colour)}>
        <View style={[styles.swatch, inline && styles.inlineSwatch, { backgroundColor: HIGHLIGHT_PALETTE[colour] }]}>
          {current ? <Icon name={inline ? 'close' : 'check'} color="#191919" size={20} /> : null}
        </View>
      </Pressable>;
    })}
  </View>;
}

function HighlightsList({ marks, close, browse, recolour, remove, undo, overlay }: {
  marks: readonly SavedHighlight[]; close(): void; browse(mark: SavedHighlight): void; recolour(id: number): void;
  remove(rows: readonly SavedHighlight[], single: boolean): boolean; undo: ReactNode; overlay: ReactNode;
}) {
  const borders = useBorders();
  const [selected, select] = useState<Set<string> | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [previous, setPrevious] = useState(marks);
  if (previous !== marks) {
    setPrevious(marks);
    // A joined passage can keep one of the checked IDs. It needs a fresh choice.
    if (selected?.size) {
      const current = new Map(marks.map(mark => [mark.id, mark]));
      const kept = new Set(selected);
      for (const mark of previous) {
        const next = current.get(mark.id);
        if (next?.cfi !== mark.cfi || next.note !== mark.note) kept.delete(String(mark.id));
      }
      select(kept);
    }
  }
  const ids = marks.map((mark) => String(mark.id));
  const sweep = useRowSweep<SavedHighlight>({
    ids, values: ids.map((id) => [id]), selected: selected ?? new Set(), enabled: !confirming,
  }, select);
  const { ref, ...list } = sweep.list;
  const toggle = (id: string) => select((was) => {
    const next = new Set(was);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const confirm = () => {
    if (!selected?.size) return;
    const batch = marks.filter(mark => selected.has(String(mark.id)));
    setConfirming(true);
    Alert.alert(`Delete ${batch.length} highlight${batch.length === 1 ? '' : 's'}?`, undefined, [
      { text: 'Cancel', style: 'cancel', onPress: () => setConfirming(false) },
      { text: 'Delete', style: 'destructive', onPress: () => {
        setConfirming(false);
        if (remove(batch, false)) select(null);
      } },
    ]);
  };
  const menu = (mark: SavedHighlight) => Alert.alert('Highlight', mark.text, [
    { text: 'Recolour', onPress: () => recolour(mark.id) },
    { text: 'Remove', style: 'destructive', onPress: () => remove([mark], true) },
    { text: 'Cancel', style: 'cancel' },
  ]);
  const allSelected = selected?.size === marks.length;
  return <Drawer visible title="Highlights" onClose={close} selectionFooter={!!selected}
    leadingAction={selected ? { label: allSelected ? 'Deselect all' : 'Select all',
      onPress: () => select(allSelected ? new Set() : new Set(ids)) } : undefined}
    action={{ label: selected ? 'Cancel' : 'Select', disabled: !marks.length, onPress: () => select(selected ? null : new Set()) }}>
    <GestureDetector gesture={sweep.gesture}>
      <DrawerList {...list} listRef={ref} data={marks} style={selected ? styles.selectionList : undefined} keyExtractor={(item) => String(item.id)}
        ListEmptyComponent={<DrawerFooter>No highlights.</DrawerFooter>}
        renderItem={({ item, index }) => {
          const checked = selected?.has(String(item.id));
          return <View>
            {(!index || item.chapterKey !== marks[index - 1].chapterKey) ?
              <Text accessibilityRole="header" style={styles.chapter}>{item.chapter}</Text> : null}
            <View style={styles.row}>
              <Pressable accessibilityRole={selected ? 'checkbox' : 'button'} accessibilityState={selected ? { checked } : undefined}
                accessibilityLabel={item.note ? `${item.text}, has note` : item.text}
                style={styles.excerpt} onPress={sweep.guard(() => selected ? toggle(String(item.id)) : browse(item))}>
                {selected ? <View style={[styles.check, { borderColor: borders.line }]}>{checked ? <Icon name="check" color={INK.text} size={16} /> : null}</View> : null}
                <HighlightExcerpt mark={item} />
              </Pressable>
              {!selected ? <Pressable accessibilityRole="button" accessibilityLabel={`Actions for ${item.text}`} style={styles.more}
                onPress={() => menu(item)}><Icon name="more" size={21} color={INK.text} /></Pressable> : null}
            </View>
          </View>;
        }} />
    </GestureDetector>
    {undo}
    {selected ? <SelectionButton action="Delete" count={selected.size} onPress={confirm} /> : null}
    {overlay}
  </Drawer>;
}

function sharesBlock(a: Passage, b: Passage) {
  if (a.cfi.startsWith('pdf-selection:')) {
    // Earlier PDF marks use speech Blocks, which exclude silent passages
    // and can change independently of the original PDF offsets.
    const ranges = selectionRanges(a.cfi);
    return selectionRanges(b.cfi).some(r => ranges.some(s => intersects(r, s)));
  }
  return a.section === b.section && a.block <= b.endBlock && b.block <= a.endBlock;
}

export function SavedHighlights({ document, pdf, lookup, bridge, contents, anchors, listOpen, closeList, renderLookup }: {
  pdf?: PdfSource;
  document: string; lookup: LookupHandle; bridge: ReaderBridge; contents: Contents;
  anchors: ReadonlyMap<number, ReadonlyMap<string, number>>; listOpen: boolean; closeList?(): void;
  renderLookup(tab: HighlightTab): ReactNode;
}) {
  const [marks, setMarks] = useState<SavedHighlight[]>([]);
  const [palette, setPalette] = useState<number | null>(null);
  if (!listOpen && palette !== null) setPalette(null);
  const [removed, setRemoved] = useState<SavedHighlight | null>(null);
  const load = useRef<{ document: string; pdf?: PdfSource; failed: boolean } | null>(null);
  useEffect(() => {
    // Retry a refused initial read when Highlights opens, without reading
    // again on every Drawer visit or alerting again on dismissal.
    const last = load.current;
    if (last?.document === document && last.pdf === pdf && (!listOpen || !last.failed)) return;
    load.current = { document, pdf, failed: true };
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMarks(readHighlights(document, pdf));
      load.current.failed = false;
    } catch (error) { Alert.alert('Could not read highlights', String(error)); }
  }, [document, pdf, listOpen]);
  const publish = bridge.setSavedHighlights;
  // A tap from the previous paint can arrive after a chapter joins its
  // marks. Each automatic join keeps the newest (highest) ID in the group.
  const [absorbed, setAbsorbed] = useState<ReadonlyMap<number, number>>(() => new Map());
  function currentMark(id?: number | null) {
    if (id == null) return;
    while (absorbed.has(id)) id = absorbed.get(id)!;
    return marks.find(mark => mark.id === id);
  }
  const edit = lookup.selection?.highlight;
  const edited = currentMark(edit?.id);
  // A chapter can join passages in the same update as the editor opens.
  const writingTarget = currentMark(lookup.writingNote?.id);
  const directNote = lookup.selection?.directNote;
  const writing = directNote ? edited?.id : writingTarget?.id;
  // A later failed read or another group's failed transaction must never
  // leave the old Note editable after its row has absorbed other writing.
  const publishJoin = useCallback((group: HighlightGroup, joined: SavedHighlight) => {
    const replaced = new Set(group.members.map(member => member.id));
    replaced.add(joined.id);
    setMarks(current => orderHighlights([...current.filter(row => !replaced.has(row.id)), joined], pdf));
  }, [pdf]);
  const deferredJoin = useRef(false);
  const upgrade = useEffectEvent((groups: HighlightGroup[]) => {
    try {
      for (const group of groups) {
        // Keep the original excerpts separate until Undo can put its Note
        // back in order and any open editor has saved its own contribution.
        if ((removed && (removed.cfi === group.passage.cfi || sharesBlock(removed, group.passage))) ||
          (writing != null && group.members.some(member => member.id === writing))) {
          deferredJoin.current = true;
          continue;
        }
        const joined = joinHighlights(document, group, { kind: 'upgrade' });
        if (!joined) continue;
        publishJoin(group, joined);
        setAbsorbed(previous => {
          const next = new Map(previous);
          for (const { id } of group.members) if (id !== joined.id) next.set(id, joined.id);
          return next;
        });
        const editing = edited?.id;
        if (editing && group.members.some(member => member.id === editing)) {
          lookup.editHighlight(joined.id, joined.cfi);
        }
      }
    } catch (error) { Alert.alert('Could not change highlights', String(error)); }
  });
  const paint = useEffectEvent(() => {
    deferredJoin.current = false;
    publish(marks.map(highlightPaintMark), groups => upgrade(groups));
  });
  useEffect(() => { paint(); }, [marks, publish]);
  useEffect(() => {
    // Ask for the current members instead of replaying the old measurement.
    if (deferredJoin.current) paint();
  }, [removed, writing]);
  useEffect(() => {
    if (!removed) return;
    const timer = setTimeout(() => setRemoved(null), 6000);
    return () => clearTimeout(timer);
  }, [removed]);
  const location = lookup.selection?.location;
  const exact = location && marks.find((mark) => mark.cfi === location.cfi);
  const active = currentMark(location?.inside) ?? exact;
  const rowAt = (section: number, block: number) => currentRow(contents, { sectionIndex: section, block, anchorsBySection: anchors })?.row;
  const pdfPage = location?.cfi.match(/^pdf-selection:1:(\d+)\./)?.[1];
  const first = location && pdfPage === undefined ? rowAt(location.section, location.block) : undefined;
  const crossesChapter = !!location && pdfPage === undefined && first !== rowAt(location.section, location.endBlock);
  const chapter = first === undefined ? `Section ${(location?.section ?? 0) + 1}` : contents.rows[first].label;
  const chapterKey = first === undefined ? `section-${location?.section}` : `chapter-${first}`;
  const selecting = lookup.selection?.selecting;
  const { highlightOnly, editHighlight } = lookup;
  const hasSelection = !!lookup.selection;
  useEffect(() => {
    if (!highlightOnly || !hasSelection || selecting || edit) return;
    // Enter the palette without writing. Existing passages take their full range.
    editHighlight(active?.id ?? null, active?.cfi);
  }, [highlightOnly, hasSelection, selecting, edit, active, editHighlight]);
  const pendingWrite = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => pendingWrite.current?.(), [document, location?.cfi, lookup.selection?.session, lookup.selection?.mode, edit?.id]);
  const measure = bridge.measureHighlight;
  const writeSelection = useCallback((passage: Passage, moving?: SavedHighlight, colour?: HighlightColour) => {
    pendingWrite.current?.();
    try {
      const rows = readHighlights(document);
      const snapshot = rows.filter(row => row.section === passage.section);
      // Include every mark in the section if a candidate exists, to pick
      // up old overlap chains.
      const others = snapshot.filter(row => row.id !== moving?.id);
      const finish = (group: HighlightGroup | null) => {
        try {
          if (!group) throw new Error('The selected passage could not be located.');
          const page = selectionRanges(group.passage.cfi)[0]?.page;
          const place = page === undefined ? { chapter, chapterKey }
            : { chapter: 'Page ' + (page + 1), chapterKey: 'pdf-page-' + page };
          const action = moving ? { kind: 'move' as const, mark: moving, ...place }
            : { kind: 'save' as const, ...place, colour };
          const joined = joinHighlights(document, group, action, snapshot);
          if (!joined) throw new Error('The highlights changed. Select the passage again.');
          // The first successful read can be the snapshot for this save.
          if (load.current?.failed) {
            setMarks(rows);
            load.current.failed = false;
          }
          publishJoin(group, joined);
          setRemoved(null);
          editHighlight(joined.id, joined.cfi);
        } catch (error) { Alert.alert('Could not change highlights', String(error)); }
      };
      if (others.some(row => sharesBlock(row, passage))) {
        pendingWrite.current = measure(passage, others.map(highlightPaintMark), finish);
      } else finish({ passage, members: [] });
    } catch (error) { Alert.alert('Could not change highlights', String(error)); }
  }, [document, measure, chapter, chapterKey, editHighlight, publishJoin]);
  const adjusted = lookup.selection?.adjusted;
  useEffect(() => {
    if (!edited || edit?.expandingTo || selecting || !location || crossesChapter || edited.cfi === location.cfi) return;
    if (adjusted === false) {
      // Opening a mark is never a resize. Only the palette needs handles.
      if (!directNote) editHighlight(edited.id, edited.cfi);
      return;
    }
    writeSelection(location, edited);
    return () => pendingWrite.current?.();
  }, [edited, edit?.expandingTo, selecting, location, crossesChapter, adjusted, directNote, editHighlight, writeSelection]);
  const publishEdit = (updated: SavedHighlight) =>
    setMarks(current => current.map(row => row.id === updated.id ? updated : row));
  const change = <T,>(write: () => T, update: (result: T) => void) => {
    try { update(write()); return true; }
    catch (error) { Alert.alert('Could not change highlights', String(error)); return false; }
  };
  const deleteRows = (rows: readonly SavedHighlight[]) => change(() => removeHighlights(document, rows), () => {
    // The transaction removed exactly these rows. A second read could fail
    // after commit, leaving the deleted passage on screen without Undo.
    const ids = new Set(rows.map(row => row.id));
    setMarks(current => current.filter(mark => !ids.has(mark.id)));
  });
  const finishPalette = () => setPalette(null);
  const openHighlight = () => {
    if (selecting) return;
    if (active && !(lookup.selection?.adjusted && !exact)) {
      lookup.editHighlight(active.id, active.cfi);
    } else if (location && !crossesChapter) {
      writeSelection(location);
    } else {
      lookup.editHighlight(null);
    }
  };
  const settling = !!(edited && !directNote && edited.cfi !== location?.cfi);
  const chooseInlineColour = (colour: HighlightColour) => {
    if (!location || crossesChapter || selecting || settling || edit?.expandingTo) return;
    if (!edited) {
      writeSelection(location, undefined, colour);
    } else if (edited.colour === colour) {
      if (deleteRows([edited])) lookup.editHighlight(null);
    } else {
      change(() => colourHighlight(document, edited.id, colour), publishEdit);
    }
  };
  const remove = (rows: readonly SavedHighlight[], single: boolean) => {
    if (!deleteRows(rows)) return false;
    setRemoved(single ? rows[0] : null);
    return true;
  };
  const undo = removed ? <Action label="Undo remove" onPress={() => {
    change(() => restoreHighlight(document, removed), () => {
      // The insert committed this exact row, even if the next read fails.
      setMarks(current => orderHighlights([...current, removed], pdf));
      setRemoved(null);
    });
  }} /> : null;
  const selectedColour = marks.find((mark) => mark.id === palette)?.colour;
  const colourPicker = palette !== null ? <View style={styles.overlay}>
    <Pressable accessibilityRole="button" accessibilityLabel="Close colours" style={StyleSheet.absoluteFill} onPress={finishPalette} />
    <HighlightColours selected={selectedColour} choose={(colour) => {
      if (change(() => colourHighlight(document, palette, colour), publishEdit)) finishPalette();
    }} />
  </View> : null;
  return <>
    {/* The callbacks read pendingWrite only when a press invokes them. */}
    {/* eslint-disable-next-line react-hooks/refs */}
    {renderLookup({
      onHighlight: openHighlight, writingTarget,
      noteTarget: location && !crossesChapter && !selecting && !settling && !edit?.expandingTo ? edited : undefined,
      onSaveNote: (id, text, createdAt) => change(() => saveHighlightNote(document, id, text, createdAt), publishEdit),
      highlightContent: <ScrollView contentContainerStyle={styles.highlightTab}>
        {location && !crossesChapter ? <HighlightColours inline selected={edited?.colour} choose={chooseInlineColour} /> :
          <DrawerFooter>Select a passage within one chapter.</DrawerFooter>}
        {edited?.note ? <Text selectable style={styles.passage}>{edited.note}</Text> : null}
      </ScrollView>,
    })}
    {listOpen ? <HighlightsList marks={marks} close={() => closeList?.()} overlay={colourPicker} undo={undo} recolour={setPalette} remove={remove}
      browse={(mark) => bridge.browse(mark.section, '', mark.cfi)} /> : null}
    {palette !== null && listOpen ? <Pressable accessibilityLabel="Close colours"
      accessibilityRole="button" style={StyleSheet.absoluteFill} onPress={finishPalette} /> : null}
  </>;
}

const styles = StyleSheet.create({
  selectionList: { flexGrow: 1 },
  row: { flexDirection: 'row', paddingHorizontal: 16, alignItems: 'center' },
  check: { width: 21, height: 21, borderRadius: 11, borderWidth: 1, justifyContent: 'center', alignItems: 'center' },
  excerpt: { minHeight: 48, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 },
  chapter: { ...TEXT.subhead, color: INK.quiet, paddingHorizontal: 16, paddingTop: 12 },
  action: { minHeight: 44, paddingHorizontal: 10, justifyContent: 'center' },
  label: { ...TEXT.body, color: INK.text },
  more: { width: 44, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  overlay: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  palette: { borderRadius: 32, backgroundColor: INK.panel, padding: 8, gap: 5, flexDirection: 'row' },
  highlightTab: { alignItems: 'center', padding: 12, gap: 16 },
  passage: { ...TEXT.body, color: INK.text, alignSelf: 'stretch', paddingHorizontal: 4 },
  colourTarget: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  swatch: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  inlineSwatch: { width: 34, height: 34, borderRadius: 17 },
});
