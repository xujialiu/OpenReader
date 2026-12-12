import { createRequire } from 'node:module';
import vm from 'node:vm';
import { expect, it } from 'vitest';
import { pin } from '../structural';
import { BROWSING_SOURCE } from '../../src/renderer/browsing';
import { highlighterSource } from '../../src/renderer/highlighter';

const require = createRequire(import.meta.url);
const epub = require('@epubjs-react-native/core/lib/commonjs/epubjs.js').default;
const program = highlighterSource();

// The bundled check, update, isVisible and iframe expand run here. Only the
// viewport, iframe load, passage of time and layout measurements are synthetic.
function reader(first = 10, count = 5, name = 'continuous') {
  const context = vm.createContext({ module: { exports: {} }, exports: {}, require: () => ({}),
    navigator: { userAgent: '' }, document: {}, setTimeout: () => 0, clearTimeout() {} });
  context.self = context.window = context;
  vm.runInContext(epub, context);
  const rendition = context.module.exports.Rendition.prototype;
  const manager = Object.create(rendition.requireManager('continuous').prototype);
  const prototype = rendition.requireView('iframe').prototype;
  const tasks: (() => Promise<unknown>)[] = [];
  const listeners: (() => void)[] = [];
  const stage = {
    clientHeight: 750, scrollTop: 0,
    get scrollHeight(): number { return views.length * 1200; },
    addEventListener(type: string, run: () => void) { if (type === 'scroll') listeners.push(run); },
  };
  let moving = false;
  const heights: number[] = [];
  const hooks: ((contents: object) => void)[] = [];
  function create(index: number) {
    const doc = { styled: false };
    const view = Object.create(prototype);
    Object.assign(view, {
      index, displayed: false, section: { index, prev: () => ({ index: index - 1 }), next: () => ({ index: index + 1 }) },
      layout: { name: 'reflowable' }, settings: { axis: 'vertical', flow: 'scrolled' },
      lockedWidth: 402, element: { offsetHeight: 1200 },
      position() {
        const top = views.indexOf(view) * 1200 - stage.scrollTop;
        return { top, bottom: top + 1200 };
      },
      display(this: typeof view) {
        this.iframe = {};
        this.contents = { document: doc, textHeight: () => doc.styled ? 1200 : 600 };
        this.expand();
        doc.styled = true;
        this.displayed = true;
        hooks.forEach(fn => fn(this.contents));
        return Promise.resolve(this);
      },
      reframe(this: typeof view, width: number, height: number) {
        this.prevBounds = { width, height };
        this._width = width;
        this._height = height;
        heights.push(height);
      },
      show() {}, hide() {},
      destroy(this: typeof view) {
        this.displayed = false;
        this.iframe = this.contents = undefined;
        this._width = this._height = null;
        doc.styled = false;
      },
    });
    return view;
  }
  const views = Array.from({ length: count }, (_, n) => create(first + n));
  for (const v of views) Object.assign(v, { displayed: true, iframe: {}, prevBounds: { width: 402, height: 1200 } });
  const bounds = { top: 0, bottom: 750, height: 750 };
  Object.assign(manager, {
    name, settings: { axis: 'vertical', offset: 500 }, container: stage, _bounds: bounds,
    scrollTop: 0, bounds: () => bounds, View: rendition.requireView('iframe'),
    views: { all: () => views, first: () => views[0], last: () => views.at(-1), indexOf: (v: unknown) => views.indexOf(v) },
    createView: (section: { index: number }) => create(section.index),
    q: { enqueue(fn: () => unknown) {
      return new Promise((resolve, reject) => {
        tasks.push(async () => { await Promise.resolve(fn.call(manager)).then(resolve, reject); });
      });
    } },
    prepend(section: { index: number }) {
      const view = this.createView(section);
      views.unshift(view);
      this.scrollTop = stage.scrollTop += 1200;
      return view;
    },
    append(section: { index: number }) {
      const view = this.createView(section);
      views.push(view);
      return view;
    },
  });
  vm.runInNewContext(BROWSING_SOURCE + '\nkeepNearbySections(manager);', {
    manager, moving: () => moving, rendition: { hooks: { content: { register: (fn: (contents: object) => void) => hooks.push(fn) } } },
  });
  return {
    manager, views, stage, tasks, heights,
    scroll(y: number) {
      moving = true;
      manager.scrollTop = stage.scrollTop = y;
      for (const run of listeners) run();
    },
    async drain() {
      for (let i = 0; tasks.length && i < 30; i++) await tasks.shift()!();
      expect(tasks).toHaveLength(0);
    },
  };
}

it('keeps two screens live in either direction and still unloads distant sections', async () => {
  const page = reader(10, 7);
  page.stage.scrollTop = 3800;
  await page.manager.update();
  await page.drain();
  expect(page.views.filter(v => v.displayed).map(v => v.index)).toEqual([11, 12, 13, 14, 15]);
});

it('restores a run of empty slots during a reverse fling before the debounced check', async () => {
  const page = reader();
  page.views.slice(0, 3).forEach(v => v.destroy());
  page.scroll(3500);
  page.scroll(2300);
  page.scroll(1300);
  expect(page.tasks).toHaveLength(1);
  await page.drain();
  expect(page.views.slice(0, 3).every(v => v.displayed)).toBe(true);
  expect(page.views[0].index).toBe(10);
  expect(page.heights).not.toContain(600);
});

it('loads the next section during a forward fling and measures its styled height immediately', async () => {
  const page = reader();
  page.scroll(4600);
  await page.drain();
  expect(page.views.at(-1)?.index).toBe(15);
  expect(page.heights.at(-1)).toBe(1200);
});

it('prepares the previous section at rest before reaching the old 500px threshold', async () => {
  const page = reader();
  page.manager.scrollTop = page.stage.scrollTop = 900;
  await page.manager.check();
  await page.drain();
  expect(page.views[0].index).toBe(9);
  expect(page.views[1].position().top).toBe(-900);
});

it('discards a pending scroll when navigation replaces the book views', async () => {
  const page = reader();
  page.scroll(4600);
  page.views.length = 0;
  await page.drain();
  expect(page.views).toHaveLength(0);
});

it('installs after the content hook and the rest guard', () => {
  pin(program, 'keepNearbySections(rendition.manager);', 'WebView installation');
  pin(program, 'rendition.hooks.content.register(sweep);', 'WebView installation');
  pin(program, 'holdStill(rendition.manager);', 'WebView installation');
  const at = program.indexOf('keepNearbySections(rendition.manager);');
  expect(program.indexOf('rendition.hooks.content.register(sweep);')).toBeLessThan(at);
  expect(program.indexOf('holdStill(rendition.manager);')).toBeLessThan(at);
});

it('leaves the hidden Download reader alone', () => {
  const page = reader(10, 5, 'default');
  page.scroll(4600);
  expect(page.tasks).toHaveLength(0);
});

it('releases distant iframes during a sustained fling without erasing their slots', async () => {
  const page = reader(10, 12);
  page.scroll(12500);
  await page.drain();
  expect(page.views[0].displayed).toBe(false);
  expect(page.views[0].index).toBe(10);
  expect(page.views[10].displayed).toBe(true);
});

it('remeasures a restored view after styling even when its old height was provisional', async () => {
  const page = reader();
  const previous = page.views[0];
  previous.prevBounds.height = 670;
  previous.destroy();
  page.scroll(1100);
  await page.drain();
  expect(page.heights).toEqual([670, 1200]);
  expect(previous.prevBounds.height).toBe(1200);
});

it('never imposes the old height after the layout width changes', async () => {
  const page = reader();
  const previous = page.views[0];
  previous.prevBounds = { width: 390, height: 980 };
  previous.destroy();
  page.scroll(1100);
  await page.drain();
  expect(page.heights).toEqual([600, 1200]);
});
