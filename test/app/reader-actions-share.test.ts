import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Alert } from 'react-native';
import { asDocumentId } from '../../src/core/document';
import { ReaderActions } from '../../src/app/reader-actions';
import { hasMarkdownZip, shareDocument } from '../../src/app/share-document';

vi.mock('react-native', () => ({ Alert: { alert: vi.fn() } }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }));
vi.mock('../../src/app/share-document', () => ({ shareDocument: vi.fn(), hasMarkdownZip: vi.fn() }));
vi.mock('../../src/app/routes', () => ({ useShell: () => shell }));
vi.mock('../../src/app/reading-host', () => ({ useHeldReading: () => ({ current: null }) }));
vi.mock('../../src/app/folder-actions', () => ({ useMovePage: () => ({ restart() {} }) }));
vi.mock('../../src/app/settings', () => ({ PROVIDER_LABELS: {} }));
vi.mock('../../src/app/voice-catalog', () => ({ knownVoice: vi.fn() }));
vi.mock('../../src/renderer', () => ({ spineIndexOf: vi.fn() }));
vi.mock('../../src/app/controls', () => ({ INK: { attention: 'red' } }));
vi.mock('../../src/app/drawer', () => ({ Drawer: 'Drawer', DrawerChevron: 'Chevron', DrawerRow: 'Row', DrawerFooter: 'Footer', DrawerRowText: 'Text', DrawerScroll: 'Scroll' }));
vi.mock('../../src/app/appearance-sheet', () => ({ AppearanceControls: 'Appearance', FontList: 'Fonts' }));
vi.mock('../../src/app/highlight-section', () => ({ HighlightPage: 'Highlights' }));
vi.mock('../../src/app/download-sheet', () => ({ DownloadContent: 'Download' }));
vi.mock('../../src/app/rename-alert', () => ({ RenameAlert: 'Rename' }));
vi.mock('../../src/app/debug-note-alert', () => ({ DebugNoteAlert: 'Debug' }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const book = { id: asDocumentId('sha256:' + 'a'.repeat(64))!, title: 'Manuscript', format: 'epub', position: null };
const other = { ...book, id: asDocumentId('sha256:' + 'b'.repeat(64))!, title: 'Other manuscript' };
const shell = { library: { entries: [book, other] }, settings: { provider: 'openai', shareHighlights: true, appearance: { font: 'Georgia' } }, setSettings: vi.fn() };
const onClose = vi.fn();
let view: ReactTestRenderer;
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(shareDocument).mockResolvedValue(undefined);
  vi.mocked(hasMarkdownZip).mockReturnValue(false);
  shell.settings.shareHighlights = true;
});
afterEach(async () => { await act(async () => view.unmount()); });

async function open(entrance: 'Library' | 'reader', format: string) {
  book.format = format;
  const props = entrance === 'Library' ? { movable: true, onDelete: vi.fn(), onSelect: vi.fn() } : { appearance: true, onHighlights: vi.fn() };
  await act(async () => { view = create(createElement(ReaderActions, { ...props, document: book.id, onClose })); });
}
const header = () => view.root.find(node => String(node.type) === 'Drawer').props.action;
async function pressShare() {
  expect(header()).toMatchObject({ label: 'Share', disabled: false });
  await act(async () => { void header().onPress(); });
}
function picker() {
  const [, , buttons, options] = vi.mocked(Alert.alert).mock.lastCall!;
  return {
    labels: buttons!.map(button => button.text),
    choose: (text: string) => act(async () => { buttons!.find(button => button.text === text)!.onPress!(); }),
    dismiss: () => act(async () => { options!.onDismiss!(); }),
  };
}

describe.each(['Library', 'reader'] as const)('Share from the %s', entrance => {
  it('offers ZIP only while the illustrated Markdown source is available', async () => {
    vi.mocked(hasMarkdownZip).mockReturnValueOnce(true);
    await open(entrance, 'md');
    await pressShare();
    expect(hasMarkdownZip).toHaveBeenCalledExactlyOnceWith(book.id);
    expect(picker().labels).toEqual(['Markdown', 'EPUB', 'ZIP', 'Cancel']);
    await picker().choose('ZIP');
    expect(shareDocument).toHaveBeenCalledExactlyOnceWith(book, true, 'zip', expect.objectContaining({ aborted: false }));
    await pressShare();
    expect(picker().labels).toEqual(['Markdown', 'EPUB', 'Cancel']);
    await picker().choose('Cancel');
    expect(shareDocument).toHaveBeenCalledOnce();
  });

  it.each([['txt', 'TXT'], ['md', 'Markdown'], ['mobi', 'MOBI'], ['azw', 'AZW'], ['azw3', 'AZW3']] as const)('offers the original %s first, then EPUB, before opening the share sheet', async (format, label) => {
    await open(entrance, format);
    await pressShare();
    expect(header().disabled).toBe(true);
    expect(picker().labels).toEqual([label, 'EPUB', 'Cancel']);
    expect(shareDocument).not.toHaveBeenCalled();
    await picker().choose(label);
    expect(shareDocument).toHaveBeenCalledExactlyOnceWith(book, true, format, expect.objectContaining({ aborted: false }));
    await pressShare();
    await picker().choose('EPUB');
    expect(shareDocument).toHaveBeenLastCalledWith(book, true, 'epub', expect.objectContaining({ aborted: false }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([['epub', false], ['pdf', true], ['pdf', false]] as const)('sends %s directly to the system with Include highlights and notes set to %s', async (format, include) => {
    shell.settings.shareHighlights = include;
    await open(entrance, format);
    await pressShare();
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(shareDocument).toHaveBeenCalledExactlyOnceWith(book, include, format, expect.objectContaining({ aborted: false }));
  });
});

describe('a Share that outlives its actions Drawer (#847)', () => {
  const switchTo = (document: typeof book.id) => act(async () => {
    view.update(createElement(ReaderActions, { document, movable: true, onClose }));
  });
  it.each(['close', 'unmount', 'switch back'])('ignores an obsolete Share as choice after %s', async exit => {
    await open('Library', 'md');
    await pressShare();
    const first = picker();
    if (exit === 'close') await act(async () => view.root.find(node => String(node.type) === 'Drawer').props.onClose());
    else if (exit === 'unmount') await act(async () => view.unmount());
    else {
      await switchTo(other.id);
      await switchTo(book.id);
    }
    await first.choose('EPUB');
    expect(shareDocument).not.toHaveBeenCalled();
  });

  it('retires pending preparation without attaching its failure to another row', async () => {
    let fail!: () => void;
    vi.mocked(shareDocument).mockReturnValueOnce(new Promise((_, reject) => {
      fail = () => reject(new Error('First export failed'));
    }));
    await open('Library', 'pdf');
    await pressShare();
    const request = vi.mocked(shareDocument).mock.lastCall![3];
    await switchTo(other.id);
    expect.soft(request?.aborted).toBe(true);
    expect.soft(header().disabled).toBe(false);
    await act(async () => fail());
    expect(view.root.findAll(node => String(node.type) === 'Footer')).toHaveLength(0);
    await pressShare();
    expect(shareDocument).toHaveBeenLastCalledWith(other, true, 'epub', expect.objectContaining({ aborted: false }));
  });

  it('keeps a current Share through a redraw and retires it on opening Appearance', async () => {
    let finish!: () => void;
    vi.mocked(shareDocument).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await open('reader', 'epub');
    await pressShare();
    const signal = vi.mocked(shareDocument).mock.lastCall![3]!;
    await act(async () => view.update(createElement(ReaderActions, { document: book.id, appearance: true, onClose })));
    expect(signal.aborted).toBe(false);
    expect(header().disabled).toBe(true);
    await act(async () => view.root.findByProps({ icon: 'appearance' }).props.onPress());
    expect(signal.aborted).toBe(true);
    await act(async () => finish());
    await act(async () => view.root.find(node => String(node.type) === 'Drawer').props.onBack());
    expect(header().disabled).toBe(false);
  });
});

it('opens Highlight Colours directly from PDF Appearance and returns to the actions menu', async () => {
  await open('reader', 'pdf');
  await act(async () => view.root.findByProps({ icon: 'appearance' }).props.onPress());
  const drawer = () => view.root.find(node => String(node.type) === 'Drawer').props;
  expect(drawer().title).toBe('Appearance');
  expect(view.root.findAll(node => ['Appearance', 'Fonts'].includes(String(node.type)))).toHaveLength(0);
  const editor = view.root.find(node => String(node.type) === 'Highlights');
  expect(editor.props.appearance).toBe(shell.settings.appearance);
  editor.props.onChange((previous: object) => ({ ...previous, highlight: 'new colours' }));
  expect(shell.setSettings.mock.calls[0][0](shell.settings).appearance).toEqual({ font: 'Georgia', highlight: 'new colours' });
  await act(async () => drawer().onBack());
  expect(drawer().title).toBe(book.title);
});

it('keeps Appearance controls for converted Documents', async () => {
  await open('reader', 'md');
  await act(async () => view.root.findByProps({ icon: 'appearance' }).props.onPress());
  const controls = view.root.find(node => String(node.type) === 'Appearance');
  await act(async () => controls.props.onFonts());
  expect(view.root.find(node => String(node.type) === 'Fonts').props.appearance).toBe(shell.settings.appearance);
});

it('keeps the drawer open through Cancel and dismissal, and allows a retry after a failed share', async () => {
  await open('Library', 'md');
  await pressShare();
  await picker().choose('Cancel');
  await pressShare();
  await picker().dismiss();
  expect(shareDocument).not.toHaveBeenCalled();
  vi.mocked(shareDocument).mockRejectedValueOnce(new Error('File unavailable'));
  await pressShare();
  await picker().choose('EPUB');
  const errors = () => view.root.findAll(node => String(node.type) === 'Footer').map(node => node.props.children);
  expect(errors()).toEqual(['File unavailable']);
  await pressShare();
  expect(errors()).toEqual([]);
  await picker().choose('Markdown');
  expect(shareDocument).toHaveBeenLastCalledWith(book, true, 'md', expect.objectContaining({ aborted: false }));
  expect(header().disabled).toBe(false);
  expect(onClose).not.toHaveBeenCalled();
});

it('enables Share again when the system sheet is dismissed', async () => {
  let dismiss!: () => void;
  vi.mocked(shareDocument).mockReturnValueOnce(new Promise(resolve => { dismiss = resolve; }));
  await open('reader', 'txt');
  await pressShare();
  await picker().choose('TXT');
  expect(header().disabled).toBe(true);
  await act(async () => dismiss());
  await pressShare();
  await picker().choose('EPUB');
  expect(shareDocument).toHaveBeenLastCalledWith(book, true, 'epub', expect.objectContaining({ aborted: false }));
  expect(onClose).not.toHaveBeenCalled();
});

it('hands landscape Voice selection to its drawer after More actions finishes dismissing', async () => {
  const onOpenVoice = vi.fn();
  await act(async () => { view = create(createElement(ReaderActions, { document: book.id, onClose, onOpenVoice })); });
  const drawer = () => view.root.find(node => String(node.type) === 'Drawer').props;
  await act(async () => view.root.findByProps({ icon: 'speaker' }).props.onPress());
  expect(drawer().visible).toBe(false);
  await act(async () => drawer().onClose());
  expect(onClose).not.toHaveBeenCalled();
  expect(onOpenVoice).not.toHaveBeenCalled();
  // Rotating back to portrait during dismissal still completes the tapped action.
  await act(async () => view.update(createElement(ReaderActions, { document: book.id, onClose })));
  await act(async () => drawer().onDismiss());
  expect(onClose).toHaveBeenCalledOnce();
  expect(onOpenVoice).toHaveBeenCalledOnce();
});
