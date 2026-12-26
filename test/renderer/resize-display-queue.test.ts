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

it.each(['commonjs', 'module'])('%s rendition can redisplay after overlapping resizes remove a loading view (#764)', async build => {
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
  const loads = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
  const reader = new Rendition({
    opened: Promise.resolve(), locations: { length: () => 0 },
    spine: { hooks: { content: { register() {} } }, get: () => section },
  });
  reader.location = { start: { cfi: 'epubcfi(/6/2!/4/2)' } };
  reader.reportLocation = () => {};
  let visible = '';
  reader.manager = { display: (_section: unknown, cfi: string) => {
    const load = loads[starts.length];
    starts.push(cfi);
    return load.promise.then(() => { visible = cfi; });
  } };
  async function flush() {
    // Advance the queue only as far as its next unsettled display.
    do {
      frames.splice(0).forEach(frame => frame());
      await new Promise<void>(resolve => setImmediate(resolve));
    } while (frames.length);
  }
  const resize = (height: number, step: number) => {
    visible = '';
    reader.onResized({ width: 812, height }, 'epubcfi(/6/2!/4/' + step + ')');
  };
  resize(340, 2);
  await flush();
  resize(402, 4);
  await flush();
  expect(starts).toHaveLength(2);
  loads[0].resolve();
  await flush();
  resize(340, 6);
  loads[1].reject(Object.assign(new Error('removed before its display finished'), { openreaderRemoved: true }));
  await flush();
  loads[2].resolve();
  await flush();
  expect(visible).toBe('epubcfi(/6/2!/4/6)');
  expect(reader.q.length()).toBe(0);
  expect(reader.q.running).toBeFalsy();
});
