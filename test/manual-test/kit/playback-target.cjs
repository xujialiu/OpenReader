// Metro identifies a simulator by name, while simctl and silence.sh use a
// UDID. The only app connected to Metro may belong to another run (#856).
const { execFileSync } = require('node:child_process');

function simulatorName(device) {
  const listing = execFileSync('xcrun', ['simctl', 'list', 'devices', '--json'], { encoding: 'utf8', timeout: 5000 });
  const booted = Object.values(JSON.parse(listing).devices).flat().filter(d => d.state === 'Booted');
  const matches = device ? booted.filter(d => d.udid.toUpperCase() === device.toUpperCase()) : booted;
  const selected = matches[0];
  if (matches.length !== 1 || !selected.name || selected.isAvailable === false ||
      booted.filter(d => d.name === selected.name).length !== 1) {
    throw Error('OpenReader requires a uniquely named, booted simulator');
  }
  if (process.env.OPENREADER_DEVICE && process.env.OPENREADER_DEVICE !== selected.name) {
    throw Error('OPENREADER_DEVICE does not match the selected OpenReader simulator');
  }
  return selected.name;
}

function silentSimulator(device) {
  // Keep the exact UDID silence.sh checked even when it selected the only
  // booted device. A second automatic selection could pick a newer boot.
  let receipt;
  try {
    receipt = execFileSync('bash', [require.resolve('./silence.sh'), 'check', ...(device ? [device] : [])],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  } catch { process.exit(2); }
  const match = /^([\da-f-]{36}) sim_volume=0$/i.exec(receipt.trim());
  if (!match || (device && match[1] !== device)) throw Error('Missing OpenReader simulator volume confirmation');
  process.stdout.write(receipt);
  return simulatorName(match[1]);
}

async function targetUrl(name, metro = process.env.OPENREADER_METRO ?? 'http://127.0.0.1:8081') {
  const response = await fetch(new URL('/json/list', metro), { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw Error('Cannot list OpenReader debugger targets');
  const targets = (await response.json()).filter(p => p.appId === 'top.xujialiu.openreader' && (!name || p.deviceName === name));
  if (targets.length !== 1) throw Error(`Expected one matching OpenReader debugger, found ${targets.length}`);
  return new URL(targets[0].webSocketDebuggerUrl);
}

module.exports = { simulatorName, silentSimulator, targetUrl };
