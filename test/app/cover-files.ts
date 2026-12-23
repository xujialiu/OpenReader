/** In-memory Expo files. Binary content uses one Latin-1 character per byte. */
export function fileSystem(disk: { files: Map<string, string>; folders: Set<string> }) {
  class Path {
    uri: string;
    constructor(parent: string | Path, name?: string) {
      this.uri = [typeof parent === 'string' ? parent : parent.uri, name].filter(Boolean).join('/');
    }
    get name() { return this.uri.split('/').at(-1)!; }
  }
  class Directory extends Path {
    create() { disk.folders.add(this.uri); }
    delete() {
      for (const file of disk.files.keys()) if (file.startsWith(this.uri + '/')) disk.files.delete(file);
      disk.folders.delete(this.uri);
    }
    list() { return [...disk.files.keys()].filter(file => file.startsWith(this.uri + '/')).map(file => new Path(file)); }
  }
  class File extends Path {
    get exists() { return disk.files.has(this.uri); }
    get parentDirectory() { return new Directory(this.uri.slice(0, this.uri.lastIndexOf('/'))); }
    textSync() { return disk.files.get(this.uri); }
    writeSync(text: string | Uint8Array) {
      disk.files.set(this.uri, typeof text === 'string' ? text : Buffer.from(text).toString('latin1'));
    }
    delete() { disk.files.delete(this.uri); }
    copySync(to: File) {
      if (!this.exists || to.exists) throw new Error('Bad copy');
      to.writeSync(this.textSync()!);
    }
    async copy(to: File) { this.copySync(to); }
  }
  return { File, Directory, Paths: { cache: new Directory('file:///cache'), document: new Directory('file:///documents') } };
}
