/**
 * Carries the Positions File between this device and the Sync Folder: the
 * shape of the desktop plugin's `position-transport.ts`, on this side of the
 * contract.
 *
 * Every sync is **download, merge, adopt, conditional upload** (spec 2.4):
 * fetch the file, merge it with the positions this device holds — per document,
 * newer Stamp wins — offer every usable merged item to the Library, which takes
 * what is newer than its own, and upload the union only when its canonical
 * text differs from what came down. Items for documents this device does not
 * hold, and items it cannot use, ride through untouched.
 *
 * Event-driven and single-flight: a poke never blocks, a burst of pokes is one
 * run plus one trailing run (`core/single-flight.ts`), and `flush` is the
 * awaited form for the two moments that wait on the answer — opening a book
 * and pressing Play — which the caller bounds with its own timeout. Its answer
 * is its own run's outcome, handed back by the run itself: a poke that queues a
 * run meanwhile starts that run before the caller resumes (#54).
 *
 * Failures follow the plugin's pattern: the outcome is recorded, reported once
 * per retry window, and nothing is retried inside that window unless forced.
 * Two remote conditions part ways on purpose. A malformed file is treated as
 * absent and healed by the upload; a file of a **newer version** is left
 * strictly alone — no adoption, no upload — because a build too old to read a
 * file must not write over what a newer one wrote (spec 2.1).
 *
 * Nothing here imports the platform. `fetch` reaches it inside the client the
 * caller builds, and the Library reaches it through `local` and `adopt`.
 */

import { createSingleFlight } from '../single-flight';
import { type WebDAVClient, WebDAVError } from './webdav';
import {
  mergePositions,
  parsePositionsFile,
  positionsForUpload,
  POSITIONS_FILENAME,
  LEGACY_POSITIONS_FILENAME,
  serializePositionsFile,
  usableItems,
  type FileItem,
  type PositionsItem,
  type PositionsParse,
} from './positions-file';

/** A failed sync is retried at most once per window, and reported once per window. */
export const SYNC_RETRY_MS = 60_000;

/** A clock correction must not extend the wait until the old wall time returns. */
export function inSyncRetryWindow(since: number, now: number): boolean {
  return now >= since && now - since < SYNC_RETRY_MS;
}

/** The slice of the WebDAV client a sync drives. */
export type SyncClient = Pick<WebDAVClient, 'download' | 'upload'>;

export interface PositionsTransportDeps {
  /** Whether the owner has sync on. Read per run, so a switch turned off stops the next run. */
  enabled(): boolean;
  /** Expires on switch-off or a change of folder/account, even if re-enabled before the reply. */
  signal?(): AbortSignal | undefined;
  /** A client for the settings as they are now; throws `WebDAVError('config')` for an unusable address. */
  client(signal?: AbortSignal): Promise<null | (SyncClient & {
    /** Present until this device finishes the filename merge for this client's folder. */
    completeLegacyMerge?: () => void;
  })>;
  /** Every position this device holds, as items. Entries without a position contribute nothing. */
  local(): readonly PositionsItem[];
  /** Offer the merged usable items; the Library takes what is newer than its own and says which. */
  adopt(items: readonly PositionsItem[]): readonly string[];
  now(): number;
  /** One sentence about what went wrong, at most once per retry window. */
  report(problem: string): void;
  /** After every completed run, skipped ones excepted. */
  onSynced?(outcome: SyncOutcome): void;
}

/** What the last run did, for the status line. */
export interface SyncOutcome {
  at: number;
  trigger: string;
  /** `frozen` is a newer file on the server, which this build must leave alone. */
  result: 'ok' | 'error' | 'frozen';
  error: string | null;
  /** Items in the file as downloaded, before the merge. */
  remote: number;
  /** Document Ids whose position moved on this device. */
  adopted: readonly string[];
  /** At least one file write was confirmed, even if a subsequent write failed. */
  uploaded: boolean;
  /** A damaged file is not an ordinary absent file, even when its repair succeeds. */
  warning: { unreadable?: string; unreadableLegacy?: string; dropped?: number; skippedLegacy?: number } | null;
  /** This run completed the final import of the old filename in its folder. */
  completedLegacyMerge?: boolean;
}

/** One account of the completed repair, shared by the status line and the log. */
export function syncWarning(outcome: SyncOutcome): string | null {
  const warning = outcome.warning;
  if (!warning) return null;
  const notes: string[] = [];
  if (warning.unreadable) {
    notes.push(`The positions file in the Sync Folder could not be read (${warning.unreadable}).`);
    // A later failure to save the merge marker cannot undo a confirmed PUT.
    if (outcome.uploaded) {
      // An unreadable current file contributes nothing. Any remote rows
      // came from the old file, including positions outside this Library.
      notes.push(outcome.remote ? 'It was replaced with the merged reading positions.' : "It was replaced with this device's reading positions.");
    } else if (outcome.result === 'error') notes.push('Its replacement was not confirmed.');
    else notes.push('It was not replaced because this device has no reading positions.');
  }
  if (warning.unreadableLegacy) notes.push(`The old positions file could not be read (${warning.unreadableLegacy}). It remains in the Sync Folder.`);
  if (warning.dropped) {
    const rows = `${warning.dropped} ${warning.dropped === 1 ? 'entry' : 'entries'} without a Document ID`;
    notes.push(outcome.uploaded ? `Sync omitted ${rows} from the updated positions file.` : `The positions file contained ${rows}.`);
  }
  if (warning.skippedLegacy) {
    const rows = `${warning.skippedLegacy} ${warning.skippedLegacy === 1 ? 'entry' : 'entries'} without a Document ID`;
    notes.push(`The old positions file contains ${rows}. It remains in the Sync Folder.`);
  }
  return notes.join(' ');
}

export interface PositionsTransport {
  /** Schedule a run; never blocks. A burst coalesces into the running one plus one trailing run. */
  poke(trigger: string): void;
  /**
   * One awaited run, forced past the retry window. Resolves with that run's
   * outcome — never the outcome of a run started after it — or null when sync is off.
   */
  flush(trigger: string): Promise<SyncOutcome | null>;
  last(): SyncOutcome | null;
  running(): boolean;
  /**
   * When the last run that went to the server failed because it could not reach
   * it (a `network` WebDAVError: no reply in time, or no connection), or null
   * once a later run has reached it or the network has come back. Play does
   * not wait for a sync while this is recent (#304).
   */
  unreachableAt(): number | null;
  /** When the run in flight went to the server, or null when none is out there (#304). */
  runningSince(): number | null;
  /** The phone's network has come back: a failure to reach the server no longer says anything about the next run. */
  reconnected(): void;
}

export function createPositionsTransport(deps: PositionsTransportDeps): PositionsTransport {
  let last: SyncOutcome | null = null;
  let lastFailureAt = Number.NEGATIVE_INFINITY;
  let lastReportAt = Number.NEGATIVE_INFINITY;
  let unreachableAt: number | null = null;
  let pathGeneration = 0;
  let runningSince: number | null = null;
  let requestSince: number | null = null;

  let background = false;
  let wakeGeneration = 0;
  let retryOnWake = false;

  function reportGated(problem: string): void {
    const at = deps.now();
    if (inSyncRetryWindow(lastReportAt, at)) return;
    lastReportAt = at;
    try {
      deps.report(problem);
    } catch {
      // Reporting must never be the thing that fails a sync.
    }
  }

  function finish(outcome: SyncOutcome): SyncOutcome {
    last = outcome;
    try {
      deps.onSynced?.(outcome);
    } catch {
      // The listener's failure is its own.
    }
    return outcome;
  }

  /** Never rejects. Null is a run that did not happen: sync is off, or an unforced one inside the retry window. */
  async function run(trigger: string, force: boolean): Promise<SyncOutcome | null> {
    if (!deps.enabled()) return null;
    const signal = deps.signal?.();
    if (signal?.aborted) return null;
    if (!force && inSyncRetryWindow(lastFailureAt, deps.now())) return null;
    const at = deps.now();
    let requestWake = wakeGeneration;
    let requestPath: number | undefined;
    // Play bounds its wait by the whole run. Only the failed request
    // determines whether a wake or a path change interrupted it (#1130).
    function startRequest(): void {
      requestSince = deps.now();
      requestWake = wakeGeneration;
      requestPath = pathGeneration;
    }
    const progress: Pick<SyncOutcome, 'remote' | 'adopted' | 'uploaded'> = { remote: 0, adopted: [], uploaded: false };
    let warning: SyncOutcome['warning'] = null;
    retryOnWake = false;
    runningSince = at;
    try {
      const client = await deps.client(signal);
      if (!client || signal?.aborted) return null;
      const names = client.completeLegacyMerge ? [POSITIONS_FILENAME, LEGACY_POSITIONS_FILENAME] : [POSITIONS_FILENAME];
      startRequest();
      const copies: { name: string; text: string | null; parsed?: PositionsParse }[] = await Promise.all(names.map(async (name) => {
        try {
          // Only a recognizable Positions File at a different final name
          // can enter the merge. An error object there is not file damage.
          let parsed: PositionsParse | undefined;
          const text = await client.download(name, value => {
            parsed = parsePositionsFile(value);
            return parsed.ok || parsed.reason === 'newer';
          });
          return { name, text, parsed };
        } catch (error) {
          if (error instanceof WebDAVError && error.kind === 'not-found') return { name, text: null };
          throw error;
        }
      }));
      if (signal?.aborted) return null;
      const entries: FileItem[] = [];
      for (const copy of copies) {
        if (copy.text === null) continue;
        const parsed = copy.parsed ?? parsePositionsFile(copy.text);
        if (parsed.ok) {
          if (parsed.dropped) {
            warning ??= {};
            if (copy.name === LEGACY_POSITIONS_FILENAME) warning.skippedLegacy = parsed.dropped;
            else warning.dropped = parsed.dropped;
          }
          for (const item of parsed.items) entries.push(item);
        } else if (parsed.reason === 'newer') {
          const error = `The positions file on the server is version ${parsed.version}, which this version of the app does not read. It was left alone; update the app to sync again.`;
          reportGated(error);
          unreachableAt = null;
          return finish({ at, trigger, result: 'frozen', error, remote: 0, adopted: [], uploaded: false, warning: null });
        } else {
          warning ??= {};
          if (copy.name === LEGACY_POSITIONS_FILENAME) warning.unreadableLegacy = parsed.why;
          else warning.unreadable = parsed.why;
          copy.text = null;
        }
      }
      const remote = mergePositions([], entries);
      progress.remote = remote.length;
      const merged = mergePositions(deps.local(), remote);
      progress.adopted = deps.adopt(usableItems(merged));
      const text = serializePositionsFile(positionsForUpload(merged, remote));
      const current = copies[0].text;
      if (current !== text && (current !== null || merged.length > 0)) {
        startRequest();
        await client.upload(POSITIONS_FILENAME, text, startRequest);
        if (signal?.aborted) return null;
        progress.uploaded = true;
      }
      client.completeLegacyMerge?.();
      lastFailureAt = Number.NEGATIVE_INFINITY;
      unreachableAt = null;
      const outcome: SyncOutcome = { at, trigger, result: 'ok', error: null, ...progress, warning };
      if (client.completeLegacyMerge) outcome.completedLegacyMerge = true;
      const said = syncWarning(outcome);
      if (said) reportGated(said);
      return finish(outcome);
    } catch (problem) {
      if (signal?.aborted) return null;
      const error = problem instanceof Error ? problem.message : String(problem);
      const outcome: SyncOutcome = { at, trigger, result: 'error', error, ...progress, warning };
      const networkFailure = problem instanceof WebDAVError && problem.kind === 'network';
      if (networkFailure && wakeGeneration !== requestWake) {
        // The foreground poke is already queued. Keep any completed work in
        // the log and let the queued run establish current reachability.
        lastFailureAt = Number.NEGATIVE_INFINITY;
        unreachableAt = null;
        return finish({ ...outcome, error: 'The pending sync was interrupted on return to the foreground.' });
      }
      lastFailureAt = deps.now();
      // A path update can precede the old request's rejection. That failure
      // still gates retries, but says nothing about Play on the new path.
      unreachableAt = networkFailure && requestPath === pathGeneration ? lastFailureAt : null;
      // The overdue timer can run before the AppState notification. An attempt
      // older than the entire retry window can also span a suspended JS event loop.
      retryOnWake = networkFailure && (background || lastFailureAt - (requestSince ?? at) >= SYNC_RETRY_MS);
      const said = syncWarning(outcome);
      reportGated(said ? `${said} ${error}` : error);
      return finish(outcome);
    } finally {
      runningSince = null;
      requestSince = null;
    }
  }

  const flight = createSingleFlight(run);

  return {
    poke(trigger) {
      if (trigger === 'foreground') {
        if (background || (requestSince !== null && deps.now() - requestSince >= SYNC_RETRY_MS)) wakeGeneration++;
        background = false;
        if (retryOnWake) {
          lastFailureAt = Number.NEGATIVE_INFINITY;
          unreachableAt = null;
          retryOnWake = false;
        }
      } else if (trigger === 'background') {
        background = true;
      }
      flight.poke(trigger);
    },
    flush: flight.flush,
    last: () => last,
    running: flight.running,
    unreachableAt: () => unreachableAt,
    runningSince: () => runningSince,
    reconnected: () => {
      pathGeneration++;
      unreachableAt = null;
    },
  };
}
