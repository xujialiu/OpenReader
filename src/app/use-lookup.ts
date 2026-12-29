import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { debugLog } from '../debug/debug-log';
import { loggedFetch } from '../debug/requests';
import { readTranslationKey } from '../keys/store';
import type { ReaderBridge } from '../renderer/reader-bridge';
import { validateLookup } from '../translation/request';
import { lookup, type LookupResult } from '../translation/services';
import { createPronunciationController } from '../translation/pronunciation';
import { playPronunciation, watchAudioLoss } from '../translation/pronunciation-audio';
import type { LookupMode, LookupSettings } from '../translation/settings';
import { consent, lookupRecipient } from './consent';

import type { Passage, SavedHighlight, SelectionLocation } from '../core/document/saved-highlight';

export interface LookupSelection {
  directNote?: boolean;
  adjusted?: boolean; session?: number; location?: SelectionLocation; text: string; mode: LookupMode; selecting: boolean; attempt: number;
  /** Null id keeps the empty palette open after removal. */
  highlight?: { id: number | null; expandingTo?: string };
}
/** A selection owns only the pause it caused, across every word, tab and Note. */
export function useLookup(settings: LookupSettings, reading: {
  bridge: ReaderBridge; pause(): void; play(): void; carryOn(): void; status: { playing: boolean };
}, focused: boolean, pause: (carryOn: () => void) => void | (() => void), rememberMode: (mode: LookupMode) => void) {
  const [selection, setSelection] = useState<LookupSelection | null>(null);
  const [writingNote, setWritingNote] = useState<SavedHighlight | null>(null);
  const [result, setResult] = useState<{ answer: LookupResult; signal: AbortSignal } | null>(null);
  const [requestError, setRequestError] = useState<{ message: string; signal: AbortSignal; service: LookupSettings['service'] } | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [pronouncing, setPronouncing] = useState(false);
  const [loading, setLoading] = useState(false);
  // Renderer sessions span handle adjustments. Publish the active session at
  // event time, before a queued tab choice can act on the next tap (#1075).
  const activeSession = useRef<number | null | undefined>(null);
  // A key or Consent can arrive before React cleans up the old effect (#815).
  const pending = useRef<{ selection: LookupSelection; controller: AbortController; service: LookupSettings['service'] } | null>(null);
  const cancelRequest = useCallback(() => pending.current?.controller.abort(), []);
  const interrupted = useRef<{ resume(): void; unwatch(): void } | null>(null);
  const editingSession = useRef<number | undefined>(undefined);
  const latest = useRef({ settings, reading, pause, rememberMode });
  const preferred = useRef(settings.preferredMode);
  useEffect(() => { latest.current = { settings, reading, pause, rememberMode }; }, [settings, reading, pause, rememberMode]);
  useEffect(() => { preferred.current = settings.preferredMode; }, [settings.preferredMode]);
  // Saving the explicit mode must not send a duplicate request or change an
  // already-open selection. Only these settings affect the service request.
  const requestSettings = useMemo(() => ({
    direction: settings.direction, target: settings.target, service: settings.service, microsoftRegion: settings.microsoftRegion,
  }), [settings.direction, settings.target, settings.service, settings.microsoftRegion]);
  // The controller stores callbacks; reading state is consulted only on playback events.
  // eslint-disable-next-line react-hooks/refs
  const pronunciation = useMemo(() => createPronunciationController({
    playing: () => latest.current.reading.status.playing,
    pause: () => latest.current.reading.pause(),
    // A continuation, not a press: never asked about the Trial (#148).
    resume: () => latest.current.reading.carryOn(),
    audio: (url, signal) => playPronunciation(url, signal, () => pronunciation.stop(false)),
    changed: setPronouncing,
    failed: setAudioError,
  }), []);
  const takeResume = useCallback(() => {
    const held = interrupted.current;
    interrupted.current = null;
    held?.unwatch();
    return held?.resume;
  }, []);
  const cancelAudio = useCallback(() => {
    takeResume();
    pronunciation.stop(false);
  }, [takeResume, pronunciation]);
  const close = useCallback((resumeAudio = true) => {
    cancelRequest();
    const resume = takeResume();
    pronunciation.stop(resumeAudio && !resume);
    activeSession.current = null;
    editingSession.current = undefined;
    setWritingNote(null);
    setSelection(null); setResult(null); setRequestError(null); setAudioError(null);
    latest.current.reading.bridge.closeLookup(resumeAudio && latest.current.reading.status.playing);
    // Clear the page selection before the first resumed cue asks to reveal it.
    if (resumeAudio) resume?.();
  }, [pronunciation, takeResume, cancelRequest]);

  useEffect(() => {
    const bridge = reading.bridge;
    bridge.setLookupEnabled(focused);
    // Losing focus tears down the external selection and audio session together.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!focused) close(false);
    const unsubscribe = bridge.onSelection((message) => {
      if (!focused) return;
      const sameRange = (previous: LookupSelection | null) => previous?.text === message.text &&
        previous.location?.cfi === message.location?.cfi && previous.session === message.session;
      if (message.selecting || !sameRange(pending.current?.selection ?? null)) cancelRequest();
      const range = message.location?.cfi ?? message.text;
      if (message.tappedMark) editingSession.current = message.session;
      const editing = message.session !== undefined && message.session === editingSession.current;
      if (!editing) editingSession.current = undefined;
      const opening = activeSession.current === null;
      activeSession.current = message.session;
      if (opening) {
        if (latest.current.settings.pauseReading) {
          const resume = latest.current.pause(() => latest.current.reading.carryOn());
          if (resume) interrupted.current = { resume, unwatch: watchAudioLoss(cancelAudio) };
        }
      }
      if (message.selecting) pronunciation.stop();
      const initialMode = message.multipleWords ? 'translation' : preferred.current;
      setSelection((previous) => {
        if (previous && sameRange(previous)) {
          return previous.selecting === message.selecting ? previous : { ...previous, selecting: message.selecting };
        }
        const before = previous?.location;
        const after = message.location;
        const adjusted = !!(before && after && before.section === after.section &&
          previous?.session === message.session);
        const highlight = message.tappedMark ? { id: message.location!.inside, expandingTo: undefined }
          : editing ? previous?.highlight : undefined;
        return { adjusted, directNote: message.tappedMark === 'note', session: message.session, text: message.text, location: message.location, mode: initialMode,
          highlight: highlight?.expandingTo === range ? { id: highlight.id } : highlight,
          selecting: message.selecting, attempt: 0 };
      });
    });
    return unsubscribe;
  }, [settings.enabled, focused, reading.bridge, close, pronunciation, cancelAudio, cancelRequest]);

  const activityChanged = useEffectEvent((active: boolean) => {
    // A suspended page may have missed the close. Re-send the current
    // generation before the next selection, preserving any live Note.
    if (active) {
      reading.bridge.setLookupEnabled(focused);
      return;
    }
    // Both Note entry points need their selection until the editor finishes.
    if (selection?.directNote || writingNote) cancelAudio();
    else close(false);
  });
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => activityChanged(state === 'active'));
    return () => { subscription.remove(); cancelAudio(); };
  }, [cancelAudio]);

  useEffect(() => {
    // Clear the previous network response as the subscribed selection changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setResult(null); setRequestError(null); setAudioError(null);
    pronunciation.stop();
    if (!focused || !settings.enabled || !selection || selection.selecting || selection.highlight) { setLoading(false); return; }
    const abort = new AbortController();
    pending.current = { selection, controller: abort, service: requestSettings.service };
    setLoading(true);
    const asked = `${selection.mode} by ${selection.mode === 'translation' ? requestSettings.service : 'dictionary'}, ${requestSettings.direction}`;
    const started = Date.now();
    debugLog('lookup', `${asked}: `, { documentText: selection.text });
    void (async () => {
      let microsoftKey: string | undefined;
      if (selection.mode === 'translation' && requestSettings.service === 'microsoft') {
        const saved = await readTranslationKey();
        if (saved.outcome === 'refused') throw new Error('The Microsoft Translator key could not be read.');
        if (saved.outcome === 'found') microsoftKey = saved.secret;
      }
      if (abort.signal.aborted) return;
      const request = { ...requestSettings, ...selection, microsoftKey };
      validateLookup(request);
      // Asked before the selection leaves the phone (#109, ADR 0064). Each lookup
      // is the owner asking, so an earlier no is asked about again. A no sends
      // nothing and closes the lookup, as its own close button does.
      const recipient = lookupRecipient(request, microsoftKey !== undefined);
      consent.again(recipient.key);
      if (!(await consent.ensure(recipient))) {
        debugLog('lookup', `${asked}: not allowed to reach ${recipient.name}`);
        if (!abort.signal.aborted) close();
        return;
      }
      if (abort.signal.aborted) return;
      const answer = await lookup(request, {
        fetch: loggedFetch('lookup', selection.mode, (url, init) => fetch(url, init)), signal: abort.signal,
      });
      debugLog('lookup', `${asked} answered in ${Date.now() - started} ms from ${answer.source}: `, { documentText: answer.text });
      if (!abort.signal.aborted) setResult({ answer, signal: abort.signal });
    })().catch((failure: unknown) => {
      debugLog('lookup', `${asked} failed after ${Date.now() - started} ms: ${failure instanceof Error ? failure.message : String(failure)}`);
      if (!abort.signal.aborted) setRequestError({
        message: failure instanceof Error ? failure.message : 'The request failed. Try again.',        signal: abort.signal, service: requestSettings.service,
      });
    }).finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => { cancelRequest(); pending.current = null; };
  }, [focused, settings.enabled, selection, requestSettings, pronunciation, close, cancelRequest]);

  const cancelForServiceChange = () => {
    const current = pending.current;
    if (!current || current.selection !== selection || current.service !== settings.service || current.controller.signal.aborted || result) return;
    current.controller.abort();
    // A refused edit publishes no new Service. Give Retry its own lifetime
    // until the Service actually changes or the selection ends (#1121).
    current.controller = new AbortController();
    setLoading(false);
    setRequestError({ message: requestError?.message ?? 'The request failed. Try again.', signal: current.controller.signal, service: current.service });
  };

  const mode = (next: LookupMode) => {
    if (!selection || activeSession.current !== selection.session) return;
    cancelRequest();
    // Also update the event-time preference before React publishes settings.
    preferred.current = next;
    latest.current.rememberMode(next);
    editingSession.current = undefined;
    // A tab change is not the renderer's release of the selection handle (#832).
    setSelection((was) => was ? { ...was, highlight: undefined, mode: next } : null);
  };
  const from = selection?.location?.cfi;
  const session = selection?.session;
  const editHighlight = useCallback((id: number | null, passage?: Passage) => {
    if (activeSession.current !== session) return;
    cancelRequest();
    const expandingTo = from && passage?.cfi !== from ? passage?.cfi : undefined;
    editingSession.current = session;
    setSelection((was) => was ? { ...was, highlight: { id, expandingTo } } : null);
    if (from && expandingTo && passage) reading.bridge.expandSelection(from, expandingTo, () => {
      // Without handles, the committed range still owns Copy, colour and Note.
      const { section, cfi, text, rangeText, block, endBlock, offset } = passage;
      setSelection(was => {
        if (was?.session !== session || !was?.location || was.highlight?.expandingTo !== cfi || was.highlight.id !== id) return was;
        return { ...was, text, adjusted: false, highlight: { id },
          location: { ...was.location, section, cfi, text, rangeText, block, endBlock, offset, inside: id } };
      });
    });
  }, [from, session, reading.bridge, cancelRequest]);
  const retry = () => {
    // A queued press belongs to the failed request, even across a Service
    // change on the same selection. Only the page can release a drag.
    if (!requestError || requestError.signal.aborted) return;
    setSelection(was => was && was === selection && !was.selecting ? { ...was, attempt: was.attempt + 1 } : was);
  };
  const pronounce = (url: string) => {
    // A queued press can arrive after the example's lookup was retired (#1096).
    if (!result || result.signal.aborted) return;
    setAudioError(null);
    void pronunciation.play(url);
  };
  return { selection, writingNote, setWritingNote, highlightOnly: !settings.enabled, result: result?.answer ?? null,
    error: requestError?.service === settings.service ? requestError.message : null, audioError, loading,
    pronouncing, close, mode, editHighlight, retry, pronounce, cancelAudio, cancelRequest: cancelForServiceChange };
}
export type LookupHandle = ReturnType<typeof useLookup>;
