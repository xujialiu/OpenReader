// WALKTHROUGH-HARNESS — temporary. Deleted before the gates are run.
//
// The fifth harness of this shape (notes 02:50, 03:50, 08:45): a JSON file in
// the app's own documents directory, polled four times a second, calling the
// app's own handlers. Answers go to the Metro log as `HX …` lines, and to the
// Debug Log.
//
// Only in Debug Mode (#82, ADR 0054): the file can run JavaScript in the
// reader, change settings and navigate, so a build without Debug Mode never
// polls it, and never so much as looks for it.
import { useEffect, useRef } from 'react';
import { File, Paths } from 'expo-file-system';

import { withoutCredentials } from '../debug/credentials';
import { cutAddress, debugLog } from '../debug/debug-log';
import { DEBUG_MODE } from '../debug/mode';
import { PROBE_MESSAGE } from '../renderer/messages';

import type { ReadingStatus } from './use-reading';
import { LookupResponseGate, type LookupGateAction, type LookupGateStatus } from './walkthrough-lookup-gate';

export type HarnessCommand = Record<string, unknown>;

export function hlog(line: string): void {
  if (!DEBUG_MODE) return;
  console.log(`HX ${withoutCredentials(line)}`);
  debugLog('hx', line);
}

/**
 * The reader's status line, written every 500 ms when it changes and every 5 s
 * when it does not. `app=` is AppState's `active`, `inactive` or `background`
 * (#113), right after `playing=` so that the line still starts `playing=`, which
 * the kit's scripts look for, and so that "the reading entered section N while
 * in the background" is one line and not a join of two.
 */
export function statusLine(
  status: Pick<ReadingStatus, 'playing' | 'utterance' | 'known' | 'section' | 'rendered' | 'level' | 'seeking' | 'resume' | 'note'>,
  app: string,
): string {
  return (
    `playing=${status.playing} app=${app} utterance=${status.utterance} known=${status.known} ` +
    `section=${status.section} rendered=${status.rendered?.index ?? null}/${status.rendered?.spine ?? null} ` +
    `level=${status.level} seeking=${status.seeking} resume=${status.resume ? JSON.stringify(withoutCredentials(status.resume).slice(0, 60)) : null} ` +
    `note=${status.note ? JSON.stringify(withoutCredentials(status.note).slice(0, 500)) : null}`
  );
}

/**
 * The `js` command's script: run the probe's code in the reader's page and post
 * what it returns, or what it threw, as a `PROBE_MESSAGE` (#113). The bridge
 * writes each one as a `[probe]` line, and `HX PROBE …` to the console. Never
 * the player's note, which it used to replace, and where an answer a few
 * milliseconds behind another was lost (#112, 01:59:13).
 */
export function probeScript(code: string): string {
  return (
    '(function(){var answer;try{answer=String((function(){' + code + '\n})());}catch(e){answer=\'threw \'+e;}' +
    'window.ReactNativeWebView.postMessage(JSON.stringify({type:' + JSON.stringify(PROBE_MESSAGE) + ',answer:answer}));})();true;'
  );
}

type HarnessTarget = 'shell' | 'screen' | 'reader' | 'illustration';
// A new page must not replay the last command from the one it replaced.
// Keep the sequence per target so a shell poll cannot consume a command
// staged for a reader that has yet to mount. A new runtime starts fresh.
const seenByTarget = new Map<HarnessTarget, number>();

export function useHarnessCommands(
  run: (command: HarnessCommand) => void,
  target: HarnessTarget,
  ready?: (command: HarnessCommand) => boolean,
): void {
  const handler = useRef({ run, ready });
  // Keep the poll below calling the latest handler, not the first render's.
  useEffect(() => {
    handler.current = { run, ready };
  });
  useEffect(() => {
    if (!DEBUG_MODE) return;
    harnessPollers += 1;
    const timer = setInterval(() => {
      try {
        const file = new File(Paths.document, 'harness.json');
        if (!file.exists) return;
        const body = JSON.parse(file.textSync()) as HarnessCommand | null;
        // Validate before spending a sequence. Coercion can turn [1] into 1 or ['play'] into Play.
        if (!body || typeof body.do !== 'string' || !body.do.trim()) return;
        const seq = body.seq;
        if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0 || seq === seenByTarget.get(target)) return;
        if ((body.do === 'watchfetch' || body.do === 'breakfetch') && typeof body.host !== 'string') return;
        if (body.do === 'breakfetch' && body.from !== undefined && typeof body.from !== 'number') return;
        // Leave a staged measurement on disk until its web bridge is ready.
        // The next poll reads the latest command, so Pause is never queued
        // behind a probe for a page that may not finish loading.
        if (body.do !== 'lookupgate' && handler.current.ready?.(body) === false) return;
        seenByTarget.set(target, seq);
        if (body.do === 'lookupgate') {
          // Shell, ReaderScreen and ReadingView poll the same file. This app-
          // runtime command is consumed once, not once per mounted reader.
          if (seq > seenLookupGateSeq) {
            seenLookupGateSeq = seq;
            runLookupGateCommand(body, seq);
          }
          return;
        }
        handler.current.run(body);
      } catch (problem) {
        hlog(`harness threw: ${String(problem)}`);
      }
    }, 250);
    return () => {
      clearInterval(timer);
      harnessPollers -= 1;
      if (harnessPollers === 0) {
        lookupGate?.restore('unmounted');
        if (fetchHook && globalThis.fetch === fetchHook) globalThis.fetch = realFetch;
        fetchHook = null;
      }
    };
  }, [target]);
}

let harnessPollers = 0;
let seenLookupGateSeq = -1;
let lookupGate: LookupResponseGate | null = null;
let gateCommand: LookupGateStatus['command'];

/** Fixed, bounded test fields only. Write on each transition, not through the
 * Debug Log's two-second batch: M7 must release inside the real 15s lookup.
 * Readers retry a missing/partial JSON write and require the acknowledged seq.
 */
function writeLookupGateStatus(): void {
  if (!DEBUG_MODE) return;
  try {
    const status: LookupGateStatus = { version: 1, observedAt: Date.now(), command: gateCommand, gate: lookupGate?.snapshot() ?? null };
    new File(Paths.document, 'lookup-gate-status.json').writeSync(JSON.stringify(status));
  } catch {
    lookupGate?.restore('status-write-failed');
    hlog('lookup gate status unavailable; control cancelled');
  }
}
function runLookupGateCommand(command: HarnessCommand, seq: number): void {
  if (!DEBUG_MODE) return;
  const action = (['hold', 'state', 'release', 'restore'] as unknown[]).includes(command.action) ? command.action as LookupGateAction : null;
  const run = typeof command.run === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(command.run) ? command.run : null;
  gateCommand = { seq, action, run, ok: false, error: null, released: 0 };
  const refuse = (error: string) => { gateCommand.error = error; writeLookupGateStatus(); };
  if (!action || !run ||
      Object.keys(command).some(key => !['seq', 'do', 'action', 'run', 'service'].includes(key))) {
    refuse('invalid-command');
    return;
  }
  if (action === 'hold') {
    if (command.service !== 'free-dictionary') { refuse('unsupported-service'); return; }
    if (lookupGate?.snapshot().installed || globalThis.fetch !== realFetch) { refuse('fetch-observer-present'); return; }
    lookupGate = new LookupResponseGate(run, realFetch, writeLookupGateStatus);
  } else {
    if (command.service !== undefined) { refuse('invalid-command'); return; }
    if (!lookupGate || lookupGate.run !== run) { refuse('gate-run-mismatch'); return; }
    if (action === 'release') {
      if (!lookupGate.snapshot().installed) { refuse('gate-not-installed'); return; }
      gateCommand.released = lookupGate.release();
      if (!gateCommand.released) { refuse('no-held-response'); return; }
    }
    if (action === 'restore') lookupGate.restore('restore');
  }
  gateCommand.ok = true;
  writeLookupGateStatus();
}

const realFetch = globalThis.fetch;
let fetchHook: typeof fetch | null = null;

/** The kit names a host (possibly with a port), or a domain such as youdao.com
 * for both www and aidemo. Never match a path, query or partial DNS label. */
function hostMatcher(host: string): ((url: string) => boolean) | null {
  if (!host || /[\s/?#@\\]|:$/.test(host)) return null;
  let domain: string;
  try { domain = new URL(`https://${host}`).hostname.replace(/\.$/, ''); }
  catch { return null; }
  if (!domain) return null;
  const port = /:(\d+)$/.exec(host)?.[1];
  return address => {
    try {
      const url = new URL(address);
      const name = url.hostname.replace(/\.$/, '');
      if (name !== domain && !name.endsWith(`.${domain}`)) return false;
      const effectivePort = url.port || (url.protocol === 'https:' ? '443' : '80');
      return port === undefined || Number(port) === Number(effectivePort);
    } catch { return false; }
  };
}

function installFetchHook(
  host: string, receipt: string,
  observe: (url: string, input: RequestInfo | URL, init?: RequestInit) => Error | void,
): void {
  if (!DEBUG_MODE) return;
  if (lookupGate?.snapshot().installed) { hlog('fetch hook refused: lookup gate installed'); return; }
  const matches = hostMatcher(host);
  if (!matches) { hlog('fetch hook refused: invalid host'); return; }
  const hook: typeof fetch = (input, init) => {
    // A caller can retain the old wrapper after another command or final unmount.
    if (fetchHook === hook && globalThis.fetch === hook) {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (matches(url)) {
        const problem = observe(url, input, init);
        if (problem) return Promise.reject(problem);
      }
    }
    return realFetch(input, init);
  };
  fetchHook = hook;
  globalThis.fetch = hook;
  hlog(receipt);
}

/** Refuse from the nth matching request with the Error Expo fetch reports on connection loss. */
export function breakFetch(host: string, from: number): void {
  if (!Number.isSafeInteger(from) || from < 1) { hlog('fetch hook refused: invalid request number'); return; }
  let seen = 0;
  installFetchHook(host, `fetch broken for ${host} from request ${from}`, url => {
    if (++seen < from) return;
    hlog(`fetch refused (${seen}) ${cutAddress(url)}`);
    return new Error('fetch failed: UnexpectedException: The network connection was lost. (at ExpoModulesCore/Promise.swift:56)');
  });
}

export function unbreakFetch(): void {
  if (!DEBUG_MODE) return;
  lookupGate?.restore('unbreakfetch');
  fetchHook = null;
  globalThis.fetch = realFetch;
  hlog('fetch restored');
}

/** Record the Speech Text and Language Hint (#23, #25) without reading headers or consuming a Request body. */
export function watchFetch(host: string): void {
  installFetchHook(host, `fetch watched for ${host}`, (url, input, init) => {
    const method = init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET');
    const body = typeof init?.body === 'string' ? ` ${withoutCredentials(init.body).slice(0, 400)}` : '';
    hlog(`fetch ${method} ${cutAddress(url)}${body}`);
  });
}
