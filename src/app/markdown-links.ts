import { DOMParser } from '@xmldom/xmldom';
import { FileMode } from 'expo-file-system';
import { strFromU8 } from 'fflate';
import { offlineNative } from '../../modules/open-reader-offline';
import { asDocumentId, type DocumentId } from '../core/document';
import { readArchiveMember } from '../core/document/cover';
import { markdownTarget } from '../core/document/markdown-archive';
import { readZipDirectory, type ArchiveBytes } from '../core/document/zip';
import { documentFile } from './library';
import { readLocalRecord } from './local-record';

interface Target { id: DocumentId; href: string }
type Links = Map<string, Target>;
export interface ImportedManuscript { id: DocumentId; path: string; links: readonly string[] }

function parseLinks(text: string | null): Links {
  if (text === null) return new Map();
  const stored = JSON.parse(text);
  const links: Links = new Map();
  const problem = 'The saved Markdown links could not be read.';
  if (stored?.version !== 1 || !Array.isArray(stored.links)) throw new Error(problem);
  for (const pair of stored.links) {
    if (!Array.isArray(pair) || pair.length !== 2) throw new Error(problem);
    const [source, target] = pair;
    const id = asDocumentId(target?.id);
    if (!id || typeof source !== 'string' || links.has(source) || typeof target.href !== 'string'
      || !/^part-\d+\.xhtml(?:#h-\d+)?$/.test(target.href)) throw new Error(problem);
    links.set(source, { id, href: target.href });
  }
  return links;
}

/** A link record can be temporarily inaccessible without preventing reading.
 * A writer must instead distinguish a missing file from an unreadable one. */
export function readMarkdownLinks(id: DocumentId): ReadonlyMap<string, Target> {
  try {
    const file = documentFile(id, 'md-links.json');
    if (file.exists) return parseLinks(file.textSync());
  } catch { /* Show plain labels until the record can be read. */ }
  return new Map();
}

/** Match the converter's actual section cuts and heading IDs, including a preface
 * and duplicate titles. Only inspect sections of a selected link target. */
function readHeadings(id: DocumentId): Map<string, string> {
  const file = documentFile(id, 'epub');
  const handle = file.open(FileMode.ReadOnly);
  try {
    const archive: ArchiveBytes = { size: file.size, read(offset, length) {
      handle.offset = offset;
      return handle.readBytesSync(length);
    } };
    const headings = new Map<string, string>();
    for (const member of readZipDirectory(archive)) {
      const path = strFromU8(member.name);
      if (!/^EPUB\/part-\d+\.xhtml$/.test(path)) continue;
      const source = strFromU8(readArchiveMember(archive, member, 8 * 1024 * 1024));
      if (!source.includes('data-or-slug=')) continue;
      const xml = new DOMParser().parseFromString(source, 'application/xml');
      for (const node of Array.from(xml.getElementsByTagName('*'))) {
        const slug = node.getAttribute('data-or-slug');
        const anchor = node.getAttribute('id');
        if (slug && anchor && /^h-\d+$/.test(anchor)) headings.set(slug, path.slice(5) + '#' + anchor);
      }
    }
    return headings;
  } finally { handle.close(); }
}

function heading(headings: Map<string, string>, fragment: string): string | undefined {
  const exact = headings.get(fragment);
  if (exact) return exact;
  const normalized = fragment.normalize('NFC');
  let match;
  for (const [name, href] of headings) if (name.normalize('NFC') === normalized) {
    if (match) return;
    match = href;
  }
  return match;
}

/** Bind only after all the selected files have finished. The same source can
 * occur twice in different subdirectories with different neighbours. */
export function connectManuscripts(imported: readonly ImportedManuscript[], present: (id: DocumentId) => boolean): string[] {
  const byPath = new Map(imported.filter(item => present(item.id)).map(item => [item.path, item.id]));
  const index = new Map<DocumentId, Map<string, string>>();
  const warnings: string[] = [];
  // Compare the selected Documents first. A missing heading in one
  // edition cannot make the other edition a unique destination (#1059).
  type Candidate = { id: DocumentId; fragment: string };
  const pending = new Map<DocumentId, Map<string, Candidate | null>>();
  for (const { path, links, id } of imported) {
    if (!present(id)) continue;
    for (const source of new Set(links)) {
      const target = markdownTarget(path, source);
      const to = target && byPath.get(target.path);
      if (!target || !to) continue;
      let found = pending.get(id);
      if (!found) pending.set(id, found = new Map());
      const prior = found.get(source);
      if (prior === undefined) found.set(source, { id: to, fragment: target.fragment });
      else if (prior && prior.id !== to) {
        found.set(source, null);
        warnings.push(`“${path}” has more than one destination for “${source}”.`);
      }
    }
  }
  for (const [id, candidates] of pending) {
    const path = imported.find(item => item.id === id)!.path;
    try {
      const file = documentFile(id, 'md-links.json');
      const links = parseLinks(readLocalRecord(file));
      const count = links.size;
      for (const [source, target] of candidates) {
        if (!target) continue;
        const stored = links.get(source);
        const conflict = `“${path}” kept its earlier link to “${source}”.`;
        if (stored && stored.id !== target.id) {
          warnings.push(conflict);
          continue;
        }
        let href: string | undefined = 'part-1.xhtml';
        if (target.fragment) {
          try {
            let headings = index.get(target.id);
            if (!headings) index.set(target.id, headings = readHeadings(target.id));
            href = heading(headings, target.fragment);
          } catch {
            warnings.push(`Could not resolve “${source}” in “${path}”.`);
            continue;
          }
          if (!href) continue;
        }
        if (!stored) links.set(source, { id: target.id, href });
        else if (stored.href !== href) warnings.push(conflict);
      }
      if (links.size !== count) {
        if (!offlineNative) throw new Error('Atomic link storage is unavailable.');
        offlineNative.writeJson(file.uri, JSON.stringify({ version: 1, links: [...links] }));
      }
    } catch {
      warnings.push(`Could not save links for “${path}”.`);
    }
  }
  return warnings;
}
