/* global __dirname */
// CDP may apply the install and lose its reply. Mark the gate in that same
// evaluation so even a cleanup after a transport error targets only this run.
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

module.exports = function gateRun() {
  const id = JSON.stringify(randomUUID());
  return action => {
    const source = readFileSync(join(__dirname, `lookup-fetch-gate-${action}.js`), 'utf8');
    if (action === 'install') {
      // 120 s to stage the press, 15 s for lookup, 90 s native assertion,
      // then 15 s for the final CDP observation and teardown.
      return `(() => {
        const result = ${source};
        const gate = globalThis.__hopeGate;
        gate.owner = ${id};
        gate.expiresAt = Date.now() + 240000;
        gate.timer = setTimeout(() => gate.restore(), 240000);
        return result;
      })()`;
    }
    return `(() => {
      const gate = globalThis.__hopeGate;
      if (!gate || gate.owner !== ${id}) throw Error('Lookup gate is absent or belongs to another run');
      if (Date.now() >= gate.expiresAt) { gate.restore(); throw Error('Lookup gate expired'); }
      return ${source};
    })()`;
  };
};
