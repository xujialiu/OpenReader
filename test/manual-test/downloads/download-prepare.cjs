#!/usr/bin/env node
// Test setup, not app behaviour: prepares chosen chapters' text in the
// foreground without asking for a single clip of them, so that a later run away
// from the screen crosses those chapter boundaries without the preparation that
// does not finish there (#76; `download-away.cjs` recipe).
//
//   node test/manual-test/downloads/download-prepare.cjs DOCUMENT_ID PROVIDER VOICE LAST_CHAPTER_ID CHAPTER_ID…
//
// Adds the chapters and LAST_CHAPTER_ID (a chapter after them in the Document,
// which is given up) to the voice's download through the runtime's `enqueue`,
// and pauses each chapter by its ring (`toggleChapter`) the moment the task
// reads `preparing` on it: its text is still prepared and saved, and the
// download moves to the next chapter without writing it. On LAST_CHAPTER_ID it
// pauses all, which cancels that one's preparation. The app must be in front.
// Start with a stopped Download. The probe observes the selected task's
// writing list before the scheduler can dispatch even an already prepared
// sentence. OPENREADER_METRO (127.0.0.1) is passed to cdp.cjs.
const { execFileSync } = require('node:child_process');
const { mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const [documentId, provider, voice, last, ...chapters] = process.argv.slice(2);
if (!documentId || !provider || !voice || !last || !chapters.length) {
  console.error('Usage: download-prepare.cjs DOCUMENT_ID PROVIDER VOICE LAST_CHAPTER_ID CHAPTER_ID…');
  process.exit(2);
}
const output = mkdtempSync(join(tmpdir(), 'openreader-download-prepare-'));
const evaluate = (expression) => {
  const file = join(output, 'probe.js');
  writeFileSync(file, expression);
  return JSON.parse(execFileSync(process.execPath, [require.resolve('../kit/cdp.cjs'), '--eval', file], { encoding: 'utf8' })).value;
};
const a = JSON.stringify({ documentId, provider, voice, last, chapters, run: output });
const own = 'globalThis.__downloadPrepare?.run === ' + JSON.stringify(output);
// `forEach`, not `for…of`: what --eval sends is compiled without Babel (Pitfalls, cdp.md).
const runtime = `(() => { let found; __r.getModules().forEach((m, id) => { if (m.verboseName === 'src/offline/runtime.ts') found = __r(id); }); if (!found) throw Error('runtime'); return found; })()`;

// Runs in the app. The scheduler publishes writing before awaiting preparation
// or taking a sentence (#311). A timer cannot see a chapter prepared in one turn.
function prepare(rt, args) {
  const { documentId, provider, voice, last, chapters } = args;
  const matches = () => rt.downloadTasks(documentId).filter(t => t.voice.provider === provider && t.voice.voice === voice);
  if (globalThis.__downloadPrepare?.active) throw Error('Another preparation is active');
  if (!rt.downloadsReady() || chapters.includes(last)) throw Error('Need a ready store and a separate stopping chapter');
  const selected = [...chapters, last];
  if (matches().some(t => !['done', 'paused', 'blocked'].includes(t.state) || t.writing?.length ||
      t.recheckHeld?.some(id => selected.includes(id)))) throw Error('Stop pending Downloads and resolve Recheck holds first');

  const pending = new Set(chapters);
  const status = { run: args.run, active: true, log: [], error: null, prepared: [] };
  globalThis.__downloadPrepare = status;
  let task, writing;
  const finish = error => {
    if (!status.active) return;
    status.active = false;
    status.error = error;
    clearTimeout(deadline);
    if (!task) return;
    Object.defineProperty(task, 'writing', { value: writing, writable: true, enumerable: true, configurable: true });
    if (matches().includes(task) && rt.goesOn(task)) rt.toggleTask(task);
    if (error) return;
    if (task.state !== 'paused') { status.error = 'Could not confirm Pause all'; return; }
    status.log.push([Date.now(), 'pause-all', last]);
    const plan = rt.planOf(documentId);
    for (let i = 0; i < chapters.length; i++) {
      const id = chapters[i];
      const c = plan?.chapters.find(item => item.id === id);
      if (!c?.prepared || c.recheck) { status.error = 'Chapter was not prepared: ' + id; return; }
      status.prepared.push(id + ' prepared=true texts=' + c.textCount);
    }
  };
  const deadline = setTimeout(() => finish('Preparation timed out'), 120000);
  status.check = () => {
    if (status.active && task && (!matches().includes(task) || ['done', 'paused', 'blocked'].includes(task.state))) {
      finish('Preparation stopped: ' + task.state);
    }
    return JSON.stringify(status);
  };
  status.cancel = () => finish('Preparation cancelled');

  rt.enqueue(documentId, { provider, voice, label: voice }, selected).then(ok => {
    if (!status.active) return;
    if (!ok) return finish('Download refused');
    const queued = matches().filter(t => t.state === 'queued' && selected.every(id => t.chapters.includes(id)));
    if (queued.length !== 1) return finish('Could not identify the queued Download');
    task = queued[0];
    writing = task.writing;
    Object.defineProperty(task, 'writing', {
      configurable: true, enumerable: true, get: () => writing,
      set(ids) {
        writing = ids;
        // Let the writer set its state, then pause before its next await resumes.
        Promise.resolve().then(() => {
          if (!status.active || !matches().includes(task) || !['preparing', 'downloading'].includes(task.state)) return;
          for (let i = 0; i < ids.length; i++) {
            const id = ids[i];
            if (id === last) return finish(null);
            if (!pending.delete(id) || task.paused?.includes(id)) continue;
            status.log.push([Date.now(), 'pause-while-' + task.state, id]);
            rt.toggleChapter(task, id);
          }
        }).catch(() => finish('Could not pause the selected chapter'));
      },
    });
  }).catch(() => finish('Could not stage the Download'));
  return true;
}

(async () => {
  evaluate('(' + prepare.toString() + ')(' + runtime + ', ' + a + ')');
  try {
    for (let i = 0; i < 120; i++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      const result = JSON.parse(evaluate('(' + own + ') && globalThis.__downloadPrepare.check()'));
      if (!result) throw Error('Preparation replaced or runtime restarted');
      if (result.active) continue;
      if (result.error) throw Error(result.error);
      result.log.forEach(([t, what, id]) => console.log(new Date(t).toISOString(), what, id));
      result.prepared.forEach(line => console.log(line));
      return;
    }
    throw Error('Did not reach LAST_CHAPTER_ID within two minutes');
  } finally {
    evaluate('if (' + own + ') { globalThis.__downloadPrepare.cancel(); delete globalThis.__downloadPrepare; } true;');
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
