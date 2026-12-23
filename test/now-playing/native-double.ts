import Module from 'node:module';
import { beforeAll } from 'vitest';
import type NowPlayingModule from '../../modules/open-reader-now-playing';

// Now Playing requires its native module on first use, outside vi.mock's ESM loader.
export function installNowPlayingDouble(native: typeof NowPlayingModule) {
  beforeAll(() => {
    const loader = Module as unknown as { _load(request: string, ...args: unknown[]): unknown };
    const load = loader._load;
    loader._load = function (request, ...args) {
      if (request.endsWith('modules/open-reader-now-playing')) return { default: native };
      return load.call(this, request, ...args);
    };
    return () => { loader._load = load; };
  });
}
