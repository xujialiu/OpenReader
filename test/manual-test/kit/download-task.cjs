// Hermes returns from a CDP evaluation before enqueue's promise settles.
// Keep one receipt per host run and never submit twice to learn the outcome.
function submit(runtime, args, key) {
  const { documentId, provider, voice, chapters } = args;
  const matches = () => runtime.downloadTasks(documentId).filter(t => t.voice.provider === provider && t.voice.voice === voice);
  // Each accepted addition replaces task.chapters in selectChapters. An old
  // Fish Model can have the same Voice ID and even the same chapter IDs.
  const before = new Map(matches().map(t => [t, t.chapters]));
  const receipt = {};
  globalThis[key] = receipt;
  runtime.enqueue(documentId, { provider, voice, label: voice }, chapters).then(ok => {
    if (!ok) { receipt.error = 'Download refused'; return; }
    const tasks = matches().filter(t => chapters.every(id => t.chapters.includes(id)));
    const changed = tasks.filter(t => before.get(t) !== t.chapters);
    const candidates = tasks.length === 1 ? tasks : changed;
    if (candidates.length !== 1 || !candidates[0].id) receipt.error = 'Could not identify the accepted Download';
    else receipt.id = candidates[0].id;
  }).catch(() => { receipt.error = 'Download failed to enqueue'; });
  return true;
}

async function enqueueTask(evaluate, runtime, args, output, delay) {
  const key = JSON.stringify('__download:' + output);
  await evaluate('(' + submit.toString() + ')(' + runtime + ', ' + args + ', ' + key + ')');
  try {
    const deadline = Date.now() + 12000;
    do {
      const status = JSON.parse(await evaluate('JSON.stringify(globalThis[' + key + '] ?? null)'));
      if (!status) throw Error('Download receipt missing after submission');
      if (status.error) throw Error(status.error);
      if (status.id) return status.id;
      await delay(100);
    } while (Date.now() < deadline);
    throw Error('Could not confirm the Download within 12 seconds');
  } finally {
    await evaluate('delete globalThis[' + key + ']').catch(() => {});
  }
}

module.exports = { enqueueTask };
