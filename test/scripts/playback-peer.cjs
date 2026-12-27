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

class Peer extends EventEmitter {
  constructor(url) {
    super();
    record(url);
    if (!process.env.FAKE_PLAYER) throw Error('Unexpected debugger connection');
    queueMicrotask(() => this.emit('open'));
  }
  send(data) {
    const { id, params: { expression } } = JSON.parse(data);
    if (expression.includes('.onPlay()')) record('Play');
    if (expression.includes('.onPause()')) record('Pause');
    const value = { playing: false, enabled: true };
    this.emit('message', JSON.stringify({ id, result: { result: { value } } }));
  }
  close() { this.emit('close', 1000); }
}
require.cache[require.resolve('ws')] = { exports: Peer, loaded: true };
