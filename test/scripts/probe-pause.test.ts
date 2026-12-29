import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

const read = (name: string) => readFileSync('test/manual-test/' + name + '.sh', 'utf8');
const hold = read('voices-and-providers/consent-hold');
const background = read('place-and-following/background-crossing');

function run(source: string, scenario: string) {
  const dir = mkdtempSync(join(tmpdir(), 'pause fixture-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const result = spawnSync('bash', ['-c', source], {
    env: { ...process.env, scenario, dir }, encoding: 'utf8', timeout: 3000,
  });
  expect(result.error, result.stderr).toBeUndefined();
  return { status: result.status, commands: readFileSync(join(dir, 'sent'), 'utf8').trim().split('\n').filter(Boolean) };
}

const doubles = String.raw`
set -uo pipefail
: > "$dir/sent"
sleep() { :; }
bash() { [[ "$scenario" != silence ]] || return 2; }
xcrun() { [[ "$scenario" != switch ]] || return 19; }
node() {
  echo "$3" >> "$dir/sent"
  if [[ "$scenario" == failed-send && "$3" == *play* ]]; then return 18; fi
  return 0
}
`;

// Only run the control flow after the setup checks. Replace every tool that
// could contact an app, touch a control or change a device setting.
function consent(scenario: string) {
  const start = hold.indexOf('echo "HOLD start');
  expect(start).toBeGreaterThan(0);
  return run(doubles + String.raw`
set -e
kit=fixture; udid=fixture; play=yes; chip=voice; row=one; hold=0; answer=Allow
fake=; sent0=0; alert_text="$dir/alert"
hx() { node hx fixture "$1"; }
now() { :; }
ax() {
  echo "$*" >> "$dir/sent"
  if [[ "$scenario" == voice && "$*" == "touch voice" ]]; then return 17; fi
  if [[ "$scenario" == answer && "$1" == alert-touch ]]; then return 16; fi
  return 0
}
shot() { :; }
beat() { :; }
counts() { :; }
log_offset() { echo marker; }
log_since() {
  if [[ "$scenario" != missing ]]; then echo '2026-10-20 14:03:32.345 +08:00 [reading] pause at utterance 6'; fi
}
since_mark() { echo '[hx] status playing=false'; }
` + hold.slice(start), scenario);
}

it.each([['voice', 17], ['answer', 16], ['missing', 1], ['normal', 0]] as const)(
  'sends Pause once and waits for a receipt before say (%s)', (scenario, status) => {
    const result = consent(scenario);
    expect(result.commands.filter(c => c.includes('"do"'))).toEqual(
      scenario === 'normal' ? ['{"do":"pause"}', '{"do":"say"}'] : ['{"do":"pause"}']);
    expect(result.status).toBe(status);
  },
);

it('stops before any action when the last silence check fails', () => {
  expect(consent('silence')).toEqual({ status: 2, commands: [] });
});

it.each(['switch', 'failed-send', 'normal'])('requests Pause on background probe exit (%s)', scenario => {
  const start = background.indexOf('MARK=$(date');
  const end = background.indexOf('awk -v m=');
  expect(start > 0 && end > start).toBe(true);
  const sender = background.match(/^hx\(\) \{ .* \}$/m)?.[0];
  expect(sender).toBeTruthy();
  const result = run(doubles + '\nUDID=fixture; KIT=fixture; ENTER=3; START=7; FRONT=0\nfront() { :; }\n' +
    sender + '\n' + background.slice(start, end), scenario);
  expect(result.commands).toEqual(['{"do":"play"}', '{"do":"pause"}']);
  expect(result.status).toBe(scenario === 'normal' ? 0 : 3);
});

it('aborts a background run before Play if the setup command failed', () => {
  const start = background.indexOf('\nfront ||');
  const end = background.indexOf('MARK=$(date');
  expect(start > 0 && end > start).toBe(true);
  const code = doubles + '\nDOC=fixture\nfront() { :; }\nhx() { echo "$1" >> "$dir/sent"; return 1; }\n' +
    'last() { echo "2099-01-01 12:00:00.000 [hx] playing=false utterance=120 known=121 section=2 rendered=3/4"; }\n' +
    background.slice(start, end);
  const result = run(code, 'setup');
  expect(result.commands).toEqual(['{"do":"pause"}']);
  expect(result.status).toBe(3);
});
