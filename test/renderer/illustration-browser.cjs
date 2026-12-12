// Offline, run separately from Vitest with Chrome and a local Playwright install.
// PLAYWRIGHT_MODULE=/path/to/playwright node -r tsx/cjs test/renderer/illustration-browser.cjs [evidence-directory]
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { PNG } = require('pngjs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { highlighterSource } = require('../../src/renderer/highlighter');
const { ILLUSTRATION_MESSAGE, readWebViewMessage } = require('../../src/renderer/messages');
const { ILLUSTRATION_HTML, illustrationScript, illustrationPngScript } = require('../../src/app/illustration-page');

const directory = process.argv[2];
function record(name, bytes) {
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, name), bytes);
}

const portrait = { width: 400, height: 800 };
const landscape = { width: 800, height: 400 };
const cases = [
  { name: 'light', ink: 'black', viewport: portrait },
  { name: 'dark', ink: 'white', viewport: landscape, tall: true, dark: true, paper: 'white' },
  { name: 'cream', ink: 'black', viewport: portrait, paper: '#ffe9ba', png: true },
  { name: 'navy', ink: 'white', viewport: landscape, tall: true, paper: '#163050' },
  { name: 'layers', ink: 'black', viewport: portrait, paper: 'black', group: 'background:rgba(240,210,110,.8);opacity:.75', surface: 'rgba(100,160,240,.5)', png: true },
  { name: 'svg-surface', ink: 'black', viewport: portrait, paper: '#fff0d0', surface: 'rgba(60,160,240,.5)' },
  { name: 'viewBox', ink: 'black', viewport: { width: 402, height: 874 }, tall: true, viewBox: true },
  { name: 'photo', viewport: { width: 720, height: 480 }, paper: '#ff00ff', photo: true },
];

// Run the real reader click handler. Only the surrounding rendition and the native bridge are doubles.
async function open(page, fixture) {
  await page.evaluate(async ({ ink, tall, paper, group, surface, png, photo, viewBox }) => {
    const width = viewBox ? 100 : tall ? 120 : 240, height = viewBox ? 800 : tall ? 240 : 120;
    const size = viewBox ? 'viewBox="0 0 100 800"' : 'width="' + width + '" height="' + height + '"';
    const drawing = '<svg xmlns="http://www.w3.org/2000/svg" ' + size + '>' +
      '<g transform="translate(' + width / 2 + ' ' + height / 2 + ') rotate(' + (tall ? 90 : 0) + ')">' +
      '<path fill="none" stroke="' + ink + '" stroke-width="4" d="M-88 18L-44 -16L0 0L44 16L88 -18"/>' +
      [[-88,18],[-44,-16],[0,0],[44,16],[88,-18]].map(([x,y]) =>
        '<circle fill="' + ink + '" cx="' + x + '" cy="' + y + '" r="9"/>').join('') + '</g></svg>';
    document.body.innerHTML = '<section><div><figure>' + drawing + '</figure></div></section>';
    document.querySelector('section').style.backgroundColor = paper || '';
    document.querySelector('div').style.cssText = group || '';
    let picture = document.querySelector('svg');
    if (png || photo) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (photo) {
        // Synthetic opaque JPEG with a sunset and a foreground silhouette.
        const sky = ctx.createLinearGradient(0, 0, 0, height);
        sky.addColorStop(0, '#3f608f');
        sky.addColorStop(.7, '#f5b07c');
        sky.addColorStop(1, '#ee6a55');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = '#ffe2a1';
        ctx.beginPath();
        ctx.arc(120, 60, 25, 0, 2 * Math.PI);
        ctx.fill();
        ctx.fillStyle = '#212d49';
        ctx.fill(new Path2D('M0 53L60 96L86 84L140 107L206 65L240 80V120H0Z'));
      } else {
        const image = new Image();
        image.src = 'data:image/svg+xml,' + encodeURIComponent(drawing);
        await image.decode();
        ctx.drawImage(image, 0, 0);
      }
      const image = new Image();
      image.src = canvas.toDataURL(photo ? 'image/jpeg' : 'image/png');
      await image.decode();
      picture.replaceWith(image);
      picture = image;
    }
    picture.id = 'figure';
    if (viewBox) document.head.appendChild(document.createElement('style')).textContent = '#figure { width:100px; height:800px }';
    picture.style.display = 'block';
    picture.style.backgroundColor = surface || '';
    window.sent = [];
    window.ReactNativeWebView = { postMessage: value => window.sent.push(JSON.parse(value)) };
    window.book = { spine: { length: 1, get: () => ({ href: 'chapter.xhtml' }) } };
    window.rendition = {
      manager: { container: document.body, views: { all: () => [], last: () => null } },
      on() {}, hooks: { content: { register() {} } }, getContents: () => [{ document, window, sectionIndex: 0 }],
    };
  }, fixture);
  await page.evaluate(highlighterSource(undefined, fixture.dark ? 'dark' : 'light'));
  const picture = page.locator('#figure');
  // The screenshot rounds fractional edges outwards. Use the CSS box for the ratio.
  const { width, height } = await picture.boundingBox();
  const original = await picture.screenshot();
  record(fixture.name + '-reading.png', original);
  await picture.click();
  const event = await page.evaluate(type => window.sent.find(m => m.type === type), ILLUSTRATION_MESSAGE);
  const message = readWebViewMessage(event);
  assert.equal(message?.type, ILLUSTRATION_MESSAGE);
  await page.setContent(ILLUSTRATION_HTML);
  await page.evaluate(() => {
    window.notes = [];
    window.ReactNativeWebView = { postMessage: value => window.notes.push(value) };
  });
  await page.evaluate(illustrationScript(message.src, message.background));
  await page.waitForFunction(() => window.notes.includes('ready'));
  return { original: { width, height, pixels: PNG.sync.read(original) }, message };
}

function pixel(image, x, y) {
  const offset = (Math.floor(y) * image.width + Math.floor(x)) * 4;
  return [...image.data.subarray(offset, offset + 4)];
}

const results = [];
async function check(page, name, original) {
  const capture = await page.screenshot();
  record(name + '.png', capture);
  const actual = PNG.sync.read(capture);
  const { width, height, zoom } = await page.evaluate(() => ({
    width: document.documentElement.clientWidth, height: document.documentElement.clientHeight,
    zoom: window.visualViewport.scale,
  }));
  const scale = Math.min(width / original.width, height / original.height);
  const w = original.width * scale, h = original.height * scale;
  const left = (width - w) / 2, top = (height - h) / 2;
  const samples = [];
  function compare(x, y, expected) {
    const rgba = pixel(actual, x * zoom, y * zoom);
    samples.push({ x, y, expected, rgba, match: expected.every((v, i) => Math.abs(v - rgba[i]) <= 3) });
  }
  for (const t of [.1, .5, .9]) {
    if ((left + w * t) * zoom < actual.width && (top + h * t) * zoom < actual.height) {
      compare(left + w * t, top + h * t, pixel(original.pixels, original.width * t, original.height * t));
    }
  }
  const black = [0, 0, 0, 255];
  if (top > 1) compare(width / 2, top - 1, black);
  if (left > 1) compare(left - 1, height / 2, black);
  if (zoom === 1 && top > 1) compare(width / 2, top + h + 1, black);
  if (zoom === 1 && left > 1) compare(left + w + 1, height / 2, black);
  const bounds = await page.locator('img').boundingBox();
  const fit = Math.abs(bounds.width - w) < .1 && Math.abs(bounds.height - h) < .1;
  results.push({ name, width, height, zoom, samples, bounds, fit });
  console.log(name, 'zoom', zoom, 'mismatches', samples.filter(p => !p.match).length, 'of', samples.length);
}

async function run() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ offline: true, hasTouch: true, serviceWorkers: 'block' });
    await context.route('**/*', route => route.abort());
    for (const fixture of cases) {
      const page = await context.newPage();
      await page.setViewportSize(fixture.viewport);
      const { original, message } = await open(page, fixture);
      await check(page, fixture.name, original);
      if (fixture.name === 'cream') {
        await page.setViewportSize(landscape);
        await check(page, 'resized', original);
      }
      if (fixture.name === 'light') {
        const session = await context.newCDPSession(page);
        await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.5 });
        await check(page, 'zoomed', original);
        assert.equal(results.at(-1).zoom, 1.5);
        await page.evaluate(illustrationPngScript(message.src, 1));
        await page.waitForFunction(() => window.notes.some(n => n.startsWith('png 1 ')));
        const png = await page.evaluate(() => window.notes.find(n => n.startsWith('png 1 ')).slice(6));
        const output = PNG.sync.read(Buffer.from(png, 'base64'));
        assert.deepEqual([output.width, output.height], [4096, 2048]);
        assert.equal(pixel(output, 20, 20)[3], 0);
        assert.equal(pixel(output, 2048, 1024)[3], 255);
      }
      const { width, height, zoom } = results.at(-1);
      await page.touchscreen.tap(width * zoom / 2, height * zoom / 2);
      await page.waitForFunction(() => window.notes.includes('close'), null, { timeout: 3000 });
      await page.close();
    }
    record('samples.json', JSON.stringify(results, null, 2) + '\n');
    assert.deepEqual(results.filter(r => r.samples.some(p => !p.match)).map(r => r.name), []);
    assert.deepEqual(results.filter(r => !r.fit).map(r => r.name), [], 'Background bounds must match the fitted picture');
  } finally { await browser.close(); }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
