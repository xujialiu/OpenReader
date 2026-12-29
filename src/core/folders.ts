/** Device-local Library organization. Document identities and positions never change with their Folder. */
import { caseFold } from 'unicode-case-folding';

export type FolderId = string;
export interface Folder { id: FolderId; name: string; parent: FolderId | null }
export interface FolderTree {
  version: 1;
  folders: readonly Folder[];
  /** Missing membership means the Library root. */
  documents: Readonly<Record<string, FolderId>>;
  current: FolderId | null;
}
export const emptyFolders = (): FolderTree => ({ version: 1, folders: [], documents: {}, current: null });

export function folderAt(tree: FolderTree, id: FolderId): Folder {
  const found = tree.folders.find((folder) => folder.id === id);
  if (!found) throw new Error('That folder no longer exists.');
  return found;
}
export function folderPath(tree: FolderTree, id: FolderId | null): string {
  const names = [];
  while (id !== null) {
    const folder = folderAt(tree, id);
    // Keep the arrow outside the name's bidi run. Printable ASCII needs no isolate.
    names.push(/^[ -~]+$/.test(folder.name) ? folder.name : `\u2068${folder.name}\u2069`);
    id = folder.parent;
  }
  return ['Library', ...names.reverse()].join(' → ');
}
export function childFolders(tree: FolderTree, parent: FolderId | null): Folder[] {
  return tree.folders.filter((folder) => folder.parent === parent)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) || a.id.localeCompare(b.id));
}
export function folderSubtree(tree: FolderTree, id: FolderId): Set<FolderId> {
  folderAt(tree, id);
  const ids = new Set([id]);
  const queue = [id];
  for (let i = 0; i < queue.length; i++) {
    for (const folder of tree.folders) if (folder.parent === queue[i] && !ids.has(folder.id)) {
      ids.add(folder.id);
      queue.push(folder.id);
    }
  }
  return ids;
}
/** Count only immediate children that still exist in the Library; unused import/removal memberships do not count. */
export function directFolderCounts(tree: FolderTree, documents: readonly string[]): Map<FolderId, { documents: number; folders: number }> {
  const counts = new Map(tree.folders.map((folder) => [folder.id, { documents: 0, folders: 0 }]));
  for (const folder of tree.folders) {
    const count = folder.parent === null ? undefined : counts.get(folder.parent);
    if (count) count.folders++;
  }
  for (const document of documents) {
    const count = counts.get(tree.documents[document]);
    if (count) count.documents++;
  }
  return counts;
}
/** Two names in one Folder are the same when they are after trimming, NFC and ignoring letter case: Folders' and Documents' alike. */
export const nameKey = (name: string) => caseFold(name.trim().normalize('NFC')).normalize('NFC');
export function folderNameProblem(tree: FolderTree, name: string, parent: FolderId | null, except?: FolderId): string | null {
  if (!name.trim()) return 'Enter a folder name.';
  if (tree.folders.some((folder) => folder.parent === parent && folder.id !== except && nameKey(folder.name) === nameKey(name.trim()))) {
    return 'A folder with this name already exists here. Rename it first.';
  }
  return null;
}
/**
 * Two Documents in one Folder cannot share a name either (#227), as two
 * Folders cannot; a Document and a Folder still may (design 0069). `documents`
 * is the Library's entries, so a membership left by an import or a removal
 * that never finished counts for nothing. Names already alike are left as they
 * are: the rule refuses a new one.
 */
export function documentNameProblem(tree: FolderTree, documents: readonly { id: string; title: string }[], name: string, parent: FolderId | null, except?: string): string | null {
  if (!name.trim()) return 'Enter a name.';
  if (documents.some((document) => document.id !== except && (tree.documents[document.id] ?? null) === parent && nameKey(document.title) === nameKey(name))) {
    return DOCUMENT_NAME_TAKEN;
  }
  return null;
}
const DOCUMENT_NAME_TAKEN = 'A document with this name already exists here. Rename it first.';
/** `name` if no Document in `parent` has it, otherwise the first of "name 2", "name 3", … free there: what Keep Both calls the new one, as Files does. */
export function freeDocumentName(tree: FolderTree, documents: readonly { id: string; title: string }[], name: string, parent: FolderId | null): string {
  const base = name.trim();
  let next = base;
  for (let n = 2; documentNameProblem(tree, documents, next, parent); n++) next = `${base} ${n}`;
  return next;
}
function parentExists(tree: FolderTree, parent: FolderId | null): void { if (parent !== null) folderAt(tree, parent); }
export function putFolder(tree: FolderTree, folder: Folder): FolderTree {
  parentExists(tree, folder.parent);
  const problem = folderNameProblem(tree, folder.name, folder.parent, folder.id);
  if (problem) throw new Error(problem);
  const exists = tree.folders.some((one) => one.id === folder.id);
  if (folder.parent === folder.id || (exists && folder.parent !== null && folderSubtree(tree, folder.id).has(folder.parent))) {
    throw new Error('A folder cannot be moved into itself or one of its subfolders.');
  }
  const next = { ...folder, name: folder.name.trim() };
  return { ...tree, folders: exists ? tree.folders.map((one) => one.id === folder.id ? next : one) : [...tree.folders, next] };
}
export function placeDocument(tree: FolderTree, document: string, parent: FolderId | null): FolderTree {
  parentExists(tree, parent);
  const documents = { ...tree.documents };
  if (parent === null) delete documents[document];
  else documents[document] = parent;
  return { ...tree, documents };
}
export function withoutFolder(tree: FolderTree, id: FolderId): FolderTree {
  const removed = folderSubtree(tree, id);
  return { ...tree, folders: tree.folders.filter((folder) => !removed.has(folder.id)),
    documents: Object.fromEntries(Object.entries(tree.documents).filter(([, parent]) => !removed.has(parent))),
    current: tree.current !== null && removed.has(tree.current) ? null : tree.current };
}

function record(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function exactKeys(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
}
/** Refuse corrupt/newer/unknown data instead of silently flattening the owner's organization. Only a stale browsing location falls back to root. */
export function parseFolders(text: string): FolderTree {
  const value: unknown = JSON.parse(text);
  const invalid = () => new Error('The saved folders cannot be read by this version. The file has been kept unchanged.');
  if (!record(value) || !exactKeys(value, ['version', 'folders', 'documents', 'current']) || value.version !== 1 ||
      !Array.isArray(value.folders) || !record(value.documents) || (value.current !== null && typeof value.current !== 'string')) throw invalid();
  const folders: Folder[] = [];
  for (const folder of value.folders) {
    if (!record(folder) || !exactKeys(folder, ['id', 'name', 'parent']) || typeof folder.id !== 'string' || !folder.id ||
        typeof folder.name !== 'string' || !folder.name.trim() || folder.name !== folder.name.trim() ||
        (folder.parent !== null && typeof folder.parent !== 'string') || folders.some((one) => one.id === folder.id)) throw invalid();
    folders.push({ id: folder.id, name: folder.name, parent: folder.parent });
  }
  const documents: Record<string, string> = {};
  const tree: FolderTree = { version: 1, folders, documents, current: value.current };
  // Older writers accepted siblings such as Straße and STRASSE. They can
  // still be browsed and renamed by ID; new names use full case folding.
  const legacyNames = new Set<string>();
  for (const folder of folders) {
    const key = JSON.stringify([folder.parent, folder.name.normalize('NFC').toLowerCase()]);
    if (legacyNames.has(key)) throw invalid();
    legacyNames.add(key);
    const seen = new Set([folder.id]);
    let parent = folder.parent;
    while (parent !== null) {
      if (seen.has(parent)) throw invalid();
      seen.add(parent);
      const found = folders.find((one) => one.id === parent);
      if (!found) throw invalid();
      parent = found.parent;
    }
  }
  for (const [id, parent] of Object.entries(value.documents)) {
    if (!id || typeof parent !== 'string' || !folders.some((one) => one.id === parent)) throw invalid();
    Object.defineProperty(documents, id, { value: parent, enumerable: true, writable: true, configurable: true });
  }
  if (tree.current !== null && !folders.some((one) => one.id === tree.current)) tree.current = null;
  return tree;
}

export type LibraryTarget = { kind: 'folder' | 'document'; id: string };
export const targetKey = (target: LibraryTarget): string => `${target.kind}:${target.id}`;

/**
 * Where a selection was made, which decides what it may hold (#339, design
 * 0090). `folder`: the rows of the Folder being browsed, its Folders and
 * Documents alike, all of one level (#128). `results`: the rows Library Search
 * found, which are Documents only and may sit in any Folders.
 */
export type SelectionScope = 'folder' | 'results';

/**
 * What the move drawer offers at `shown` while `moving` leaves `from` (#151):
 * whether its `Move` can act there, and the Folders it lists. Every child
 * Folder is listed, a Folder being moved included, as Files lists it; `Move`
 * cannot act where the entries already are, nor inside a Folder being moved.
 * Search results come from many Folders, so `from` is only where the drawer
 * opens: `Move` acts wherever at least one of them is not already (#339).
 */
export function moveChoice(tree: FolderTree, moving: readonly LibraryTarget[], from: FolderId | null, shown: FolderId | null, scope: SelectionScope = 'folder'): { canMove: boolean; folders: Folder[] } {
  if (scope === 'results') {
    return { canMove: moving.some((one) => (tree.documents[one.id] ?? null) !== shown), folders: childFolders(tree, shown) };
  }
  const inside = new Set(moving.flatMap((one) =>
    one.kind === 'folder' && tree.folders.some((folder) => folder.id === one.id) ? [...folderSubtree(tree, one.id)] : []));
  return { canMove: shown !== from && !(shown !== null && inside.has(shown)), folders: childFolders(tree, shown) };
}

/** Reject stale, cross-level or duplicate selections before any side effect; a selection of results holds live Documents from any level. */
export function selectionPlan(tree: FolderTree, targets: readonly LibraryTarget[], documents: readonly string[], scope: SelectionScope = 'folder') {
  if (!targets.length) throw new Error('Select at least one entry.');
  const live = new Set(documents);
  const keys = new Set<string>();
  const folders = new Set<FolderId>();
  const plans = targets.map((target) => {
    const key = targetKey(target);
    if (keys.has(key)) throw new Error('An entry was selected twice.');
    keys.add(key);
    if (scope === 'results' && target.kind !== 'document') throw new Error('The selected entries changed. Review the selection and try again.');
    const parent = target.kind === 'folder' ? folderAt(tree, target.id).parent : tree.documents[target.id] ?? null;
    if ((scope === 'folder' && parent !== tree.current) || (target.kind === 'document' && !live.has(target.id))) {
      throw new Error('The selected entries changed. Review the selection and try again.');
    }
    const subtree = target.kind === 'folder' ? folderSubtree(tree, target.id) : new Set<FolderId>();
    for (const id of subtree) folders.add(id);
    return { target, documents: target.kind === 'document' ? [target.id] : documents.filter((id) => subtree.has(tree.documents[id])) };
  });
  return { plans, folders, documents: new Set(plans.flatMap((plan) => plan.documents)) };
}

/**
 * Build the complete move in memory; conflict or write failure never publishes an earlier subset.
 *
 * `titles` names the Library's Documents, by Document Id, so that a Document is
 * not moved into a Folder already holding one of its name (#227); two of the
 * selection with one name refuse each other. A Document it does not name is
 * moved unchecked.
 *
 * A selection of results leaves the Documents already in `parent` where they
 * are, and still counts their names; it refuses only when every one of them is
 * already there (#339).
 */
export function moveSelection(tree: FolderTree, targets: readonly LibraryTarget[], documents: readonly string[], parent: FolderId | null, titles: Readonly<Record<string, string>> = {}, scope: SelectionScope = 'folder'): FolderTree {
  const plan = selectionPlan(tree, targets, documents, scope);
  parentExists(tree, parent);
  const moving = scope === 'results' ? targets.filter((target) => (tree.documents[target.id] ?? null) !== parent) : targets;
  if (scope === 'folder' ? parent === tree.current : !moving.length) throw new Error('Choose a different destination.');
  if (parent !== null && plan.folders.has(parent)) throw new Error('A selection cannot be moved into itself or its subfolders.');
  const occupied = new Set<string>();
  for (const [id, title] of Object.entries(titles)) {
    if ((tree.documents[id] ?? null) === parent) occupied.add(nameKey(title));
  }
  const membership = { ...tree.documents };
  let next = { ...tree, documents: membership };
  for (const target of moving) {
    if (target.kind === 'document') {
      const title: string | undefined = titles[target.id];
      if (title !== undefined) {
        const key = nameKey(title);
        if (!key) throw new Error(`“${title}”: Enter a name.`);
        if (occupied.has(key)) throw new Error(`“${title}”: ${DOCUMENT_NAME_TAKEN}`);
        occupied.add(key);
      }
      if (parent === null) delete membership[target.id];
      else membership[target.id] = parent;
    } else {
      const folder = folderAt(next, target.id);
      const problem = folderNameProblem(next, folder.name, parent, target.id);
      if (problem) throw new Error(`“${folder.name}”: ${problem}`);
      next = putFolder(next, { ...folder, parent });
    }
  }
  return next;
}

export interface FolderSnapshot {
  tree: FolderTree;
  busy: boolean;
  problem: string | null;
  /** The page is already visible even if remembering it failed (#1054). */
  unsavedVisit?: FolderId | null;
}
export function browsedTree({ tree, unsavedVisit }: FolderSnapshot): FolderTree {
  return unsavedVisit === undefined ? tree : { ...tree, current: unsavedVisit };
}
/** Synchronous durable mutations; listeners see a change only after its write succeeds. */
export function createFolderStore(io: { read(): string | null; write(text: string): void; id(): string }) {
  let snapshot: FolderSnapshot;
  try {
    const text = io.read();
    snapshot = { tree: text === null ? emptyFolders() : parseFolders(text), busy: false, problem: null };
  } catch (error) {
    snapshot = { tree: emptyFolders(), busy: false, problem: error instanceof Error ? error.message : String(error) };
  }
  const listeners = new Set<() => void>();
  const emit = () => { for (const listener of listeners) listener(); };
  const writable = () => {
    if (snapshot.problem) throw new Error(snapshot.problem);
    if (snapshot.busy) throw new Error('Wait for the deletion to finish.');
  };
  const currentTree = () => browsedTree(snapshot);
  const publish = (tree: FolderTree) => {
    snapshot = { tree, busy: snapshot.busy, problem: snapshot.problem };
    emit();
  };
  const save = (tree: FolderTree) => {
    io.write(JSON.stringify(tree));
    publish(tree);
  };
  const registerWithTree = (tree: FolderTree, register: () => void) => {
    const before = snapshot.tree;
    io.write(JSON.stringify(tree));
    try { register(); }
    catch (problem) {
      io.write(JSON.stringify(before));
      throw problem;
    }
    publish(tree);
  };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    writable,
    visit(id: FolderId | null) {
      writable(); parentExists(snapshot.tree, id);
      if (id === snapshot.tree.current) {
        if (snapshot.unsavedVisit !== undefined) publish(snapshot.tree);
        return;
      }
      const next = { ...snapshot.tree, current: id };
      try { io.write(JSON.stringify(next)); }
      catch (error) {
        // Keep the last committed hierarchy. Use the open page for commands
        // and include its location in the next successful Folder write.
        snapshot = { ...snapshot, unsavedVisit: id };
        emit();
        throw error;
      }
      publish(next);
    },
    create(name: string, parent: FolderId | null): FolderId {
      writable();
      const id = io.id();
      if (!id || snapshot.tree.folders.some((folder) => folder.id === id)) throw new Error('Could not create a unique folder. Try again.');
      save(putFolder(currentTree(), { id, name, parent }));
      return id;
    },
    rename(id: FolderId, name: string) { writable(); save(putFolder(currentTree(), { ...folderAt(snapshot.tree, id), name })); },
    moveFolder(id: FolderId, parent: FolderId | null) { writable(); save(putFolder(currentTree(), { ...folderAt(snapshot.tree, id), parent })); },
    place(document: string, parent: FolderId | null) { writable(); save(placeDocument(currentTree(), document, parent)); },
    /** Plan all missing levels without publishing empty Folders during conversion or a prompt. */
    planImport(parent: FolderId | null, path: readonly string[]) {
      writable();
      const before = snapshot;
      let tree = currentTree();
      for (const name of path) {
        const existing = tree.folders.find(folder => folder.parent === parent && nameKey(folder.name) === nameKey(name));
        const id = existing?.id ?? io.id();
        if (!existing) {
          if (!id || tree.folders.some(folder => folder.id === id)) throw new Error('Could not create a unique folder. Try again.');
          tree = putFolder(tree, { parent, name, id });
        }
        parent = id;
      }
      return { tree, parent, commit(document: string, register: () => void) {
        writable();
        if (snapshot !== before) throw new Error('The folder changed during import. Try again.');
        registerWithTree(placeDocument(tree, document, parent), register);
      } };
    },
    /** Copy the winning locations before changing catalogue keys (#1061).
     * Old memberships are harmless until reassigned, as after a Delete.
     * Keeping them here also protects a launch interrupted before register. */
    migrateDocuments(changes: readonly { from: string; to: string }[], register: () => void) {
      if (!changes.length) return register();
      writable();
      const tree = currentTree();
      const documents = { ...tree.documents };
      let changed = false;
      for (const { from, to } of changes) {
        const parent = tree.documents[from];
        if (parent === documents[to]) continue;
        if (parent === undefined) delete documents[to];
        else documents[to] = parent;
        changed = true;
      }
      if (!changed) return register();
      registerWithTree({ ...tree, documents }, register);
    },
    moveEntries(targets: readonly LibraryTarget[], documents: readonly string[], parent: FolderId | null, titles?: Readonly<Record<string, string>>, scope: SelectionScope = 'folder') {
      writable();
      save(moveSelection(currentTree(), targets, documents, parent, titles, scope));
    },
    /** One lock covers the whole batch, including standalone Documents and gaps between Folders. */
    async deleteEntries(targets: readonly LibraryTarget[], documents: readonly string[], remove: (id: string) => Promise<void>, completed: (target: LibraryTarget) => void, scope: SelectionScope = 'folder') {
      writable();
      const { plans } = selectionPlan(currentTree(), targets, documents, scope);
      snapshot = { ...snapshot, busy: true }; emit();
      try {
        for (const plan of plans) {
          for (const id of plan.documents) await remove(id);
          if (plan.target.kind === 'folder') save(withoutFolder(currentTree(), plan.target.id));
          completed(plan.target);
        }
      } finally {
        snapshot = { ...snapshot, busy: false }; emit();
      }
    },
    /** Lock organization/imports while paid audio and Library entries are removed. On failure keep the remaining subtree reachable for retry. */
    async deleteTree(id: FolderId, documents: readonly string[], remove: (document: string) => Promise<void>) {
      writable();
      const subtree = folderSubtree(snapshot.tree, id);
      const contained = documents.filter((document) => subtree.has(snapshot.tree.documents[document]));
      snapshot = { ...snapshot, busy: true }; emit();
      try {
        for (const document of contained) await remove(document);
        save(withoutFolder(currentTree(), id));
      } finally {
        snapshot = { ...snapshot, busy: false }; emit();
      }
    },
  };
}
export type FolderStore = ReturnType<typeof createFolderStore>;
