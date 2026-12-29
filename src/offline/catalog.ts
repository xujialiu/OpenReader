import { replaceFallback, retirePdfChapters, sameSpine } from './plan-upgrade';
import { PDF_REVISION } from './pdf-plan';
/** Offline metadata queries. Audio files and platform APIs stay outside this module. */
import type {
  Chapter,
  DownloadTask,
  NarrationPlan,
  OfflineVoice,
} from "./model";
export type SqlValue = string | number | null;
export interface SqlSession {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, ...params: SqlValue[]): Promise<unknown>;
  getAllAsync<T>(sql: string, ...params: SqlValue[]): Promise<T[]>;
}
export interface SqlDatabase extends SqlSession {
  withExclusiveTransactionAsync(
    run: (transaction: SqlSession) => Promise<void>,
  ): Promise<void>;
}
export interface StoredAudio {
  document: string;
  voice: string;
  key: string;
  path: string;
  format: "alac" | "gzip-pcm" | "encoded";
  size: number;
  sampleRate?: number;
  mediaType?: string;
  timestamps?: {
    start: number;
    end: number;
    charStart: number;
    charEnd: number;
  }[];
}
export interface VoiceInventory {
  voice: string;
  count: number;
  bytes: number;
}
export interface ChapterProgress {
  id: string;
  count: number;
  complete: boolean;
}
export interface RecheckGrant {
  document: string;
  voice: string;
  chapters: string[];
}
export interface OfflineSummary {
  chapters: number; downloaded: number; awaiting: number; partial: number;
  unprepared: number; allSaved: number; clips: number; orphans: number;
}
export interface PreparedChapter extends Chapter {
  keys: string[];
}
export interface PdfPreparation {
  sections: NarrationPlan['sections'];
  replacing: boolean;
  retired?: { taskDocument: string; ids: string[] };
  current?(): boolean;
}
export interface AudioAddress {
  document: string;
  voice: string;
  key: string;
}
export interface PendingWrite extends AudioAddress {
  cancelled: number;
}

function recordWalk(tx: SqlSession, walk: number) {
  return tx.runAsync(
    "INSERT INTO state VALUES('walk',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value",
    String(walk),
  );
}

function recordSegmentation(tx: SqlSession, segmentation: number) {
  return tx.runAsync(
    "INSERT INTO state VALUES('segmentation',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value",
    String(segmentation),
  );
}

function writeTasks(tx: SqlSession, snapshot: string) {
  return tx.runAsync(
    "INSERT INTO state VALUES('tasks',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value",
    snapshot,
  );
}

function markNavigationChecked(tx: SqlSession, document: string) {
  return tx.runAsync(`INSERT OR REPLACE INTO state SELECT ?, '1'
    WHERE EXISTS(SELECT 1 FROM plans WHERE document=?)`, `navigation-checked:${document}`, document);
}

export class OfflineCatalog {
  private writes: Promise<unknown> = Promise.resolve();
  constructor(private readonly db: SqlDatabase) {}
  async initialize() {
    const [version] = await this.db.getAllAsync<{ user_version: number }>(
      "PRAGMA user_version",
    );
    if (version.user_version > 3)
      throw new Error("Update the app to read this offline database.");
    await this.db.execAsync(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS clips (
        document TEXT NOT NULL, voice TEXT NOT NULL, key TEXT NOT NULL,
        path TEXT NOT NULL, size INTEGER NOT NULL, metadata TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'ready', PRIMARY KEY(document, voice, key)
      );
      CREATE INDEX IF NOT EXISTS clips_inventory ON clips(document, voice, state);
      CREATE INDEX IF NOT EXISTS clips_cleanup ON clips(document, state, voice, key);
      CREATE TABLE IF NOT EXISTS plans(document TEXT PRIMARY KEY, version INTEGER NOT NULL, sections TEXT, prepared_sections TEXT);
      CREATE TABLE IF NOT EXISTS chapters(
        document TEXT NOT NULL, id TEXT NOT NULL, ordinal INTEGER NOT NULL, title TEXT NOT NULL,
        parent TEXT, depth INTEGER NOT NULL, section INTEGER, fragment TEXT, prepared INTEGER NOT NULL,
        texts TEXT NOT NULL, text_count INTEGER NOT NULL, PRIMARY KEY(document,id)
      );
      CREATE TABLE IF NOT EXISTS memberships(document TEXT NOT NULL,chapter TEXT NOT NULL,
        ordinal INTEGER NOT NULL,clip_key TEXT NOT NULL,PRIMARY KEY(document,chapter,ordinal));
      CREATE INDEX IF NOT EXISTS memberships_clip ON memberships(document,clip_key);
      CREATE TABLE IF NOT EXISTS state(name TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS writes(document TEXT NOT NULL,voice TEXT NOT NULL,key TEXT NOT NULL,cancelled INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(document,voice,key));
      CREATE TABLE IF NOT EXISTS voices(document TEXT NOT NULL,key TEXT NOT NULL,provider TEXT NOT NULL,voice_id TEXT NOT NULL,label TEXT NOT NULL,PRIMARY KEY(document,key));
      CREATE TABLE IF NOT EXISTS removals(document TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS recheck_holds(document TEXT NOT NULL,voice TEXT NOT NULL,chapter TEXT NOT NULL,
        PRIMARY KEY(document,voice,chapter));
    `);
    // Existing voices and audio keep their keys; NULL means the formerly fixed
    // free Fish Model. Bump atomically so a restart cannot repeat ALTER (#229).
    if (version.user_version < 2) await this.write(async (tx) => {
      await tx.execAsync('ALTER TABLE voices ADD COLUMN model TEXT; PRAGMA user_version = 2;');
    });
    // #321: old upgrades erased preparation, not audio. Restore that evidence,
    // then Recheck it without taking the check away before the result is known.
    if (version.user_version < 3) await this.write(async (tx) => {
      await tx.execAsync(`ALTER TABLE chapters ADD COLUMN recheck INTEGER NOT NULL DEFAULT 0;
        UPDATE chapters SET prepared=1,recheck=1 WHERE prepared=0 AND text_count>0 AND section IS NOT NULL;
        UPDATE plans SET prepared_sections=(SELECT json_group_array(section) FROM
          (SELECT section FROM chapters WHERE chapters.document=plans.document AND section IS NOT NULL
           GROUP BY section HAVING MIN(prepared)=1 ORDER BY section));
        PRAGMA user_version = 3;`);
    });
    // A changed PDF layout may add speech even to a formerly empty page.
    // Keep the last counts and checks until the new layout commits.
    await this.db.runAsync(`UPDATE chapters SET recheck=1 WHERE document IN
      (SELECT document FROM plans WHERE json_extract(sections,'$[0].pdfRevision')<>?)`, PDF_REVISION);
  }
  private write<T>(run: (transaction: SqlSession) => Promise<T>): Promise<T> {
    const result = this.writes.then(async () => {
      let value!: T;
      await this.db.withExclusiveTransactionAsync(async (tx) => {
        value = await run(tx);
      });
      return value;
    });
    this.writes = result.catch(() => {});
    return result;
  }
  async getClip(
    document: string,
    voice: string,
    key: string,
  ): Promise<StoredAudio | null> {
    const rows = await this.db.getAllAsync<{ metadata: string }>(
      "SELECT metadata FROM clips WHERE document=? AND voice=? AND key=? AND state='ready'",
      document,
      voice,
      key,
    );
    return rows[0] ? (JSON.parse(rows[0].metadata) as StoredAudio) : null;
  }
  voices(document: string): Promise<VoiceInventory[]> {
    return this.db.getAllAsync(
      `SELECT voice, COUNT(*) AS count, SUM(size) AS bytes FROM clips WHERE document=? AND state='ready' GROUP BY voice ORDER BY voice`,
      document,
    );
  }
  async savePlan(document: string, plan: NarrationPlan, navigationChecked = false) {
    if (plan.chapters.some((chapter) => chapter.texts.length > 0))
      throw new Error(
        "Save prepared text and membership together through saveSection.",
      );
    const json = JSON.stringify(plan);
    await this.write(async (tx) => {
      if (
        (await tx.getAllAsync("SELECT 1 FROM plans WHERE document=?", document))
          .length
      )
        return;
      const [header] = await tx.getAllAsync<{ version: number; kind: string }>(
        "SELECT json_extract(?, '$.version') AS version,json_type(?, '$.chapters') AS kind",
        json,
        json,
      );
      if (header?.version !== 2 || header.kind !== "array")
        throw new Error("Unsupported narration plan.");
      // Bulk metadata insertion executes in SQLite. No file probes are made here.
      await tx.runAsync(
        `INSERT INTO plans SELECT ?,json_extract(?,'$.version'),json_extract(?,'$.sections'),json_extract(?,'$.preparedSections')`,
        document,
        json,
        json,
        json,
      );
      await tx.runAsync(
        `INSERT INTO chapters(document,id,ordinal,title,parent,depth,section,fragment,prepared,texts,text_count)
        SELECT ?,json_extract(value,'$.id'),CAST(key AS INTEGER),json_extract(value,'$.title'),json_extract(value,'$.parent'),
          json_extract(value,'$.depth'),json_extract(value,'$.section'),json_extract(value,'$.fragment'),
          COALESCE(json_extract(value,'$.prepared'),1),json_extract(value,'$.texts'),json_array_length(value,'$.texts')
        FROM json_each(?, '$.chapters')`,
        document,
        json,
      );
      if (navigationChecked) await markNavigationChecked(tx, document);
    });
  }
  async plan(document: string): Promise<NarrationPlan | null> {
    const [row] = await this.db.getAllAsync<{
      version: 2;
      sections: string | null;
      prepared_sections: string | null;
    }>(
      "SELECT version,sections,prepared_sections FROM plans WHERE document=?",
      document,
    );
    if (!row) return null;
    // A text result can stop at the first NUL. Quote the complete title
    // in SQLite so a padded PDF label cannot look like an empty one (#670).
    const chapters = await this.db.getAllAsync<Chapter>(
      `SELECT id,json_quote(title) AS title,parent,depth,section,fragment,prepared,recheck,text_count AS textCount FROM chapters WHERE document=? ORDER BY ordinal`,
      document,
    );
    return {
      version: row.version,
      chapters: chapters.map((c) => ({
        ...c,
        title: JSON.parse(c.title),
        prepared: !!c.prepared,
        recheck: !!c.recheck,
        texts: [],
        textsLoaded: false,
      })),
      ...(row.sections ? { sections: JSON.parse(row.sections) } : {}),
      ...(row.prepared_sections
        ? { preparedSections: JSON.parse(row.prepared_sections) }
        : {}),
    };
  }
  replaceFallbackPlan(document: string, taskDocument: string, plan: NarrationPlan, rendered: ReadonlyMap<number, Chapter[]>) {
    return this.write(async tx => {
      const changes = await replaceFallback(tx, document, taskDocument, plan, rendered);
      if (changes) await markNavigationChecked(tx, document);
      return changes;
    });
  }
  async uncheckedSectionPlan(document: string): Promise<boolean> {
    const rows = await this.db.getAllAsync(`SELECT 1 FROM plans WHERE document=?
      AND NOT EXISTS(SELECT 1 FROM state WHERE name=?)
      AND NOT EXISTS(SELECT 1 FROM chapters WHERE document=? AND id GLOB 'nav.*')`,
      document, `navigation-checked:${document}`, document);
    return rows.length > 0;
  }
  async navigationChecked(document: string): Promise<boolean> {
    return (await this.db.getAllAsync('SELECT 1 FROM state WHERE name=?', `navigation-checked:${document}`)).length > 0;
  }
  recordNavigationChecked(document: string, titles: readonly Pick<Chapter, 'id' | 'title'>[] = []) {
    return this.write(async tx => {
      // Keep the old labels eligible for retry if either statement fails (#503).
      if (titles.length) await tx.runAsync(`UPDATE chapters AS c SET title=j.value->>'title'
        FROM json_each(?) AS j WHERE c.document=? AND c.id=j.value->>'id'`, JSON.stringify(titles), document);
      await markNavigationChecked(tx, document);
    });
  }
  async chapter(document: string, id: string): Promise<Chapter | null> {
    const [row] = await this.db.getAllAsync<
      Omit<Chapter, "texts"> & { texts: string }
    >(
      "SELECT id,json_quote(title) AS title,parent,depth,section,fragment,prepared,recheck,text_count AS textCount,texts FROM chapters WHERE document=? AND id=?",
      document,
      id,
    );
    return row
      ? {
          ...row,
          title: JSON.parse(row.title),
          prepared: !!row.prepared,
          recheck: !!row.recheck,
          texts: JSON.parse(row.texts),
          textsLoaded: true,
        }
      : null;
  }
  async progress(document: string, voice: string): Promise<ChapterProgress[]> {
    const rows = await this.db.getAllAsync<{
      id: string;
      count: number;
      complete: number;
    }>(
      `
      SELECT ch.id,COUNT(c.key) AS count,
        ch.prepared AND ch.text_count>0 AND COUNT(c.key)=ch.text_count AS complete
      FROM chapters ch
      LEFT JOIN memberships m ON m.document=ch.document AND m.chapter=ch.id
      LEFT JOIN clips c ON c.document=m.document AND c.voice=? AND c.key=m.clip_key AND c.state='ready'
      WHERE ch.document=? GROUP BY ch.id ORDER BY ch.ordinal`,
      voice,
      document,
    );
    return rows.map((row) => ({
      ...row,
      complete: !!row.complete,
    }));
  }
  /** Diagnostic metadata, not a filesystem audit. Owned chapters follow the same #146 rule as the UI. */
  async summary(document: string, voice: string, owned: readonly string[]): Promise<OfflineSummary> {
    const [row] = await this.db.getAllAsync<OfflineSummary>(`
      SELECT COUNT(*) AS chapters, COALESCE(SUM(prepared AND total>0 AND saved=total),0) AS downloaded,
        COALESCE(SUM(recheck),0) AS awaiting, COALESCE(SUM(saved>0 AND saved<total),0) AS partial,
        COALESCE(SUM(NOT prepared),0) AS unprepared, COALESCE(SUM(total>0 AND saved=total),0) AS allSaved,
        (SELECT COUNT(*) FROM clips WHERE document=? AND voice=? AND state='ready') AS clips,
        (SELECT COUNT(*) FROM clips c WHERE c.document=? AND c.voice=? AND c.state='ready' AND NOT EXISTS(
          SELECT 1 FROM memberships m WHERE m.document=c.document AND m.clip_key=c.key)) AS orphans
      FROM (SELECT ch.prepared,ch.recheck,ch.text_count AS total,COUNT(c.key) AS saved
        FROM chapters ch LEFT JOIN memberships m ON m.document=ch.document AND m.chapter=ch.id
        LEFT JOIN clips c ON c.document=m.document AND c.voice=? AND c.key=m.clip_key AND c.state='ready'
        WHERE ch.document=? AND ch.id IN(SELECT value FROM json_each(?)) GROUP BY ch.id)`,
      document, voice, document, voice, voice, document, JSON.stringify(owned));
    return row;
  }
  /** A marked deletion must not outlive its change of ownership (#540).
   * Capture the task snapshot before joining the catalogue write queue. */
  private markRemoval(tasks: DownloadTask[] | undefined, mark: (tx: SqlSession) => Promise<void>) {
    const snapshot = tasks && JSON.stringify(tasks);
    return this.write(async (tx) => {
      await mark(tx);
      if (snapshot !== undefined) await writeTasks(tx, snapshot);
    });
  }
  async beginDelete(
    document: string,
    voice: string,
    selected: string[],
    keep: string[],
    tasks?: DownloadTask[],
  ) {
    await this.markRemoval(tasks, async (tx) => {
      const filter = `WHERE document=? AND voice=?
      AND key IN(SELECT clip_key FROM memberships WHERE document=? AND chapter IN(SELECT value FROM json_each(?)))
      AND key NOT IN(SELECT clip_key FROM memberships WHERE document=? AND chapter IN(SELECT value FROM json_each(?)))`;
      const params = [
        document,
        voice,
        document,
        JSON.stringify(selected),
        document,
        JSON.stringify(keep),
      ];
      await tx.runAsync(
        `UPDATE clips SET state='deleting' ${filter}`,
        ...params,
      );
      await tx.runAsync(`UPDATE writes SET cancelled=1 ${filter}`, ...params);
      await tx.runAsync(`DELETE FROM recheck_holds WHERE document=? AND voice=?
        AND chapter IN(SELECT value FROM json_each(?))`, document, voice, JSON.stringify(selected));
    });
  }
  /** Look up the other claims on a paid reply whose original page was removed. */
  async chaptersForClip(document: string, key: string): Promise<string[]> {
    const rows = await this.db.getAllAsync<{ chapter: string }>(
      'SELECT DISTINCT chapter FROM memberships WHERE document=? AND clip_key=?', document, key);
    return rows.map(row => row.chapter);
  }
  /** Include hidden Models and Clips no longer linked to a chapter. Commit
   * all other Voices together, without enumerating the drawer's choices. */
  async beginOtherVoicesRemoval(document: string, keep: string, tasks?: DownloadTask[]) {
    await this.markRemoval(tasks, async (tx) => {
      const filter = "WHERE document=? AND voice<>?";
      await tx.runAsync(`UPDATE clips SET state='deleting' ${filter}`, document, keep);
      await tx.runAsync(`UPDATE writes SET cancelled=1 ${filter}`, document, keep);
      await tx.runAsync(`DELETE FROM recheck_holds ${filter}`, document, keep);
      await tx.runAsync("DELETE FROM voices WHERE document=? AND key<>?", document, keep);
    });
  }
  async deletionDocuments(): Promise<string[]> {
    const rows = await this.db.getAllAsync<{ document: string }>(
      "SELECT DISTINCT document FROM clips WHERE state='deleting'",
    );
    return rows.map((row) => row.document);
  }
  async pendingDeletes(document?: string, limit = -1, after?: AudioAddress): Promise<StoredAudio[]> {
    // A replacement can publish its files before the ready commit fails.
    // Its intent owns the path until recovery or a later cancellation (#1053).
    const rows = await this.db.getAllAsync<{ metadata: string }>(
      `SELECT metadata FROM clips WHERE state='deleting'
       AND NOT EXISTS (SELECT 1 FROM writes w WHERE w.document=clips.document
         AND w.voice=clips.voice AND w.key=clips.key AND w.cancelled=0)
       ${document === undefined ? "" : "AND document=?"}
       ${after ? "AND (document,voice,key) > (?,?,?)" : ""}
       ORDER BY document,voice,key LIMIT ?`,
      ...(document === undefined ? [] : [document]),
      ...(after ? [after.document, after.voice, after.key] : []),
      limit,
    );
    return rows.map((row) => JSON.parse(row.metadata) as StoredAudio);
  }
  async readyVoices(document: string): Promise<string[]> {
    const rows = await this.db.getAllAsync<{ voice: string }>(
      "SELECT DISTINCT voice FROM clips WHERE document=? AND state='ready'", document,
    );
    return rows.map((row) => row.voice);
  }
  /** Keyset pagination: deleting an absent payload cannot shift the next page. */
  async readyBatch(document: string, voice: string, after: string | null, limit: number): Promise<StoredAudio[]> {
    const rows = await this.db.getAllAsync<{ metadata: string }>(
      `SELECT metadata FROM clips WHERE document=? AND voice=? AND state='ready'
       ${after ? "AND key > ?" : ""} ORDER BY key LIMIT ?`,
      document, voice, ...(after ? [after] : []), limit,
    );
    return rows.map((row) => JSON.parse(row.metadata) as StoredAudio);
  }
  async audioVerified(document: string): Promise<boolean> {
    const [row] = await this.db.getAllAsync<{ value: string }>(
      "SELECT value FROM state WHERE name=?", `audio-verified:${document}`,
    );
    return row?.value === "1";
  }
  recordAudioVerified(document: string) {
    return this.write((tx) => tx.runAsync(
      "INSERT INTO state VALUES(?, '1') ON CONFLICT(name) DO UPDATE SET value='1'",
      `audio-verified:${document}`,
    ));
  }
  /** Caller holds the document's file queue across presence checks and this write. */
  forgetMissing(document: string, missing: AudioAddress[]) {
    if (!missing.length) return Promise.resolve();
    return this.write((tx) => tx.runAsync(
      `DELETE FROM clips WHERE document=? AND state='ready' AND (voice,key) IN
       (SELECT json_extract(value,'$.voice'),json_extract(value,'$.key') FROM json_each(?))`,
      document, JSON.stringify(missing.map(({ voice, key }) => ({ voice, key }))),
    ));
  }
  async isDeleting(
    document: string,
    voice: string,
    key: string,
  ): Promise<boolean> {
    return (
      (
        await this.db.getAllAsync(
          "SELECT 1 FROM clips WHERE document=? AND voice=? AND key=? AND state='deleting'",
          document,
          voice,
          key,
        )
      ).length > 0
    );
  }
  async finishDelete(document: string, voice: string, key: string) {
    await this.write((tx) =>
      tx.runAsync(
        "DELETE FROM clips WHERE document=? AND voice=? AND key=?",
        document,
        voice,
        key,
      ),
    );
  }
  async readTasks(): Promise<DownloadTask[] | null> {
    const [row] = await this.db.getAllAsync<{ value: string }>(
      "SELECT value FROM state WHERE name='tasks'",
    );
    return row ? (JSON.parse(row.value) as DownloadTask[]) : null;
  }
  async saveTasks(tasks: DownloadTask[], grant?: RecheckGrant) {
    const snapshot = JSON.stringify(tasks);
    await this.write(async (tx) => {
      // A restart must never see an old task with a withdrawn selection's
      // permission. Only its accepted Download selected can remove holds (#895).
      if (grant) await tx.runAsync(`DELETE FROM recheck_holds WHERE document=? AND voice=?
        AND chapter IN(SELECT value FROM json_each(?))`, grant.document, grant.voice, JSON.stringify(grant.chapters));
      await writeTasks(tx, snapshot);
    });
  }
  async saveSection(
    document: string,
    section: number,
    chapters: PreparedChapter[],
    pdf?: PdfPreparation,
  ) {
    if (
      chapters.some((chapter) => chapter.keys.length !== chapter.texts.length)
    )
      throw new Error("Every prepared text must have one membership key.");
    await this.write(async (tx) => {
      // Computing membership keys yields before this transaction. Removal
      // can invalidate even a first extraction, which has no prior plan.
      if (pdf?.current && !pdf.current()) return;
      // The hold and the new text MUST commit together. A kill here cannot leave
      // a resumed Download authorized to fetch the newly missing sentences.
      const checked = await tx.getAllAsync<{ voice: string; chapter: string }>(`
        SELECT v.key AS voice,ch.id AS chapter FROM chapters ch
        JOIN voices v ON v.document=ch.document
        LEFT JOIN memberships m ON m.document=ch.document AND m.chapter=ch.id
        LEFT JOIN clips c ON c.document=m.document AND c.voice=v.key AND c.key=m.clip_key AND c.state='ready'
        WHERE ch.document=? AND ch.section=? AND ch.recheck=1 AND ch.prepared=1 AND ch.text_count>0
        GROUP BY v.key,ch.id HAVING COUNT(c.key)=ch.text_count`, document, section);
      if (pdf) {
        // A PDF has a single section. Replace the whole layout together,
        // including changed labels, formerly silent pages and new boundaries.
        // A late Recheck cannot recreate a deleted Download.
        if (pdf.replacing && !(await tx.getAllAsync('SELECT 1 FROM plans WHERE document=?', document)).length) return;
        const keys = JSON.stringify(Object.fromEntries(chapters.map(c => [c.id, c.keys])));
        if (pdf.replacing) await this.holdPdfReplacements(tx, document, keys);
        await tx.runAsync(`INSERT OR REPLACE INTO plans(document,version,sections,prepared_sections)
          VALUES(?,2,?,'[0]')`, document, JSON.stringify(pdf.sections));
        await tx.runAsync('DELETE FROM chapters WHERE document=?', document);
        await tx.runAsync('DELETE FROM memberships WHERE document=?', document);
        const rows = JSON.stringify(chapters.map(({ keys: _, ...row }) => row));
        await tx.runAsync(`INSERT INTO chapters(document,id,ordinal,title,parent,depth,section,fragment,prepared,texts,text_count)
          SELECT ?,value->>'id',key,value->>'title',value->>'parent',value->>'depth',0,value->>'fragment',
            1,value->'texts',json_array_length(value,'$.texts') FROM json_each(?)`, document, rows);
        // Keep the chapter id out of each array so SQLite never has to
        // parse a long chapter's JSON again for every sentence in it.
        await tx.runAsync(`INSERT INTO memberships(document,chapter,ordinal,clip_key)
          SELECT ?,c.key,k.key,k.value FROM json_each(?) c,json_each(c.value) k`, document, keys);
        if (pdf.retired) {
          const { taskDocument, ids } = pdf.retired;
          await tx.runAsync(`DELETE FROM recheck_holds WHERE document=?
            AND chapter IN(SELECT value FROM json_each(?))`, document, JSON.stringify(ids));
          const [saved] = await tx.getAllAsync<{ value: string }>("SELECT value FROM state WHERE name='tasks'");
          if (saved) {
            const tasks: DownloadTask[] = JSON.parse(saved.value);
            retirePdfChapters(tasks, taskDocument, ids);
            await writeTasks(tx, JSON.stringify(tasks));
          }
        }
      } else {
        await this.saveRenderedSection(tx, document, section, chapters);
      }
      await tx.runAsync(`INSERT OR IGNORE INTO recheck_holds
        SELECT ch.document,json_extract(old.value,'$.voice'),ch.id
        FROM json_each(?) old JOIN chapters ch ON ch.document=? AND ch.id=json_extract(old.value,'$.chapter')
        LEFT JOIN memberships m ON m.document=ch.document AND m.chapter=ch.id
        LEFT JOIN clips c ON c.document=m.document AND c.voice=json_extract(old.value,'$.voice') AND c.key=m.clip_key AND c.state='ready'
        GROUP BY old.value HAVING ch.text_count>0 AND COUNT(c.key)<ch.text_count`, JSON.stringify(checked), document);
    });
  }
  /** A partial PDF can lose previously saved speech too (#783). Compare
   * occurrences within each chapter before replacing its memberships. A
   * removed figure alone and a new cut of only unsaved text need no hold. */
  private async holdPdfReplacements(tx: SqlSession, document: string, keys: string) {
    await tx.runAsync(`WITH occurrences(chapter,clip_key,prior) AS (
        SELECT m.chapter,m.clip_key,1 FROM memberships m
        JOIN chapters ch ON ch.document=m.document AND ch.id=m.chapter
        WHERE m.document=? AND ch.recheck=1
        UNION ALL
        SELECT ch.key,k.value,0 FROM json_each(?) ch,json_each(ch.value) k
      ), changed AS (
        SELECT chapter,clip_key,SUM(prior) AS old_count,COUNT(*)-SUM(prior) AS new_count
        FROM occurrences GROUP BY chapter,clip_key HAVING old_count<>new_count
      )
      INSERT OR IGNORE INTO recheck_holds(document,voice,chapter)
      SELECT v.document,v.key,d.chapter FROM changed d JOIN voices v ON v.document=?
      LEFT JOIN clips c ON c.document=v.document AND c.voice=v.key AND c.key=d.clip_key AND c.state='ready'
      GROUP BY v.key,d.chapter
      HAVING MAX(d.old_count>d.new_count AND c.key IS NOT NULL)
         AND MAX(d.old_count=0 AND c.key IS NULL)`, document, keys, document);
  }
  private async saveRenderedSection(tx: SqlSession, document: string, section: number, chapters: PreparedChapter[]) {
    const stored = await tx.getAllAsync<{ id: string }>(
      "SELECT id FROM chapters WHERE document=? AND section=?", document, section);
    // A preparation that started with the old section-only points can finish
    // after navigation recovery. Its single answer cannot replace the split.
    const fallback = `section-${section}`;
    if (chapters.length === 1 && chapters[0].id === fallback && stored.some(c => c.id !== fallback)) return;
    for (const chapter of stored) {
      const content = chapters.find((c) => c.id === chapter.id);
      await tx.runAsync(
        `UPDATE chapters SET texts=?,text_count=?,prepared=1,recheck=0,title=CASE WHEN id LIKE 'section-%' THEN COALESCE(?,title) ELSE title END WHERE document=? AND id=?`,
        JSON.stringify(content?.texts ?? []),
        content?.texts.length ?? 0,
        content?.title ?? null,
        document,
        chapter.id,
      );
      await tx.runAsync(
        "DELETE FROM memberships WHERE document=? AND chapter=?",
        document,
        chapter.id,
      );
      await tx.runAsync(
        "INSERT INTO memberships SELECT ?,?,CAST(key AS INTEGER),value FROM json_each(?)",
        document,
        chapter.id,
        JSON.stringify(content?.keys ?? []),
      );
    }
    const [row] = await tx.getAllAsync<{ prepared_sections: string | null }>(
      "SELECT prepared_sections FROM plans WHERE document=?",
      document,
    );
    const sections: number[] = row?.prepared_sections
      ? JSON.parse(row.prepared_sections)
      : [];
    await tx.runAsync(
      "UPDATE plans SET prepared_sections=? WHERE document=?",
      JSON.stringify(
        [...new Set([...sections, section])].sort((a, b) => a - b),
      ),
      document,
    );
  }
  /**
   * The bracket setting the membership keys were computed under (#25), or null
   * for a catalogue that never recorded one. A membership key names the Speech
   * Text a chapter's utterance is saved under, so it is only right for the
   * setting it was computed with.
   */
  async speechKeying(): Promise<string | null> {
    const [row] = await this.db.getAllAsync<{ value: string }>(
      "SELECT value FROM state WHERE name='speech'",
    );
    return row?.value ?? null;
  }
  async clearSpeechKeying() {
    await this.write((tx) => tx.runAsync("DELETE FROM state WHERE name='speech'"));
  }
  async recordSpeechKeying(value: string) {
    await this.write(async (tx) => {
      await tx.runAsync(
        "INSERT INTO state VALUES('speech',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value",
        value,
      );
    });
  }
  /**
   * Which walk of the page prepared the stored chapter texts (`BLOCK_WALK` in
   * `highlighter.ts`), or null for a catalogue that never recorded one: every
   * catalogue written before the walk was first raised (#184).
   */
  async preparedWalk(): Promise<number | null> {
    const [row] = await this.db.getAllAsync<{ value: string }>(
      "SELECT value FROM state WHERE name='walk'",
    );
    return row ? Number(row.value) : null;
  }
  /** That the catalogue's prepared texts are `walk`'s, as `recordSpeechKeying` records the keys' setting. */
  async recordWalk(walk: number) {
    await this.write((tx) => recordWalk(tx, walk));
  }
  /** The sentence rules that prepared the texts, independent of the DOM walk. */
  async preparedSegmentation(): Promise<number | null> {
    const [row] = await this.db.getAllAsync<{ value: string }>(
      "SELECT value FROM state WHERE name='segmentation'",
    );
    return row ? Number(row.value) : null;
  }
  async recordSegmentation(segmentation: number) {
    await this.write((tx) => recordSegmentation(tx, segmentation));
  }
  /** Mark old text for Recheck without erasing its last known completeness (#321). */
  async prepareAgain(walk: number, segmentation: number) {
    await this.write(async (tx) => {
      await tx.runAsync(
        "UPDATE chapters SET recheck=1 WHERE prepared=1 AND section IS NOT NULL AND (text_count>0 OR id LIKE 'pdf:%')",
      );
      await recordWalk(tx, walk);
      await recordSegmentation(tx, segmentation);
    });
  }
  /** A process can die after the archive rename but before SQLite commits. Record
   * the pending Recheck first, without storing any manuscript or Note text. */
  async replaceMarkdownCopy(document: string, taskDocument: string, next: NarrationPlan, holds: RecheckGrant[], publish: () => void) {
    const intent = 'markdown-update:' + document;
    await this.write(tx => tx.runAsync('INSERT OR REPLACE INTO state SELECT ?,? WHERE EXISTS(SELECT 1 FROM plans WHERE document=?)',
      intent, JSON.stringify({ taskDocument, holds }), document));
    let switched = false;
    try {
      await this.commitMarkdownCopy(document, next, holds, () => { publish(); switched = true; });
    } catch (error) {
      // When COMMIT itself fails the file rollback is still pending. Leave
      // recovery eligible until the next open can see which copy survived.
      if (!switched) await this.write(tx => tx.runAsync('DELETE FROM state WHERE name=?', intent));
      throw error;
    }
  }
  async recoverMarkdownUpdates(current: (id: string) => Promise<NarrationPlan | null>) {
    const pending = await this.db.getAllAsync<{ name: string; value: string }>(
      "SELECT name,value FROM state WHERE name LIKE 'markdown-update:%'");
    for (const { name, value } of pending) {
      const { taskDocument, holds } = JSON.parse(value);
      const next = await current(taskDocument);
      if (next) await this.commitMarkdownCopy(name.slice('markdown-update:'.length), next, holds, () => {});
      else await this.write(tx => tx.runAsync('DELETE FROM state WHERE name=?', name));
    }
  }
  /** Keep the old memberships for Recheck's coverage comparison. Never infer a
   * new chapter selection. Dequeue the intent atomically with the new holds. */
  private async commitMarkdownCopy(document: string, next: NarrationPlan, holds: RecheckGrant[], publish: () => void) {
    return this.write(async tx => {
      const [plan] = await tx.getAllAsync<{ sections: string }>('SELECT sections FROM plans WHERE document=?', document);
      if (plan) {
        const chapters = await tx.getAllAsync<Pick<Chapter, 'id' | 'section' | 'fragment' | 'parent'>>(
          'SELECT id,section,fragment,parent FROM chapters WHERE document=? ORDER BY ordinal', document);
        const compatible = sameSpine(JSON.parse(plan.sections), next.sections) &&
          chapters.length === next.chapters.length && chapters.every((chapter, i) => {
            const target = next.chapters[i];
            return chapter.id === target.id && chapter.section === target.section &&
              chapter.fragment === target.fragment && chapter.parent === target.parent;
          });
        if (!compatible) {
          // Opening Download can leave a plan even if nothing was ever selected.
          // It can be rebuilt on the next visit only when nobody owns its IDs.
          if (holds.length || (await tx.getAllAsync('SELECT 1 FROM clips WHERE document=? LIMIT 1', document)).length) {
            throw new Error('The new Contents could not be matched to the saved Download chapters.');
          }
          for (const table of ['memberships', 'chapters', 'plans']) {
            await tx.runAsync('DELETE FROM ' + table + ' WHERE document=?', document);
          }
        } else {
          // A previously silent chapter can gain text. Make it selectable
          // again even though it has no memberships to schedule for Recheck.
          await tx.runAsync('UPDATE chapters SET prepared=text_count>0,recheck=text_count>0 ' +
            'WHERE document=? AND prepared=1 AND section IS NOT NULL', document);
          await tx.runAsync("UPDATE plans SET prepared_sections='[]' WHERE document=?", document);
          await tx.runAsync("UPDATE chapters SET title=j.value->>'title' FROM json_each(?) j " +
            "WHERE document=? AND chapters.id=j.value->>'id'", JSON.stringify(next.chapters), document);
          // A paused or failed partial selection must not grant Resume all
          // permission to synthesize replacements, even across a restart.
          for (const grant of holds) {
            await tx.runAsync('INSERT OR IGNORE INTO recheck_holds SELECT ?,?,value FROM json_each(?)',
              document, grant.voice, JSON.stringify(grant.chapters));
          }
        }
      } else if (holds.length) throw new Error('The saved Download chapters are unavailable.');
      await tx.runAsync('DELETE FROM state WHERE name=?', 'markdown-update:' + document);
      publish();
    });
  }
  /** Metadata only; one entry per section that has any saved audio, including partial chapters. */
  recheckSections(): Promise<{ document: string; section: number }[]> {
    return this.db.getAllAsync(`SELECT DISTINCT ch.document,ch.section FROM chapters ch
      WHERE ch.recheck=1 AND ch.section IS NOT NULL AND EXISTS(
        SELECT 1 FROM memberships m JOIN clips c ON c.document=m.document AND c.key=m.clip_key AND c.state='ready'
        WHERE m.document=ch.document AND m.chapter=ch.id) ORDER BY ch.document,ch.section`);
  }
  async recheckHolds(document: string, voice: string): Promise<string[]> {
    const rows = await this.db.getAllAsync<{ chapter: string }>(
      'SELECT chapter FROM recheck_holds WHERE document=? AND voice=? ORDER BY chapter', document, voice);
    return rows.map((row) => row.chapter);
  }
  /** Every chapter whose text has been prepared, across documents: what re-keying walks. */
  async preparedChapters(): Promise<{ document: string; id: string }[]> {
    return this.db.getAllAsync<{ document: string; id: string }>(
      "SELECT document,id FROM chapters WHERE prepared=1 ORDER BY document,ordinal",
    );
  }
  /** True when updated or removed; false when the text changed and needs new keys. */
  async rekeyChapter(document: string, chapter: string, texts: string[], keys: string[]): Promise<boolean> {
    if (texts.length !== keys.length)
      throw new Error("Every prepared text must have one membership key.");
    return this.write(async (tx) => {
      const [row] = await tx.getAllAsync<{ text_count: number; texts: string }>(
        "SELECT text_count,texts FROM chapters WHERE document=? AND id=?",
        document,
        chapter,
      );
      if (!row) return true;
      if (row.texts !== JSON.stringify(texts)) return false;
      if (row.text_count !== keys.length)
        throw new Error("Every prepared text must have one membership key.");
      await tx.runAsync(
        "DELETE FROM memberships WHERE document=? AND chapter=?",
        document,
        chapter,
      );
      await tx.runAsync(
        "INSERT INTO memberships SELECT ?,?,CAST(key AS INTEGER),value FROM json_each(?)",
        document,
        chapter,
        JSON.stringify(keys),
      );
      return true;
    });
  }
  async removeDocument(document: string, tasks?: DownloadTask[]) {
    await this.markRemoval(tasks, async (tx) => {
      await tx.runAsync(
        "UPDATE clips SET state='deleting' WHERE document=?",
        document,
      );
      await tx.runAsync(
        "UPDATE writes SET cancelled=1 WHERE document=?",
        document,
      );
      for (const table of ["memberships", "chapters", "plans", "voices", "recheck_holds"])
        await tx.runAsync(`DELETE FROM ${table} WHERE document=?`, document);
      await tx.runAsync('DELETE FROM state WHERE name=?', `navigation-checked:${document}`);
      await tx.runAsync('DELETE FROM state WHERE name=?', 'markdown-update:' + document);
      // The document's directory goes as one; per-clip removal is for chapters.
      await tx.runAsync("INSERT OR IGNORE INTO removals VALUES(?)", document);
    });
  }
  async removals(): Promise<string[]> {
    const rows = await this.db.getAllAsync<{ document: string }>(
      "SELECT document FROM removals",
    );
    return rows.map((row) => row.document);
  }
  async hasRemoval(document: string): Promise<boolean> {
    return (await this.db.getAllAsync("SELECT 1 FROM removals WHERE document=?", document)).length > 0;
  }
  async finishRemoval(document: string) {
    await this.write(async (tx) => {
      await tx.runAsync(
        "DELETE FROM clips WHERE document=? AND state='deleting'",
        document,
      );
      await tx.runAsync("DELETE FROM removals WHERE document=?", document);
    });
  }
  /** One statement for a batch whose files are already gone. Rows left by a crash before it are found and dropped by the next cleanup. */
  async finishDeletes(document: string, voice: string, keys: string[]) {
    if (!keys.length) return;
    await this.write((tx) =>
      tx.runAsync(
        "DELETE FROM clips WHERE document=? AND voice=? AND state='deleting' AND key IN(SELECT value FROM json_each(?))",
        document,
        voice,
        JSON.stringify(keys),
      ),
    );
  }
  async beginWrite(document: string, voice: string, key: string) {
    await this.write((tx) =>
      tx.runAsync(
        "INSERT INTO writes VALUES(?,?,?,0) ON CONFLICT(document,voice,key) DO UPDATE SET cancelled=0",
        document,
        voice,
        key,
      ),
    );
  }
  pendingWrites(): Promise<PendingWrite[]> {
    return this.db.getAllAsync(
      "SELECT document,voice,key,cancelled FROM writes",
    );
  }
  async finishWrite(document: string, voice: string, key: string) {
    await this.write((tx) =>
      tx.runAsync(
        "DELETE FROM writes WHERE document=? AND voice=? AND key=?",
        document,
        voice,
        key,
      ),
    );
  }
  async commitWrite(audio: StoredAudio): Promise<boolean> {
    return this.write(async (tx) => {
      const [job] = await tx.getAllAsync<{ cancelled: number }>(
        "SELECT cancelled FROM writes WHERE document=? AND voice=? AND key=?",
        audio.document,
        audio.voice,
        audio.key,
      );
      if (!job || job.cancelled) return false;
      await tx.runAsync(
        `INSERT INTO clips(document,voice,key,path,size,metadata,state) VALUES(?,?,?,?,?,?,'ready')
        ON CONFLICT(document,voice,key) DO UPDATE SET path=excluded.path,size=excluded.size,metadata=excluded.metadata,state='ready'`,
        audio.document,
        audio.voice,
        audio.key,
        audio.path,
        audio.size,
        JSON.stringify(audio),
      );
      await tx.runAsync(
        "DELETE FROM writes WHERE document=? AND voice=? AND key=?",
        audio.document,
        audio.voice,
        audio.key,
      );
      return true;
    });
  }
  async rememberVoice(document: string, key: string, voice: OfflineVoice) {
    await this.write((tx) =>
      tx.runAsync(
        `INSERT INTO voices(document,key,provider,voice_id,label,model) VALUES(?,?,?,?,?,?) ON CONFLICT(document,key) DO UPDATE SET
      label=CASE WHEN excluded.label<>excluded.voice_id THEN excluded.label ELSE voices.label END, model=excluded.model`,
        document,
        key,
        voice.provider,
        voice.voice,
        voice.label,
        voice.model ?? null,
      ),
    );
  }
  async savedVoices(document: string): Promise<OfflineVoice[]> {
    const rows = await this.db.getAllAsync<Omit<OfflineVoice, 'model'> & { model: string | null }>(
      `SELECT v.provider,v.voice_id AS voice,v.label,v.model FROM voices v
      WHERE v.document=? AND EXISTS(SELECT 1 FROM clips c WHERE c.document=v.document AND c.voice=v.key AND c.state='ready') ORDER BY v.key`,
      document,
    );
    return rows.map(({ model, ...voice }) => model === null ? voice : { ...voice, model });
  }
}
