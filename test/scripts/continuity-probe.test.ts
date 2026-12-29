import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const directory = 'test/manual-test/place-and-following/';
const script = (name: string) => readFileSync(directory + 'continuity-' + name + '-report.js', 'utf8') + '\nprobe();';
const report = JSON.stringify({ type: 'openreader:blocks', sectionIndex: 4, blocks: [] });

function page() {
  const send = vi.fn();
  const bridge = { postMessage: send };
  const context = { window: { ReactNativeWebView: bridge }, rendition: null };
  const run = (name: string) => runInNewContext(script(name), context);
  run('hold');
  return { send, bridge, release: () => run('release') };
}

it('disarms an empty gate before the next section arrives', () => {
  const { bridge, send, release } = page();
  release();
  bridge.postMessage(report);
  expect(send).toHaveBeenCalledExactlyOnceWith(report);
  expect(bridge.postMessage).toBe(send);
  expect(release()).toContain('not armed');
});

it('delivers held bytes once and keeps a newer observer working', () => {
  const { bridge, send, release } = page();
  const intercept = bridge.postMessage;
  const newer = vi.fn((raw: string) => intercept(raw));
  bridge.postMessage = newer;
  bridge.postMessage(report);
  expect(send).not.toHaveBeenCalled();
  release();
  expect(send).toHaveBeenCalledExactlyOnceWith(report);
  expect(bridge.postMessage).toBe(newer);
  bridge.postMessage(report);
  expect(newer).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(2);
});

// Extract just the exit handler, without running the device probe's top level.
it.each(['none', 'delayed', 'unavailable'])('keeps Pause pending until receipt (%s)', mode => {
  const check = String.raw`
import ast, sys, re
from pathlib import Path
from unittest.mock import Mock
tree = ast.parse(Path(sys.argv[1]).read_text())
fn = next(f for f in tree.body if isinstance(f, ast.FunctionDef) and f.name == 'cleanup')
fn.decorator_list = []
tree.body = [fn]
exec(compile(tree, 'cleanup', 'exec'))
mode = sys.argv[2]
debug_dir = Path('fixture')
RELEASE_PROBE = 'release'
gate_command_written = play_requested = True
release_command_written = False
time = Mock()
time.monotonic.side_effect = iter(range(100))
calls = []
def position(_):
    if mode == 'unavailable': raise OSError('missing')
    return ('log', 100)
def hx(command, code_file=None):
    calls.append(command.get('do', code_file))
def new_lines(path, offset):
    assert (path, offset) == ('log', 100)
    calls.append('poll')
    event = 'reading' if mode == 'delayed' and calls.count('poll') > 1 else 'debug-note'
    return ['2026-10-20 14:03:32.345 +08:00 [' + event + '] pause at utterance 44']
cleanup()
assert calls[0] == 'pause', calls
if mode == 'delayed':
    assert calls == ['pause', 'poll', 'poll', 'release'], calls
else:
    assert 'release' not in calls, calls
`;
  const result = spawnSync('python3', ['-B', '-', directory + 'continuity-wait-release.py', mode], {
    encoding: 'utf8', timeout: 3000, input: check,
  });
  expect(result.status, result.stderr).toBe(0);
});
