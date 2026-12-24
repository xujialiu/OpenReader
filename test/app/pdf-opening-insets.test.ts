import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import PdfView from '../../src/app/pdf-view';
import { asDocumentId } from '../../src/core/document';
import { buildPdfLayout } from '../../src/core/document/pdf-layout';
import { PdfReader, type PdfEvent } from '../../src/renderer/pdf-reader';

const load = vi.hoisted(() => vi.fn());
vi.mock('react-native', () => ({ Button: 'Button', View: 'View' }));
vi.mock('expo', () => ({ requireNativeView: () => 'NativePage' }));
vi.mock('../../src/app/pdf', () => ({
  readPdfPage: () => 1, loadPdf: load, openPdfPageWriter: () => ({ save: vi.fn(), close: vi.fn() }),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const layout = buildPdfLayout({
  pages: ['Sunrise.', 'Midday.', 'Evening.'].map(text => ({
    label: '', text, width: 400, height: 600,
    lines: [{ start: 0, end: text.length, x: 20, y: 24, width: 90, height: 16 }],
  })),
  outline: [],
});
let tree: ReactTestRenderer | undefined;
async function unmount() {
  await act(async () => { tree?.unmount(); });
  tree = undefined;
}
afterEach(unmount);

async function mount(reader: PdfReader, missMountCommand = false, beforeMount?: () => void) {
  let resolve!: (data: typeof layout) => void;
  load.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const commands: { kind: string }[] = [];
  const onPage = vi.fn(), ready = vi.fn();
  const command = vi.fn(async (json: string) => {
    if (missMountCommand) { missMountCommand = false; return; }
    commands.push(JSON.parse(json));
  });
  await act(async () => {
    tree = create(createElement(PdfView, {
      reader, id: asDocumentId('sha256:' + 'a'.repeat(64))!, uri: 'file:///sun.pdf',
      onPage, ready, onSkip: vi.fn(), opened: vi.fn(), receive: vi.fn(), error: vi.fn(),
    }), { createNodeMock: () => { beforeMount?.(); return { command }; } });
  });
  const native = tree!.root.find(node => !!node.props.onPdfEvent).props;
  expect(native.initialPage).toBe(1);
  return {
    native, command, commands, onPage, ready,
    event: (nativeEvent: PdfEvent) => act(async () => { native.onPdfEvent({ nativeEvent }); }),
    text: () => act(async () => { resolve(layout); }),
  };
}

it.each(['before render', 'before mount'])('binds measurements taken %s even if the mount command is lost (#728)', async when => {
  const reader = new PdfReader();
  function measure() {
    reader.send({ kind: 'bar', coveredPx: 48, reservedPx: 48 });
    reader.send({ kind: 'inset', bottomPx: 176, openPx: 128.5 });
  }
  if (when === 'before render') measure();
  const p = await mount(reader, true, when === 'before mount' ? measure : undefined);
  expect(p.command).toHaveBeenCalledOnce();
  expect(p.commands).toEqual([]);
  expect(p.native).toMatchObject({
    uri: 'file:///sun.pdf', initialPage: 1,
    initialInsets: { top: 48, bottom: 176, openBottom: 128.5 },
  });
  await p.event({ kind: 'ready', page: 1 });
  expect(p.ready).not.toHaveBeenCalled();
  await p.event({ kind: 'browse' });
  await p.event({ kind: 'page', page: 2 });
  await p.text();
  expect(p.onPage).toHaveBeenLastCalledWith(2);
  expect(p.commands.some(c => c.kind === 'go')).toBe(false);
});

it.each([true, false])('sends only measurements to the opening PDF, native first = %s (#728)', async nativeFirst => {
  const reader = new PdfReader();
  reader.send({ kind: 'bar', coveredPx: 39, reservedPx: 39 });
  reader.send({ kind: 'inset', bottomPx: 190, openPx: 125 });
  const p = await mount(reader);
  expect(p.commands).toEqual([{ kind: 'insets', top: 39, bottom: 190, openBottom: 125 }]);
  if (nativeFirst) await p.event({ kind: 'ready', page: 1 });
  else await p.text();
  reader.send({ kind: 'bar', coveredPx: 0, reservedPx: 51 });
  reader.send({ kind: 'inset', bottomPx: 42, openPx: 125 });
  reader.send({ kind: 'contentsPlace', request: 3 });
  reader.send({ kind: 'clear' });
  expect(p.commands.slice(1)).toEqual([
    { kind: 'insets', top: 51, bottom: 190, openBottom: 125 },
    { kind: 'insets', top: 51, bottom: 125, openBottom: 125 },
  ]);
  expect(p.ready).not.toHaveBeenCalled();
  if (nativeFirst) {
    await p.event({ kind: 'browse' });
    await p.event({ kind: 'page', page: 2 });
    await p.text();
  } else await p.event({ kind: 'ready', page: 1 });
  expect(p.ready).toHaveBeenCalledOnce();
  expect(p.onPage).toHaveBeenLastCalledWith(nativeFirst ? 2 : 1);
  expect(p.commands.at(-1)).toEqual({ kind: 'place', request: 3 });
  expect(p.commands.some(c => c.kind === 'go')).toBe(false);
  reader.send({ kind: 'bar', coveredPx: 45, reservedPx: 45 });
  expect(p.commands.at(-1)).toEqual({ kind: 'insets', top: 45, bottom: 125, openBottom: 125 });
});

it('uses the latest measurement on remount without addressing the abandoned PDF', async () => {
  const reader = new PdfReader();
  const old = await mount(reader);
  reader.send({ kind: 'bar', coveredPx: 36, reservedPx: 36 });
  await unmount();
  reader.send({ kind: 'bar', coveredPx: 47, reservedPx: 47 });
  const next = await mount(reader);
  await old.text();
  await old.event({ kind: 'ready', page: 1 });
  reader.send({ kind: 'inset', bottomPx: 140, openPx: 110 });
  expect(old.commands).toEqual([{ kind: 'insets', top: 36, bottom: 0 }]);
  expect(next.commands).toEqual([
    { kind: 'insets', top: 47, bottom: 0 },
    { kind: 'insets', top: 47, bottom: 140, openBottom: 110 },
  ]);
  expect(old.ready).not.toHaveBeenCalled();
  expect(next.ready).not.toHaveBeenCalled();
});
