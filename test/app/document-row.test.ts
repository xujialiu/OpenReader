import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { DocumentRow } from '../../src/app/controls';

vi.mock('react-native', () => ({
  View: 'View', Text: 'Text', Pressable: 'Pressable', Image: 'Image', Platform: { OS: 'ios' },
  DynamicColorIOS: ({ light }: { light: string }) => light, StyleSheet: { create: (styles: unknown) => styles },
  useWindowDimensions: () => ({ fontScale: 1 }),
}));
vi.mock('react-native-safe-area-context', () => ({}));
vi.mock('@expo/ui/swift-ui', () => ({}));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({}));
vi.mock('../../src/app/folder-artwork', () => ({ FolderArtwork: 'FolderArtwork' }));
vi.mock('../../src/app/icon', () => ({ Icon: 'Icon' }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('retries a restored Cover at the same URI after the previous image failed (#992)', async () => {
  const uri = 'file:///cache/document-covers/pdf-report/page.jpg';
  const row = (cover: string | null | undefined, progress = '25%') => createElement(DocumentRow, {
    title: 'Report', wholePage: true, progress, cover, onPress() {}, onActions() {},
  });
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(row(uri)); });
  try {
    const image = () => tree.root.findAllByType('Image' as never)[0];
    const failed = image().props.onError;
    await act(async () => failed());
    await act(async () => tree.update(row(uri, '26%')));
    expect(image()).toBeUndefined();
    expect(tree.root.findByProps({ name: 'book' })).toBeDefined();

    // The original goes missing, then a new lookup returns the same cached page.
    await act(async () => tree.update(row(null)));
    await act(async () => tree.update(row(undefined)));
    await act(async () => tree.update(row(uri)));
    expect(image()?.props.source).toEqual({ uri });
    await act(async () => failed());
    expect(image()?.props.source).toEqual({ uri });
  } finally { await act(async () => tree.unmount()); }
});
