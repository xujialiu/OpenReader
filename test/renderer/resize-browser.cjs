// Offline like illustration-browser.cjs. With a local Playwright install run
// node -r tsx/cjs test/renderer/resize-browser.cjs [webkit|chromium]
/* global rendition */
const assert = require('node:assert/strict');
const { createElement } = require('react');
const { renderToString } = require('react-dom/server');
const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { useInjectWebViewVariables } = require('@epubjs-react-native/core/lib/commonjs/hooks/useInjectWebviewVariables');
const { highlighterSource, highlightCall, READER_THEME } = require('../../src/renderer/highlighter');

const landscape = { width: 812, height: 402 };
const portrait = { width: 402, height: 874 };
const paragraphs = Array.from({ length: 60 }, (_, i) =>
  '<p id="p' + i + '">Paragraph ' + i + ' describes the exceptionally long voyage so far. ' +
  'It began in May beneath a bright sky. The waves are calm.</p>').join('');
const files = {
  '/zip.js': ['text/javascript', require('@epubjs-react-native/core/lib/commonjs/jszip').default],
  '/epub.js': ['text/javascript', require('@epubjs-react-native/core/lib/commonjs/epubjs').default],
  '/book.opf': ['application/xml', `<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Test</dc:title>
    <dc:identifier id="id">uid</dc:identifier><dc:language>en</dc:language></metadata>
    <manifest><item id="c" href="ch.xhtml" media-type="application/xhtml+xml"/></manifest>
    <spine><itemref idref="c"/></spine></package>`],
  '/ch.xhtml': ['application/xhtml+xml', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Test</title></head><body>' +
    paragraphs + '</body></html>'],
};

// Use the same installed template and scroll manager as Reader.
function Template({ children }) {
  return children(useInjectWebViewVariables().injectWebViewVariables({
    jszip: '/zip.js', epubjs: '/epub.js', type: 'opf', book: 'https://reader.test/book.opf',
    locations: '[]', theme: READER_THEME, enableSelection: false, allowPopups: false,
    allowScriptedContent: false, manager: 'continuous', flow: 'scrolled-continuous',
  }));
}

async function open(browser, start) {
  const page = await browser.newPage({ viewport: start, hasTouch: true, isMobile: true });
  await page.route('**/*', route => {
    const file = files[new URL(route.request().url()).pathname];
    return file ? route.fulfill({ contentType: file[0], body: file[1] }) : route.abort();
  });
  await page.addInitScript(() => {
    window.lookupEvents = 0;
    window.ReactNativeWebView = { postMessage: value => {
      const message = JSON.parse(value);
      if (message.type === 'onReady') window.ready = true;
      if (message.type === 'openreader:selection' && !message.selecting) window.lookupEvents++;
    } };
  });
  await page.goto('https://reader.test');
  await page.waitForFunction(() => window.ready);
  await page.evaluate(highlighterSource());
  return page;
}

async function check(browser, index, early, lower = false) {
  const page = await open(browser, lower ? portrait : landscape);
  const send = message => page.evaluate(highlightCall(message));
  async function measure(bar, bottom) {
    await send({ kind: 'bar', coveredPx: bar, reservedPx: bar });
    await send({ kind: 'inset', bottomPx: bottom, openPx: bottom });
  }
  if (lower) await measure(98, 175); else await measure(0, 108);
  await page.waitForFunction(() => {
    const frame = rendition.getContents()[0].window;
    return frame.frameElement.clientHeight >= frame.document.getElementById('p59').getBoundingClientRect().bottom - 1;
  });
  await send({ kind: 'browse' });
  await send({ kind: 'lookup', enabled: true });
  await page.evaluate(({ index, lower }) => {
    const { document, window } = rendition.getContents()[0];
    const paragraph = document.getElementById('p' + index);
    const stage = rendition.manager.container;
    stage.scrollTop += paragraph.getBoundingClientRect().top + window.frameElement.getBoundingClientRect().top - (lower ? 648 : 0);
    window.focus();
    window.getSelection().setBaseAndExtent(paragraph.firstChild, 13, paragraph.firstChild, 22);
  }, { index, lower });
  await send({ kind: 'lookup', selectionReleased: true });
  const results = [];
  const wide = [landscape, 0, 108], tall = [portrait, 98, 175];
  for (const [size, bar, bottom] of lower ? [tall, wide, tall] : [wide, tall, wide]) {
    if (early) await measure(bar, bottom);
    await page.setViewportSize(size);
    // Include both a bar already measured and one that arrives after redisplay.
    await page.waitForFunction(width => rendition.getContents()[0]?.window.frameElement.clientWidth === width, size.width);
    await page.waitForTimeout(300);
    if (!early) await measure(bar, bottom);
    results.push(await page.evaluate(({ bar, bottom }) => {
      const { window: frame } = rendition.getContents()[0];
      const selected = frame.getSelection();
      const range = selected.getRangeAt(0);
      const box = range.getBoundingClientRect();
      const y = box.top + frame.frameElement.getBoundingClientRect().top;
      const stage = rendition.manager.container;
      const body = frame.document.body;
      const widths = [innerWidth, stage.clientWidth, frame.frameElement.clientWidth, body.clientWidth, body.scrollWidth];
      const column = frame.document.getElementById('p24').getBoundingClientRect().width;
      return { requests: window.lookupEvents, widths, column, focus: frame.document.hasFocus(), cfi: rendition.getContents()[0].cfiFromRange(range),
        word: selected.toString(), y, visible: y >= bar - 1 && y + box.height <= innerHeight - bottom + 1,
        height: rendition.manager.container.clientHeight, expected: innerHeight };
    }, { bar, bottom }));
    const latest = results.at(-1);
    assert.deepEqual(latest.widths, Array(5).fill(size.width));
    assert.ok(Math.abs(latest.column - size.width * 0.9) < 1, 'current 5% margins on both sides');
    assert.equal(latest.cfi, results[0].cfi);
    assert.equal(latest.requests, 1);
  }
  console.log('paragraph', index, early ? 'early' : 'late', results.map(r => r.y));
  assert.equal(results[0].visible, true, 'selection must start in view');
  await page.close();
  return results;
}

// #764. Order two real async boundaries. The previous fill completes with
// the replacement iframe loading, then resize removes that iframe.
async function interruptedDisplay(browser) {
  const page = await open(browser, landscape);
  try {
    await page.evaluate(() => {
      const manager = rendition.manager;
      const display = manager.display, load = manager.View.prototype.load;
      let displays = 0, loads = 0;
      window.turn = height => {
        document.getElementById('viewer').style.height = height + 'px';
        manager.resize();
      };
      manager.display = function (...args) {
        const result = display.apply(this, args);
        if (++displays !== 1) return result;
        return result.then(() => new Promise(resolve => { window.finishFirst = resolve; }));
      };
      manager.View.prototype.load = function (...args) {
        if (++loads !== 2) return load.apply(this, args);
        return new Promise(resolve => { window.finishSecond = resolve; }).then(() => load.apply(this, args));
      };
      window.turn(340);
    });
    await page.waitForFunction(() => !!window.finishFirst);
    await page.evaluate(() => window.turn(402));
    await page.waitForFunction(() => !!window.finishSecond);
    await page.evaluate(() => window.finishFirst());
    // The previous completion has returned to Rendition before this task.
    await page.evaluate(() => { window.turn(340); window.finishSecond(); });
    await page.waitForFunction(() => {
      const frame = document.querySelector('iframe');
      return frame?.clientWidth === 812 && frame.contentDocument.getElementById('p24') &&
        !rendition.q.running && !rendition.q.length();
    }, null, { timeout: 5000 });
  } finally { await page.close(); }
}

async function run() {
  renderToString(createElement(Template, null, html => {
    files['/'] = ['text/html', html];
    return null;
  }));
  const engine = process.argv[2] || 'webkit';
  const browser = await playwright[engine].launch(engine === 'chromium' ? { channel: 'chrome' } : {});
  try {
    await interruptedDisplay(browser);
    const results = [];
    for (const index of [24, 55]) {
      for (const early of [true, false]) results.push(...await check(browser, index, early));
    }
    for (const early of [true, false]) results.push(...await check(browser, 24, early, true));
    assert.deepEqual(results.filter(r => !r.visible || !r.focus || r.word !== 'describes' || r.height !== r.expected), []);
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
