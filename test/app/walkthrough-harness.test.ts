import vm from 'node:vm';

import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/**
 * The walkthrough harness polls `Documents/harness.json`, and what that file
 * holds can run JavaScript in the reader, change settings and navigate. So it
 * runs in Debug Mode only (#82, ADR 0054): a build without it never so much as
 * looks for the file.
 */
const disk = vi.hoisted(() => ({ opened: [] as string[], body: '{"seq":1,"do":"go","route":"Library"}' }));
vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles }, Modal: 'Modal', View: 'View', Pressable: 'Pressable',
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0, right: 0 }) }));
vi.mock('../../src/app/icon', () => ({ Icon: 'Icon' }));
vi.mock('expo-file-system', () => ({
  Paths: { document: 'Documents' },
  File: class {
    constructor(directory: string, name: string) { disk.opened.push(`${directory}/${name}`); }
    get exists() { return true; }
    textSync() { return disk.body; }
  },
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

async function mounted(debugMode: boolean) {
  vi.resetModules();
  vi.doMock('../../src/debug/mode', () => ({ DEBUG_MODE: debugMode }));
  const { useHarnessCommands } = await import('../../src/app/walkthrough-harness');
  const run = vi.fn();
  function Probe() { useHarnessCommands(run, 'shell'); return null; }
  let tree: ReturnType<typeof create> | undefined;
  await act(async () => { tree = create(createElement(Probe)); });
  await act(async () => { vi.advanceTimersByTime(2_000); });
  await act(async () => { tree!.unmount(); });
  return run;
}

beforeEach(() => {
  vi.useFakeTimers();
  disk.opened = [];
  disk.body = '{"seq":1,"do":"go","route":"Library"}';
});
afterEach(() => { vi.doUnmock('../../src/debug/mode'); vi.useRealTimers(); });

it('never reads harness.json in a build without Debug Mode', async () => {
  const run = await mounted(false);
  expect(disk.opened).toEqual([]);
  expect(run).not.toHaveBeenCalled();
});

it('polls it four times a second in Debug Mode, and runs a command once per seq', async () => {
  const run = await mounted(true);
  expect(disk.opened).toHaveLength(8);
  expect(new Set(disk.opened)).toEqual(new Set(['Documents/harness.json']));
  expect(run).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledWith({ seq: 1, do: 'go', route: 'Library' });
});

it('does not repeatedly dispatch a command with an unreadable sequence (#575)', async () => {
  disk.body = '{"seq":"invalid","do":"play"}';
  const run = await mounted(true);
  expect(run).not.toHaveBeenCalled();
});

it('rejects malformed commands before dispatch or sequence accounting (#857)', async () => {
  vi.resetModules();
  vi.doMock('../../src/debug/mode', () => ({ DEBUG_MODE: true }));
  const { useHarnessCommands } = await import('../../src/app/walkthrough-harness');
  const run = vi.fn();
  function Probe() { useHarnessCommands(run, 'reader'); return null; }
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(createElement(Probe)); });
  try {
    const send = async (body: unknown) => {
      disk.body = JSON.stringify(body);
      await act(async () => { vi.advanceTimersByTime(250); });
    };
    for (const seq of [true, '', '2', [3], -2, 1.5, Number.MAX_SAFE_INTEGER + 1]) await send({ seq, do: 'play' });
    await send({ seq: 4, do: ['play'] });
    await send({ seq: 5, do: 'watchfetch', host: ['example.invalid'] });
    await send({ seq: 6, do: 'breakfetch', host: 'example.invalid', from: true });
    await send({ seq: 7 });
    await send({ seq: 7, do: 'pause' });
    expect(run.mock.calls).toEqual([[{ seq: 7, do: 'pause' }]]);
  } finally { await act(async () => tree.unmount()); }
});

it.each([
  ['reader', 'js'], ['reader', 'play'], ['illustration', 'illustrationstate'], ['screen', 'appearsheet'],
] as const)('delivers a staged %s command %s once across replacement views (#575)', async (target, action) => {
  vi.resetModules();
  vi.doMock('../../src/debug/mode', () => ({ DEBUG_MODE: true }));
  const { useHarnessCommands } = await import('../../src/app/walkthrough-harness');
  const shell = vi.fn();
  const seen = vi.fn();
  const tick = () => act(async () => { vi.advanceTimersByTime(500); });
  function Handler({ view }: { view: string }) {
    useHarnessCommands(command => { if (command.do === action) seen(view, command.seq); }, target);
    return null;
  }
  function Shell({ view }: { view?: string }) {
    useHarnessCommands(shell, 'shell');
    return view ? createElement(Handler, { key: view, view }) : null;
  }
  const original = JSON.stringify({ seq: 30, do: action });
  disk.body = original;
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(createElement(Shell)); });
  try {
    await tick();
    expect(shell).toHaveBeenCalledTimes(1);
    await act(async () => tree.update(createElement(Shell, { view: 'one' })));
    await tick();
    expect(seen.mock.calls).toEqual([['one', 30]]);
    await act(async () => tree.update(createElement(Shell, { view: 'two' })));
    await tick();
    expect(seen.mock.calls).toEqual([['one', 30]]);
    expect(disk.body).toBe(original);
    disk.body = JSON.stringify({ seq: 31, do: action });
    await tick();
    expect(seen.mock.calls).toEqual([['one', 30], ['two', 31]]);
    expect(shell).toHaveBeenCalledTimes(2);
  } finally { await act(async () => tree.unmount()); }
  expect(vi.getTimerCount()).toBe(0);
});

it('delivers a new illustration measurement after ready and does not replay it in the next viewer (#575)', async () => {
  vi.resetModules();
  vi.doMock('../../src/debug/mode', () => ({ DEBUG_MODE: true }));
  const { IllustrationView } = await import('../../src/app/illustration-view');
  const injectJavaScript = vi.fn();
  const viewer = (key: string) => createElement(IllustrationView, {
    key, image: { page: 'file:///test.html', root: 'file:///', src: 'file:///ink.svg', background: '#ffffff' },
    onClose() {},
  });
  const tick = () => act(async () => { vi.advanceTimersByTime(750); });
  const ready = () => act(async () => {
    tree.root.find(node => String(node.type) === 'WebView').props.onMessage({ nativeEvent: { data: 'ready' } });
  });
  disk.body = '{"seq":17,"do":"illustrationstate"}';
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(viewer('first'), { createNodeMock: () => ({ injectJavaScript }) });
  });
  try {
    await tick();
    expect(injectJavaScript).not.toHaveBeenCalled();
    await ready();
    await tick();
    expect(injectJavaScript).toHaveBeenCalledTimes(1);
    expect(injectJavaScript.mock.calls[0][0]).toContain('window.visualViewport');
    await act(async () => tree.update(viewer('next')));
    await tick();
    await ready();
    await tick();
    expect(injectJavaScript).toHaveBeenCalledTimes(1);
    disk.body = '{"seq":18,"do":"illustrationstate"}';
    await tick();
    expect(injectJavaScript).toHaveBeenCalledTimes(2);
  } finally { await act(async () => tree.unmount()); }
});

it('a newer command supersedes a pending page probe without waiting for the page (#575)', async () => {
  vi.resetModules();
  vi.doMock('../../src/debug/mode', () => ({ DEBUG_MODE: true }));
  const { useHarnessCommands } = await import('../../src/app/walkthrough-harness');
  const run = vi.fn();
  let ready = false;
  function Handler() {
    useHarnessCommands(run, 'reader', command => command.do !== 'js' || ready);
    return null;
  }
  const tick = () => act(async () => { vi.advanceTimersByTime(500); });
  let tree!: ReturnType<typeof create>;
  disk.body = '{"seq":1,"do":"js"}';
  await act(async () => { tree = create(createElement(Handler)); });
  try {
    await tick();
    expect(run).not.toHaveBeenCalled();
    disk.body = '{"seq":2,"do":"pause"}';
    await tick();
    expect(run).toHaveBeenCalledExactlyOnceWith({ seq: 2, do: 'pause' });
    disk.body = '{"seq":3,"do":"js"}';
    await tick();
    expect(run).toHaveBeenCalledTimes(1);
    ready = true;
    await tick();
    expect(run.mock.calls).toEqual([[{ seq: 2, do: 'pause' }], [{ seq: 3, do: 'js' }]]);
  } finally { await act(async () => tree.unmount()); }
});

/**
 * #113: a `js` probe's answer is a message of its own, which the bridge writes
 * as a `[probe]` line, and never the player's note; and the status line says
 * whether the app is in the foreground, beside the reading.
 */
it('posts a js probe’s answer, or what it threw, as a probe message and never as a problem', async () => {
  const { probeScript } = await import('../../src/app/walkthrough-harness');
  const { PROBE_MESSAGE } = await import('../../src/renderer/messages');
  const posted: unknown[] = [];
  const window = { ReactNativeWebView: { postMessage: (text: string) => posted.push(JSON.parse(text)) } };
  expect(vm.runInNewContext(probeScript('return rendition.manager.q._q.length; // a comment ends the code'), { window, rendition: { manager: { q: { _q: [1, 2] } } } })).toBe(true);
  vm.runInNewContext(probeScript('throw new Error("no manager")'), { window });
  vm.runInNewContext(probeScript('var nothing = 1;'), { window });
  expect(posted).toEqual([
    { type: PROBE_MESSAGE, answer: '2' },
    { type: PROBE_MESSAGE, answer: 'threw Error: no manager' },
    { type: PROBE_MESSAGE, answer: 'undefined' },
  ]);
});

it('writes the app’s state right after playing= in the status line', async () => {
  const { statusLine } = await import('../../src/app/walkthrough-harness');
  const status = {
    playing: true, utterance: 467, known: 468, section: 33, rendered: { index: 33, href: 'c33.xhtml', spine: 253 },
    level: 'word' as const, seeking: false, resume: null, note: null,
  };
  expect(statusLine(status, 'background')).toBe(
    'playing=true app=background utterance=467 known=468 section=33 rendered=33/253 level=word seeking=false resume=null note=null',
  );
});

it('filters complete credentials before shortening the two status fields (#834)', async () => {
  vi.resetModules();
  vi.doMock('../../src/debug/mode', () => ({ DEBUG_MODE: true }));
  const { statusLine } = await import('../../src/app/walkthrough-harness');
  const { forbidCredential } = await import('../../src/debug/credentials');
  forbidCredential('fixture', 'synthetic-crossing-value');
  const line = statusLine({
    playing: false, utterance: 2, known: 10, section: 1, rendered: null, level: 'word', seeking: false,
    resume: 'a'.repeat(48) + 'synthetic-crossing-value', note: 'b'.repeat(488) + 'synthetic-crossing-value',
  }, 'active');
  expect(line).not.toContain('synthetic');
  expect(line.match(/\[credential\]/g)).toHaveLength(2);
});
