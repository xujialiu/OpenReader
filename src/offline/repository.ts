import type { SynthesisResult } from "../core/providers/types";
import { audioAddress, audioKey, documentKey, voiceKey } from "./catalog-keys";
import type {
  OfflineCatalog,
  AudioAddress,
  StoredAudio,
  PendingWrite,
  PdfPreparation,
  PreparedChapter,
} from "./catalog";
import type {
  Chapter,
  DownloadTask,
  NarrationPlan,
  OfflineVoice,
} from "./model";

/** Audio payloads and interrupted-write recovery. Availability comes from SQLite. */
export interface AudioFiles {
  lookup(address: AudioAddress): Promise<StoredAudio | null>;
  present(audio: StoredAudio): Promise<boolean>;
  read(audio: StoredAudio): Promise<SynthesisResult | null>;
  write(
    document: string,
    voice: OfflineVoice,
    text: string,
    clip: SynthesisResult,
    wanted: () => boolean,
  ): Promise<boolean>;
  remove(address: AudioAddress): Promise<void>;
  cleanTemporary(address: AudioAddress): Promise<void>;
  removeDocumentFiles(documentKey: string): Promise<void>;
}

/** Files finalized together, and time before yielding within that batch (#176). */
const FILE_BATCH = 64;
const FILE_SLICE_MS = 8;
const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const writeKey = (a: AudioAddress) => `${a.document}/${a.voice}/${a.key}`;

/** A synchronous native call cannot be preempted; yield after it spends the slice. */
async function visitFiles<T>(items: readonly T[], visit: (item: T) => Promise<void>) {
  let started = performance.now();
  for (let i = 0; i < items.length; i++) {
    await visit(items[i]);
    if (i + 1 < items.length && performance.now() - started >= FILE_SLICE_MS) {
      await nextTurn();
      started = performance.now();
    }
  }
}

/**
 * A saved clip, or none, and whether looking for it changed the saved audio.
 *
 * `dropped` is true only for a record whose file had gone, which the read drops:
 * the one read that changes what is saved, and so the one miss after which the
 * inventory is worth reading again (#47). A plain miss, which is every sentence
 * that was never downloaded, changes nothing.
 */
export type SavedClipRead =
  | { clip: SynthesisResult; dropped: false }
  | { clip: null; dropped: boolean };

const MISS: SavedClipRead = { clip: null, dropped: false };

/** The runtime coordinates the mark with its task snapshot. Standalone
 * repository callers have no live task list to publish. */
export type CommitRemoval = (mark: (tasks?: DownloadTask[]) => Promise<void>) => Promise<void>;
const markOnly: CommitRemoval = (mark) => mark();

// One entry per unaudited Voice. Null until a caller starts its file check.
type PendingAudits = Map<string, Promise<void> | null>;

export class OfflineRepository {
  private fileJobs = new Map<string, Promise<unknown>>();
  private verifications = new Map<string, Promise<PendingAudits>>();
  private deferredWrites = new Map<string, AudioAddress>();
  /**
   * Settles once the deletions found by the last `recover()` have removed their
   * files and rows. Reads already leave a `deleting` row out, so nothing waits
   * for this: the store answers as soon as pending writes are settled, and an
   * interrupted deletion finishes here rather than in front of the first clip.
   */
  cleanup: Promise<void> = Promise.resolve();
  constructor(
    readonly catalog: OfflineCatalog,
    private readonly files: AudioFiles,
  ) {}
  private address(
    document: string,
    voice: OfflineVoice,
    text: string,
  ): AudioAddress {
    return audioAddress(document, voice, text);
  }
  /** File work for one document runs in order. Keyed by the document's key, so recovery, which knows only keys, joins the same queue. */
  private serialize<T>(document: string, run: () => Promise<T>): Promise<T> {
    const job = (this.fileJobs.get(document) ?? Promise.resolve()).then(run);
    this.fileJobs.set(
      document,
      job.catch(() => {}),
    );
    return job;
  }
  async recover() {
    for (const job of await this.catalog.pendingWrites()) {
      try {
        await this.recoverWrite(job);
      } catch {
        // One refused lookup or cleanup must not prevent all other Clips
        // from opening. Retry from the current intent, including cancellation.
        this.deferredWrites.set(writeKey(job), job);
      }
    }
    this.cleanup = this.cleanDeletions();
    // Seen by whoever awaits `cleanup`; not an unhandled rejection otherwise.
    void this.cleanup.catch(() => {});
  }
  private async recoverWrite(job: PendingWrite) {
    await this.files.cleanTemporary(job);
    const audio = job.cancelled ? null : await this.files.lookup(job);
    if (audio && await this.catalog.commitWrite(audio)) return;
    await this.files.remove(job);
    await this.catalog.finishWrite(job.document, job.voice, job.key);
  }
  /** Retry just the affected Clip before treating it as a miss. Re-read the
   * intent inside the file queue in case deletion or a new save won (#505). */
  private async retryWrite(address: AudioAddress) {
    const key = writeKey(address);
    if (!this.deferredWrites.has(key)) return;
    await this.serialize(address.document, async () => {
      if (!this.deferredWrites.has(key)) return;
      const job = (await this.catalog.pendingWrites()).find((entry) => writeKey(entry) === key);
      if (job) await this.recoverWrite(job);
      this.deferredWrites.delete(key);
    });
  }
  /** A drawer opened during a retry must count the resulting Clip too. */
  private async retryWrites(document: string, voice?: string) {
    for (const address of this.deferredWrites.values()) {
      if (address.document === document && (voice === undefined || address.voice === voice)) {
        await this.retryWrite(address);
      }
    }
  }
  /**
   * Files first, rows after, one statement per batch rather than one transaction
   * per clip. A crash between the two leaves `deleting` rows whose files are
   * already gone; the next cleanup removes nothing and drops them.
   */
  private async cleanDeletions(only?: string) {
    let failure: { error: unknown } | undefined;
    const refused = new Set<string>();
    for (const document of await this.catalog.removals()) {
      if (only && document !== only) continue;
      try {
        await this.serialize(document, () => this.finishDocumentRemoval(document));
      } catch (error) {
        failure ??= { error };
        refused.add(document); // Keep the directory and its rows for a single retry.
      }
    }
    // This list chooses queues, never files. Each queue reads its own current
    // batch AFTER admission, so an older sweep cannot delete a new save (#313).
    for (const document of only ? [only] : await this.catalog.deletionDocuments()) {
      if (refused.has(document)) continue;
      // Advance past refused files once per sweep. Their rows remain pending
      // while independent removals can still release space (#930).
      let after: AudioAddress | undefined;
      while (await this.serialize(document, async () => {
        const batch = await this.catalog.pendingDeletes(document, FILE_BATCH, after);
        after = batch.at(-1);
        const voices = new Map<string, string[]>();
        await visitFiles(batch, async (audio) => {
          try {
            await this.files.remove(audio);
          } catch (error) {
            failure ??= { error };
            return;
          }
          let keys = voices.get(audio.voice);
          if (!keys) {
            keys = [];
            voices.set(audio.voice, keys);
          }
          keys.push(audio.key);
        });
        for (const [voice, keys] of voices)
          await this.catalog.finishDeletes(document, voice, keys);
        return batch.length > 0;
      })) {
        // Release BOTH the file queue and the JS task. Awaiting a synchronous
        // File.delete wrapped in an async function does neither on its own.
        await nextTurn();
      }
    }
    if (failure) throw failure.error;
  }
  /** Called only inside the file queue, including before a save reuses a directory. */
  private async finishDocumentRemoval(document: string) {
    if (!await this.catalog.hasRemoval(document)) return;
    await this.files.removeDocumentFiles(document);
    await this.catalog.finishRemoval(document);
  }
  /** Only files already present at first use can need the pre-#313 repair.
   * New saves verify their payload before publishing the ready row. */
  private async pendingAudits(document: string): Promise<PendingAudits> {
    const pending: PendingAudits = new Map();
    if (!await this.catalog.audioVerified(document)) {
      for (const key of await this.catalog.readyVoices(document)) pending.set(key, null);
    }
    return pending;
  }
  /** Progress needs its own Voice/Model. Full inventory needs every Voice.
   * Both share the same checks and only the last one marks the Document. */
  private async verifyAudio(document: string, selected?: string) {
    let lookup = this.verifications.get(document);
    if (!lookup) {
      lookup = this.pendingAudits(document);
      this.verifications.set(document, lookup);
      void lookup.catch(() => { this.verifications.delete(document); });
    }
    const pending = await lookup;
    for (const voice of selected ? [selected] : pending.keys()) {
      const existing = pending.get(voice);
      if (existing === undefined) continue;
      if (existing) {
        await existing;
        continue;
      }
      const job = this.auditVoice(document, voice).then(async () => {
        if (pending.size === 1) await this.catalog.recordAudioVerified(document);
        pending.delete(voice);
      });
      pending.set(voice, job);
      try {
        await job;
      } catch (error) {
        pending.set(voice, null);
        throw error;
      }
    }
  }
  private async auditVoice(document: string, voice: string) {
    let after: string | null = null;
    for (;;) {
      const batch: StoredAudio[] = await this.serialize(document, async () => {
        const ready = await this.catalog.readyBatch(document, voice, after, FILE_BATCH);
        const missing: AudioAddress[] = [];
        await visitFiles(ready, async (audio) => {
          if (!await this.files.present(audio)) missing.push(audio);
        });
        await this.catalog.forgetMissing(document, missing);
        return ready;
      });
      if (!batch.length) return;
      after = batch[batch.length - 1].key;
      await nextTurn();
    }
  }
  async tasks(): Promise<DownloadTask[]> {
    return (await this.catalog.readTasks()) ?? [];
  }
  rememberVoice(document: string, voice: OfflineVoice) {
    return this.catalog.rememberVoice(
      documentKey(document),
      voiceKey(voice),
      voice,
    );
  }
  savedVoices(document: string) {
    return this.catalog.savedVoices(documentKey(document));
  }
  async inventory(document: string) {
    const key = documentKey(document);
    if (this.deferredWrites.size) await this.retryWrites(key);
    await this.verifyAudio(key);
    return this.catalog.voices(key);
  }
  /** A size mismatch may be an old lookup meeting a new payload (#519).
   * Only the miss waits for the file queue. Re-read both sides there so the
   * original caller can use a replacement and cleanup keeps its own rows. */
  private recheckMissing<T>(address: AudioAddress, check: (audio: StoredAudio) => Promise<T>) {
    return this.serialize(address.document, async () => {
      const current = await this.catalog.getClip(address.document, address.voice, address.key);
      if (!current) return { result: null, dropped: false };
      const result = await check(current);
      if (!result) await this.catalog.forgetMissing(address.document, [address]);
      return { result, dropped: !result };
    });
  }
  async readClip(
    document: string,
    voice: OfflineVoice,
    text: string,
  ): Promise<SavedClipRead> {
    const address = this.address(document, voice, text);
    if (this.deferredWrites.size) await this.retryWrite(address);
    if (
      await this.catalog.isDeleting(
        address.document,
        address.voice,
        address.key,
      )
    )
      return MISS;
    const audio = await this.catalog.getClip(
      address.document,
      address.voice,
      address.key,
    );
    if (!audio) return MISS;
    const clip = await this.files.read(audio);
    if (!clip) {
      const { result, dropped } = await this.recheckMissing(address, (current) => this.files.read(current));
      return result ? { clip: result, dropped: false } : { clip: null, dropped };
    }
    return { clip, dropped: false };
  }
  async hasClip(
    document: string,
    voice: OfflineVoice,
    text: string,
  ): Promise<boolean> {
    const address = this.address(document, voice, text);
    if (this.deferredWrites.size) await this.retryWrite(address);
    if (
      await this.catalog.isDeleting(
        address.document,
        address.voice,
        address.key,
      )
    )
      return false;
    const audio = await this.catalog.getClip(
      address.document,
      address.voice,
      address.key,
    );
    if (!audio) return false;
    if (!(await this.files.present(audio))) {
      const { result } = await this.recheckMissing(address, (current) => this.files.present(current));
      return result ?? false;
    }
    return true;
  }
  async saveClip(
    document: string,
    voice: OfflineVoice,
    text: string,
    clip: SynthesisResult,
    wanted: () => boolean,
  ): Promise<boolean> {
    const address = this.address(document, voice, text);
    return this.serialize(address.document, async () => {
      if (!wanted()) return false;
      await this.finishDocumentRemoval(address.document);
      if (!wanted()) return false;
      await this.rememberVoice(document, voice);
      await this.catalog.beginWrite(
        address.document,
        address.voice,
        address.key,
      );
      try {
        if (!(await this.files.write(document, voice, text, clip, wanted))) {
          await this.catalog.finishWrite(address.document, address.voice, address.key);
          return false;
        }
        if (wanted()) {
          const audio = await this.files.lookup(address);
          if (!audio) throw new Error("The saved audio could not be verified.");
          if (await this.catalog.commitWrite(audio)) return true;
        }
      } catch (error) {
        // Even write() can throw after publishing both files, e.g. during
        // scratch cleanup. Retry the intent as on the next launch (#573).
        this.deferredWrites.set(writeKey(address), address);
        throw error;
      }
      // Cancellation won the commit. Never offer this Clip again.
      await this.files.remove(address);
      await this.catalog.finishWrite(address.document, address.voice, address.key);
      return false;
    });
  }
  async plan(document: string): Promise<NarrationPlan | null> {
    return this.catalog.plan(documentKey(document));
  }
  async savePlan(document: string, plan: NarrationPlan, navigationChecked = false) {
    const key = documentKey(document);
    await this.catalog.savePlan(key, plan, navigationChecked);
  }
  async chapter(document: string, id: string) {
    return this.catalog.chapter(documentKey(document), id);
  }
  /**
   * A chapter's texts are the Utterances' own; its membership keys name the
   * Speech Text each one is saved under, which is what `keyOf` computes (#25).
   * Left out, a text is its own Speech Text.
   */
  async saveSection(document: string, section: number, chapters: Chapter[], keyOf: (text: string) => string = audioKey,
    pdf?: PdfPreparation) {
    const prepared: PreparedChapter[] = [];
    let count = 0;
    for (const chapter of chapters) {
      const keys: string[] = [];
      for (let i = 0; i < chapter.texts.length; i++) {
        keys.push(keyOf(chapter.texts[i]));
        if (++count % 128 === 0)
          await new Promise((resolve) => setTimeout(resolve, 0));
      }
      prepared.push({ ...chapter, keys });
    }
    const key = documentKey(document);
    // Recovery can establish full EPUB coverage or a replaced PDF Clip.
    // Keep the old memberships until Recheck has that evidence (#889).
    if (this.deferredWrites.size && [...this.deferredWrites.values()].some(a => a.document === key)) {
      const replacing = pdf ? pdf.replacing :
        (await this.catalog.plan(key))?.chapters.some(c => c.section === section && c.recheck);
      if (replacing) await this.retryWrites(key);
    }
    await this.catalog.saveSection(key, section, prepared, pdf);
  }
  /**
   * Every prepared chapter's membership keys computed again from its stored
   * texts, and the setting they now answer to recorded (#25).
   *
   * Run when the bracket setting differs from the one the keys were computed
   * under. It is design 0028's promise kept: after a change a downloaded
   * chapter needs downloading again, because its sentences are now named by
   * their new Speech Text, and switching back makes the old audio count again
   * without a byte of it having moved. One chapter per transaction, so a book
   * of two thousand chapters does not hold the store for the whole walk; an
   * interrupted walk leaves no completed setting, so even a switch back retries.
   */
  async rekey(keyOf: (text: string) => string, keying: string) {
    await this.catalog.clearSpeechKeying();
    for (const { document, id } of await this.catalog.preparedChapters()) {
      for (;;) {
        const chapter = await this.catalog.chapter(document, id);
        if (!chapter) break;
        const keys: string[] = [];
        for (let i = 0; i < chapter.texts.length; i++) {
          keys.push(keyOf(chapter.texts[i]));
          if (i % 128 === 127) await nextTurn();
        }
        if (await this.catalog.rekeyChapter(document, id, chapter.texts, keys)) break;
        // The chapter was replaced during the read/hash/commit gap. Use its
        // current text, even when the replacement has the same length (#175).
        await nextTurn();
      }
    }
    await this.catalog.recordSpeechKeying(keying);
  }
  async progress(document: string, voice: OfflineVoice) {
    const key = documentKey(document);
    const selected = voiceKey(voice);
    if (this.deferredWrites.size) await this.retryWrites(key, selected);
    await this.verifyAudio(key, selected);
    return this.catalog.progress(key, selected);
  }
  /** SQLite has committed the mark. A failed inventory refresh must not
   * strand the files. Any refused cleanup stays pending for recovery. */
  private async finishDeletion(key: string, hidden?: () => Promise<void> | void) {
    try {
      await hidden?.();
    } catch (error) {
      await this.cleanDeletions(key).catch(() => {}); // Report the first failure.
      throw error;
    }
    await this.cleanDeletions(key);
  }
  /**
   * The selected chapters' audio stops being offered in the marking transaction.
   * `hidden` runs then, before the files and rows go, so a screen can show the
   * drop without waiting for the removal to finish.
   */
  async deleteChapters(
    document: string,
    voice: OfflineVoice,
    selected: string[],
    keep: string[],
    hidden?: () => Promise<void> | void,
    commit: CommitRemoval = markOnly,
  ) {
    const key = documentKey(document);
    await commit((tasks) => this.catalog.beginDelete(key, voiceKey(voice), selected, keep, tasks));
    await this.finishDeletion(key, hidden);
  }
  /** Preserve the plan and the exact Voice and Model displayed in Manage. */
  async removeOtherVoices(
    document: string,
    keep: OfflineVoice,
    hidden?: () => Promise<void> | void,
    commit: CommitRemoval = markOnly,
  ) {
    const key = documentKey(document);
    await commit((tasks) => this.catalog.beginOtherVoicesRemoval(key, voiceKey(keep), tasks));
    await this.finishDeletion(key, hidden);
  }
  async removeDocument(document: string, hidden?: () => Promise<void> | void, commit: CommitRemoval = markOnly) {
    const key = documentKey(document);
    await commit((tasks) => this.catalog.removeDocument(key, tasks));
    await this.finishDeletion(key, hidden);
  }
}
