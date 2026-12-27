import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { NameText } from '../../src/app/name-text';

vi.mock('react-native', () => ({ Text: 'Text', StyleSheet: { create: (styles: unknown) => styles } }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it.each(['Library', 'Reader'])('rechecks the last whole word when the %s width changes but the line breaks stay the same (#859)', async surface => {
  const lines = ['The first volume ', 'Across the plains ', 'towards the sea'];
  const name = lines.join('');
  const longer = 'The first volume Across the plains…';
  const shorter = 'The first volume Across the…';
  const row = (width: number) => createElement(NameText, { name, lines: 2, width: surface === 'Reader' ? width : undefined });
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(row(160)); });
  try {
    const texts = () => tree.root.findAll(node => String(node.type) === 'Text');
    const title = texts()[0];
    const measure = (width: number) => act(async () => {
      texts()[1].props.onLayout?.({ nativeEvent: { layout: { width, height: 60 } } });
      texts()[1].props.onTextLayout({ nativeEvent: { lines: lines.map(text => ({ text })) } });
    });
    const report = (count: number) => ({ nativeEvent: { lines: Array(count).fill({ text: '' }) } });
    const trial = (candidate: string) => {
      expect(texts()[2]?.props.children).toBe(candidate);
      return texts()[2].props.onTextLayout;
    };
    await measure(160);
    const wide = trial(longer);
    await act(async () => wide(report(2)));
    expect(title.props.children).toBe(longer);
    await measure(160);
    expect(texts()).toHaveLength(2);

    await act(async () => tree.update(row(150)));
    await measure(150);
    const narrow = trial(longer);
    await act(async () => wide(report(2)));
    await act(async () => narrow(report(3)));
    await act(async () => trial(shorter)(report(2)));
    expect(title.props.children).toBe(shorter);

    await act(async () => tree.update(row(160)));
    // React Native can suppress an identical full-name line report.
    await act(async () => texts()[1].props.onLayout?.({ nativeEvent: { layout: { width: 160, height: 60 } } }));
    await act(async () => trial(longer)(report(2)));
    expect(texts()[0]).toBe(title);
    expect(title.props).toMatchObject({ children: longer, accessibilityLabel: name, numberOfLines: 2 });
  } finally {
    await act(async () => tree.unmount());
  }
});
