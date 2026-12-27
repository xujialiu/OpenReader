// One Reading owns Now Playing (ADR 0049). A toggle can arrive after its
// intent has changed but before React has published the corresponding state.
let current: (() => boolean) | null = null;

export function registerPlayIntent(read: () => boolean): () => void {
  current = read;
  return () => { if (current === read) current = null; };
}

export function playRequested(): boolean | undefined {
  return current?.();
}
