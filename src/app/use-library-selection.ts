import { highlightDeletionNotice } from './saved-highlight-store';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { asDocumentId } from '../core/document';
import { browsedTree, folderAt, selectionPlan, targetKey, type LibraryTarget, type SelectionScope } from '../core/folders';
import type { ScreenProps } from './routes';
import { useShell } from './routes';

const describe = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * Selection is page-local; submitted work survives blur, but its completion cannot restore an old selection.
 * `rows` are the rows on show, and `scope` where they come from: a Folder's own rows, or search results from
 * any Folders (#339). Search's query cannot change while selecting, so neither can the scope.
 */
export function useLibrarySelection(navigation: Pick<ScreenProps<'Library' | 'Folder'>['navigation'], 'addListener'>, rows: readonly LibraryTarget[], remove: (id: string) => Promise<void>, scope: SelectionScope = 'folder') {
  const { library } = useShell();
  const [active, setActive] = useState(false);
  const [keys, setKeys] = useState<Set<string>>(new Set());
  const [moving, setMoving] = useState(false);
  const [working, setWorking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const locked = useRef(false);
  const generation = useRef(0);
  const latest = useRef(library);
  useLayoutEffect(() => { latest.current = library; }, [library]);
  const selected = rows.filter((row) => keys.has(targetKey(row)));
  const clear = useCallback(() => {
    generation.current++;
    setActive(false); setKeys(new Set()); setMoving(false); setConfirming(false);
  }, []);
  useEffect(() => navigation.addListener('blur', clear), [navigation, clear]);
  useEffect(() => () => { generation.current++; }, []);

  /** Empty from the Library's `…`; with the entry already selected from that entry's own actions (#136). */
  const begin = (target?: LibraryTarget) => {
    if (locked.current || library.folders.getSnapshot().busy) return;
    generation.current++;
    setKeys(new Set(target ? [targetKey(target)] : [])); setActive(true);
  };
  const toggle = (target: LibraryTarget) => {
    if (locked.current || moving || confirming) return;
    setKeys((was) => {
      const next = new Set(was); const key = targetKey(target);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };
  const selectAll = () => {
    if (locked.current || moving || confirming) return;
    setKeys(selected.length === rows.length ? new Set() : new Set(rows.map(targetKey)));
  };
  const label = (target: LibraryTarget) => target.kind === 'folder'
    ? folderAt(library.folderSnapshot.tree, target.id).name
    : library.entries.find((entry) => entry.id === target.id)?.title ?? target.id;

  const deleteSelected = () => {
    if (locked.current || !selected.length || confirming) return;
    const token = generation.current;
    const batch = selected.map((target) => ({ ...target }));
    const names = batch.map(label);
    const snapshot = library.folders.getSnapshot();
    const documentIds = library.entries.map((entry) => entry.id);
    let plan: ReturnType<typeof selectionPlan>;
    let highlightNotice: string;
    try { plan = selectionPlan(browsedTree(snapshot), batch, documentIds, scope); highlightNotice = highlightDeletionNotice(plan.documents); }
    catch (error) { library.report(describe(error), 'delete'); return; }
    setConfirming(true);
    Alert.alert('Delete selected entries?',
      `This will delete ${plan.documents.size} document${plan.documents.size === 1 ? '' : 's'} and ${plan.folders.size} folder${plan.folders.size === 1 ? '' : 's'}. ` +
      'Reading and downloads for these documents will stop, and their downloaded audio will be deleted. The original files are kept. This cannot be undone.' + highlightNotice, [
        { text: 'Cancel', style: 'cancel', onPress: () => setConfirming(false) },
        { text: 'Delete', style: 'destructive', onPress: () => {
          if (token !== generation.current || locked.current) return;
          setConfirming(false);
          const now = latest.current;
          try {
            now.assertWritable();
            const current = now.folders.getSnapshot();
            const currentPlan = selectionPlan(browsedTree(current), batch, now.entries.map((entry) => entry.id), scope);
            if (current.tree !== snapshot.tree || current.unsavedVisit !== snapshot.unsavedVisit ||
                currentPlan.documents.size !== plan.documents.size ||
                [...currentPlan.documents].some((id) => !plan.documents.has(id))) {
              throw new Error('The selected contents changed. Review them and confirm deletion again.');
            }
          } catch (error) { now.report(describe(error), 'delete'); return; }
          const complete = now.beginOperation('delete');
          locked.current = true; setWorking(true);
          let completed = 0;
          void now.folders.deleteEntries(batch, now.entries.map((entry) => entry.id), async (id) => {
            const document = asDocumentId(id);
            if (!document || !latest.current.current(document)) throw new Error('That document is no longer in the Library.');
            await remove(id);
          }, (target) => {
            completed++;
            if (token === generation.current) setKeys((was) => { const next = new Set(was); next.delete(targetKey(target)); return next; });
          }, scope).then(() => {
            complete();
            if (token === generation.current) clear();
          }).catch((error: unknown) => {
            now.report(`Deletion stopped at “${names[completed]}”. ${describe(error)} ` +
              `Completed: ${names.slice(0, completed).join(', ') || 'none'}. Not attempted: ${names.slice(completed + 1).join(', ') || 'none'}. ` +
              'The failed entry may already have lost some contents or downloaded audio. Remaining entries have been kept.', 'delete');
          }).finally(() => { locked.current = false; setWorking(false); });
        } },
      ]);
  };
  return {
    active, selected, moving, working, confirming, begin, toggle, selectAll, deleteSelected,
    sweepTo: (next: Set<string>) => {
      if (locked.current || moving || confirming || latest.current.folders.getSnapshot().busy) return;
      setActive(true);
      setKeys(next);
    },
    cancel: () => { if (!locked.current) clear(); },
    openMove: () => { if (!locked.current && selected.length) setMoving(true); },
    closeMove: () => setMoving(false),
    moved: clear,
  };
}
