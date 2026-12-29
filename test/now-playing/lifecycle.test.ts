import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import { lockScreenPosition, restateNowPlaying, useNowPlaying } from '../../src/now-playing';
import { installNowPlayingDouble } from './native-double';

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const show = vi.fn(), hide = vi.fn(), remove = vi.fn();
installNowPlayingDouble({ show, hide, setPosition() {}, addListener: () => ({ remove }) });

function Reader({ live, playing }: { live: boolean; playing: boolean }) {
  useNowPlaying({ title: 'Book', chapter: 'Opening', cover: null, rate: 1, live, playing, onIntent() {} });
  return null;
}

let tree: ReactTestRenderer | undefined;
async function render(live: boolean, playing: boolean) {
  await act(async () => {
    const view = createElement(Reader, { live, playing });
    if (tree) tree.update(view);
    else tree = create(view);
  });
}
afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = undefined;
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('retires the item and its position when the current Utterance disappears (#976)', async () => {
  await render(true, true);
  lockScreenPosition(3);
  await render(false, false);
  expect(hide).toHaveBeenCalledOnce();
  expect(remove).not.toHaveBeenCalled();
  await render(true, true);
  expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ playing: true, position: 0 }));
  await act(async () => tree?.unmount());
  tree = undefined;
  expect(hide).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenCalledOnce();
});

it('keeps Pause resumable but cancels a delayed restatement when the Reading is lost (#976)', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await render(true, true);
  lockScreenPosition(3);
  await render(true, false);
  expect(hide).not.toHaveBeenCalled();
  expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ playing: false, position: 3 }));
  restateNowPlaying();
  expect(show).toHaveBeenCalledTimes(3);
  await render(false, false);
  vi.advanceTimersByTime(400);
  expect(show).toHaveBeenCalledTimes(3);
  expect(hide).toHaveBeenCalledOnce();
});
