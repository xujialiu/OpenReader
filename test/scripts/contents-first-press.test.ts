import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

const script = readFileSync('test/manual-test/place-and-following/contents-first-press-leg.sh', 'utf8');

// Keep the actual staging and exit logic, with a local log and no device setup or UI leg.
function stage(initial: string, scenario = 'normal') {
  const dir = mkdtempSync(join(tmpdir(), 'first-press-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const start = script.indexOf('doc_place()');
  const before = script.indexOf('# --- state before');
  const end = script.indexOf('# --- Contents sheet');
  const finish = script.indexOf('step "press latency');
  expect(start >= 0 && before > start && end > before && finish > end).toBe(true);
  const fixture = String.raw`
    set -uo pipefail
    STAGE=1; FAIL=0; DOC_ID=sha256:01234567; kit=fixture
    log="$OUT/log"; : > "$log"; : > "$OUT/writes"
    sleep() { :; }
    step() { echo "$*"; }
    note_fail() { step "FAIL: $*"; FAIL=$((FAIL+1)); }
    log_offset() { wc -l < "$log"; }
    log_since() { tail -n +$(($1+1)) "$log"; }
    await_log() { log_since "$1" | grep -E -- "$2" | head -1; }
    hx() {
      case "$1" in
        *saysettings*) echo "[hx] settings {$initial}" >> "$log" ;;
        *settings*)
          echo "$1" >> "$OUT/writes"
          if [[ "$scenario" == restore-error && "$1" == *false* ]]; then return 1; fi
          echo "[hx] settings patched $(echo "$1" | sed -E 's/^.*"patch":(.*)}/\1/')" >> "$log" ;;
        *shelf*) if [[ "$scenario" != no-shelf ]]; then echo '[hx] shelf 01234567 "Book" place="here" stamp=1' >> "$log"; fi ;;
        *say*) printf '%s\n' '[hx] playing=true app=background' '[hx] status playing=false utterance=9' >> "$log" ;;
        *shut*) echo '[document] closed' >> "$log" ;;
        *open*) echo '[document] opened' >> "$log" ;;
      esac
    }
    touch_once() { echo '[reading] seek to utterance 9' >> "$log"; }
    ask_probe() { echo '{"rendition":"object","views":[],"p":{"left":5,"visTop":50,"hgt":40,"view":0}}'; }
  `;
  const result = spawnSync('bash', ['-c', [
    fixture, script.slice(start, script.indexOf('tree_grabbers()')), script.slice(before, end),
    'if [[ "$scenario" == early ]]; then exit 65; fi', script.slice(finish),
  ].join('\n')], { env: { ...process.env, OUT: dir, scenario, initial }, timeout: 4000, encoding: 'utf8' });
  expect(result.error, result.stderr).toBeUndefined();
  const writes = readFileSync(join(dir, 'writes'), 'utf8').split('\n').filter(Boolean)
    .map(text => JSON.parse(text).patch.savePositionWhilePaused);
  return { result, writes, dir };
}

it('leaves an enabled preference alone and reads the requested status', () => {
  const { result, writes, dir } = stage('"savePositionWhilePaused":true');
  expect(result.status, result.stderr).toBe(0);
  expect(writes).toEqual([]);
  for (const name of ['say-before', 'say-after-staging']) {
    expect(readFileSync(join(dir, name + '.txt'), 'utf8')).toContain('status playing=false utterance=9');
  }
});

it.each(['normal', 'early', 'no-shelf', 'restore-error'])('restores a disabled preference on %s', scenario => {
  const { result, writes } = stage('"savePositionWhilePaused":false', scenario);
  expect(writes).toEqual([true, false]);
  expect(result.status, result.stderr).toBe(scenario === 'normal' ? 0 : 65);
});

it('stops before staging if the starting setting was not recorded', () => {
  const { result, writes } = stage('');
  expect(writes).toEqual([]);
  expect(result.status).toBe(65);
});

it('passes the complete ax.py path as a single argument from a spaced checkout', () => {
  const assignment = script.match(/^AXPY=.*$/m)?.[0];
  const helper = script.match(/^tree_grabbers\(\).*$/m)?.[0];
  expect(assignment && helper).toBeTruthy();
  const check = String.raw`
    REPO='/fixture checkout'
    kit="$REPO/test/manual-test/kit"
    UDID=fixture
    python3() { [[ "$1" == "$kit/ax.py" && "$2" == fixture && "$3" == tree ]] && echo 'Sheet Grabber'; }
  `;
  const result = spawnSync('bash', ['-uc', [check, assignment, helper, 'tree_grabbers'].join('\n')], { encoding: 'utf8' });
  expect(result.stdout.trim()).toBe('1');
});

it.each([false, true])('checks the selected AXe swipe before looking for the row again (failure=%s)', fail => {
  const dir = mkdtempSync(join(tmpdir(), 'swipe-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const selection = script.match(/^AXE=.*$/m)?.[0];
  const fallback = script.match(/^R1=\$\(pick\)[\s\S]+?^fi$/m)?.[0];
  expect(selection && fallback).toBeTruthy();
  const check = String.raw`
    set -uo pipefail
    AXE=fixture_swipe; UDID=fixture; ROW_PREFIX=Chapter
    ls() { echo another_tool; }
    step() { :; }
    note_fail() { :; }
    sleep() { :; }
    pick() { echo picked >> "$OUT/events"; }
    fixture_swipe() { echo "$*" >> "$OUT/events"; [[ "$fail" == false ]]; }
  `;
  const result = spawnSync('bash', ['-c', [check, selection, fallback].join('\n')], {
    env: { ...process.env, OUT: dir, HOME: dir, fail: String(fail) }, encoding: 'utf8',
  });
  const calls = readFileSync(join(dir, 'events'), 'utf8').trim().split('\n');
  expect(calls[1]).toBe('swipe --udid fixture --start-x 200 --start-y 640 --end-x 200 --end-y 480 --delta 4 --duration 0.3');
  expect(calls.filter(c => c === 'picked')).toHaveLength(fail ? 1 : 2);
  expect(result.status).toBe(fail ? 65 : 0);
});
