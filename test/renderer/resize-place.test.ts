import { createRequire } from 'node:module';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

import { highlighterSource } from '../../src/renderer/highlighter';
import { pin } from '../structural';
import { RESIZE_PROGRAM } from './resize-program';

const require = createRequire(import.meta.url);
const source = (require('@epubjs-react-native/core/lib/commonjs/epubjs.js') as { default: string }).default;

/** Real bundled manager.resize/currentLocation/updateLayout and Rendition's
 * location/redisplay methods. Only browser geometry/mapping and view layout
 * application are doubled. currentLocation MUST retain its layout side effect:
 * A stale last-reported location is exactly what a resize during scrolling sees. */
function page(patched: boolean, covered = 0, image = false) {
  const module = { exports: {} as { Rendition: { prototype: { requireManager(name: string): { prototype: object } } } } };
  const global: Record<string, unknown> = {
    module, exports: module.exports, require: () => function JSZip() {},
    navigator: { userAgent: '' }, document: {}, innerWidth: 800, innerHeight: 800,
    setTimeout, clearTimeout,
  };
  global.window = global;
  global.self = global;
  vm.runInNewContext(source, global);
  const proto = module.exports.Rendition.prototype;
  const Manager = proto.requireManager.call({}, 'continuous');
  let fresh = 'epubcfi(/6/8!/4/2/10:7)';
  let visible = true;
  const trace: string[] = [];
  const display = vi.fn();
  let viewport = { width: 800, height: 800 };
  const layout = { width: 800, height: 800, calculate(width: number, height: number) { this.width = width; this.height = height; } };
  const picture: { closest(): object } = { closest: () => picture };
  const rendition = Object.assign(Object.create(proto), {
    location: { start: { cfi: 'earlier-passage' } }, display,
    getContents: () => [{ sectionIndex: 3, cfiBase: '/6/8',
      cfiFromNode: (node: object) => node === picture ? 'epubcfi(illustration)' : '',
      document: {
        elementFromPoint: (x: number, y: number) => image && x === 400 && y >= covered && y < covered + 200 ? picture : null,
        defaultView: { frameElement: { getBoundingClientRect: () => ({ top: 0, bottom: 2000, width: 800 }) } },
      },
    }],
    emit: vi.fn(),
    book: {
      locations: { locationFromCfi: () => null }, pageList: { pageFromCfi: () => -1 },
      spine: { first: () => ({ index: 0 }), last: () => ({ index: 100 }) },
    },
  });
  const style = { maxHeight: '', overflowAnchor: '' };
  // The DOM can clamp scrollTop before the debounced window resize reaches epub.js.
  const height = () => Math.min(viewport.height, parseFloat(style.maxHeight) || Infinity);
  const manager = Object.assign(Object.create(Manager.prototype), {
    _stageSize: { width: 800, height: 800 },
    stage: { size: () => ({ width: viewport.width, height: height() }) },
    bounds: () => ({}), viewSettings: {}, layout, isPaginated: false, setLayout: vi.fn(),
    container: { style, getBoundingClientRect: () => ({ top: 0 }) },
    mapping: { page: (_contents: unknown, _base: string, start: number) => ({
      start: start === 54 ? 'epubcfi(visible-below-header)' : fresh, end: 'end',
    }) },
    clear() { trace.push('clear'); visible = false; },
    scrolledLocation() {
      trace.push('map visible text');
      return visible ? [{ index: 3, href: 'chapter.xhtml', pages: [4], totalPages: 20, mapping: { start: fresh, end: 'end' } }] : [];
    },
    emit(event: string, size: object, target: string) {
      if (event === 'resized') rendition.onResized(size, target);
    },
  });
  rendition.manager = manager;
  const environment = vm.createContext({
    rendition, browsing: true, state: null, resizeAnchor: null, barCovered: covered,
    lookupHeld: false, lookupSelection: null, lookupResize: null,
    report: (message: string) => { throw new Error(message); },
  });
  if (patched) vm.runInContext(RESIZE_PROGRAM, environment);
  return {
    resize: (width: number, height: number, target?: string) => {
      // A native window resize changes the container BEFORE the observer calls
      // manager.resize. A location getter that updates _stageSize masks it.
      viewport = { width, height };
      return manager.resize(width, height, target);
    },
    growAtEnd() {
      viewport = { width: 600, height: 1200 };
      // 2000px of content, previously scrolled to 1200px in an 800px viewport.
      if (2000 - height() < 1200) fresh = 'earlier-text-after-clamp';
      manager.resize();
      return { height: manager._stageSize.height, displayedHeight: height() };
    },
    nextPassage: (cfi: string) => { fresh = cfi; visible = true; },
    userBrowses: () => { environment.resizeAnchor = null; },
    loseReportedLocation: () => { rendition.location = undefined; },
    display, trace,
    location: () => rendition.location,
  };
}

describe('resize keeps the current upper passage, not the last reported one (#319)', () => {
  it('preserves the nested text step below a parent with a colon in its ID (#607)', () => {
    const p = page(true);
    p.nextPassage('epubcfi(/6/8!/4/2[part:1]/2/1:7)');
    p.resize(375, 476);
    expect(p.display).toHaveBeenCalledExactlyOnceWith('epubcfi(/6/8!/4/2/2/1:7)');
  });

  it('captures text below the visible header, not the earlier text hidden behind it', () => {
    const p = page(true, 54);
    p.resize(375, 476);
    expect(p.display).toHaveBeenCalledExactlyOnceWith('epubcfi(visible-below-header)');
  });

  it.each([0, 54])('keeps an image at the visible edge with a %i-point bar (#763)', covered => {
    const p = page(true, covered, true);
    p.nextPassage('paragraph-after-the-image');
    p.resize(375, 700);
    expect(p.display).toHaveBeenCalledExactlyOnceWith('epubcfi(illustration)');
  });

  it('maps the last screen before the taller viewport can clamp its scroll offset (#753)', () => {
    const p = page(true);
    const size = p.growAtEnd();
    expect(p.display).toHaveBeenCalledExactlyOnceWith('epubcfi(/6/8!/4/2/10:7)');
    expect(size).toEqual({ height: 1200, displayedHeight: 1200 });
  });

  it('unmodified epub.js goes back to its stale reported passage', () => {
    const p = page(false);
    p.resize(500, 800);
    expect(p.trace).toEqual(['clear']);
    expect(p.display).toHaveBeenCalledExactlyOnceWith('earlier-passage');
  });

  it('captures live text before destruction and lets the normal redisplay use it once', () => {
    const p = page(true);
    p.resize(500, 800);
    expect(p.trace).toEqual(['map visible text', 'clear']);
    expect(p.display).toHaveBeenCalledExactlyOnceWith('epubcfi(/6/8!/4/2/10:7)');
    // A subsequent user scroll, then a height-only resize, captures the new passage.
    p.userBrowses();
    p.nextPassage('epubcfi(/6/8!/4/2/18:12)');
    p.resize(500, 500);
    expect(p.display).toHaveBeenLastCalledWith('epubcfi(/6/8!/4/2/18:12)');
    expect(p.display).toHaveBeenCalledTimes(2);
  });

  it('does not recapture hidden text above the restored line during a multi-step native resize', () => {
    const p = page(true);
    p.resize(800, 790); // the first native height adjustment in the drag
    p.nextPassage('earlier-text-under-the-header'); // redraw changes raw viewport start
    p.resize(375, 476); // real width adjustment arrives later, even after frames settled
    expect(p.display.mock.calls.map(([target]) => target)).toEqual([
      'epubcfi(/6/8!/4/2/10:7)', 'epubcfi(/6/8!/4/2/10:7)',
    ]);
  });

  it('retains the last captured passage when another resize lands before views return', () => {
    const p = page(true);
    p.resize(500, 800);
    p.resize(450, 700);
    expect(p.display.mock.calls.map(([target]) => target)).toEqual([
      'epubcfi(/6/8!/4/2/10:7)', 'epubcfi(/6/8!/4/2/10:7)',
    ]);
  });

  it('recovers a displayed passage even before the first reportLocation', () => {
    const p = page(true);
    p.loseReportedLocation();
    p.resize(500, 800);
    expect(p.display).toHaveBeenCalledExactlyOnceWith('epubcfi(/6/8!/4/2/10:7)');
  });

  it('does not replace an explicit target, or redisplay an unchanged size', () => {
    const p = page(true);
    p.resize(800, 800);
    expect(p.display).not.toHaveBeenCalled();
    p.resize(500, 800, 'explicit-target');
    expect(p.display).toHaveBeenCalledExactlyOnceWith('explicit-target');
  });

  it('installs the capture without writing a Reading Position or sending a speech command', () => {
    const program = highlighterSource();
    pin(program, 'keepPlaceOnResize(rendition.manager);', 'highlighter resize install');
    const begin = program.indexOf('  function keepPlaceOnResize(manager) {');
    const body = program.slice(begin, program.indexOf('\n  }\n', begin));
    expect(body).not.toMatch(/post\(|dispatch\(|setBrowsing\(/);
  });
});
