import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { HighlightExcerpt } from '../../src/app/highlight-excerpt';
import { HIGHLIGHT_PALETTE } from '../../src/core/document/saved-highlight';

vi.mock('react-native', () => ({ Text: 'Text', View: 'View', StyleSheet: { create: (styles: unknown) => styles } }));
vi.mock('react-native-svg', () => ({ default: 'Svg', Path: 'Path' }));
vi.mock('../../src/app/controls', () => ({ INK: { text: '#111' } }));
vi.mock('../../src/app/drawer', () => ({ useDrawerColours: () => ({ page: '#f4f4f6' }) }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('folds the last coloured line of a noted excerpt after wrapping and removes the fold when cleared', async () => {
  const mark = { text: 'A passage across two lines', colour: 'pink' as const, note: 'Read again' };
  let view!: ReactTestRenderer;
  await act(async () => { view = create(createElement(HighlightExcerpt, { mark })); });
  try {
    const folds = () => view.root.findAll(node => String(node.type) === 'Svg');
    const layout = (lines: { x: number; y: number; width: number; height: number }[]) => act(async () => {
      view.root.find(node => String(node.type) === 'Text' && !!node.props.onTextLayout).props.onTextLayout({ nativeEvent: { lines } });
    });
    await layout([{ x: 0, y: 0, width: 160, height: 20 }, { x: 10, y: 20, width: 36, height: 20 }]);
    expect(folds()).toHaveLength(1);
    expect(folds()[0].props).toMatchObject({ width: 8, height: 8, pointerEvents: 'none', style: { left: 38, top: 20 } });
    expect(folds()[0].findAll(node => String(node.type) === 'Path').map(p => p.props.fill)).toEqual(['#f4f4f6', HIGHLIGHT_PALETTE.pink]);
    await layout([{ x: 0, y: 0, width: 190, height: 20 }]);
    expect(folds()[0].props.style).toMatchObject({ left: 182, top: 0 });
    await act(async () => view.update(createElement(HighlightExcerpt, { mark: { ...mark, note: null } })));
    expect(folds()).toHaveLength(0);
    expect(view.root.findByProps({ children: mark.text }).props.style.backgroundColor).toBe(HIGHLIGHT_PALETTE.pink + '66');
  } finally {
    await act(async () => view.unmount());
  }
});
