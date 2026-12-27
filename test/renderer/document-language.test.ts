import { createRequire } from 'node:module';
import vm from 'node:vm';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS } from '../../src/app/settings';
import { useReading, type Reading } from '../../src/app/use-reading';
import { sectionChapters } from '../../src/offline/model';
import { standInPage } from './stand-in-page';

vi.mock('react-native', () => ({ useColorScheme: () => 'light' }));
vi.mock('@epubjs-react-native/core', () => ({
  useReader: () => ({ injectJavascript() {}, goToLocation() {}, theme: null, changeTheme() {} }),
}));
vi.mock('../../src/playback', () => ({}));
vi.mock('../../src/offline/runtime', () => ({ hasSavedVoice: () => false, inventoryReady: () => true }));
vi.mock('../../src/now-playing', () => ({ lockScreenPosition() {}, restateNowPlaying() {} }));
vi.mock('../../src/app/body-text-sizes', () => ({ readBodyTextSize: () => 16, writeBodyTextSize() {} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const date = 'Er wurde am 3. Oktober 1990 in Berlin geboren.';
const template = createRequire(import.meta.url)('@epubjs-react-native/core/lib/commonjs/template.js').default as string;
const script = template.slice(template.indexOf('<div id="viewer">')).match(/<script[^>]*>([\s\S]*?)<\/script>/)![1];

// Run the installed template with a pending Cover. The real template posts
// metadata even on failure, but onReady can already have started the Reading.
async function opening(language: string) {
  let failCover!: () => void;
  const cover = new Promise<never>((_, reject) => { failCover = () => reject(new Error('No Cover')); });
  const book = {
    ready: Promise.resolve(), on() {}, coverUrl: () => cover, package: { metadata: { language } },
    loaded: { navigation: Promise.resolve({ toc: [], landmarks: [] }) },
    locations: { load() {}, total: 0, percentageFromCfi: () => 0 },
    renderTo: () => ({
      on() {}, themes: { register() {}, select() {} }, display: () => Promise.resolve(),
      currentLocation: () => ({ start: { cfi: 'epubcfi(/6/2!/4/2)' } }),
    }),
  };
  const events: { type: string; metadata?: { language: string } }[] = [];
  vm.runInNewContext(script, {
    window: { type: 'opf', book: 'book.opf', theme: {}, locations: [], enable_selection: true, addEventListener() {},
      ReactNativeWebView: { postMessage(value: string) { events.push(JSON.parse(value)); } } },
    ePub: () => book, document: { addEventListener() {} }, allowPopups: false, allowScriptedContent: false,
  });
  await new Promise(resolve => setImmediate(resolve));
  expect(events.some(event => event.type === 'onReady')).toBe(true);
  expect(events.some(event => event.type === 'meta')).toBe(false);
  return { events, failCover };
}

it.each(['de-DE', ''])('uses the package language "%s" before a delayed Cover and on recovery (#875)', async language => {
  const { events, failCover } = await opening(language);
  let reading!: Reading;
  function Probe() {
    reading = useReading(DEFAULT_SETTINGS, { hasKey: false, writtenAt: 0 }, null, 'sha256:' + 'a'.repeat(64));
    return null;
  }
  let tree!: ReactTestRenderer;
  act(() => { tree = create(createElement(Probe)); });
  try {
    const page = standInPage({ language });
    page.addSection(0, '<p>' + date + '</p>');
    page.sweep();
    const deliver = () => {
      reading.opened(events.find(event => event.type === 'meta')?.metadata?.language);
      for (const message of page.posted) reading.bridge.readerProps.onWebViewMessage(message);
    };
    act(deliver);
    const first = reading.status;
    failCover();
    await new Promise(resolve => setImmediate(resolve));
    expect(events.find(event => event.type === 'meta')?.metadata?.language).toBe(language);
    act(() => { reading.bridge.restart(); deliver(); });

    const prepared = await page.prepare(0);
    const texts = sectionChapters(0, prepared.blocks, [], prepared.language)[0].texts;
    expect(texts).toEqual(language ? [date] : ['Er wurde am 3.', 'Oktober 1990 in Berlin geboren.']);
    for (const status of [first, reading.status]) {
      expect.soft(status.known).toBe(texts.length);
      expect.soft(status.language).toEqual({ language: language || 'en', declared: !!language });
    }
    act(() => reading.seekTo(0));
    expect(reading.readingPosition()?.anchor.exact).toBe(texts[0]);
  } finally { act(() => tree.unmount()); }
});
