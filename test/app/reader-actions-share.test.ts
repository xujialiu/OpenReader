import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Alert } from 'react-native';
import { asDocumentId } from '../../src/core/document';
import { ReaderActions } from '../../src/app/reader-actions';
import { shareDocument } from '../../src/app/share-document';

vi.mock('react-native', () => ({ Alert: { alert: vi.fn() } }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }));
vi.mock('../../src/app/share-document', () => ({ shareDocument: vi.fn() }));
vi.mock('../../src/app/routes', () => ({ useShell: () => shell }));
vi.mock('../../src/app/reading-host', () => ({ useHeldReading: () => ({ current: null }) }));
vi.mock('../../src/app/folder-actions', () => ({ useMovePage: () => ({}) }));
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
const shell = { library: { entries: [book] }, settings: { provider: 'openai', shareHighlights: true } };
const onClose = vi.fn();
let view: ReactTestRenderer;
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(shareDocument).mockResolvedValue(undefined);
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
  it.each([['txt', 'TXT'], ['md', 'Markdown'], ['mobi', 'MOBI'], ['azw', 'AZW'], ['azw3', 'AZW3']] as const)('offers the original %s first, then EPUB, before opening the share sheet', async (format, label) => {
    await open(entrance, format);
    await pressShare();
    expect(header().disabled).toBe(true);
    expect(picker().labels).toEqual([label, 'EPUB', 'Cancel']);
    expect(shareDocument).not.toHaveBeenCalled();
    await picker().choose(label);
    expect(shareDocument).toHaveBeenCalledExactlyOnceWith(book, true, format);
    await pressShare();
    await picker().choose('EPUB');
    expect(shareDocument).toHaveBeenLastCalledWith(book, true, 'epub');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('sends an imported EPUB directly to the system with the current annotation setting', async () => {
    shell.settings.shareHighlights = false;
    await open(entrance, 'epub');
    await pressShare();
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(shareDocument).toHaveBeenCalledExactlyOnceWith(book, false, 'epub');
  });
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
  expect(shareDocument).toHaveBeenLastCalledWith(book, true, 'md');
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
  expect(shareDocument).toHaveBeenLastCalledWith(book, true, 'epub');
  expect(onClose).not.toHaveBeenCalled();
});
