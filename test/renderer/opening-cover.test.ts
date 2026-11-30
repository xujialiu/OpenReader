import vm from 'node:vm';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { EPUB_GUARDS_SOURCE } from '../../src/renderer/epub-guards';

const require = createRequire(import.meta.url);
const epub = require('@epubjs-react-native/core/lib/commonjs/epubjs.js').default;

// Exercise epub.js's actual check, next-section selection and recursive fill.
// Only layout, the queue clock and loading a section into an iframe are doubled.
function reader(hasNext = true) {
  const context = vm.createContext({ module: { exports: {} }, exports: {}, require: () => ({}),
    navigator: { userAgent: '' }, document: {}, setTimeout, clearTimeout });
  context.self = context.window = context;
  vm.runInContext(epub, context);
  const rendition = context.module.exports.Rendition.prototype;
  const manager = Object.create(rendition.requireManager('continuous').prototype);
  const viewPrototype = rendition.requireView('iframe').prototype;
  const next = { index: 1, prev: () => cover.section, next: () => null };
  const cover = Object.assign(Object.create(viewPrototype), {
    section: { index: 0, prev: () => null, next: () => hasNext ? next : null },
  });
  const views = [cover];
  let height = 2200;
  const tasks: (() => unknown)[] = [];
  const container = { clientHeight: 812, get scrollHeight() { return Math.max(812, height + (views.length - 1) * 2000); } };
  Object.assign(manager, {
    settings: { axis: 'vertical', offset: 500 }, scrollTop: 0, _bounds: { height: 812 }, container,
    views: { first: () => views[0], last: () => views.at(-1) },
    q: { enqueue(fn: () => unknown) { tasks.push(() => fn.call(manager)); return Promise.resolve(); } },
    append(section: typeof next) {
      const view = { section, display: () => Promise.resolve() };
      views.push(view);
      return view;
    }, update() {},
  });
  return {
    manager, views, tasks,
    install() { vm.runInNewContext(EPUB_GUARDS_SOURCE + '\nrefillShortOpening(manager)', { manager }); },
    shrink() { height = 450; cover.emit('resized', { height, heightDelta: -1750 }); },
    async drain() { while (tasks.length) await tasks.shift()!(); },
  };
}

it.each([true, false])('can scroll beyond a cover that shrinks (shrink before installation: %s)', async (early) => {
  const page = reader();
  await page.manager.check();
  await page.drain();
  expect(page.views).toHaveLength(1);
  if (early) page.shrink();
  page.install();
  if (!early) page.shrink();
  await page.drain();
  expect(page.views.map((view) => view.section.index)).toEqual([0, 1]);
  expect(page.manager.container.scrollHeight).toBeGreaterThan(page.manager.container.clientHeight);
});

it('leaves an already scrollable opening and a one-section book alone', () => {
  const page = reader();
  page.install();
  expect(page.tasks).toHaveLength(0);
  const single = reader(false);
  single.install();
  single.shrink();
  expect(single.tasks).toHaveLength(0);
});

it('coalesces resize events and skips queued work after navigation', async () => {
  const page = reader();
  page.install();
  page.shrink();
  page.shrink();
  expect(page.tasks).toHaveLength(1);
  page.views.length = 0;
  await page.drain();
  expect(page.views).toHaveLength(0);
});
