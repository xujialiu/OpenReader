import { File } from 'expo-file-system';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { actOnIllustration } from '../../src/app/illustration-actions';

const native = vi.hoisted(() => ({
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
    await actOnIllustration('share', source, png, open, anchor);
    expect(native.share).toHaveBeenCalledWith(source, { mimeType: 'image/jpeg', anchor });
    expect(png).not.toHaveBeenCalled();
  });

  it('copies embedded picture bytes directly to the image clipboard', async () => {
    await actOnIllustration('copy', 'data:image/png;base64,UE5H', png, open);
    expect(native.copy).toHaveBeenCalledWith('UE5H');
    expect(native.permission).not.toHaveBeenCalled();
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
