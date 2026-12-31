import { PDF_POSITION_FORMAT, pdfLocator, pdfQuotationPage } from '../core/document/pdf-position';
import { isKindleFormat } from '../core/document/identity';
/**
 * The Library as the Positions File sees it, and the Positions File as the
 * Library takes it — the two pure halves of adoption, kept out of the hook so
 * a test can reach them (`test/app/sync-items.test.ts`).
 *
 * **Out**: every entry with a Reading Position becomes one item; an entry
 * without one contributes nothing and cannot beat an item that has one (spec
 * 6.7). The locator goes out assertion-stripped (`canonicalCfi`), which is the
 * one spelling the file allows; the Library keeps whatever epub.js minted.
 * `publicationId` goes out null: both writers write null in this version of the
 * format (spec 6.2), whatever the entry recorded. A position that has no Device
 * Name of its own — one read out of a version-1 Library file — goes out under
 * **this** device's name with its `at` left at 0: the time is unknown, the
 * device that holds it is not, and the spec allows no empty `device`, so an
 * item written with one could never be adopted anywhere.
 *
 * **In**: an item is taken for an entry with the same Document Id when its
 * Stamp is newer than the entry's position's, or the entry has no position. The
 * entry's own Stamp — the shelf's order — moves up to the item's when that is
 * newer, so a book read yesterday on the desktop rises above one heard last
 * week here (#228). Items for Documents not on this shelf are not this device's to
 * keep; they stay in the file, which the transport carries through.
 * A PDF page quotation participates in the merge immediately. The Reader
 * verifies it before replacing the local sentence (ADR 0107).
 */

import { createLocator, newerThan, normalizeAnchorText, readLocator, type DocumentFormat, type DocumentId, type LibraryEntry, type ReadingPlace, type ReadingPosition } from '../core/document';
import type { PositionsItem } from '../core/sync/positions-file';
import { canonicalCfi } from '../renderer/cursor';

/**
 * Whether two places are the same sentence in the same Block: the same
 * canonical locator and the same quotation with its surrounding context. Two
 * copies of one sentence inside a Block are not the same place (#250).
 * What `reached` asks before it
 * writes, so that leaving a book or pausing on the sentence the reading was
 * already at re-stamps nothing (ADR 0031: a position's Stamp moves only when
 * speech stops somewhere new). Measured 2026-09-21: a pause wrote
 * `1789997956288`, leaving the reader nine minutes later wrote the very same
 * locator and sentence again as `1789998483390`, and the phone won a merge it
 * should have lost.
 */
export function samePlace(a: ReadingPlace, b: ReadingPlace, format: DocumentFormat): boolean {
  const x = readLocator(a.locator, format);
  const y = readLocator(b.locator, format);
  if (x === null || y === null) return false;
  return (format === 'pdf' ? x === y : canonicalCfi(x) === canonicalCfi(y))
    && normalizeAnchorText(a.anchor.exact) === normalizeAnchorText(b.anchor.exact)
    && normalizeAnchorText(a.anchor.prefix) === normalizeAnchorText(b.anchor.prefix)
    && normalizeAnchorText(a.anchor.suffix) === normalizeAnchorText(b.anchor.suffix);
}

/** The Library's positions as items of the file. `device` is this device's Device Name, for a position that carries none. */
export function itemsOf(entries: readonly LibraryEntry[], device: string): PositionsItem[] {
  const items: PositionsItem[] = [];
  for (const entry of entries) {
    const position = entry.pdfCandidate ?? entry.position;
    if (!position) continue;
    // The one door into an opaque locator (ADR 0007): the entry's own format is
    // the only dialect its locator could be in.
    const text = readLocator(position.locator, entry.format);
    if (!text || (entry.format === 'pdf' && !pdfLocator(text))) continue;
    items.push({
      id: entry.id,
      format: entry.format === 'pdf' ? PDF_POSITION_FORMAT : entry.format,
      publicationId: null,
      locator: entry.format === 'pdf' ? text : canonicalCfi(text),
      anchor: { exact: position.anchor.exact, prefix: position.anchor.prefix, suffix: position.anchor.suffix },
      stamp: { at: position.stamp.at, device: position.stamp.device || device },
    });
  }
  return items;
}

/** What adopting a set of items would do to the entries. */
export interface Adoption {
  entries: readonly LibraryEntry[];
  /** The Document Ids whose position moved, in shelf order. */
  adopted: readonly DocumentId[];
}

/**
 * Take every item that is newer than what the entry holds. Pure: the caller
 * writes the file once for all of them.
 */
export function planAdoption(entries: readonly LibraryEntry[], items: readonly PositionsItem[]): Adoption {
  const byId = new Map(items.map((item) => [item.id, item]));
  const adopted = new Set<DocumentId>();
  const next = entries.map((entry) => {
    const item = byId.get(entry.id);
    if (!item) return entry;
    if (entry.format === 'pdf') {
      if (item.format !== PDF_POSITION_FORMAT || !pdfLocator(item.locator)) return entry;
    } else if (item.format !== entry.format && !(isKindleFormat(item.format) && isKindleFormat(entry.format))) return entry;
    if (!newerThan(item.stamp, (entry.pdfCandidate ?? entry.position)?.stamp)) return entry;
    const position: ReadingPosition = {
      locator: createLocator(entry.format, item.locator),
      anchor: { exact: item.anchor.exact, prefix: item.anchor.prefix, suffix: item.anchor.suffix },
      stamp: { at: item.stamp.at, device: item.stamp.device },
    };
    adopted.add(entry.id);
    const stamp = item.stamp.at > entry.stamp.at ? { at: item.stamp.at, device: item.stamp.device } : entry.stamp;
    if (pdfQuotationPage(position) !== null) return { ...entry, pdfCandidate: position, stamp };
    const next = { ...entry, position, stamp };
    delete next.pdfCandidate;
    return next;
  });
  return { entries: adopted.size ? next : entries, adopted: [...adopted] };
}

