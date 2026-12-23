import { createHash } from 'node:crypto';

// The host identifies pictures by their tags between JPEG markers.
// The PDFKit probes check real JPEG rendering and page content.
function picture(tag: string) {
  const stored = `\xff\xd8${tag}\xff\xd9`;
  return { bytes: Uint8Array.from(Buffer.from(stored, 'latin1')), stored };
}

export const reportCover = picture('R');
export const scanCover = picture('S');
export const slideCover = picture('L');

/** In-memory Expo files. Binary content uses one Latin-1 character per byte. */
export function fileSystem(disk: { files: Map<string, string>; folders: Set<string>; unreadable?: string }) {
  class Path {
    uri: string;
    constructor(parent: string | Path, ...names: string[]) {
      this.uri = [typeof parent === 'string' ? parent : parent.uri, ...names].filter(Boolean).join('/');
    }
    get name() { return this.uri.split('/').at(-1)!; }
  }
  class Directory extends Path {
    get exists() { return disk.folders.has(this.uri); }
    create() { disk.folders.add(this.uri); }
    delete() {
      for (const file of disk.files.keys()) if (file.startsWith(this.uri + '/')) disk.files.delete(file);
      disk.folders.delete(this.uri);
    }
    list() { return [...disk.files.keys()].filter(file => file.startsWith(this.uri + '/')).map(file => new File(file)); }
  }
  class File extends Path {
    get exists() { return disk.files.has(this.uri); }
    get parentDirectory() { return new Directory(this.uri.slice(0, this.uri.lastIndexOf('/'))); }
    textSync() {
      if (disk.unreadable === this.uri) throw new Error('Read failed');
      return disk.files.get(this.uri);
    }
    writeSync(text: string | Uint8Array) {
      disk.files.set(this.uri, typeof text === 'string' ? text : Buffer.from(text).toString('latin1'));
    }
    create() { this.writeSync(''); }
    get size() { return this.textSync()?.length ?? 0; }
    open() {
      const bytes = Buffer.from(this.textSync()!, 'latin1');
      return {
        offset: 0,
        readBytesSync(length: number) {
          const part = bytes.subarray(this.offset, this.offset + length);
          this.offset += part.length;
          return part;
        },
        writeBytes: async (data: Uint8Array) => this.writeSync(data),
        close() {},
      };
    }
    async digest() { return createHash('sha256').update(this.textSync()!, 'latin1').digest('hex'); }
    rename(name: string) {
      const target = new File(this.parentDirectory, name);
      this.copySync(target);
      this.delete();
      this.uri = target.uri;
    }
    delete() { disk.files.delete(this.uri); }
    copySync(to: File) {
      if (!this.exists || to.exists) throw new Error('Bad copy');
      to.writeSync(this.textSync()!);
    }
    async copy(to: File) { this.copySync(to); }
  }
  return { File, Directory, FileMode: { ReadOnly: 'r', WriteOnly: 'w' }, Paths: { cache: new Directory('file:///cache'), document: new Directory('file:///documents') } };
}
