import { File } from 'expo-file-system';
import { createElement, useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actOnIllustration } from '../../src/app/illustration-actions';
import { illustrationSource } from '../../src/app/illustration-page';
import { IllustrationView } from '../../src/app/illustration-view';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.mock('react-native', () => ({
  Pressable: 'Pressable', Modal: 'Modal', View: 'View', StyleSheet: { create: (styles: unknown) => styles },
  AccessibilityInfo: { announceForAccessibility: native.announce }, Alert: { alert: native.alert },
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 24, bottom: 20, left: 0, right: 0 }) }));
vi.mock('../../src/app/walkthrough-harness', () => ({ useHarnessCommands() {} }));

const native = vi.hoisted(() => ({
  announce: vi.fn(), alert: vi.fn(),
  copy: vi.fn(), share: vi.fn(), create: vi.fn(), permission: vi.fn(),
  write: vi.fn(), remove: vi.fn(), read: vi.fn(), list: vi.fn(),
}));
vi.mock('expo-sharing', () => ({ shareAsync: native.share }));
vi.mock('expo-clipboard', () => ({ setImageAsync: native.copy }));
vi.mock('expo-media-library', () => ({ Asset: { create: native.create }, requestPermissionsAsync: native.permission }));
vi.mock('expo-file-system', () => ({
  File: class {
    uri: string;
    get type() { return this.uri.endsWith('.svg') ? 'image/svg+xml' : 'image/jpeg'; }
    exists = true;
    constructor(parent: string | { uri: string }, name?: string) {
      this.uri = typeof parent === 'string' ? parent.split('#', 1)[0] : parent.uri + '/' + name;
    }
    base64 = native.read;
    write = native.write;
    delete = native.remove;
  },
  Directory: class {
    uri: string;
    constructor(parent: string, name: string) { this.uri = parent + '/' + name; }
    create() {}
    list = native.list;
  },
  Paths: { cache: 'file:///cache' },
}));

describe('full-screen illustration actions', () => {
  const source = 'file:///publication/figure.jpg';
  const svg = 'data:image/svg+xml,%3Csvg%2F%3E';
  const open = () => true;
  const png = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    native.list.mockReturnValue([]);
    png.mockResolvedValue('cG5n');
    native.permission.mockResolvedValue({ granted: true });
  });

  it('gives the system sheet the original JPEG and its popover anchor', async () => {
    const anchor = { x: 42, y: 90, width: 44, height: 44 };
    await actOnIllustration('share', source, png, open, () => anchor);
    expect(native.share).toHaveBeenCalledWith(source, { mimeType: 'image/jpeg', anchor });
    expect(png).not.toHaveBeenCalled();
  });

  it('copies embedded picture bytes directly to the image clipboard', async () => {
    await actOnIllustration('copy', 'data:image/png;base64,UE5H', png, open);
    expect(native.copy).toHaveBeenCalledWith('UE5H');
    expect(native.permission).not.toHaveBeenCalled();
  });

  it.each([
    'image/gif; base64', 'image/gif;BASE64 ', 'image/gif ;base64', ' IMAGE/GIF;name=art.gif;  BaSe64  ',
  ])('keeps an embedded GIF intact for header %j (#1001)', async header => {
    // Two frames with opposite palette indices. A canvas export would flatten them.
    const gif = Buffer.from('47494638396101000100800000000000ffffff' +
      '21f904000a0000002c0000000001000100000202440100' +
      '21f904000a0000002c00000000010001000002024c01003b', 'hex').toString('base64');
    const src = illustrationSource(`data:${header},${gif}`, 'file:///book');
    expect(src).not.toBeNull();
    for (const action of ['share', 'save', 'copy'] as const) await actOnIllustration(action, src!, png, open);
    expect(png).not.toHaveBeenCalled();
    expect(native.write.mock.calls).toEqual([[gif, { encoding: 'base64' }], [gif, { encoding: 'base64' }]]);
    expect(native.share).toHaveBeenCalledWith(expect.stringMatching(/\.gif$/), expect.objectContaining({ mimeType: 'image/gif' }));
    expect(native.create).toHaveBeenCalledWith(expect.stringMatching(/\.gif$/));
    expect(native.copy).toHaveBeenCalledExactlyOnceWith(gif);
  });

  it('keeps padded vector headers on the high-resolution PNG path (#1001)', async () => {
    const src = illustrationSource('data: image/svg+xml ;charset=utf-8,%3Csvg%2F%3E', 'file:///book');
    expect(src).toBe('data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E');
    await actOnIllustration('copy', src!, png, open);
    expect(png).toHaveBeenCalledExactlyOnceWith(src);
    expect(native.copy).toHaveBeenCalledExactlyOnceWith('cG5n');
  });

  const strip = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4AWP4z8Dwn4Hh/38AD/kD/dtv74kAAAAASUVORK5CYII=';
  it.each([
    ['percent escapes', encodeURIComponent(strip)],
    ['omitted padding', strip.slice(0, -1)],
    ['ASCII whitespace', strip.slice(0, 76) + '%0D%0A ' + strip.slice(76)],
    ['a fragment', strip + '#picture'],
  ])('passes the original PNG to every action for a data URL with %s (#565)', async (_, payload) => {
    const uri = 'data:image/png;base64,' + payload;
    await actOnIllustration('copy', uri, png, open);
    expect(native.copy).toHaveBeenCalledExactlyOnceWith(strip);
    await actOnIllustration('save', uri, png, open);
    await actOnIllustration('share', uri, png, open);
    expect(native.write).toHaveBeenCalledTimes(2);
    expect(native.write).toHaveBeenNthCalledWith(1, strip, { encoding: 'base64' });
    expect(native.write).toHaveBeenNthCalledWith(2, strip, { encoding: 'base64' });
    expect(native.create).toHaveBeenCalledWith(expect.stringMatching(/\.png$/));
    expect(native.share).toHaveBeenCalledWith(expect.stringMatching(/\.png$/), expect.objectContaining({ mimeType: 'image/png' }));
    expect(png).not.toHaveBeenCalled();
  });

  it.each<[string, number, number, number, number]>([
    ['portrait to landscape', 648, 1104, 1008, 744],
    ['landscape to portrait', 1008, 744, 648, 1104],
    ['window resize', 1008, 744, 588, 524],
    ['landscape entry', 1008, 744, 1008, 744],
  ])('anchors Share to the button after image preparation, %s (#751)', async (_, x, y, nextX, nextY) => {
    const image = { page: 'file:///viewer.html', root: 'file:///', src: 'data:image/png;base64,' + strip, background: '#fff' };
    let bounds = { x, y, width: 44, height: 44 };
    let finish!: () => void;
    native.write.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    let viewer!: ReactTestRenderer;
    await act(async () => {
      viewer = create(createElement(IllustrationView, { image, onClose: vi.fn() }), {
        createNodeMock: node => (node.props as { accessibilityLabel?: string }).accessibilityLabel === 'Share illustration'
          ? { getBoundingClientRect: () => bounds } : null,
      });
    });
    try {
      const web = viewer.root.find(node => String(node.type) === 'WebView');
      await act(async () => web.props.onMessage({ nativeEvent: { data: 'ready' } }));
      const button = viewer.root.findByProps({ accessibilityLabel: 'Share illustration' });
      await act(async () => {
        button.props.onPress({ nativeEvent: { pageX: x + 22, pageY: y + 22, locationX: 22, locationY: 22 } });
        await vi.dynamicImportSettled();
      });
      expect(native.write).toHaveBeenCalledOnce();
      expect(native.share).not.toHaveBeenCalled();
      bounds = { ...bounds, x: nextX, y: nextY };
      await act(async () => finish());
      expect(native.share).toHaveBeenCalledExactlyOnceWith(expect.any(String), { mimeType: 'image/png', anchor: bounds });
    } finally {
      await act(async () => viewer.unmount());
    }
  });

  it.each(['Share', 'Save', 'Copy'] as const)('retires %s when dismissal beats the last preparation step (#827)', async action => {
    const image = { page: 'file:///viewer.html', root: 'file:///', src: action === 'Copy' ? source : 'data:image/png;base64,' + strip, background: '#fff' };
    const step = action === 'Share' ? native.write : action === 'Save' ? native.permission : native.read;
    const wait = Promise.withResolvers<unknown>();
    step.mockReturnValueOnce(wait.promise);
    const close = vi.fn();
    function Reader() {
      const [shown, show] = useState(true);
      return shown ? createElement(IllustrationView, { image, onClose: () => { close(); show(false); } }) : null;
    }
    let viewer!: ReactTestRenderer;
    await act(async () => { viewer = create(createElement(Reader)); });
    try {
      const web = viewer.root.find(node => String(node.type) === 'WebView').props;
      const modal = viewer.root.find(node => String(node.type) === 'Modal').props;
      await act(async () => web.onMessage({ nativeEvent: { data: 'ready' } }));
      await act(async () => {
        viewer.root.findByProps({ accessibilityLabel: action + ' illustration' }).props.onPress();
        await vi.dynamicImportSettled();
      });
      expect(step).toHaveBeenCalledOnce();
      await act(async () => {
        if (action === 'Share') web.onMessage({ nativeEvent: { data: 'close' } });
        else if (action === 'Save') modal.onRequestClose();
        else web.onContentProcessDidTerminate();
        web.onError();
        wait.resolve(action === 'Copy' ? strip : { granted: true });
        await wait.promise;
      });
      expect(close).toHaveBeenCalledOnce();
      expect(native.share).not.toHaveBeenCalled();
      expect(native.create).not.toHaveBeenCalled();
      expect(native.copy).not.toHaveBeenCalled();
      expect(native.announce).not.toHaveBeenCalled();
      expect(native.alert).not.toHaveBeenCalled();
      expect(native.remove).toHaveBeenCalledTimes(action === 'Share' ? 1 : 0);
    } finally {
      await act(async () => viewer.unmount());
    }
  });

  it('saves the rendered full vector to Photos with add-only access', async () => {
    await actOnIllustration('save', svg, png, open);
    expect(png).toHaveBeenCalledWith(svg);
    expect(native.permission).toHaveBeenCalledWith(true, []);
    expect(native.write).toHaveBeenCalledWith('cG5n', { encoding: 'base64' });
    expect(native.create).toHaveBeenCalledWith(expect.stringMatching(/\.png$/));
    expect(native.remove).toHaveBeenCalledOnce();
  });

  it.each([
    ['copy', '#blue'],
    ['save', '#svgView(viewBox(1,0,1,1))'],
    ['share', '#blue'],
    ['copy', ''],
  ] as const)('renders the selected SVG view for %s with fragment "%s" (#569)', async (action, fragment) => {
    const drawing = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="1">' +
      '<view id="blue" viewBox="1 0 1 1"/><rect width="1" height="1" fill="red"/>' +
      '<rect x="1" width="1" height="1" fill="blue"/></svg>';
    const encoded = Buffer.from(drawing).toString('base64');
    native.read.mockResolvedValueOnce(encoded);
    await actOnIllustration(action, 'file:///publication/figure%231.svg' + fragment, png, open);
    expect(png).toHaveBeenCalledExactlyOnceWith('data:image/svg+xml;base64,' + encoded + fragment);
  });

  it('does not claim a save or write an asset when Photos access is denied', async () => {
    native.permission.mockResolvedValue({ granted: false });
    await expect(actOnIllustration('save', source, png, open)).rejects.toThrow(/Settings/);
    expect(native.create).not.toHaveBeenCalled();
  });

  it('keeps the Photos result when its temporary copy cannot be removed (#566)', async () => {
    native.remove.mockImplementationOnce(() => { throw new Error('cleanup refused'); });
    await expect(actOnIllustration('save', svg, png, open)).resolves.toBeUndefined();
    expect(native.create).toHaveBeenCalledOnce();
    expect(native.remove).toHaveBeenCalledOnce();

    native.create.mockRejectedValueOnce(new Error('Photos refused'));
    native.remove.mockImplementationOnce(() => { throw new Error('cleanup refused'); });
    await expect(actOnIllustration('save', svg, png, open)).rejects.toThrow('Photos refused');
    expect(native.remove).toHaveBeenCalledTimes(2);
  });

  it('never removes a saved publication file (#566)', async () => {
    await actOnIllustration('save', source, png, open);
    expect(native.create).toHaveBeenCalledExactlyOnceWith(source);
    expect(native.remove).not.toHaveBeenCalled();
  });

  it('shares the new picture even if the old copies cannot be listed (#566)', async () => {
    native.list.mockImplementationOnce(() => { throw new Error('list refused'); });
    await actOnIllustration('share', svg, png, open);
    expect(native.share).toHaveBeenCalledOnce();
    expect(native.remove).not.toHaveBeenCalled();
  });

  it('retries expired copies independently and keeps recent Share files (#566)', async () => {
    const cached = (time: number) => Object.assign(new File('file:///cache/old.png'), { modificationTime: time, delete: vi.fn() });
    const stuck = cached(1), old = cached(2), recent = cached(Date.now());
    stuck.delete.mockImplementationOnce(() => { throw new Error('cleanup refused'); });
    native.list.mockReturnValueOnce([stuck, old, recent]);
    await actOnIllustration('share', svg, png, open);
    expect(stuck.delete).toHaveBeenCalledOnce();
    expect(old.delete).toHaveBeenCalledOnce();
    expect(recent.delete).not.toHaveBeenCalled();
    expect(native.share).toHaveBeenCalledOnce();
    expect(native.remove).not.toHaveBeenCalled();
  });

  it.each(['save', 'share'] as const)('cleans up an interrupted %s write and reports its failure (#566)', async action => {
    native.write.mockRejectedValueOnce(new Error('write refused'));
    await expect(actOnIllustration(action, svg, png, open)).rejects.toThrow('write refused');
    expect(native.remove).toHaveBeenCalledOnce();
    expect(native.create).not.toHaveBeenCalled();
    expect(native.share).not.toHaveBeenCalled();
  });

  it('drops a staged copy if the viewer closes during the write before Share (#566)', async () => {
    let visible = true;
    native.write.mockImplementationOnce(() => { visible = false; });
    await actOnIllustration('share', svg, png, () => visible);
    expect(native.remove).toHaveBeenCalledOnce();
    expect(native.share).not.toHaveBeenCalled();
  });

  it('drops a prepared image when the viewer has closed during rendering', async () => {
    await actOnIllustration('copy', svg, png, vi.fn().mockReturnValueOnce(true).mockReturnValue(false));
    expect(native.copy).not.toHaveBeenCalled();
  });
});
