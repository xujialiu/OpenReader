import { cutText, describeProblem, shortId, type LogField } from '../debug/debug-log';
import type { DownloadSentence } from './scheduler';
import { fishModelOf } from './narration-voice';
import type { OfflineSummary } from './catalog';
import type { DownloadTask, OfflineVoice } from './model';

/** Bounded fields: no sentence text, credentials, headers or server addresses. */
export function voiceFacts(voice: OfflineVoice): string {
  return `${voice.provider} ${cutText(voice.label)} id=${cutText(voice.voice)}${voice.provider === 'fish' ? ` model=${cutText(fishModelOf(voice) ?? '')}` : ''}`;
}
export function offlineSummaryLine(document: string, title: string, voice: OfflineVoice, s: OfflineSummary): [string, ...LogField[]] {
  return [`${shortId(document)} `, { documentText: title }, ` ${voiceFacts(voice)}: ${s.downloaded} Downloaded, ${s.awaiting} awaiting Recheck, ${s.partial} partly saved, ${s.unprepared} not prepared; ${s.chapters} owned chapters, ${s.allSaved} all sentences saved; ${s.clips} ready Clips, ${s.orphans} unmatched`];
}
export function downloadActionLine(action: string, task: DownloadTask, title: string, source: string): [string, ...LogField[]] {
  return [`${action} ${shortId(task.document)} `, { documentText: title }, ` ${voiceFacts(task.voice)}: ${task.chapters.length} chapters, state=${task.state}, paused=${task.paused?.length ?? 0}, failed=${task.failed.length}, Recheck-held=${task.recheckHeld?.length ?? 0}; from ${source}`];
}

/** Quote only the failed Utterance. The writer redacts it before truncation. */
export function downloadFailureLine(task: DownloadTask, chapter: string, sentence: DownloadSentence,
  speech: string, elapsed: number, error: unknown): [string, ...LogField[]] {
  return [
    `${shortId(task.document)} chapter ${chapter} sentence=${sentence.ordinal}/${sentence.total} attempt=${sentence.attempt} elapsedMs=${elapsed} chars=${speech.length} `,
    { documentText: speech }, ' in ', { documentText: sentence.title },
    ` ${voiceFacts(task.voice)} failed: ${describeProblem(error)}`,
  ];
}
