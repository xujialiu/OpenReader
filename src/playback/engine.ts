/**
 * The playback engine: read-ahead, the queue, and the clock everything else
 * follows.
 *
 * Together with the segmenter this is the bulk of the project (ADR 0006). It
 * does not exist in the Zotero-TTS plugin — Zotero's own player and playback
 * engine are roughly 1,900 lines each — and `zotero/reader` is AGPLv3, so the
 * behaviour was learned and the code is written fresh. The behaviour is four
 * things: **three Utterances of read-ahead, two concurrent fetches, a
 * pitch-preserving time-stretch, a gap timer.** Each has its own file here, and
 * this one wires them to the graph.
 *
 * ## What this file is, and what it deliberately is not
 *
 * It is orchestration and nothing else. Every decision it makes has been moved
 * into a file that runs under Node and is tested — the fetch window
 * (`read-ahead.ts`), the cache key (`clip-cache.ts`), rate scaling
 * (`rate.ts`), the gap (`gap.ts`), the position arithmetic (`timeline.ts`).
 * The remaining ordering is tested through the real graph wrapper with controlled
 * native callbacks and promises: starvation, a rate change before a position
 * report, and a seek during decoding. Those tests establish the engine's state
 * transitions, not the native queue's sound or timing. Native audio tests and iOS
 * verification cover that separate boundary.
 *
 * ## The transport controls do not return promises
 *
 * `play`, `pause`, `seek` and `setRate` return `void`. Resolving them would mean
 * resolving when the first Clip has been synthesized, which is seconds away and
 * is not what a button press is waiting for. Failures arrive through `onError`,
 * which is the one place they can be shown to the owner (philosophy rule 1:
 * report, never hang).
 */

import type { Utterance } from '../core/segmenter';
import { createMemoryCache } from '../core/memory-cache';
import { createAudioGraph, type AudioGraph, type DecodedClip } from './audio-graph';
import { createClipFetcher, DEFAULT_CACHE_BYTES, type ClipProvider, type PreparedClip } from './clips';
import { SupersededClip } from './synthesis-demand';
import type { ClipCache, StoredClip } from './clip-cache';
import { DEFAULT_GAP, gapContentSeconds, startsNewBlock, type GapSettings } from './gap';
import { atTheEar, clampRate, heardSeconds, NATURAL_PACE, scaleTimings } from './rate';
import { enqueueCeiling, fetchWindow, hasRunOut, retryOnPlay, type UtteranceState } from './read-ahead';
import type { ReaderClock } from './reader-clock';
import { createTimeline, type QueuedClip, type TimelinePosition } from './timeline';
import { hasWordCut, wordHandoff } from './voice-boundary';
import { debugLog } from '../debug/debug-log';
import { DEBUG_MODE } from '../debug/mode';

/**
 * What the engine knows about its own exhaustion, which is more than "it
 * happened".
 *
 * **Why the failures are in here rather than in a condition.** A Clip that was
 * refused used to leave `inFlight` while `drain` stepped over it and
 * `nextToEnqueue` passed it, so every one of `hasRunOut`'s four conditions held
 * exactly as it does for a book that finished — and the app said "the reading has
 * stopped at the end of the book" to an owner whose Provider had dropped the last
 * clips of a document (notes/NOTES_2026-09-20.md, 07:48). Suppressing the
 * announcement instead would restore the silence the announcement exists to end,
 * so the engine reports what it already tracks and the app has a third sentence to
 * say (ADR 0023). Since ADR 0027 `drain` stops the reading on a refusal instead,
 * and since #49 nothing refused lies behind `nextToEnqueue`, so a reading no longer
 * runs out with refusals behind it and this report of them is kept as a guard.
 */
export interface OutOfTextReport {
  /** How many Utterances the engine had when it ran out. */
  known: number;
  /**
   * How many of them were **never spoken** — a synthesis that was refused, or a
   * Clip that would not decode — since the last `load`, `seek` or `play`.
   *
   * Since then and not ever, because that is what the owner just listened to: a
   * press of Play, or a seek back to a failed Utterance, is how a retry is asked
   * for (`read-ahead.ts`). Play clears this because it asks again for every one
   * of them (#45); a seek clears it with the rest of the restart.
   */
  unspoken: number;
  /**
   * The last of those refusals, exactly as it arrived, or null when none did.
   *
   * Unconverted: `SynthesisError`'s message already names the address it tried and
   * asks the one question there is, and the app has one place that turns a problem
   * into a sentence (`describe` in `use-reading.ts`).
   */
  refusal: unknown;
}

export interface PlaybackEngineDeps {
  /** The Provider, already holding its key — which arrives as a setting and never as a side effect (ADR 0002). */
  provider: ClipProvider;
  /** Initial Voice. An explicit switch replaces it only at an audible boundary. */
  voice: string;
  /** Where the clock goes: the renderer's bridge (ADR 0005) and the lock screen (ADR 0016) are two readers of one clock. */
  clock: ReaderClock;
  /** The old source no longer provides an elapsed time, even while paused. */
  onSourceReset?(): void;
  /** Reported, never thrown. A synthesis that failed, a decode that failed, a session that would not activate. */
  onError(error: unknown): void;
  /** A seek, retry or handover superseded these Clip failures (#1062). */
  onRefusalsCleared?(errors: readonly unknown[]): void;
  onState?(state: { playing: boolean; buffering: boolean }): void;
  /**
   * Everything the engine was given has been spoken and the queue is empty.
   *
   * The engine does not stop here and cannot: a drained buffer queue renders
   * silence, stays in the playing state and resumes on the next buffer
   * (notes/NOTES.md footgun 3), and a `stop()` to "reset" it is what breaks
   * resumption. So running out of text looks from the inside exactly like a
   * Provider being slow, and from the outside like nothing at all — which is how
   * a reading sat silent and `playing` for six minutes on the owner's book
   * (notes/NOTES_2026-09-20.md, 04:43) with nobody told.
   *
   * This is the engine saying it. Once per exhaustion: a longer list, a seek or a
   * load arms it again, so a reading that is fed more text and runs out again
   * says so again.
   */
  onOutOfText?(report: OutOfTextReport): void;
  /**
   * Speech has finished the Utterance `stopAfter` named, and the engine has
   * paused there by itself (the Sleep Timer, #326). Its `onState` has already
   * said the pause; this says why.
   */
  onStopLine?(utterance: number): void;
  /** Recompute the Sleep Timer's line before read-ahead on a new list or seek. */
  stopLineAt?(utterance: number): number | null;
  /** Memory only (ADR 0002). Left out, the engine makes its own. */
  cache?: ClipCache;
  /** The owner's reading speed. Applied here and nowhere else (ADR 0009); a Provider is never asked for it. */
  rate?: number;
  /** The pauses the engine starts with; `setGap` gives it the owner's next pair. */
  gap?: GapSettings;
  /**
   * The output device's latency in heard seconds, subtracted from the position
   * the highlight follows — 150–200 ms over Bluetooth or AirPlay, and zero on
   * the speaker. See `rate.ts`'s `atTheEar` for why it is a parameter: this
   * library exposes neither the device's latency nor a usable figure for the
   * stretcher's, both are constant offsets rather than drift, and one number
   * measured in the device session settles them.
   */
  outputLatencySeconds?: number;
  synthesisTimeoutMs?: number;
  /** Document section containing an utterance; read lazily as more text arrives. */
  sectionOf?(utterance: number): number | null;
  /** Exclusive end of contiguous text from this cursor; a later cached section
   * beyond an unknown section is not a continuation (#153). */
  availableThrough?(utterance: number): number;
  /**
   * The owner's bracket setting, for both of the engine's clip fetchers: the
   * reading one and a voice switch's (ADR 0028). It used to reach neither —
   * `clips.ts` could strip, and nothing handed it the setting, so every bracket
   * went to the Provider as written (#25).
   */
  brackets?: { strip: boolean; pairs: string };
}

/** Enough to draw a player and to tell a stall from a pause, which is the question a device session asks. */
export interface PlaybackSnapshot {
  playing: boolean;
  /** The Utterance being read. */
  utterance: number;
  rate: number;
  /** Buffers enqueued and not yet consumed. Zero while playing means the queue has drained and the reader is waiting on a Provider. */
  queued: number;
  /** Synthesis requests in flight, at most two (ADR 0006). */
  fetching: number;
}

/** How `load` starts the engine on its new list. */
export interface LoadOptions {
  /**
   * Load a paused engine without cueing its first Clip: nothing reaches the
   * renderer until `play()`, which cues the front of the queue, or a `seek` or a
   * load that is not quiet. A cue carries the renderer's `reveal`, so it centres
   * the page on its sentence; for a renumbering while paused (#46), which is what
   * scrolling up does, that would pull the page back to the reading while the
   * owner scrolls away from it. Ignored while playing, where the first cue is the
   * reading's own.
   */
  quiet?: boolean;
  /** This sentence finished before the reload. Keep its place, but queue only what follows. */
  completed?: boolean;
  /** Locate the same pending or refused sentence across a renumbering of this Reading. */
  carryFailure?(previous: number): number | null;
}

export interface PlaybackEngine {
  /** A document's Utterances in reading order, and where to start. Does not begin playing. */
  load(utterances: readonly Utterance[], from?: number, options?: LoadOptions): void;
  /**
   * The same document, with more Utterances on the end of it — and **nothing
   * restarted**.
   *
   * The list grows while the reading is under way, because epub.js renders one
   * section at a time and the app segments the whole document again each time a
   * new one reports (`src/app/use-reading.ts`). `load` is the wrong call for
   * that: it clears the queue and re-anchors the clock, so it restarts the
   * sentence being spoken, and the app therefore used to hold the longer list
   * back until the next Clip boundary. That deferral is what turned a reading
   * that ran out of text into one that could not be rescued — the boundary it
   * waited for is itself a Clip starting, and no Clip starts when there is
   * nothing left to start one.
   *
   * Nothing here needs clearing. The caller has already established that the new
   * list continues the old one rather than renumbering it (`samePrefix`), so
   * every index the queue, the timeline and the WebView are holding still means
   * the sentence it meant before; the read-ahead simply has further to go. Safe
   * to call from inside a message handler for the same reason: `drain` may be
   * mid-await, and this takes nothing out from under it.
   */
  extend(utterances: readonly Utterance[]): void;
  /** Automatic continuation resumes available speech without retrying a refusal. */
  play(mode?: 'continue'): void;
  pause(): void;
  /** Jump to an Utterance: the queue is cleared, the clock re-anchored, and the reading resumes there if it was playing. */
  seek(utterance: number): void;
  /**
   * The **stop line** (#326): pause by itself once speech has finished this
   * Utterance, its pause after it included, or never again for null.
   *
   * Nothing past the line is fetched or queued, and Clips already queued past
   * it are taken off the native queue and kept for the next Play, so the
   * sentence after it is not begun. A line behind the sentence being spoken
   * is that sentence. The line goes when it is reached and with any restart
   * (`seek`, `load`), which may renumber; the caller states it again. A Play
   * on a paused Reading that has already finished the line's sentence drops
   * it: the next sentence is somewhere new.
   *
   * A caller that supplies `stopLineAt` also sets the line on load, extend
   * and seek, before those operations can start a new synthesis request.
   */
  stopAfter(utterance: number | null): void;
  /**
   * Stop the sound now and wait, queueing and fetching nothing, until a `seek`
   * says where the reading goes (#86).
   *
   * For a Contents row whose chapter has not reported its text yet: the owner has
   * asked to leave the sentence being spoken, and the sentence to go to does not
   * exist until that chapter has rendered. Playing stays playing, so the player
   * shows the wait as buffering and the seek that ends it starts the new sentence.
   * A `load` in the meantime, which is a section above reporting and renumbering
   * the list, does not end it: it would start the old sentence again.
   */
  silence(): void;
  setRate(rate: number): void;
  /**
   * The **Pause between sentences** and the **Pause between paragraphs**, live
   * (#159, ADR 0047's amendment): every Clip queued from now on carries the new
   * silence. A Clip already queued keeps its own, because its pause is frames
   * written into its buffer, and nothing is queued again for it: what is queued
   * ahead is the read-ahead, a few sentences.
   */
  setGap(gap: GapSettings): void;
  switchVoice(provider: ClipProvider, voice: string, selected: () => void, failed: (error: unknown) => void): void;
  /** Drop a pending Voice choice. The Reading goes on in the old Voice, from wherever the choice held it (#252). */
  cancelVoiceSwitch(): void;
  snapshot(): PlaybackSnapshot;
  /** Give back the audio session and close the context. After this the engine is done. */
  dispose(): Promise<void>;
}

export function createPlaybackEngine(deps: PlaybackEngineDeps): PlaybackEngine {
  let gap = deps.gap ?? DEFAULT_GAP;
  const latency = Math.max(0, deps.outputLatencySeconds ?? 0);
  const cache = deps.cache ?? createMemoryCache<StoredClip>({ maxBytes: DEFAULT_CACHE_BYTES });
  let fetcher = createClipFetcher({
    provider: deps.provider,
    voice: deps.voice,
    cache,
    timeoutMs: deps.synthesisTimeoutMs,
    brackets: deps.brackets,
  });
  const timeline = createTimeline();

  let utterances: readonly Utterance[] = [];
  let rate = clampRate(deps.rate ?? NATURAL_PACE);
  let playing = false;
  // A pause can arrive while Consent is on screen or another Clip is out.
  // Keep dispatched responses without filling new slots until Play.
  let requestsPaused = false;
  let disposed = false;
  /**
   * iOS's interruption paused a playing Reading, and no Play, Pause or output
   * loss has decided anything since: the one case in which the end of the
   * interruption may start it again (#303).
   */
  let interrupted = false;

  /** The Utterance being read. The read-ahead window slides with it. */
  let cursor = 0;
  /** The next Utterance to put on the queue. Buffers go on in reading order however the fetches finish. */
  let nextToEnqueue = 0;
  /** A decode or chapter pause belongs to the queue that started it. */
  let generation = 0;

  const prepared = new Map<number, PreparedClip>();
  // The queue restarts on a renumbering. An outstanding request can move
  // with its occurrence, even while the Reading is paused (#1072).
  let inFlight = new Map<number, { index: number }>();
  /** Replaced whole by a press of Play (`retryOnPlay`), cleared by anything that restarts. */
  let failed = new Map<number, unknown>();
  /**
   * The last problem that left an Utterance unspoken, for `OutOfTextReport`:
   * a refusal, a Clip that would not decode, or an audio session that would not
   * start for it. The Reading stops at that Utterance and Play asks again,
   * session included (#276). This is set beside `failed.set` and cleared
   * wherever `failed` is emptied — `restart`, a voice landing, and a press of
   * Play — so the two cannot disagree about whether anything was lost.
   */
  let lastRefusal: unknown = null;

  let graph: AudioGraph | null = null;
  /** `drain` is the only thing that enqueues, and it must do so in order, so only one run of it exists at a time. */
  let draining = false;
  /** A pump during an awaited enqueue must be serviced after that drain releases its guard (#158). */
  let drainRequested = false;
  /** The Utterance the renderer has been given a cue for, so a cue is sent once per Clip. */
  let cued: number | null = null;
  /**
   * Loaded quietly while paused (`LoadOptions.quiet`): the first Clip is queued
   * but not cued. Set only by such a `load`, cleared by `restart` and by `play()`,
   * so the first cue waits for Play, a seek or a load that is not quiet.
   */
  let quiet = false;
  /** The last position reported, kept so a rate change can re-cue from where the reading actually is. */
  let last: TimelinePosition | null = null;
  /** Whether running out of text has already been said. Cleared by anything that gives the engine somewhere else to go. */
  let announced = false;
  let voiceGeneration = 0;
  let switchSerial = 0;
  const audioByBuffer = new Map<string, DecodedClip>();
  type PendingSwitch = {
    id: number;
    timed: boolean;
    fetcher: ReturnType<typeof createClipFetcher>;
    ready: Map<number, DecodedClip>;
    /** An active Voice's front Clip being requeued at its new index. */
    restoring?: number;
    /** A handover waits for Consent before starting its deadline (#109). */
    fetching: Map<number, { index: number; cleared: boolean }>;
    selected(): void;
    failed(error: unknown): void;
    armed: { cut: string | null; removed: { clip: QueuedClip; audio: DecodedClip }[] } | null;
    /** Started once nothing the switch has asked for waits on the owner (`startDeadline`), and never before. */
    deadline: ReturnType<typeof setTimeout> | null;
  };
  let pending: PendingSwitch | null = null;
  /** Set by `silence` and cleared by `seek`: nothing is fetched, queued or switched while it holds. */
  let waiting = false;
  /** `stopAfter`'s Utterance, or null. Cleared by `restart` and by reaching it. */
  let stopLine: number | null = null;
  /** Play can be waiting for the sentence after a completed stop (#1041). */
  let afterLine: 'paused' | 'resuming' | null = null;
  let lastQueued: number | null = null;
  let chapterPause: { next: number; ready: boolean; timer: ReturnType<typeof setTimeout> } | null = null;
  let lastState = '';
  function publish() {
    const buffering = playing && timeline.pending() === 0;
    const state = `${playing}:${buffering}`;
    if (state === lastState || disposed) return;
    lastState = state;
    deps.onState?.({ playing, buffering });
  }

  function stateOf(index: number): UtteranceState {
    if (prepared.has(index)) return 'ready';
    if (inFlight.has(index)) return 'fetching';
    if (failed.has(index)) return 'failed';
    return 'absent';
  }

  /** A paused seek or reload can still reuse its first Clip. On a cache
   * miss startFetch stops before Consent. Its completion returns to the
   * ordinary pump, so it cannot repeat this lookup until another move. */
  function reusePausedCursor(): void {
    if (requestsPaused && !disposed && !waiting && stateOf(cursor) === 'absent' && cursor < queueLimit()) startFetch(cursor);
  }

  function pump(): void {
    if (disposed) return;
    if (waiting) {
      publish();
      return;
    }
    for (const index of requestsPaused || pending?.armed ? [] : fetchWindow({ cursor, nextToEnqueue, total: queueLimit(), inFlight: inFlight.size, stateOf })) {
      startFetch(index);
    }
    void drain();
    prepareSwitch();
    // Before the out-of-text test: a line at the end of the text is a stop the
    // owner asked for, not the end of the book (#326).
    reachLine();
    publish();
    outOfText();
  }

  /** How far the queue may go: the text there is, and no further than the stop line. */
  function queueLimit(): number {
    if (afterLine === 'paused') return nextToEnqueue;
    const through = availableThrough();
    return stopLine === null ? through : Math.min(through, stopLine + 1);
  }

  // A fresh timer after Play belongs to the next chapter. Wait for the
  // first contiguous sentence before moving the engine's cursor (#494,
  // #1041). An uninterrupted Reading still owes its original chapter stop.
  function refreshStopLine(): void {
    if (!deps.stopLineAt) return;
    const line = deps.stopLineAt(cursor);
    if (afterLine === 'resuming' && line !== null && nextToEnqueue > line) {
      if (nextToEnqueue < availableThrough()) {
        cursor = nextToEnqueue;
        setStopLine(deps.stopLineAt(cursor));
      } else setStopLine(null);
      return;
    }
    setStopLine(line);
  }

  /** Change the line without starting work. The caller pumps once the list and line agree. */
  function setStopLine(utterance: number | null): boolean {
    const line = utterance === null ? null : Math.max(utterance, cursor);
    if (line === stopLine) return false;
    trace(`stop-line.${line ?? 'none'}`);
    stopLine = line;
    if (line !== null) cutAtLine(line);
    return true;
  }

  /**
   * The stop line's sentence has been spoken to its end: everything up to it
   * was queued and every buffer has ended. Paused from the inside, as an output
   * loss is, so the queue stays empty and `nextToEnqueue` stays past the line:
   * the next Play queues the sentence after it and repeats nothing.
   */
  function reachLine(): void {
    if (stopLine === null || !playing || waiting || nextToEnqueue <= stopLine || timeline.pending() > 0) return;
    const line = stopLine;
    stopLine = null;
    afterLine = 'paused';
    pauseNow('stop-line');
    deps.onStopLine?.(line);
  }

  /**
   * Take the Clips queued past the stop line off the native queue, and keep
   * them for the next Play.
   *
   * The read-ahead has usually queued up to three sentences after the one
   * being spoken, so a line set mid-sentence would otherwise let them play. The
   * splice is the voice switch's own: whole buffers after the last one at or
   * before the line, which the audio thread is not reading.
   */
  function cutAtLine(line: number): void {
    if (!graph) return;
    const clips = timeline.clips();
    const target = pending;
    if (target?.armed) {
      if (!clips.some((clip) => clip.voiceGeneration === target.id && clip.utterance > line)) return;
      // The replacement starts after the current sentence. Keep it decoded for
      // Play, along with the old Voice's removed tail in case the choice changes.
      for (const { clip, audio } of target.armed.removed) prepared.set(clip.utterance, audio.clip);
      target.armed = null;
      if (target.deadline) clearTimeout(target.deadline);
      target.deadline = null;
    } else if (nextToEnqueue <= line + 1) return;
    let keep: QueuedClip | null = null;
    for (const clip of clips) if (clip.utterance <= line) keep = clip;
    const removed = timeline.truncateAfter(keep?.bufferId ?? null);
    graph.remove(removed.map((clip) => clip.bufferId));
    for (const clip of removed) {
      const audio = audioByBuffer.get(clip.bufferId);
      audioByBuffer.delete(clip.bufferId);
      if (audio && clip.voiceGeneration === voiceGeneration) prepared.set(clip.utterance, audio.clip);
    }
    nextToEnqueue = line + 1;
    lastQueued = keep?.utterance ?? cursor;
    if (chapterPause) clearTimeout(chapterPause.timer);
    chapterPause = null;
  }

  /** Say, once, that there is nothing left to play. `read-ahead.ts` holds the four conditions and why each one is there. */
  function availableThrough(): number {
    return Math.min(utterances.length, deps.availableThrough?.(cursor) ?? utterances.length);
  }

  function outOfText(): void {
    if (announced || disposed) return;
    const state = {
      playing,
      nextToEnqueue,
      total: availableThrough(),
      queued: timeline.pending(),
      fetching: inFlight.size,
    };
    if (!hasRunOut(state)) return;
    announced = true;
    deps.onOutOfText?.({ known: utterances.length, unspoken: failed.size, refusal: lastRefusal });
  }

  function retireRefusals(): void {
    // Snapshot before clearing the map. The Reading may process the update later.
    if (failed.size) deps.onRefusalsCleared?.([...failed.values()]);
  }

  function recordFailure(index: number, error: unknown): void {
    failed.set(index, error);
    lastRefusal = error;
    // The read-ahead can fail in any order, including after the pause. A
    // later Utterance must not replace the reason speech stops earlier.
    if (index === Math.min(...failed.keys())) deps.onError(error);
  }

  function startFetch(from: number): void {
    const utterance = utterances[from];
    if (!utterance) return;
    const request = { index: from };
    inFlight.set(from, request);
    const current = () => inFlight.get(request.index) === request;
    // A queued replacement holds old read-ahead, including requests that
    // started looking up audio before the switch and have yet to be sent.
    const wanted = () => !disposed && !requestsPaused && !pending?.armed && current() && request.index < queueLimit();
    fetcher.fetch(from, utterance.text, utterance.speakable, undefined, wanted).then(
      (clip) => {
        // A Clip for a document that is no longer open, one a seek has left
        // behind, or one whose sentence is already on the queue is dropped rather
        // than held: its bytes are in the cache, so reaching it again costs
        // nothing and nobody is billed twice. `drain` takes `prepared` only from
        // `nextToEnqueue` on, so a Clip kept behind it would stay until the next
        // restart (#49).
        const { index } = request;
        if (current() && index >= nextToEnqueue && index <= enqueueCeiling(cursor)) {
          prepared.set(index, index === from ? clip : { ...clip, utterance: index });
        }
      },
      (error) => {
        const { index } = request;
        if (current() && !disposed && !(error instanceof SupersededClip)) recordFailure(index, error);
      },
    ).finally(() => {
      if (current()) inFlight.delete(request.index);
      pump();
    });
  }

  /**
   * Put prepared Clips on the queue, in reading order, up to the read-ahead
   * ceiling. Serialized because an encoded Clip has to be decoded first, which
   * is asynchronous, and two decodes racing would enqueue out of order — which
   * in a buffer queue is not a glitch but a permanently wrong timeline.
   */
  function sectionReady(next: number): boolean {
    const fromSection = lastQueued === null ? null : deps.sectionOf?.(lastQueued);
    const toSection = deps.sectionOf?.(next);
    if (fromSection == null || toSection == null || fromSection === toSection) return true;
    // The native final callback follows the complete output tail and resets the
    // stretcher. Only then does the chapter's additional 100 ms pause begin.
    if (timeline.pending() > 0) return false;
    if (!chapterPause || chapterPause.next !== next) {
      if (chapterPause) clearTimeout(chapterPause.timer);
      const mine = generation;
      const timer = setTimeout(() => {
        if (disposed || mine !== generation || chapterPause?.next !== next) return;
        chapterPause.ready = true;
        pump();
      }, 100);
      chapterPause = { next, ready: false, timer };
    }
    return chapterPause.ready;
  }

  async function drain(): Promise<void> {
    if (disposed) return;
    if (draining) {
      drainRequested = true;
      return;
    }
    draining = true;
    drainRequested = false;
    try {
      while (!disposed && !waiting && !pending?.armed && nextToEnqueue < queueLimit() && nextToEnqueue <= enqueueCeiling(cursor)) {
        if (!sectionReady(nextToEnqueue)) break;
        const clip = prepared.get(nextToEnqueue);
        if (!clip) {
          // Never skip missing content. Let already-queued audio finish, then
          // stop exactly at the missing utterance; Play explicitly retries it,
          // and every other refused one with it (#45).
          if (failed.has(nextToEnqueue)) {
            if (timeline.pending() === 0 && playing) {
              cursor = nextToEnqueue;
              pauseNow();
              deps.clock.onClip({ utterance: cursor, words: null, duration: 0, rate });
              deps.onError(failed.get(cursor));
            }
            break;
          }
          break;
        }
        await enqueue(clip, generation);
      }
    } catch (error) {
      deps.onError(error);
    } finally {
      draining = false;
      // A seek can replace the generation and finish all its memory-cache fetches
      // while this run awaits a native decode. Their pumps cannot enter drain.
      // Replay that request, not every exit: an unconditional pump spins when
      // there is no Clip ready or a chapter boundary still holds the queue.
      if (drainRequested) {
        drainRequested = false;
        pump();
      }
      publish();
    }
  }

  function queueAudio(audio: DecodedClip, gapSeconds: number, from = 0, to = audio.duration, voice = voiceGeneration) {
    if (!graph) return;
    lastQueued = audio.clip.utterance;
    if (chapterPause) clearTimeout(chapterPause.timer);
    chapterPause = null;
    for (const enqueued of graph.enqueue(audio, gapSeconds, from, to)) {
      timeline.enqueued({ ...enqueued, utterance: audio.clip.utterance, words: audio.clip.words, voiceGeneration: voice });
      audioByBuffer.set(enqueued.bufferId, audio);
    }
  }

  async function enqueue(clip: PreparedClip, mine: number): Promise<void> {
    const index = clip.utterance;
    // A stop line can move the queue boundary and rewind nextToEnqueue during decode.
    const stillNext = () => !disposed && mine === generation && !pending?.armed &&
      index === nextToEnqueue && index < queueLimit();
    let wasEmpty: boolean;
    try {
      const built = await ensureGraph(clip);
      if (!built || disposed) return;
      const audio = await built.prepare(clip);
      if (!stillNext()) return;
      wasEmpty = timeline.pending() === 0;
      const paragraphAhead = startsNewBlock(utterances[index]!, utterances[index + 1]);
      queueAudio(audio, gapContentSeconds(gap, paragraphAhead));
      // The first buffer starts the node. Resuming an already playing node is a no-op.
      if (playing) built.resume();
    } catch (error) {
      // The next drain pass stops at this refusal once earlier audio finishes (#276).
      if (stillNext()) {
        prepared.delete(index);
        recordFailure(index, error);
      }
      return;
    }
    // Commit the native insertion before a cue can synchronously restate the stop line.
    prepared.delete(index);
    nextToEnqueue = index + 1;

    // A load, seek or fully drained chapter has no preceding buffer left to
    // announce the next Clip. Cue it here; otherwise its first word would wait
    // for a later position/boundary event. Quiet paused loads still wait for Play.
    const front = timeline.front();
    // A late Clip starts without a preceding buffer's end to move the cursor.
    // Short Clips may also finish before any position report (#157). Advance
    // read-ahead with the new front, never with the Clips prefetched behind it.
    if (wasEmpty && front && playing) cursor = front.utterance;
    if ((cued === null || wasEmpty) && front && !quiet) cue(front);
    prepareSwitch();
    publish();
  }

  async function ensureGraph(first: PreparedClip): Promise<AudioGraph | null> {
    if (graph) return graph;
    const built = await createAudioGraph(first, {
      onPosition,
      onBufferEnded,
      onOutputLost,
      onInterrupted,
      onInterruptionEnded,
      onResumeFailed: () => pauseNow('resume-failed'),
      onError: deps.onError,
    });
    built.setRate(rate);
    if (disposed) {
      await built.dispose();
      return null;
    }
    graph = built;
    return built;
  }

  /** The only clock. `position` is the source node's content position, never `AudioContext.currentTime` (ADR 0012). */
  function onPosition(position: number): void {
    const at = timeline.advanceTo(position);
    if (!at) return;
    cursor = at.clip.utterance;
    landed(at.clip);
    last = at;
    // Belt and braces: if the boundary's own cue was missed, the correction
    // below would carry an Utterance the renderer is not showing. One comparison
    // closes that, and it costs nothing in the normal case.
    if (at.clip.utterance !== cued) cue(at.clip);
    correct(at);
    pump();
  }

  /**
   * A buffer has been consumed, so the next Clip has started — and this fires at
   * the boundary itself, which is why the cue is sent from here rather than from
   * the position stream, whose cadence is one second (ADR 0005).
   */
  function onBufferEnded(bufferId: string): void {
    audioByBuffer.delete(bufferId);
    const ended = timeline.clips().find((clip) => clip.bufferId === bufferId);
    if (!ended) return; // Already retired by a position report or a queue edit.
    timeline.ended(bufferId);
    const front = timeline.front();
    if (front) {
      cursor = front.utterance;
      landed(front);
      if (last?.clip.bufferId !== front.bufferId) {
        last = { clip: front, inClip: front.offset ?? 0, inGap: false, position: timeline.anchor() };
      }
      if (front.utterance !== cued) cue(front);
    } else {
      // An entire replacement can fit between position reports on an empty queue.
      landed(ended, true);
    }
    pump();
  }

  /**
   * The headphones came out (`OldDeviceUnavailable`). Pausing here is the whole
   * of the JS half of footgun 2: the native patch has already frozen output
   * before rebuilding (#152). Pause the source and publish the matching state
   * here, so later Play resumes intentionally and the page holds its highlight.
   */
  function onOutputLost(): void {
    pauseNow('output-lost');
    // Lost output outlasts an interruption: its end must not start the Reading on another output (#303).
    interrupted = false;
  }

  /**
   * iOS has taken the audio away (#303). The native engine has already stopped,
   * so this pauses the source and publishes the stop, as output loss does: the
   * Reading holds the page, writes its place and syncs, and the Player offers
   * Play. Before #303 nothing listened, and the Reading stayed "playing" over
   * silence until the owner's first press, which was therefore a Pause.
   */
  function onInterrupted(): void {
    if (!playing) return;
    interrupted = true;
    pauseNow('interrupted');
  }

  /**
   * iOS has given the audio back. With `shouldResume`, as after a call, the
   * Reading carries on, which the library did natively before interruptions
   * were observed. Without it, or after the owner has pressed anything since,
   * the Reading stays as it is, and one Play plays.
   */
  function onInterruptionEnded(shouldResume: boolean): void {
    const resume = interrupted && shouldResume && !disposed;
    interrupted = false;
    trace(`interruption.ended.${resume ? 'resume' : 'hold'}`);
    if (resume) engine.play('continue');
  }

  function trace(event: string): void {
    if (!DEBUG_MODE) return;
    debugLog('playback', `engine event=${event} playing=${playing} utterance=${cursor} rate=${rate} lastContentPosition=${last?.position ?? null} lastClipPosition=${last?.inClip ?? null} inGap=${last?.inGap ?? null}`);
  }

  function pauseNow(reason = 'engine'): void {
    trace(`pause.${reason}`);
    requestsPaused = true;
    playing = false;
    graph?.pause();
    publish();
  }

  function cue(clip: QueuedClip): void {
    afterLine = null;
    cued = clip.utterance;
    deps.clock.onClip({
      utterance: clip.utterance,
      // Scaled here, once per Clip. ADR 0005 calls forgetting this the single
      // easiest way to reintroduce drift.
      words: scaleTimings(clip.words, rate),
      duration: heardSeconds(clip.duration ?? clip.speech, rate),
      rate,
    });
  }

  function correct(at: TimelinePosition): void {
    deps.clock.onPosition({
      utterance: at.clip.utterance,
      clipPosition: atTheEar(heardSeconds(at.inClip, rate), latency),
      // The node's own value, unchanged: the elapsed time ADR 0016 pushes to the
      // lock screen is the same clock the highlight follows, so the two cannot
      // disagree.
      contentPosition: at.position,
      inGap: at.inGap,
    });
  }

  function audioAt(audio: DecodedClip, utterance: number): DecodedClip {
    return audio.clip.utterance === utterance ? audio : { ...audio, clip: { ...audio.clip, utterance } };
  }

  function restart(from: number, carryFailure?: LoadOptions['carryFailure']): void {
    if (!carryFailure) cancelVoiceSwitch();
    generation++;
    cursor = Math.min(Math.max(0, from), Math.max(0, utterances.length - 1));
    nextToEnqueue = cursor;
    prepared.clear();
    // A section arriving above the Reading is not permission to repeat a
    // failed speech request. Keep only exact occurrences still ahead (#1072).
    const locate = (previous: number) => {
      const at = carryFailure?.(previous);
      return at != null && at >= cursor && at < availableThrough() ? at : null;
    };
    function moveRequests<T extends { index: number }>(requests: Map<number, T>) {
      const moved = new Map<number, T>();
      for (const [previous, request] of requests) {
        const at = locate(previous);
        if (at === null) continue;
        request.index = at;
        moved.set(at, request);
      }
      return moved;
    }
    inFlight = moveRequests(inFlight);
    if (pending) {
      // The graph is about to clear its queue. Recalculate the cut on the
      // new one without detaching the Voice's still outstanding replies.
      // A replacement already queued had finished preparation. A long
      // pause cannot turn its old catch-up deadline back on (ADR 0026).
      if (pending.armed && pending.deadline) {
        clearTimeout(pending.deadline);
        pending.deadline = null;
      }
      const front = timeline.front();
      const previous = front?.voiceGeneration === voiceGeneration ? front.utterance : pending.restoring;
      pending.restoring = previous === undefined ? undefined : locate(previous) ?? undefined;
      pending.armed = null;
      pending.fetching = moveRequests(pending.fetching);
      const ready = pending.ready;
      pending.ready = new Map();
      for (const [previous, audio] of ready) {
        const at = locate(previous);
        if (at !== null) pending.ready.set(at, audioAt(audio, at));
      }
    }
    const retained = new Map<number, unknown>();
    for (const [previous, error] of failed) {
      const at = locate(previous);
      if (at === null) continue;
      retained.set(at, error);
      failed.delete(previous);
    }
    retireRefusals();
    failed.clear();
    lastRefusal = null;
    for (const [at, error] of retained) {
      failed.set(at, error);
      lastRefusal = error;
    }
    cued = null;
    quiet = false;
    last = null;
    announced = false;
    graph?.clear();
    timeline.reset();
    if (graph) deps.onSourceReset?.();
    lastQueued = null;
    stopLine = null;
    afterLine = null;
    if (chapterPause) clearTimeout(chapterPause.timer);
    chapterPause = null;
    audioByBuffer.clear();
  }

  /**
   * Drop the pending Voice choice, and take its queued replacement off the
   * queue, putting back the old tail it took. True when there was a replacement
   * to take off.
   *
   * While a replacement is queued nothing is fetched or queued in the old Voice
   * (`pump`, `drain`), so its Clips wait in `prepared`. A `restart` pumps once
   * it has reset everything; any other cancel must pump itself (`abandonSwitch`).
   */
  function cancelVoiceSwitch(): boolean {
    const previous = pending;
    pending = null;
    if (previous?.deadline) clearTimeout(previous.deadline);
    if (!previous?.armed || !graph) return false;
    const { cut, removed } = previous.armed;
    const discarded = timeline.truncateAfter(cut);
    graph.remove(discarded.map((clip) => clip.bufferId));
    for (const clip of discarded) audioByBuffer.delete(clip.bufferId);
    for (const { clip, audio } of removed) {
      // A Sleep Timer set after arming may allow the replacement but only
      // part of the original queue. Keep the rest off the graph until Play.
      if (stopLine !== null && clip.utterance > stopLine) {
        prepared.set(clip.utterance, audio.clip);
        nextToEnqueue = Math.min(nextToEnqueue, clip.utterance);
        continue;
      }
      const offset = clip.offset ?? 0;
      queueAudio(audio, clip.gap, offset, offset + clip.speech, clip.voiceGeneration);
    }
    return true;
  }

  /**
   * A cancel that no `restart` follows: the owner choosing the current Voice
   * again, or the choice failing after its first Clip was queued. The Reading
   * goes on in the old Voice from the Clips the replacement held back. With an
   * empty queue there was no old tail to put back and no audio to send an event,
   * so without this pump it stayed playing with a spinner and no sound (#252).
   */
  function abandonSwitch(): void {
    if (cancelVoiceSwitch()) pump();
  }

  function landed(front: QueuedClip, ended = false) {
    const target = pending;
    if (!target?.armed || front.voiceGeneration !== target.id) return;
    pending = null;
    if (target.deadline) clearTimeout(target.deadline);
    voiceGeneration = target.id;
    generation++;
    inFlight.clear();
    prepared.clear();
    retireRefusals();
    failed.clear();
    lastRefusal = null;
    fetcher = target.fetcher;
    nextToEnqueue = front.utterance + 1;
    for (const [index, audio] of target.ready) if (index >= nextToEnqueue) prepared.set(index, audio.clip);
    cued = null;
    cursor = front.utterance;
    last = { clip: front, inClip: (front.offset ?? 0) + (ended ? front.speech : 0),
      inGap: ended && front.gap > 0, position: timeline.anchor() };
    cue(front);
    correct(last);
    // The native queue has crossed the boundary. Receipt of a network response
    // or merely queueing the replacement must never turn the spinner into a tick.
    target.selected();
  }

  function arm(target: PendingSwitch, audio: DecodedClip, cut: string | null, offset: number) {
    if (!graph || pending !== target || target.armed || !sectionReady(audio.clip.utterance)) return;
    const removed = timeline.truncateAfter(cut).map((clip) => ({ clip, audio: audioByBuffer.get(clip.bufferId)! }));
    graph.remove(removed.map(({ clip }) => clip.bufferId));
    for (const { clip } of removed) audioByBuffer.delete(clip.bufferId);
    target.armed = { cut, removed };
    queueAudio(audio, gapContentSeconds(gap, startsNewBlock(utterances[audio.clip.utterance]!, utterances[audio.clip.utterance + 1])), offset, audio.duration, target.id);
    // With no old buffer ahead, the replacement is already the sentence a
    // Sleep Timer must finish (#1057). Only a native position or buffer end
    // can confirm the choice, just as for a replacement queued further on.
    if (playing) {
      if (cut === null) cursor = audio.clip.utterance;
      graph.resume();
    }
    publish();
  }

  /**
   * Bound a voice switch's preparation, which begins once nothing it has asked
   * for waits on the owner (#109, ADR 0064).
   *
   * Started from the choice, as it used to be, the deadline counted the owner's
   * answer as preparation. The first sentences of a Voice not yet allowed wait
   * on the question, and after 120 s with the alert still open, the switch
   * failed with "could not catch up". It is started once, and a later sentence
   * does not restart it: a slow target must still not chase a fast reading
   * forever.
   */
  function startDeadline(target: PendingSwitch) {
    if (pending !== target || target.armed || target.deadline || disposed) return;
    target.deadline = setTimeout(() => {
      if (pending !== target || target.armed) return;
      cancelVoiceSwitch();
      target.failed(new Error('The new voice could not catch up. The current voice is unchanged.'));
    }, 120_000);
  }

  // An empty queue can take a whole sentence. Replacing one already in
  // progress requires a shared word boundary, even after a wait for Consent.
  function canReplace(target: PendingSwitch, at: number): boolean {
    const front = timeline.front();
    if (!front) return at >= nextToEnqueue;
    if (at !== front.utterance) return at > front.utterance;
    return target.timed && hasWordCut(utterances[at]!.text, front.words,
      (front.offset ?? 0) + front.speech, front.duration ?? front.speech);
  }

  function prepareSwitch() {
    const target = pending;
    // Waiting, the front of an empty queue is the sentence the owner has just left.
    if (!target || target.armed || !graph || disposed || waiting || requestsPaused) return;
    const queue = timeline.clips();
    const front = queue[0];
    const index = front?.utterance ?? nextToEnqueue;
    // Renumbering briefly empties the queue. Wait for enqueue to restore
    // the active Clip and its word cuts before choosing a boundary again.
    // Otherwise even a queued handover requests this sentence (#1072).
    if (!front && target.restoring === index) return;
    target.restoring = undefined;
    // A later reported section can occupy the index where the missing chapter will go.
    // Use the same exclusive bound for prepared replacements and new requests.
    const limit = queueLimit();
    if (index >= limit) return;
    const replacement = target.ready.get(index);
    if (replacement && !front) { arm(target, replacement, null, 0); return; }
    if (replacement && front) {
      // Preserve the currently playing native buffer. The cut is a subsequent
      // reported word end, so splicing never edits a buffer the audio thread reads.
      const boundary = wordHandoff(utterances[index]!.text, front.words, replacement.clip.words,
        (front.offset ?? 0) + front.speech, front.duration ?? front.speech, replacement.duration);
      const cut = boundary && queue.find((clip) => clip.utterance === index &&
        Math.abs((clip.offset ?? 0) + clip.speech - boundary.end) <= 1 / graph!.sampleRate);
      if (boundary && cut) { arm(target, replacement, cut.bufferId, boundary.offset); return; }
    }
    const following = index + 1 < limit ? target.ready.get(index + 1) : undefined;
    const lastOfCurrent = queue.filter((clip) => clip.utterance === index).at(-1);
    if (following && lastOfCurrent) { arm(target, following, lastOfCurrent.bufferId, 0); return; }
    for (let at = index; at <= index + 1 && at < limit; at++) {
      const text = utterances[at];
      if (!text || target.ready.has(at) || target.fetching.has(at) || target.fetching.size >= 2) continue;
      if (!canReplace(target, at)) continue;
      const request = { index: at, cleared: false };
      target.fetching.set(at, request);
      const current = () => pending === target && !disposed && target.fetching.get(request.index) === request;
      const built = graph;
      void target.fetcher.fetch(at, text.text, text.speakable, () => {
        if (!current()) return;
        request.cleared = true;
        if ([...target.fetching.values()].every(r => r.cleared)) startDeadline(target);
      }, () => current() && !target.armed && !requestsPaused &&
        request.index < queueLimit() && canReplace(target, request.index)).then((clip) => {
        if (!current()) return null;
        return built.prepare(clip);
      }).then((audio) => {
        if (!current() || !audio) return;
        // Release the slot before looking for work. If the old queue has
        // drained, no other event may arrive to prepare the next sentence.
        const { index } = request;
        target.fetching.delete(index);
        target.ready.set(index, audioAt(audio, index));
        for (const key of target.ready.keys()) if (key < cursor) target.ready.delete(key);
        prepareSwitch();
      }).catch((error: unknown) => {
        if (!current()) return;
        if (error instanceof SupersededClip) {
          target.fetching.delete(request.index);
          // Catch up after Consent without retrying the withdrawn sentence.
          if (!canReplace(target, request.index)) prepareSwitch();
          return;
        }
        abandonSwitch();
        target.failed(error);
      });
    }
  }

  const engine: PlaybackEngine = {
    load(list, from = 0, options = {}) {
      generation++;
      utterances = list;
      // Not the end of a `silence`: only a seek names the sentence it waits for.
      const continuing = afterLine;
      restart(from, options.carryFailure);
      quiet = options.quiet === true && !playing;
      if (options.completed) {
        // The next section might not have reported yet. Keep the last heard
        // cursor for availableThrough, even at the end of the known text.
        nextToEnqueue = cursor + 1;
        afterLine = playing ? continuing : 'paused';
      }
      refreshStopLine();
      if (!options.completed) reusePausedCursor();
      pump();
    },

    extend(list) {
      if (disposed) return;
      // A longer list is somewhere else to go, so running out of text becomes a
      // thing that can be said again if it happens again further on.
      // A section can finish without adding text (#170). The caller has new
      // knowledge of the extent, so exhaustion must be reconsidered as well.
      announced = false;
      utterances = list;
      refreshStopLine();
      // No `restart`, no `generation++`: nothing the queue, the timeline or the
      // in-flight fetches are holding has been renumbered, so the read-ahead
      // simply picks up where it stopped.
      pump();
    },

    play(mode) {
      if (disposed) return;
      requestsPaused = false;
      // A Play, the owner's or the end of an interruption's, settles the interruption (#303).
      interrupted = false;
      trace('play.request');
      // Play is a new request, including at the end of the Document (#156).
      // Re-report exhaustion so the caller can stop or explain the wait.
      announced = false;
      // The press is the explicit act a retry waits for, and it asks again for
      // every refused Utterance rather than the one the reading stopped on (#45).
      // The refusal it answers goes with them, so a stop after this press names
      // a failure that happened after it.
      if (mode !== 'continue') {
        const retry = retryOnPlay({ cursor, nextToEnqueue, failed });
        retireRefusals();
        failed = retry.failed;
        nextToEnqueue = retry.nextToEnqueue;
        lastRefusal = null;
      }
      // A quiet load's first cue was waiting for this press: the front is cued
      // just below, or by `enqueue` when its Clip arrives.
      quiet = false;
      // Only a fresh Play can pass a completed stop. Keep that distinction
      // until the first cue, even if more sections report in between.
      const passed = stopLine !== null && timeline.pending() === 0 && nextToEnqueue > stopLine;
      if (passed) stopLine = null;
      if (afterLine || passed) {
        afterLine = 'resuming';
        refreshStopLine();
      }
      playing = true;
      // A known end can be answered synchronously by the Reading. Ask before
      // resuming an empty graph: even a same-turn suspend can leave iOS's
      // Now Playing button showing Pause for audio that never existed (#156).
      // While waiting for a Skip, the completed cursor still names the
      // sentence we are leaving. Only the new destination can end Play.
      if (!waiting) outOfText();
      if (!playing) return;
      // A refusal can arrive during a temporary pause with no audio left.
      // Let the ordinary stop publish its result without starting an empty source.
      if (!waiting && timeline.pending() === 0 && failed.has(nextToEnqueue)) {
        publish();
        pump();
        return;
      }
      graph?.resume();
      const front = timeline.front();
      if (front) {
        // A drained queue can refill during Pause. Play now owns that Clip,
        // including for a stop recalculated before its first position report.
        cursor = front.utterance;
        // Automatic resume has no Play handler to set the Reading's intent.
        // Publish first so the queued Clip is heard as a playing cue (#514).
        publish();
        cue(front);
        correct(last?.clip.bufferId === front.bufferId ? last :
          { clip: front, inClip: front.offset ?? 0, inGap: false, position: timeline.anchor() });
      }
      pump();
    },

    pause: () => {
      // The owner's Pause outlasts the interruption: its end must not undo it (#303).
      interrupted = false;
      pauseNow('request');
    },

    seek(utterance) {
      if (disposed) return;
      restart(utterance);
      waiting = false;
      refreshStopLine();
      // No `resume()` here: `clearBuffers()` leaves the node in the playing
      // state and an empty queue renders silence until the next buffer arrives
      // (footgun 3). A stop to "reset" it is exactly what breaks resumption.
      reusePausedCursor();
      pump();
    },

    stopAfter(utterance) {
      if (!disposed && setStopLine(utterance)) pump();
    },

    silence() {
      if (disposed) return;
      // `restart` is what stops the sound: `graph.clear()` stops the source node
      // and retires its callbacks, so nothing the old queue says can cue it again.
      restart(cursor);
      waiting = true;
      pump();
    },

    setGap(next) {
      gap = next;
    },

    setRate(next) {
      rate = clampRate(next);
      graph?.setRate(rate);
      // The renderer is holding timings divided by the old rate, so it gets the
      // array again and a correction to re-anchor its interpolation against.
      // Nothing about the queued audio changes: the Clips were synthesized at
      // Natural Pace and the stretch is a parameter (ADR 0009).
      const front = timeline.front();
      // The last report can belong to a Clip that ended before this one arrived,
      // or before a refusal stopped the Reading. It cannot re-anchor either (#169).
      if (last && last.clip.bufferId === front?.bufferId) {
        cue(last.clip);
        correct(last);
        return;
      }
      // Changed before the first position arrived — within the first second of a
      // Clip. There is nothing to correct against yet, so the array goes out
      // again and the correction that follows within the second anchors it. Not
      // after a quiet load: nothing has been cued to re-scale, and `play()` cues
      // at the rate in force then.
      if (front && !quiet) cue(front);
    },

    switchVoice(provider, voice, selected, failed) {
      const restored = cancelVoiceSwitch();
      const target: PendingSwitch = { id: ++switchSerial, timed: provider.capabilities.wordTimestamps,
        fetcher: createClipFetcher({ provider, voice, cache, timeoutMs: deps.synthesisTimeoutMs, brackets: deps.brackets }),
        ready: new Map(), fetching: new Map(), selected, failed, armed: null, deadline: null };
      pending = target;
      // A slow target must not chase a fast reading forever. Pausing still keeps
      // downloads alive; the deadline bounds preparation, not how long a pause
      // may last, nor how long the owner takes to answer (`startDeadline`).
      // A replacement taken off for this choice held the old Voice back, which
      // goes on until this one is queued (`abandonSwitch`, #252).
      if (restored) pump();
      else prepareSwitch();
    },

    cancelVoiceSwitch: abandonSwitch,

    snapshot() {
      return { playing, utterance: cursor, rate, queued: timeline.pending(), fetching: inFlight.size };
    },

    async dispose() {
      if (chapterPause) clearTimeout(chapterPause.timer);
      chapterPause = null;
      disposed = true;
      inFlight.clear();
      retireRefusals();
      playing = false;
      if (pending?.deadline) clearTimeout(pending.deadline);
      pending = null;
      audioByBuffer.clear();
      prepared.clear();
      const built = graph;
      graph = null;
      if (built) deps.onSourceReset?.();
      await built?.dispose();
    },
  };
  return engine;
}
