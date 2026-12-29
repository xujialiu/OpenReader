import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { chooseManuscripts, currentChoice } from '../../src/app/markdown-choice';
import { MarkdownSelection } from '../../src/app/markdown-selection';

vi.mock('../../src/app/drawer', () => ({
  Drawer: 'Drawer', DrawerRow: 'DrawerRow', DrawerRowText: 'DrawerRowText',
  DrawerList: ({ data, renderItem }: {data: string[]; renderItem(x: {item: string}): React.ReactElement}) =>
    data.map(item => createElement('Row', { key: item }, renderItem({ item }))),
}));
vi.mock('../../src/app/controls', () => ({ INK: { text: 'black' } }));
vi.mock('../../src/app/icon', () => ({ Icon: 'Icon' }));
vi.mock('../../src/app/selection-button', () => ({ SelectionButton: 'SelectionButton' }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it('starts empty, waits for dismissal, and keeps concurrent Markdown choices separate (#903)', async () => {
  let view!: ReactTestRenderer;
  const paths = ['One/A.md', 'Two/A.md', 'Two/B.markdown'];
  const one = chooseManuscripts(paths);
  const two = chooseManuscripts(['Other.md', 'Extra.md']);
  await act(async () => { view = create(createElement(MarkdownSelection)); });
  const drawer = () => view.root.findByType('Drawer' as never).props;
  const submit = () => view.root.findByType('SelectionButton' as never).props;
  const rows = () => view.root.findAllByType('DrawerRow' as never);
  expect(submit().count).toBe(0);
  expect(rows().map(row => row.props.accessibilityLabel)).toEqual(paths);
  act(() => drawer().leadingAction.onPress());
  expect(submit().count).toBe(3);
  expect(drawer().leadingAction.label).toBe('Deselect all');
  act(() => rows()[0].props.onPress());
  expect(submit().count).toBe(2);
  const dismissFirst = drawer().onDismiss;
  act(() => submit().onPress());
  expect(drawer().visible).toBe(false);
  expect(currentChoice()?.paths).toEqual(paths);
  act(dismissFirst);
  expect(await one).toEqual(paths.slice(1));
  expect(submit().count).toBe(0);
  act(dismissFirst);
  act(() => rows()[0].props.onPress());
  act(() => drawer().action.onPress());
  act(() => drawer().onDismiss());
  expect(await two).toEqual([]);
  expect(currentChoice()).toBeUndefined();
  act(() => view.unmount());
});
