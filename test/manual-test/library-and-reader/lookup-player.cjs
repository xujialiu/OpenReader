#!/usr/bin/env node
/* global __dirname, __r, rendition */
// Run under ios_guard.py with the paused Word Boundaries for Lookup fixture.
// Only the simulator's JS runtime is instrumented. No credentials or live service.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const [device, name, metro, destination, mode] = process.argv.slice(2);
if (!device || !name || !/^http:\/\/127\.0\.0\.1:\d+$/.test(metro) || !destination || !['normal', 'missing'].includes(mode)) {
  throw Error('Usage: lookup-player.cjs SIMULATOR_UDID NAME METRO_URL NEW_OUTPUT_DIR normal|missing');
}
const kit = path.resolve(__dirname, '../kit');
const out = path.resolve(destination);
const run = (bin, ...args) => execFileSync(bin, args, { encoding: 'utf8', timeout: 30000 }).trim();
run('python3', path.join(kit, 'ios_guard.py'), 'check-owner');
fs.mkdirSync(out);
function save(file, contents) {
  const location = path.join(out, file);
  fs.writeFileSync(location, contents);
  return location;
}
function cdp(label, expression) {
  const text = run('node', path.join(kit, 'cdp.cjs'), '--eval', save(label + '.js', expression), metro);
  save(label + '.json', text);
  return JSON.parse(text).value;
}
function web(label, action) {
  const offset = path.join(out, label + '-offset.json');
  run('python3', path.join(kit, 'probe-answers.py'), 'capture', device, offset);
  const file = save(label + '.js', 'function probe() { return JSON.stringify((' + action.toString() + ')()); }');
  run('node', path.join(kit, 'hx.cjs'), device, '{}', '--code-file', file);
  run('python3', path.join(kit, 'probe-answers.py'), 'collect', device, out, label,
    '--offset-file', offset, '--expect', '1', '--timeout', '10');
  return JSON.parse(fs.readFileSync(path.join(out, label + '-probes.json'), 'utf8')).answers[0];
}

// Reading page. Keep the original bytes for replay, including the generation.
function armPage() {
  const view = rendition.getContents().find(c => c.document.querySelector('h1')?.textContent === 'Boundary Examples');
  if (!view || window.__lookupReplay) throw Error('Open a fresh Word Boundaries for Lookup document');
  const doc = view.document;
  if (!doc.getSelection().isCollapsed) throw Error('Clear the previous selection first');
  const frame = doc.defaultView.frameElement.getBoundingClientRect();
  const originY = window.screen.height - window.innerHeight;
  const points = {};
  for (const [tag, word] of [['h1', 'Examples'], ['p', 'Even']]) {
    const node = doc.querySelector(tag).firstChild;
    const start = node.textContent.indexOf(word);
    if (start < 0) throw Error('Wrong fixture');
    const range = doc.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + word.length);
    const box = range.getBoundingClientRect();
    points[word] = [frame.left + box.left + box.width / 2, originY + frame.top + box.top + box.height / 2];
  }
  const port = window.ReactNativeWebView;
  const original = port.postMessage;
  const capture = window.__lookupReplay = { original, count: 0 };
  port.postMessage = function (payload) {
    try {
      const m = JSON.parse(payload);
      if (m.type === 'openreader:selection' && m.selecting === false) {
        capture.payload = payload;
        capture.count++;
      }
    } catch { /* Forward non-JSON unchanged. */ }
    return original.call(port, payload);
  };
  return { points, originY, height: window.screen.height };
}

// Hermes. In the fault case withhold only the first native presentation.
// React state, the Drawer queue and the selection messages are untouched.
function install(missing) {
  const g = globalThis;
  if (g.__lookupFixture || g.__hopeGate || g.__openreaderStaticFetch) throw Error('Existing lookup control');
  function status() {
    const hook = g.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    let player = false, selected = false, anchor = null;
    function visit(f) {
      if (!f) return;
      if (f.type?.name === 'Player') player = f.memoizedProps.playing ? 'playing' : 'paused';
      if (f.type?.name === 'LookupDrawer') selected = !!f.memoizedProps.lookup.selection;
      if (f.type?.name === 'LookupSheet') anchor = f.key;
      visit(f.child);
      visit(f.sibling);
    }
    for (const id of hook.renderers.keys()) for (const root of hook.getFiberRoots(id)) visit(root.current);
    return { player, selected, anchor };
  }
  const original = g.fetch;
  let jsx, jsxs, withheld = 0, blocked = true;
  const calls = [];
  if (missing) {
    __r.getModules().forEach((m, id) => { if (m.verboseName === 'node_modules/react/jsx-runtime.js') jsx = __r(id); });
    jsxs = jsx.jsxs;
    jsx.jsxs = function (type, props, key) {
      if (blocked && props?.isPresented === true && props.onDismiss && props.onIsPresentedChange && Array.isArray(props.children)) {
        withheld++;
        return jsxs(type, { ...props, isPresented: false }, key);
      }
      return jsxs(type, props, key);
    };
  }
  const stub = (input, init) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    if (/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) return original(input, init);
    const match = /^https:\/\/api\.dictionaryapi\.dev\/api\/v2\/entries\/en\/(Examples|Even|control)$/.exec(url);
    if (!match) return Promise.reject(new Error('Blocked external request during lookup test'));
    const word = match[1];
    if (word !== 'control') {
      const sample = status();
      calls.push({ word, ...sample });
      if (missing && calls.length === 2 && sample.anchor !== null && sample.anchor !== calls[0].anchor) blocked = false;
    }
    const meanings = [{ partOfSpeech: 'noun', definitions: [{ definition: 'Fixture meaning ' + word }] }];
    return Promise.resolve(new Response(JSON.stringify([{ word, meanings }]), { status: 200 }));
  };
  g.fetch = stub;
  const fixture = g.__lookupFixture = {
    snapshot: () => ({ ...status(), calls, withheld, installed: g.fetch === stub, ready: fixture.ready }),
    restore: () => {
      if (jsx) jsx.jsxs = jsxs;
      if (g.fetch === stub) g.fetch = original;
      delete g.__lookupFixture;
      return g.fetch === original && (!jsx || jsx.jsxs === jsxs);
    },
  };
  if (g.fetch !== stub) throw Error('Static response missing');
  g.fetch('https://api.dictionaryapi.dev/api/v2/entries/en/control').then(r => r.json()).then(
    body => { fixture.ready = body[0].meanings[0].definitions[0].definition === 'Fixture meaning control'; });
  return true;
}

process.env.OPENREADER_DEVICE = name;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const log = path.join(run('xcrun', 'simctl', 'get_app_container', device, 'top.xujialiu.openreader', 'data'),
  'Library/Application Support/debug-log/debug-log-000001.txt');
async function verify() {
  let armed = false, installed = false;
  try {
    const start = fs.statSync(log).size;
    const geometry = web('arm', armPage);
    armed = true;
    // run-probe.sh can stop the host on failure. Never replay our injection on launch.
    run('node', path.join(kit, 'hx.cjs'), device, '{"do":"noop"}');
    assert.ok(geometry.points && Object.values(geometry.points).every(([, y]) => y > 116 && y < geometry.height / 2));
    installed = cdp('install', '(' + install.toString() + ')(' + (mode === 'missing') + ')');
    await sleep(500);
    const inspect = 'globalThis.__lookupFixture.snapshot()';
    const control = cdp('control', inspect);
    assert.ok(control.installed && control.ready && !control.selected && control.player === 'paused');
    run('bash', path.join(kit, 'silence.sh'), 'set', device);
    run('bash', path.join(kit, 'silence.sh'), 'check', device);
    const test = mode === 'normal' ? 'testChangeWordWithoutDismissing' : 'testReselectAfterMissingPresentation';
    execFileSync('bash', [path.join(kit, 'run-probe.sh'), 'Lookup578Probe', device, path.join(out, 'probe'),
      '-only-testing:Lookup578Probe/' + test, '-collect-test-diagnostics', 'never'], {
      stdio: 'inherit',
      env: { ...process.env, TEST_RUNNER_LOOKUP578_POINTS: JSON.stringify(geometry.points) },
    });
    const before = cdp('before-replay', inspect);
    assert.deepEqual(before.calls.map(c => c.word), mode === 'normal' ? ['Examples', 'Even', 'Even'] : ['Examples', 'Even']);
    assert.equal(before.player, 'paused');
    assert.ok(!before.selected && before.installed);
    if (mode === 'normal') {
      assert.equal(before.calls[0].anchor, before.calls[1].anchor);
    } else {
      assert.ok(before.withheld > 0 && before.calls[0].player === 'paused');
      assert.notEqual(before.calls[0].anchor, before.calls[1].anchor);
    }
    const replay = web('replay', () => {
      const capture = window.__lookupReplay;
      const message = JSON.parse(capture.payload);
      window.ReactNativeWebView.postMessage(capture.payload);
      return { word: message.text, generation: message.generation, count: capture.count, selecting: message.selecting };
    });
    assert.ok(replay.word === 'Even' && Number.isInteger(replay.generation) && replay.selecting === false);
    await sleep(3000);
    const after = cdp('after-replay', inspect);
    assert.deepEqual(after, before);
    const lines = fs.readFileSync(log).subarray(start).toString().split('\n').filter(line => line.includes('[lookup]'));
    save('events.log', lines.join('\n') + '\n');
    const transitions = lines.map(line => line.match(/drawer=(\w+) playerMounted=(\w+)/)?.slice(1).join('/')).filter(Boolean);
    const cycle = ['unconfirmed/true', 'shown/false', 'closed/true'];
    assert.deepEqual(transitions, mode === 'missing' ? cycle : cycle.concat(cycle));
    console.log(JSON.stringify({ mode, replay, transitions, ...after }));
  } finally {
    let restoredFetch = !installed, restoredPage = !armed;
    try {
      if (installed) restoredFetch = cdp('restore-fetch', 'globalThis.__lookupFixture.restore()');
    } catch (e) { console.error('Could not confirm fetch restoration:', e.message); }
    if (armed) {
      try {
        restoredPage = web('restore-page', () => {
          const port = window.ReactNativeWebView;
          const original = window.__lookupReplay.original;
          port.postMessage = original;
          delete window.__lookupReplay;
          return { restored: port.postMessage === original };
        }).restored;
      } catch (e) { console.error('Could not confirm page restoration:', e.message); }
    }
    run('node', path.join(kit, 'hx.cjs'), device, '{"do":"noop"}');
    if (!restoredFetch || !restoredPage) process.exitCode = 1;
  }
}
verify().catch(error => { console.error(error.stack); process.exitCode = 1; });
