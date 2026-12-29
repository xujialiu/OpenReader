// Preloaded in host test children only. No endpoint, app code or audio.
const fs = require('node:fs');
const { EventEmitter } = require('node:events');
const { join } = require('node:path');
const record = event => fs.appendFileSync(join(process.env.HOME, 'peer'), event + '\n');

globalThis.fetch = async url => {
  if (url.href !== 'http://metro.invalid/json/list') throw Error('Unexpected request');
  return { ok: true, json: async () => JSON.parse(process.env.FAKE_TARGETS).map((deviceName, i) => ({
    appId: 'top.xujialiu.openreader', deviceName, webSocketDebuggerUrl: 'ws://metro.invalid/' + i,
  })) };
};

// Stop the Download lock probes at the first side effect. Never launch a
// lock worker or change even the fixture volume to test target selection.
if (process.env.FAKE_ROUTING) {
  const child = require('node:child_process');
  const exec = child.execFileSync;
  const stop = () => {
    record('start ' + process.env.OPENREADER_DEVICE);
    throw Error('Fixture stop');
  };
  child.spawn = stop;
  child.execFileSync = (command, ...args) => command === 'xcrun' ? exec(command, ...args) : stop();
}

// Execute only the timing probe's CDP expressions. The controlled clock
// advances on samples and the fake app can outlive the host connection.
function gapPlayer(mode) {
  const vm = require('node:vm');
  const status = { known: 6, utterance: mode === 'seek' ? 2 : 0, buffering: false };
  const player = {
    playing: false, enabled: mode !== 'disabled',
    settings: { rate: 1, pauses: { sentenceMs: mode === 'settings' ? 500 : 0, paragraphMs: 0 } },
    onPlay() { player.playing = true; record('Play'); },
    onPause() { if (mode !== 'pause') player.playing = false; record('Pause'); },
  };
  const current = {
    type: { name: 'ReadingView' }, memoizedProps: { document: { identity: { id: mode === 'document' ? 'other' : 'id' } } },
    memoizedState: { memoizedState: status }, child: { type: { name: 'Player' }, memoizedProps: player },
  };
  let watchdog, samples = 0;
  const context = vm.createContext({
    __REACT_DEVTOOLS_GLOBAL_HOOK__: { renderers: new Map([[1, {}]]), getFiberRoots: () => [{ current }] },
    setTimeout(callback, ms) { record('watchdog ' + ms); watchdog = callback; return 1; },
    clearTimeout() { watchdog = undefined; },
    Date: { now: () => ++samples * 4000 },
  });
  // Compress the host's fixture staging and readiness waits, keeping CDP
  // timeouts asynchronous so a normal reply can cancel them.
  let now = Date.now();
  Date.now = () => now;
  const timeout = globalThis.setTimeout;
  globalThis.setTimeout = (callback, ms) => timeout(() => { now += ms; callback(); }, 0);
  return expression => {
    if (expression.includes('JSON.stringify') && player.playing) {
      if (mode === 'error') throw Error('Sample refused');
      if (mode === 'short') player.playing = false;
      if (samples) status.utterance = mode === 'jump' ? 2 : 1;
    }
    const value = vm.runInContext(expression, context);
    if (mode === 'disconnect' && player.playing) {
      watchdog?.();
      throw Error('Lost Play reply');
    }
    return value;
  };
}

const evaluateGap = process.env.FAKE_GAP && gapPlayer(process.env.FAKE_GAP);
class Peer extends EventEmitter {
  constructor(url) {
    super();
    record(url);
    if (!process.env.FAKE_PLAYER) throw Error('Unexpected debugger connection');
    this.evaluate = evaluateGap;
    queueMicrotask(() => this.emit('open'));
  }
  send(data) {
    const { id, params: { expression } } = JSON.parse(data);
    if (this.evaluate) {
      let result;
      try { result = { result: { value: this.evaluate(expression) } }; }
      catch (error) {
        result = { exceptionDetails: { text: error.message } };
        if (process.env.FAKE_GAP === 'disconnect') this.evaluate = () => { throw Error('Disconnected'); };
      }
      this.emit('message', JSON.stringify({ id, result }));
      return;
    }
    if (expression.includes('.onPlay()')) record('Play');
    if (expression.includes('.onPause()')) record('Pause');
    const value = { playing: false, enabled: true };
    this.emit('message', JSON.stringify({ id, result: { result: { value } } }));
  }
  close() { this.emit('close', 1000); }
}
require.cache[require.resolve('ws')] = { exports: Peer, loaded: true };
