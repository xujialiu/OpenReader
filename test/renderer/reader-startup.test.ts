import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { DOMParser, type Element as XmlElement } from '@xmldom/xmldom';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { contentsOf, type NavigationEntry } from '../../src/core/document/contents';
import { readDocumentNavigation } from '../../src/core/document/navigation';
import { bytesAsArchive } from '../../src/core/document/zip';

const require = createRequire(import.meta.url);
const LIB = dirname(require.resolve('@epubjs-react-native/core/package.json'));
const BUILDS = ['commonjs', 'module'] as const;
type Build = (typeof BUILDS)[number];
type Posted = { type: string; reason?: string; toc?: NavigationEntry[]; currentSection?: NavigationEntry | null };
type Listener = (error?: unknown) => void;

/** Both shipped template formats, evaluated without editing their program. */
function literal(build: Build, name: string): string {
  if (build === 'commonjs') return require(join(LIB, 'lib', build, name)).default;
  const source = readFileSync(join(LIB, 'lib', build, name), 'utf8');
  const from = source.indexOf('export default `') + 'export default `'.length;
  return vm.runInNewContext('`' + source.slice(from, source.lastIndexOf('`')) + '`', {
    webViewJavaScriptFunctions: require(join(LIB, 'lib/commonjs/utils/webViewInjectFunctions.js')),
  });
}
const CONTAINER = '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
const opf = (spine: string) => `<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title><dc:identifier id="id">x</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine>${spine}</spine></package>`;
const CHAPTER = '<html xmlns="http://www.w3.org/1999/xhtml"><head/><body><p>Hello.</p></body></html>';
const archive = (members: Record<string, string>) => Buffer.from(zipSync(Object.fromEntries(Object.entries({ mimetype: 'application/epub+zip', ...members }).map(([name, text]) => [name, strToU8(text)])))).toString('base64');
const DOCUMENTS = {
  valid: archive({ 'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': opf('<itemref idref="c1"/>'), 'OEBPS/ch1.xhtml': CHAPTER }),
  'missing container': archive({ 'OEBPS/ch1.xhtml': CHAPTER }),
  'missing package': archive({ 'META-INF/container.xml': CONTAINER }),
  'empty spine': archive({ 'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': opf(''), 'OEBPS/ch1.xhtml': CHAPTER }),
  'missing chapter': archive({ 'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': opf('<itemref idref="c1"/>') }),
};

function signals() {
  const listeners = new Map<string, Listener[]>();
  return {
    on(name: string, listener: Listener) { listeners.set(name, [...listeners.get(name) ?? [], listener]); },
    emit(name: string, value?: unknown) { for (const listener of listeners.get(name) ?? []) listener(value); },
  };
}
const LOCATION = { start: { cfi: 'epubcfi(/6/2!/4/2)', href: 'OEBPS/ch1.xhtml' } };
const immediate = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Real archive/container/package parsing and section loads; no WebKit layout.
 * The rendition preserves epub.js's three initial display outcomes: success,
 * rejection for no section, and displayerror with a pending display promise.
 * The bug is in the installed template consuming those outcomes, not layout. */
async function open(build: Build, file: string, packagePath?: string) {
  // The visible and offline pages sit beside the extracted publication (#397).
  const root = 'file:///cache/book/publication/';
  const members = packagePath && unzipSync(Buffer.from(file, 'base64'));
  // Let the installed loader parse the local response, including when the
  // filename alone cannot tell it that it needs a document (#1125).
  class LocalRequest {
    static DONE = 4;
    readyState = 0;
    status = 0;
    responseType = '';
    responseXML = null;
    response = '';
    uri = '';
    onreadystatechange = () => {};
    open(_method: string, uri: string) { this.uri = uri; }
    send() {
      setImmediate(() => {
        const bytes = members && this.uri.startsWith(root) && members[decodeURIComponent(this.uri.slice(root.length))];
        this.response = bytes ? Buffer.from(bytes).toString() : '';
        this.readyState = LocalRequest.DONE;
        this.onreadystatechange();
      });
    }
  }

  // Use the Reader's local origin. Node serializes the file: origin as "null".
  class ReaderURL extends URL {
    get origin() { return this.protocol === 'file:' ? 'file://' : super.origin; }
  }
  const window: Record<string, unknown> = {};
  const context = vm.createContext({
    window, self: window, navigator: { userAgent: 'node' }, console,
    document: { createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }), documentElement: { style: {} }, addEventListener() {} },
    setTimeout, clearTimeout, setImmediate, Promise, Uint8Array, ArrayBuffer, Blob, URL: ReaderURL, atob, btoa, TextDecoder, TextEncoder,
    XMLHttpRequest: LocalRequest, DOMParser, requestAnimationFrame: (run: () => void) => setTimeout(run, 0),
  });
  Object.assign(window, {
    navigator: context.navigator, document: context.document, URL: ReaderURL, Blob, setTimeout, clearTimeout,
    requestAnimationFrame: context.requestAnimationFrame, addEventListener() {}, removeEventListener() {},
    decodeURIComponent, encodeURIComponent, decodeURI, encodeURI, atob, btoa, DOMParser,
    location: { href: packagePath ? 'file:///cache/book/visible/index.html' : 'file:///index.html', origin: 'file://' },
  });
  vm.runInContext(literal(build, 'jszip.js'), context);
  window.JSZip ??= context.JSZip;
  vm.runInContext(literal(build, 'epubjs.js'), context);
  const make = window.ePub as (file: string, options: unknown) => {
    on(name: string, listener: Listener): void;
    renderTo: () => unknown;
    load: (url: string) => Promise<unknown>;
    spine: {
      spineItems: { href: string }[];
      get(target?: string | number): { index: number; cfiFromElement(el: XmlElement): string; load(request: unknown): Promise<XmlElement> } | null;
    };
  };
  const events = signals();
  let book!: ReturnType<typeof make>;
  let finished!: () => void;
  const done = new Promise<void>((resolve) => { finished = resolve; });
  const posted: Posted[] = [];
  const failures: string[] = [];
  const unhandled: unknown[] = [];
  const onUnhandled = (error: unknown) => { unhandled.push(error); finished(); };
  process.on('unhandledRejection', onUnhandled);
  const ePub = Object.assign((input: string, options: unknown) => {
    book = make(input, options);
    book.on('openFailed', () => { failures.push('openFailed'); finished(); });
    book.renderTo = () => ({
      ...events,
      themes: { default() {}, register() {}, select() {} },
      currentLocation: () => LOCATION,
      display() {
        const section = book.spine.get();
        if (!section) {
          failures.push('No Section Found');
          return Promise.reject(new Error('No Section Found'));
        }
        return new Promise<void>((resolve) => {
          section.load(book.load.bind(book)).then(() => resolve(), (error) => {
            failures.push('displayerror');
            events.emit('displayerror', error);
            finished();
            // epub.js emits the failure and leaves display() pending.
          });
        });
      },
    });
    return book;
  }, { CFI: (window.ePub as { CFI: unknown }).CFI });
  const template = literal(build, 'template.js');
  const script = template.slice(template.indexOf('<div id="viewer">')).match(/<script[^>]*>([\s\S]*?)<\/script>/)![1];
  Object.assign(window, {
    type: packagePath ? 'opf' : 'base64', book: packagePath ? root + packagePath : file,
    theme: {}, locations: [], enable_selection: true,
    ReactNativeWebView: { postMessage(message: string) {
      const event = JSON.parse(message) as Posted;
      posted.push(event);
      if (event.type === 'onReady' || event.type === 'onDisplayError') finished();
    } },
  });
  try {
    vm.runInNewContext(script, {
      window, ePub, document: { addEventListener() {}, getElementById: () => ({}) }, alert() {}, console,
      FileReader: function FileReader() {}, fetch: async () => { throw new Error('no cover'); },
      Promise, setTimeout, clearTimeout, allowPopups: false, allowScriptedContent: true,
    });
    await done;
    await immediate();
    // Run epub.js's link handler, path resolution and element lookup. Only the
    // anchor, its document and the target's position are supplied by the host.
    function followLink(href: string, id: string) {
      const api = window.ePub as {
        Contents: { prototype: object };
        CFI: new () => object;
        Rendition: { prototype: { handleLinks(contents: object): void } };
      };
      const anchor = { getAttribute: () => href, onclick: () => {} };
      const contents = Object.assign(Object.create(api.Contents.prototype), {
        epubcfi: new api.CFI(),
        content: {
          querySelectorAll: () => [anchor],
          ownerDocument: { querySelector: () => ({ getAttribute: () => packagePath ? root + 'OEBPS/ch1.xhtml' : 'file:///OEBPS/ch1.xhtml' }) },
        },
        document: { getElementById: (key: string) => key === id ? { getBoundingClientRect: () => ({ left: 0, top: 888 }) } : null },
      });
      const landing: unknown[] = [];
      api.Rendition.prototype.handleLinks.call({
        book,
        display(target: string) {
          landing.push([book.spine.get(target)?.index, contents.locationOf(target).top]);
        },
      }, contents);
      contents.linksHandler();
      anchor.onclick();
      return landing;
    }
    return { posted, failures, unhandled, book, followLink, events };
  } finally { process.off('unhandledRejection', onUnhandled); }
}

for (const build of BUILDS) describe(`the installed ${build} Reader startup (#217)`, () => {
  it.each([
    ['content.OPF', 'nav.xhtml', 'ch1.xhtml'],
    ['package', 'nav.xhtml', 'ch1.xhtml'],
    ['content.opf', 'nav.XHTML', 'ch1.xhtml'],
    ['content.opf', 'nav', 'ch1.xhtml'],
    ['content.opf', 'map.NCX', 'ch1.xhtml'],
    ['content.opf', 'map', 'ch1.xhtml'],
    ['content.opf', 'nav.xhtml', 'CH1.XHTML'],
    ['content.opf', 'nav.xhtml', 'CH1'],
    ['content.opf', 'nav.xhtml', 'Ch1.%78html'],
  ])('loads declared documents from %s, %s and %s (#1125)', async (packName, map, chapter) => {
    const ncx = map.startsWith('map');
    const type = ncx ? 'media-type="application/x-dtbncx+xml"' : 'properties="nav" media-type="application/xhtml+xml"';
    const pack = opf('<itemref idref="c1"/>').replace('ch1.xhtml', chapter)
      .replace('</manifest>', `<item id="nav" href="${map}" ${type}/></manifest>`);
    const nav = ncx
      ? `<ncx><navMap><navPoint><navLabel><text>Read</text></navLabel><content src="${chapter}#ok"/></navPoint></navMap></ncx>`
      : `<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol><li><a href="${chapter}#ok">Read</a></li></ol></nav></html>`;
    const file = archive({
      'META-INF/container.xml': CONTAINER.replace('content.opf', packName), ['OEBPS/' + packName]: pack,
      ['OEBPS/' + map]: nav, ['OEBPS/' + decodeURIComponent(chapter)]: CHAPTER.replace('<p>', '<p id="ok">'),
    });
    const { chapters } = readDocumentNavigation(bytesAsArchive(Buffer.from(file, 'base64')));
    expect(chapters[0]).toMatchObject({ title: 'Read', section: 0, fragment: 'ok' });
    for (const path of ['OEBPS/' + packName, undefined]) {
      const { book, posted, unhandled } = await open(build, file, path);
      expect(posted.filter(e => e.type === 'onReady' || e.type === 'onDisplayError').map(e => e.type)).toEqual(['onReady']);
      expect(unhandled).toEqual([]);
      const toc = posted.find(event => event.type === 'onNavigationLoaded')!.toc!;
      const spine = Array.from(book.spine.spineItems, item => item.href);
      expect(contentsOf(toc, spine).rows[0]).toMatchObject({ label: 'Read', target: 0, fragment: 'ok' });
      const section = await book.spine.get(chapter + '#ok')!.load(book.load.bind(book));
      expect(section?.ownerDocument?.getElementById('ok')?.textContent).toBe('Hello.');
    }
  });

  it.each([
    ['missing label', '<navPoint><content src="ch1.xhtml#start"/></navPoint>'],
    ['missing target', '<navPoint><navLabel><text>Intro</text></navLabel></navPoint>'],
    ['NCX heading', '<navPoint><navPoint><navLabel><text>Child</text></navLabel><content src="ch1.xhtml#ok"/></navPoint></navPoint>'],
    ['nav heading', '<li><ol><li><a href="ch1.xhtml#ok">Child</a></li></ol></li>'],
  ])('keeps readable chapters alongside an incomplete entry with %s (#1123)', async (_scenario, entry) => {
    const ncx = entry.startsWith('<navPoint>');
    const item = ncx ? 'href="map.ncx" media-type="application/x-dtbncx+xml"'
      : 'href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"';
    const pack = opf('<itemref idref="c1"/>').replace('</manifest>', `<item id="map" ${item}/></manifest>`)
      .replace('<spine>', ncx ? '<spine toc="map">' : '<spine>');
    const file = archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack, 'OEBPS/ch1.xhtml': CHAPTER,
      'OEBPS/map.ncx': `<ncx><navMap>${entry}<navPoint><navLabel><text>Last</text></navLabel>` +
        '<content src="ch1.xhtml#last"/></navPoint></navMap></ncx>',
      'OEBPS/nav.xhtml': `<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol>${entry}` +
        '<li><a href="ch1.xhtml#last">Last</a></li></ol></nav></html>',
    });
    const { chapters } = readDocumentNavigation(bytesAsArchive(Buffer.from(file, 'base64')));
    expect(chapters.at(-1)).toMatchObject({ title: 'Last', section: 0, fragment: 'last' });
    for (const path of ['OEBPS/content.opf', undefined]) {
      const { book, posted, unhandled } = await open(build, file, path);
      expect(posted.filter(event => event.type === 'onReady' || event.type === 'onDisplayError').map(e => e.type)).toEqual(['onReady']);
      expect(unhandled).toEqual([]);
      const toc = posted.find(event => event.type === 'onNavigationLoaded')!.toc!;
      const { rows } = contentsOf(toc, Array.from(book.spine.spineItems, item => item.href));
      // Contents leaves a missing label empty. Download uses its own fallback.
      expect(rows.map(row => [row.label, row.target, row.fragment, row.depth])).toEqual(
        chapters.map(c => [c.title === 'Untitled chapter' ? '' : c.title, c.section, c.fragment, c.depth]));
    }
  });

  it.each([
    ['missing href', '<item id="first" media-type="application/x-dtbncx+xml"/>', 'application/x-dtbncx+xml', 'Map'],
    ['blank NCX', '<item id="first" href="   " media-type="application/x-dtbncx+xml"/>', 'application/xml', 'Map'],
    ['literal ID', '', 'application/xml', 'Map'],
    ['no map', '<item id="first" href="   " media-type="application/x-dtbncx+xml"/>', '', ''],
    ['nav first', '<item id="nav" href="nav.xhtml" properties="svg nav" media-type="application/xhtml+xml"/>', 'application/x-dtbncx+xml', 'Nav'],
  ])('uses the same navigation source as Download with %s (#1122)', async (_scenario, first, type, title) => {
    const map = type ? `<item id="map.ncx" href="map.ncx" media-type="${type}"/>` : '';
    const pack = opf('<itemref idref="c1"/>').replace('</manifest>', first + map + '</manifest>')
      .replace('<spine>', '<spine toc="map.ncx">');
    const file = archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack, 'OEBPS/ch1.xhtml': CHAPTER,
      'OEBPS/map.ncx': '<ncx><navMap><navPoint><navLabel><text>Map</text></navLabel>' +
        '<content src="ch1.xhtml#ok"/></navPoint></navMap></ncx>',
      'OEBPS/nav.xhtml': '<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol>' +
        '<li><a href="ch1.xhtml#ok">Nav</a></li></ol></nav></html>',
    });
    const { chapters } = readDocumentNavigation(bytesAsArchive(Buffer.from(file, 'base64')));
    const expected = chapters.map(c => [c.title, c.section, c.fragment]);
    expect(expected).toEqual(title ? [[title, 0, 'ok']] : []);
    for (const path of ['OEBPS/content.opf', undefined]) {
      const { book, posted, unhandled } = await open(build, file, path);
      const toc = posted.find(event => event.type === 'onNavigationLoaded')?.toc;
      expect.soft(posted.filter(event => event.type === 'onReady')).toHaveLength(1);
      expect.soft(unhandled).toEqual([]);
      const spine = Array.from(book.spine.spineItems, item => item.href);
      expect.soft(toc && contentsOf(toc, spine).rows.map(row => [row.label, row.target, row.fragment])).toEqual(expected);
    }
  });

  it.each([
    [' sub/ ', ' ch1.xhtml#x%20 ', 1],
    ['sub/guide.xhtml', 'ch1.xhtml#x%20', 1],
    ['sub/ch1.xhtml', ' #x%20 ', 1],
    ['sub/.', 'ch1.xhtml#x%20', 1],
    ['', 'sub/ch1.xhtml#x%20', 1],
    ['https://example.org/', 'ch1.xhtml', null],
    ['bad%/', 'ch1.xhtml', null],
    ['../../', 'ch1.xhtml', null],
  ])('keeps Contents aligned with Download for base %j and link %j (#842)', async (base, href, target) => {
    const pack = opf('<itemref idref="c1"/><itemref idref="c2"/>').replace('version="2.0"', 'version="3.0"')
      .replace('</manifest>', '<item id="c2" href="sub/ch1.xhtml" media-type="application/xhtml+xml"/>' +
        '<item id="nav" href="toc.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest>');
    const nav = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
      <head><base target="_self"/><base href="${base}"/><base href="ignore/"/></head>
      <body><nav epub:type="toc"><ol><li><a href="${href}">Ch<em>apter<br/><img alt="2" src="n.png"/></em></a></li></ol></nav></body></html>`;
    const file = archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack,
      'OEBPS/toc.xhtml': nav, 'OEBPS/ch1.xhtml': CHAPTER, 'OEBPS/sub/ch1.xhtml': CHAPTER,
    });
    const { book, posted } = await open(build, file);
    const toc = posted.find(event => event.type === 'onNavigationLoaded')!.toc!;
    const { rows } = contentsOf(toc, Array.from(book.spine.spineItems, item => item.href));
    const { chapters } = readDocumentNavigation(bytesAsArchive(Buffer.from(file, 'base64')));
    expect(chapters[0]).toMatchObject({ title: 'Chapter 2', section: target, fragment: target === null ? '' : 'x ' });
    expect(rows[0]).toMatchObject({ target, label: chapters[0].title, fragment: chapters[0].fragment });
  });

  it.each([
    ['epub', 'toc'], ['epub', ' toc '], ['epub', 'toc frontmatter'], ['ops', 'frontmatter&#x9;toc'],
  ])('recognizes toc in %s:type="%s" without matching a longer token (#1015)', async (prefix, type) => {
    const pack = opf('<itemref idref="c1"/>').replace('version="2.0"', 'version="3.0"')
      .replace('</manifest>', '<item id="nav" href="toc.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest>');
    const nav = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:${prefix}="http://www.idpf.org/2007/ops"><body>
      <nav ${prefix}:type="other:toc"><ol><li><a href="ch1.xhtml">Other</a></li></ol></nav>
      <nav ${prefix}:type="${type}"><ol><li><a href="ch1.xhtml#ok">Here</a></li></ol></nav></body></html>`;
    const file = archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack, 'OEBPS/toc.xhtml': nav, 'OEBPS/ch1.xhtml': CHAPTER,
    });
    const { book, posted } = await open(build, file);
    const toc = posted.find(event => event.type === 'onNavigationLoaded')!.toc!;
    const { rows } = contentsOf(toc, Array.from(book.spine.spineItems, item => item.href));
    const { chapters } = readDocumentNavigation(bytesAsArchive(Buffer.from(file, 'base64')));
    expect(chapters.map(c => [c.title, c.section, c.fragment])).toEqual([['Here', 0, 'ok']]);
    expect(rows.map(r => [r.label, r.target, r.fragment])).toEqual([['Here', 0, 'ok']]);
  });

  it.each([
    ['nav.xhtml', '', '/OPS/a.xhtml#ok', 0],
    ['nav.xhtml', '', '/a.xhtml#ok', null],
    ['nav.xhtml', '', '/%4fPS/Other/a.xhtml#%6fk', 1],
    ['nav.xhtml', '/OPS/Other/', 'a.xhtml#ok', 1],
    ['nav.xhtml', '/OPS/Other/a.xhtml', '#ok', 1],
    ['Nav/toc.ncx', '', '/OPS/Other/a.xhtml#ok', 1],
    ['nav.xhtml', '', '../OPS/a.xhtml#ok', 0],
    ['Nav/toc.xhtml', '', '../../OPS/Other/a.xhtml#ok', 1],
    ['nav.xhtml', '', '%2e%2E/%4FPS/%61.xhtml#%6Fk', 0],
    ['nav.xhtml', '../OPS/', 'a.xhtml#ok', 0],
    ['nav.xhtml', '../OPS/a.xhtml', '#ok', 0],
    ['toc.ncx', '', '../OPS/a.xhtml#ok', 0],
    ['Nav/toc.ncx', '', '../../OPS/a.xhtml#ok', 0],
    ['nav.xhtml', '', '../Other/a.xhtml#ok', null],
    ['nav.xhtml', '', '../../OPS/a.xhtml#ok', null],
    ['nav.xhtml', '', '../OPS/a.xhtml/folder/..#ok', null],
    ['nav.xhtml', '', '../OPS/Other%2Fa.xhtml#ok', null],
    ['nav.xhtml', '', 'Other//../a.xhtml#ok', 1],
  ] as const)('resolves %s with base %j and link %j against the actual package directory (#1019)', async (source, base, href, target) => {
    const ncx = source.endsWith('.ncx');
    const type = ncx ? 'media-type="application/x-dtbncx+xml"' : 'properties="nav" media-type="application/xhtml+xml"';
    const pack = opf('<itemref idref="c1"/><itemref idref="c2"/>')
      .replace('ch1.xhtml', 'a.xhtml').replace('version="2.0"', ncx ? 'version="2.0"' : 'version="3.0"')
      .replace('</manifest>', '<item id="c2" href="Other/a.xhtml" media-type="application/xhtml+xml"/>' +
        `<item id="nav" href="${source}" ${type}/></manifest>`).replace('<spine>', ncx ? '<spine toc="nav">' : '<spine>');
    const nav = ncx
      ? `<ncx><navMap><navPoint><navLabel><text>Here</text></navLabel><content src="${href}"/></navPoint></navMap></ncx>`
      : `<html xmlns:epub="http://www.idpf.org/2007/ops"><head><base href="${base}"/></head><body>
           <nav epub:type="toc"><ol><li><a href="${href}">Here</a></li></ol></nav></body></html>`;
    const file = archive({
      'META-INF/container.xml': CONTAINER.replace('OEBPS', 'OPS'), 'OPS/content.opf': pack, [`OPS/${source}`]: nav,
      'OPS/a.xhtml': CHAPTER.replace('<p>Hello.', '<p id="ok">One'),
      'OPS/Other/a.xhtml': CHAPTER.replace('<p>Hello.', '<p id="ok">Two'),
    });
    const { book, posted } = await open(build, file);
    const toc = posted.find(event => event.type === 'onNavigationLoaded')!.toc!;
    const spine = Array.from(book.spine.spineItems, item => item.href);
    const { rows } = contentsOf(toc, spine);
    const { chapters } = readDocumentNavigation(bytesAsArchive(Buffer.from(file, 'base64')));
    expect(chapters[0]).toMatchObject({ section: target, fragment: 'ok' });
    expect(rows[0]).toMatchObject({ target, fragment: 'ok' });
    if (target !== null) {
      const section = book.spine.get(spine[target] + '#' + rows[0].fragment)!;
      const chapter = await section.load(book.load.bind(book));
      expect(chapter.ownerDocument!.getElementById('ok')?.textContent).toBe(target === 0 ? 'One' : 'Two');
    }
  });

  it.each([
    ['toc.xhtml', 'sub/ch1.xhtml', '/ch1.xhtml'],
    ['toc.xhtml', '/OEBPS/sub/ch1.xhtml', '../ch1.xhtml'],
    ['/OEBPS/toc.xhtml', 'sub/ch1.xhtml', '../ch1.xhtml'],
  ])('distinguishes the extracted EPUB root from the package for %s, %s and %s (#1078)', async (tocPath, manifest, rootHref) => {
    const pack = opf('<itemref idref="c1"/><itemref idref="c2"/><itemref idref="c3"/>').replace('version="2.0"', 'version="3.0"')
      .replace('</manifest>', `<item id="c2" href="${rootHref}" media-type="application/xhtml+xml"/>` +
        `<item id="c3" href="${manifest}" media-type="application/xhtml+xml"/>` +
        `<item id="nav" href="${tocPath}" properties="nav" media-type="application/xhtml+xml"/></manifest>`);
    const links = ['ch1.xhtml', '/ch1.xhtml', '/OEBPS/sub/ch1.xhtml', 'sub/ch1.xhtml', '/sub/ch1.xhtml', '/OEBPS/ch1.xhtml?q'];
    const nav = '<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol>' +
      links.map(href => `<li><a href="${href}#ok">Here</a></li>`).join('') + '</ol></nav></html>';
    const file = archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack, 'OEBPS/toc.xhtml': nav,
      'OEBPS/ch1.xhtml': CHAPTER, 'ch1.xhtml': CHAPTER, 'OEBPS/sub/ch1.xhtml': CHAPTER.replace('<p>Hello.', '<p id="ok">Sub'),
    });
    const { book, posted, followLink } = await open(build, file, 'OEBPS/content.opf');
    expect(posted.some(event => event.type === 'onReady')).toBe(true);
    const toc = posted.find(event => event.type === 'onNavigationLoaded')!.toc!;
    const { rows } = contentsOf(toc, Array.from(book.spine.spineItems, item => item.href));
    const { chapters, sections } = readDocumentNavigation(bytesAsArchive(Buffer.from(file, 'base64')));
    expect(chapters.slice(0, -1).map(c => c.section)).toEqual([0, 1, 2, 2, null]);
    expect(rows.map(row => row.target)).toEqual([0, 1, 2, 2, null, null]);
    expect(followLink('/OEBPS/sub/ch1.xhtml#ok', 'ok')).toEqual([[2, 888]]);
    expect(followLink('/ch1.xhtml#ok', 'ok')).toEqual([[1, 888]]);
    const section = book.spine.get(sections[2]!.href + '#ok')!;
    const chapter = await section.load(book.load.bind(book));
    expect(chapter.ownerDocument!.getElementById('ok')?.textContent).toBe('Sub');
  });

  it.each([
    ['Text/ch1.xhtml', 'other/Text/ch1.xhtml#ok'],
    ['Text/ch1.xhtml', '/OEBPS/other/Text/ch1.xhtml#ok'],
    ['Text/ch1.xhtml', 'Text/ch1.xhtml?q#ok'],
    ['ch1.xhtml', 'ch1.xhtml#later'],
    ['Text/ch1.xhtml', 'Text/ch1.xhtml#missing'],
  ])('continues reporting the location in %s with a Contents link to %s (#1114)', async (current, link) => {
    const pack = opf('<itemref idref="c1"/><itemref idref="c2"/>').replace('version="2.0"', 'version="3.0"')
      .replace('ch1.xhtml', current).replace('</manifest>', '<item id="c2" href="other/Text/ch1.xhtml" media-type="application/xhtml+xml"/>' +
        '<item id="nav" href="toc.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest>');
    const nav = '<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol>' +
      `<li><a href="${current}#%6fk">Here</a></li><li><a href="${link}">Other</a></li></ol></nav></html>`;
    const file = archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack, 'OEBPS/toc.xhtml': nav,
      ['OEBPS/' + current]: CHAPTER.replace('<p>Hello.</p>', '<p id="ok">First</p><p id="now">Here</p><p id="later">Later</p>'),
      'OEBPS/other/Text/ch1.xhtml': CHAPTER,
    });
    const { book, posted, events } = await open(build, file, 'OEBPS/content.opf');
    const section = book.spine.get(0)!;
    const chapter = await section.load(book.load.bind(book));
    const cfi = section.cfiFromElement(chapter.ownerDocument!.getElementById('now')!);
    let sweeps = 0;
    events.on('relocated', () => { sweeps++; });
    events.emit('relocated', { start: { index: 0, href: current, cfi } });
    expect(sweeps).toBe(1);
    expect(posted.find(event => event.type === 'onLocationChange')?.currentSection?.label).toBe('Here');
  });

  it.each(['../OPS/a.xhtml', '../OPS/%61.xhtml', './../OPS/a.xhtml'])(
    'keeps the original spine spelling %s when the manifest itself re-enters the package (#1019)', async href => {
      const pack = opf('<itemref idref="c1"/>').replace('version="2.0"', 'version="3.0"').replace('ch1.xhtml', href)
        .replace('</manifest>', '<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest>');
      const nav = '<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol>' +
        ['a.xhtml', '../OPS/a.xhtml', '../OPS/%61.xhtml'].map(path => `<li><a href="${path}#ok">Here</a></li>`).join('') +
        '</ol></nav></html>';
      const file = archive({
        'META-INF/container.xml': CONTAINER.replace('OEBPS', 'OPS'), 'OPS/content.opf': pack, 'OPS/nav.xhtml': nav,
        'OPS/a.xhtml': CHAPTER.replace('<p>Hello.', '<p id="ok">One'),
      });
      const { book, posted } = await open(build, file);
      const toc = posted.find(event => event.type === 'onNavigationLoaded')!.toc!;
      const spine = Array.from(book.spine.spineItems, item => item.href);
      expect(spine).toEqual([href]);
      expect(contentsOf(toc, spine).rows.map(row => row.target)).toEqual([0, 0, 0]);
      expect(book.spine.get(href + '#ok')?.index).toBe(0);
    });

  it('loads padded manifest and navigation paths while keeping encoded spaces (#842)', async () => {
    const pack = opf('<itemref idref="c1"/>').replace('version="2.0"', 'version="3.0"')
      .replace('href="ch1.xhtml"', 'href=" Ch%201.xhtml "')
      .replace('</manifest>', '<item id="nav" href=" toc.xhtml " properties="nav" media-type="application/xhtml+xml"/></manifest>');
    const nav = '<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol><li><a href=" Ch%201.xhtml ">One</a></li></ol></nav></html>';
    const file = archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack,
      'OEBPS/toc.xhtml': nav, 'OEBPS/Ch 1.xhtml': CHAPTER,
    });
    const { book, posted } = await open(build, file);
    const toc = posted.find(event => event.type === 'onNavigationLoaded')?.toc;
    expect(toc).toBeDefined();
    const { sections } = readDocumentNavigation(bytesAsArchive(Buffer.from(file, 'base64')));
    expect(book.spine.get(sections[0]!.href)?.index).toBe(0);
    expect(contentsOf(toc!, Array.from(book.spine.spineItems, item => item.href)).rows[0]).toMatchObject({ label: 'One', target: 0 });
  });

  it('keeps the same image alternatives, chapter names and places as the archive in Contents (#503)', async () => {
    const pack = opf('<itemref idref="c1"/>').replace('version="2.0"', 'version="3.0"')
      .replace('</manifest>', '<item id="nav" href="toc.xhtml" properties="nav" media-type="application/xhtml+xml"/>' +
        '<item id="art" href="art.svg" media-type="image/svg+xml"/></manifest>');
    const nav = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">' +
      '<head><title>Guide</title></head><body><nav epub:type="toc"><ol>' +
      '<li><span><img src="art.svg" alt="Volume One"/></span><ol>' +
      '<li><a href="ch1.xhtml"><img src="art.svg" alt="Chapter 1"/></a></li>' +
      '<li><a href="ch1.xhtml#two">Chapter <em><img src="art.svg" alt="2"/></em>' +
      '<img src="art.svg" alt="" title="Rule"/>   &amp; more</a></li></ol></li>' +
      '<li><a href="ch1.xhtml#three" title="Third"><img src="art.svg" alt=""/></a></li>' +
      '<li><a href="ch1.xhtml#four" title="Tooltip">Fourth</a></li></ol></nav></body></html>';
    const file = archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack, 'OEBPS/toc.xhtml': nav,
      'OEBPS/art.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><title>Art</title></svg>',
      'OEBPS/ch1.xhtml': CHAPTER.replace('<p>Hello.</p>', '<p>First</p><p id="two">Second</p><p id="three">Third</p><p id="four">Fourth</p>'),
    });
    const { book, posted } = await open(build, file);
    expect(posted.some(event => event.type === 'onReady')).toBe(true);
    const toc = posted.find(event => event.type === 'onNavigationLoaded')!.toc!;
    const { rows } = contentsOf(toc, Array.from(book.spine.spineItems, item => item.href));
    const { chapters } = readDocumentNavigation(bytesAsArchive(Buffer.from(file, 'base64')));
    expect(chapters.map(c => c.title)).toEqual(['Volume One', 'Chapter 1', 'Chapter 2 & more', 'Third', 'Fourth']);
    expect(rows.map(r => [r.label, r.depth, r.target, r.fragment]))
      .toEqual(chapters.map(c => [c.title, c.depth, c.section, c.fragment]));
  });

  it.each([
    ['caf%C3%A9.xhtml', 'caf%25C3%25A9.xhtml'],
    ['caf%25C3%25A9.xhtml', 'caf%C3%A9.xhtml'],
  ])('opens each heading when the exact hrefs %s and %s overlap encoding aliases (#529)', async (first, second) => {
    const pack = opf('<itemref idref="c1"/><itemref idref="c2"/>')
      .replace('version="2.0"', 'version="3.0"').replace('ch1.xhtml', first)
      .replace('</manifest>', `<item id="c2" href="${second}" media-type="application/xhtml+xml"/>` +
        '<item id="nav" href="toc.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest>');
    const nav = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">' +
      '<head><title>Guide</title></head><body><nav epub:type="toc"><ol>' +
      `<li><a href="${first}#a">First</a></li><li><a href="${second}#a">Second</a></li>` +
      '</ol></nav></body></html>';
    const { book, posted, followLink } = await open(build, archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack, 'OEBPS/toc.xhtml': nav,
      ['OEBPS/' + decodeURIComponent(first)]: CHAPTER.replace('<p>Hello.</p>', '<h1 id="a">First</h1>'),
      ['OEBPS/' + decodeURIComponent(second)]: CHAPTER.replace('<p>Hello.</p>', '<h1 id="a">Second</h1>'),
    }));
    expect(posted.some(event => event.type === 'onReady')).toBe(true);
    const toc = posted.find(event => event.type === 'onNavigationLoaded')!.toc!;
    const spine = Array.from(book.spine.spineItems, item => item.href);
    const { rows } = contentsOf(toc, spine);
    expect(rows.map(row => row.target)).toEqual([0, 1]);
    // The bridge sends the manifest href plus the decoded fragment (#307).
    const destinations = [];
    for (const row of rows) {
      const section = book.spine.get(spine[row.target!] + '#' + row.fragment)!;
      const chapter = await section.load(book.load.bind(book));
      destinations.push([section.index, chapter.ownerDocument!.getElementById(row.fragment)?.textContent]);
    }
    expect(destinations).toEqual([[0, 'First'], [1, 'Second']]);
    expect(followLink('caf%c3%a9.xhtml#a', 'a')).toEqual([[spine.indexOf('caf%C3%A9.xhtml'), 888]]);
    expect(followLink('caf%25C3%25A9.xhtml#a', 'a')).toEqual([[spine.indexOf('caf%25C3%25A9.xhtml'), 888]]);
    expect(book.spine.get('café.xhtml#a')?.index).toBe(spine.indexOf('caf%C3%A9.xhtml'));
    expect(book.spine.get('caf%2525C3%2525A9.xhtml#a')?.index).toBe(spine.indexOf('caf%25C3%25A9.xhtml'));
    expect(book.spine.get('missing.xhtml#a')).toBeNull();
  });
  it.each([
    ['note', 'note'], ['注释', '注释'], ['caf%C3%A9', 'café'], ['caf%25C3%25A9', 'caf%C3%A9'], ['50%', '50%'],
  ])('follows a text link to the exact ID for #%s (#963)', async (hash, id) => {
    const { followLink } = await open(build, DOCUMENTS.valid);
    expect(followLink('ch1.xhtml#' + hash, id)).toEqual([[0, 888]]);
  });

  it.each([
    ['./ch1.xhtml', 'ch1.xhtml'], ['ch1.xhtml', 'ch%31.xhtml'], ['caf%C3%A9.xhtml', 'caf%c3%a9.xhtml'],
  ])('follows a text link when the manifest names %s and the link names %s (#968)', async (manifest, link) => {
    const pack = opf('<itemref idref="c1"/>').replace('ch1.xhtml', manifest);
    const { followLink, posted } = await open(build, archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack,
      ['OEBPS/' + decodeURIComponent(manifest.replace('./', ''))]: CHAPTER,
    }));
    expect(posted.some(event => event.type === 'onReady')).toBe(true);
    expect(followLink(link + '#note', 'note')).toEqual([[0, 888]]);
  });

  it('opens the first repeated section when Contents targets a heading (#529)', async () => {
    const pack = opf('<itemref idref="c1"/><itemref idref="c1"/>').replace('version="2.0"', 'version="3.0"')
      .replace('</manifest>', '<item id="nav" href="toc.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest>');
    const { book, posted } = await open(build, archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack,
      'OEBPS/toc.xhtml': '<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="toc"><ol><li><a href="ch1.xhtml#a">First</a></li></ol></nav></html>',
      'OEBPS/ch1.xhtml': CHAPTER.replace('<p>', '<p id="a">'),
    }));
    const toc = posted.find(event => event.type === 'onNavigationLoaded')!.toc!;
    const spine = Array.from(book.spine.spineItems, item => item.href);
    const [row] = contentsOf(toc, spine).rows;
    expect(row.target).toBe(0);
    expect(book.spine.get(spine[row.target!] + '#' + row.fragment)?.index).toBe(row.target);
    expect(book.spine.get(1)?.index).toBe(1);
  });

  it.each([
    '', '<item id="gap" media-type="application/xhtml+xml"/>',
    ...['bad%.xhtml', 'https://example.org/chapter.xhtml', 'part/', 'part/%2e.', 'sub%2Fchapter.xhtml', '#frag', '  ']
      .map(href => `<item id="gap" href="${href}" media-type="application/xhtml+xml"/>`),
  ])('can start Download preparation when the first spine slot has no file (#234): %j', async (manifestItem) => {
    const pack = opf('<itemref idref="gap"/><itemref idref="c1"/>').replace('</manifest>', manifestItem + '</manifest>');
    const result = await open(build, archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack, 'OEBPS/ch1.xhtml': CHAPTER,
    }));
    expect(result.failures).toEqual([]);
    expect(result.posted.find(event => event.type === 'onDisplayError')?.reason).toBeUndefined();
    expect(result.posted.some(event => event.type === 'onReady')).toBe(true);
    expect(result.book.spine.get()?.index).toBe(1);
    expect(result.book.spine.get('ch1.xhtml')?.index).toBe(1);
  });
  it.each([
    ['guide.xhtml', true], ['Nav/Guides/guide.xhtml', true], ['Nav/Guides/guide.xhtml', false],
  ] as const)('resolves a heading in %s with navigation in spine = %s (#471)', async (source, inSpine) => {
    const spine = ['ch1.xhtml', 'Other/guide.xhtml', ...(inSpine ? [source] : [])];
    const pack = opf('<itemref idref="c1"/><itemref idref="other"/>' + (inSpine ? '<itemref idref="nav"/>' : ''))
      .replace('version="2.0"', 'version="3.0"')
      .replace('</manifest>', '<item id="other" href="Other/guide.xhtml" media-type="application/xhtml+xml"/>' +
        `<item id="nav" href="${source}" properties="nav" media-type="application/xhtml+xml"/></manifest>`);
    const nav = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">' +
      '<head><title>Guide</title></head><body><nav epub:type="toc"><ol>' +
      '<li><a href="#first">First</a></li><li><a href="./#first">Directory</a></li>' +
      '</ol></nav><h1 id="first">First</h1></body></html>';
    const result = await open(build, archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack, 'OEBPS/ch1.xhtml': CHAPTER,
      'OEBPS/Other/guide.xhtml': CHAPTER, [`OEBPS/${source}`]: nav,
    }));
    expect(result.posted.some(event => event.type === 'onReady')).toBe(true);
    const toc = result.posted.find(event => event.type === 'onNavigationLoaded')!.toc!;
    const contents = contentsOf(toc, spine);
    expect(contents.rows.map(row => [row.label, row.target, row.fragment])).toEqual([
      ['First', inSpine ? 2 : null, 'first'], ['Directory', null, 'first'],
    ]);
  });
  it.each(['', '  '])('resolves NCX chapter links from the navigation file directory with padding %j (#407, #842)', async padding => {
    const spine = ['ch1.xhtml', 'Nav/ch1.xhtml'];
    const pack = opf('<itemref idref="c1"/><itemref idref="c2"/>')
      .replace('</manifest>', '<item id="c2" href="Nav/ch1.xhtml" media-type="application/xhtml+xml"/>' +
        '<item id="toc" href="Nav/toc.ncx" media-type="application/x-dtbncx+xml"/></manifest>')
      .replace('<spine>', '<spine toc="toc">');
    const point = (name: string, href: string) =>
      `<navPoint id="${name}"><navLabel><text>${name}</text></navLabel><content src="${padding}${href}${padding}"/></navPoint>`;
    const result = await open(build, archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack,
      'OEBPS/Nav/toc.ncx': '<ncx><navMap>' + point('First', '../ch1.xhtml#start') +
        point('Second', 'ch1.xhtml#end') + '</navMap></ncx>',
      'OEBPS/ch1.xhtml': CHAPTER, 'OEBPS/Nav/ch1.xhtml': CHAPTER,
    }));
    const toc = result.posted.find(event => event.type === 'onNavigationLoaded')?.toc;
    expect(contentsOf(toc!, spine).rows.map(row => [row.label, row.target, row.fragment])).toEqual([
      ['First', 0, 'start'], ['Second', 1, 'end'],
    ]);
  });
  it('keeps chapters under the correct NCX parent when IDs repeat (#200)', async () => {
    const point = (id: string, name: string, children = '') =>
      `<navPoint id="${id}"><navLabel><text>${name}</text></navLabel><content src="ch1.xhtml#${name}"/>${children}</navPoint>`;
    const ncx = '<ncx><navMap>' +
      point('same', 'Part', point('same', 'First') + point('other', 'Second')) +
      point('same', 'NextPart', point('same', 'Third')) + '</navMap></ncx>';
    const pack = opf('<itemref idref="c1"/>')
      .replace('</manifest>', '<item id="toc" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest>')
      .replace('<spine>', '<spine toc="toc">');
    const result = await open(build, archive({
      'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack,
      'OEBPS/toc.ncx': ncx, 'OEBPS/ch1.xhtml': CHAPTER,
    }));
    const toc = result.posted.find(event => event.type === 'onNavigationLoaded')?.toc;
    expect(toc).toBeDefined();
    expect(contentsOf(toc!, ['ch1.xhtml']).rows.map(row => [row.label, row.depth, row.target, row.fragment])).toEqual([
      ['Part', 0, 0, 'Part'], ['First', 1, 0, 'First'], ['Second', 1, 0, 'Second'],
      ['NextPart', 0, 0, 'NextPart'], ['Third', 1, 0, 'Third'],
    ]);
  });
  it('control: opens a valid archive and reaches ready', async () => {
    const result = await open(build, DOCUMENTS.valid);
    expect(result.posted.filter((event) => event.type === 'onReady')).toHaveLength(1);
    expect(result.posted.some((event) => event.type === 'onDisplayError')).toBe(false);
    expect(result.failures).toEqual([]);
    expect(result.unhandled).toEqual([]);
  });
  it.each([
    ['toc.xhtml', 'ZIP'], ['toc.xhtml', 'OPF'],
    ['toc.ncx', 'ZIP'], ['toc.ncx', 'OPF'],
  ] as const)('reports a missing %s once when opening %s (#1087)', async (path, mode) => {
    const ncx = path.endsWith('.ncx');
    const type = ncx ? 'media-type="application/x-dtbncx+xml"' : 'properties="nav" media-type="application/xhtml+xml"';
    const pack = opf('<itemref idref="c1"/>').replace('version="2.0"', ncx ? 'version="2.0"' : 'version="3.0"')
      .replace('</manifest>', `<item id="nav" href="${path}" ${type}/></manifest>`).replace('<spine>', ncx ? '<spine toc="nav">' : '<spine>');
    const file = archive({ 'META-INF/container.xml': CONTAINER, 'OEBPS/content.opf': pack, 'OEBPS/ch1.xhtml': CHAPTER });
    const { posted, unhandled } = await open(build, file, mode === 'OPF' ? 'OEBPS/content.opf' : undefined);
    expect(posted.map(event => event.type)).toEqual(['onStarted', 'onDisplayError']);
    expect(posted[1].reason).toContain(path);
    expect(unhandled).toEqual([]);
  });

  for (const [name, file] of Object.entries(DOCUMENTS).filter(([name]) => name !== 'valid')) {
    it(`reports ${name} once instead of waiting forever`, async () => {
      const result = await open(build, file);
      expect(result.failures).not.toEqual([]);
      const errors = result.posted.filter((event) => event.type === 'onDisplayError');
      expect(errors).toHaveLength(1);
      expect(errors[0].reason).toBeTruthy();
      expect(errors[0].reason).not.toContain(file);
      const detail = { 'missing container': 'container.xml', 'missing package': 'content.opf', 'empty spine': 'No Section Found', 'missing chapter': 'ch1.xhtml' }[name];
      expect(errors[0].reason).toContain(detail);
      expect(result.posted.some((event) => event.type === 'onReady')).toBe(false);
      expect(result.unhandled).toEqual([]);
    });
  }
});

type Outcome = 'ready rejects' | 'display throws' | 'event and rejection' | 'event then success' | 'error after ready';
async function controlled(build: Build, outcome: Outcome) {
  const events = signals();
  const file = 'fixture-document-payload';
  const error = new Error(`Failure for ${file}: ${'x'.repeat(700)}`);
  const posted: Posted[] = [];
  const rendition = {
    ...events, themes: { default() {}, register() {}, select() {} }, currentLocation: () => LOCATION,
    display() {
      if (outcome === 'display throws') throw error;
      if (outcome === 'event and rejection' || outcome === 'event then success') events.emit('displayerror', error);
      return outcome === 'event and rejection' ? Promise.reject(error) : Promise.resolve();
    },
  };
  const book = {
    ...signals(), ready: outcome === 'ready rejects' ? Promise.reject(error) : Promise.resolve(),
    locations: { load() {}, total: 0, percentageFromCfi: () => 0 },
    renderTo: () => rendition, coverUrl: async () => { throw new Error('no cover'); },
    package: { metadata: {} }, loaded: { navigation: Promise.resolve({ toc: [], landmarks: [] }) },
  };
  const template = literal(build, 'template.js');
  const script = template.slice(template.indexOf('<div id="viewer">')).match(/<script[^>]*>([\s\S]*?)<\/script>/)![1];
  vm.runInNewContext(script, {
    window: { type: 'base64', book: file, theme: {}, locations: [], enable_selection: true, addEventListener() {},
      ReactNativeWebView: { postMessage(message: string) { posted.push(JSON.parse(message) as Posted); } } },
    ePub: Object.assign(() => book, { CFI: function CFI() {} }),
    document: { addEventListener() {} }, alert() {}, FileReader: function FileReader() {},
    Promise, allowPopups: false, allowScriptedContent: true,
  });
  await immediate();
  if (outcome === 'error after ready') {
    events.emit('displayerror', error);
    await immediate();
  }
  return { posted, file };
}

for (const build of BUILDS) describe(`${build} startup has one terminal result`, () => {
  for (const outcome of ['ready rejects', 'display throws', 'event and rejection', 'event then success'] as const) {
    it(`reports ${outcome} once and never reports ready afterward`, async () => {
      const { posted, file } = await controlled(build, outcome);
      const errors = posted.filter((event) => event.type === 'onDisplayError');
      expect(errors).toHaveLength(1);
      expect(errors[0].reason).not.toContain(file);
      expect(errors[0].reason!.length).toBeLessThanOrEqual(500);
      expect(posted.some((event) => event.type === 'onReady')).toBe(false);
    });
  }
  it('does not turn later rendition errors into a startup failure after ready', async () => {
    const { posted } = await controlled(build, 'error after ready');
    expect(posted.filter((event) => event.type === 'onReady')).toHaveLength(1);
    expect(posted.some((event) => event.type === 'onDisplayError')).toBe(false);
  });
});
