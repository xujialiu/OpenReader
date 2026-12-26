import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import { expect, it } from 'vitest';

const require = createRequire(import.meta.url);
function bundle(build: string): string {
  const file = require.resolve('@epubjs-react-native/core/lib/' + build + '/epubjs.js');
  if (build === 'commonjs') return require(file).default;
  const source = readFileSync(file, 'utf8');
  return vm.runInNewContext(source.slice(source.indexOf('`'), source.lastIndexOf('`') + 1));
}

function resizeQueue(build: string) {
  const frames: (() => void)[] = [];
  const requestAnimationFrame = (cb: () => void) => frames.push(cb);
  const browser = { document: {}, navigator: {}, requestAnimationFrame };
  const web = vm.createContext({ ...browser, window: browser, self: browser, setTimeout, clearTimeout });
  vm.runInContext(bundle(build), web);
  const { Rendition } = web.window.ePub;
  // Start with an attached reader. Run the shipped queue, display, _display
  // and onResized. The gates represent manager.fill and a second iframe load.
  Rendition.prototype.start = () => {};
  const section = { index: 0 };
  const starts: string[] = [];
  const loads = Array.from({ length: 4 }, () => Promise.withResolvers<void>());
  const reader = new Rendition({
    opened: Promise.resolve(), locations: { length: () => 0 },
    spine: { hooks: { content: { register() {} } }, get: (target: string) => target === 'about:srcdoc' ? undefined : section },
  });
  reader.location = { start: { cfi: 'epubcfi(/6/2!/4/2)' } };
  let visible = '';
  reader.manager = { currentLocation: () => [], display: (_section: unknown, cfi: string) => {
    const load = loads[starts.length];
    starts.push(cfi);
    return load.promise;
  } };
  async function flush() {
    // Advance the queue only as far as its next unsettled display.
    do {
      frames.splice(0).forEach(frame => frame());
      await new Promise<void>(resolve => setImmediate(resolve));
    } while (frames.length);
  }
  const resize = (width: number, height: number, step: number) => {
    visible = '';
    reader.onResized({ width, height }, 'epubcfi(/6/2!/4/' + step + ')');
  };
  // In the continuous manager the iframe can be visible while the display
  // promise still waits for fill. Separate those events as the native trace does.
  const show = (index: number) => { visible = starts[index] ?? ''; };
  const finish = (index: number) => loads[index].resolve();
  const removed = (index: number) => loads[index].reject(Object.assign(new Error('removed before its display finished'), { openreaderRemoved: true }));
  return { reader, starts, flush, resize, show, finish, removed, visible: () => visible };
}

it.each(['commonjs', 'module'])('%s rendition can redisplay after overlapping resizes remove a loading view (#764)', async build => {
  const q = resizeQueue(build);
  q.resize(812, 340, 2);
  await q.flush();
  q.resize(812, 402, 4);
  await q.flush();
  expect(q.starts).toHaveLength(2);
  q.finish(0);
  await q.flush();
  q.resize(812, 340, 6);
  q.removed(1);
  await q.flush();
  q.show(2);
  q.finish(2);
  await q.flush();
  expect(q.visible()).toBe('epubcfi(/6/2!/4/6)');
  expect(q.reader.q.length()).toBe(0);
  expect(q.reader.q.running).toBeFalsy();
});

it.each(['commonjs', 'module'])('%s drains the portrait iframe callbacks before the next landscape turn (#764)', async build => {
  const q = resizeQueue(build);
  const cfi = 'epubcfi(/6/2!/4/2)';
  const iframeNavigation = () => q.reader.display('about:srcdoc').catch(() => {});

  q.resize(402, 874, 2);
  await q.flush();
  q.show(0);
  iframeNavigation();
  await q.flush();
  q.resize(402, 812, 2);
  await q.flush();
  q.show(1);
  q.finish(0); // Older display finishes after the 715-pt portrait iframe starts.
  await q.flush();
  iframeNavigation();
  iframeNavigation();
  await q.flush();
  expect(q.visible()).toBe(cfi);
  expect.soft(q.reader.q.length()).toBe(0);
  expect.soft(q.reader.q.running).toBeFalsy();

  q.resize(812, 340, 2);
  q.resize(812, 402, 2);
  q.removed(1);
  await q.flush();
  // Both landscape resizes were delivered before the next queue frame.
  q.finish(2);
  await q.flush();
  q.show(3);
  q.finish(3);
  await q.flush();
  expect(q.visible()).toBe(cfi);
  expect(q.starts).toHaveLength(4);
  expect(q.reader.q.length()).toBe(0);
  expect(q.reader.q.running).toBeFalsy();
});
