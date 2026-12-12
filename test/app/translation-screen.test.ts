import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { TranslationScreen } from '../../src/app/translation-screen';
import { forgetTranslationKey, readTranslationKey, saveTranslationKey } from '../../src/keys/store';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const store = vi.hoisted(() => ({ key: null as string | null, refuseDelete: false, write: vi.fn<() => Promise<void>>() }));
vi.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  getItemAsync: async () => store.key,
  deleteItemAsync: async () => {
    if (store.refuseDelete) throw new Error('Delete refused');
    store.key = null;
  },
  setItemAsync: async (_entry: string, value: string) => { await store.write(); store.key = value; },
}));
vi.mock('../../src/app/routes', () => ({ useShell: () => ({ settings: { lookup: { service: 'microsoft' } } }) }));
vi.mock('../../src/app/controls', () => ({
  SettingsPage: 'Page', SettingsGroup: 'Group', FieldRow: 'Field', ActionRow: 'Action',
  Footnote: 'Footnote', SwitchRow: 'Switch', TextRow: 'Text', ValueRow: 'Value',
}));

it.each(['delete', 'write'] as const)('keeps the replacement and shows what is saved after a refused %s (#429)', async (failure) => {
  store.key = 'previous';
  store.refuseDelete = failure === 'delete';
  if (failure === 'write') store.write.mockRejectedValueOnce(new Error('Write refused'));
  let page!: ReactTestRenderer;
  await act(async () => { page = create(createElement(TranslationScreen)); });
  try {
    const field = () => page.root.findByProps({ label: 'API key' });
    const remove = () => page.root.findAllByProps({ label: 'Remove key' });
    expect(remove()).toHaveLength(1);
    await act(async () => field().props.onChangeText('replacement'));
    await act(async () => page.root.findByProps({ label: 'Save key' }).props.onPress());
    expect(field().props.value).toBe('replacement');
    expect(page.root.findByProps({ title: 'Microsoft Translator' }).props.footer.props.children).toContain('Try again');
    await act(async () => field().props.onChangeText(''));
    const retained = failure === 'delete';
    expect((await readTranslationKey()).outcome).toBe(retained ? 'found' : 'absent');
    expect(field().props.placeholder).toBe(retained ? 'Saved — enter to replace' : 'Enter key');
    expect(remove()).toHaveLength(retained ? 1 : 0);
    store.refuseDelete = false;
    await act(async () => field().props.onChangeText('retry'));
    await act(async () => page.root.findByProps({ label: 'Save key' }).props.onPress());
    expect((await readTranslationKey()).outcome).toBe('found');
    expect(field().props.value).toBe('');
    expect(remove()).toHaveLength(1);
  } finally {
    await act(async () => page.unmount());
  }
});

it('shows the saved key on a visit opened during replacement and allows removal (#560)', async () => {
  store.key = 'previous';
  store.refuseDelete = false;
  const pending = Promise.withResolvers<void>();
  store.write.mockReturnValueOnce(pending.promise);
  let page!: ReactTestRenderer;
  const open = async () => { await act(async () => { page = create(createElement(TranslationScreen)); }); };
  const field = () => page.root.findByProps({ label: 'API key' });
  await open();
  try {
    await act(async () => field().props.onChangeText('replacement'));
    await act(async () => page.root.findByProps({ label: 'Save key' }).props.onPress());
    expect(store.key).toBeNull();
    await act(async () => page.unmount());
    await open();
    await act(async () => pending.resolve());
    expect((await readTranslationKey()).outcome).toBe('found');
    expect(field().props.placeholder).toBe('Saved — enter to replace');
    await act(async () => page.root.findByProps({ label: 'Remove key' }).props.onPress());
    expect((await readTranslationKey()).outcome).toBe('absent');
    expect(field().props.placeholder).toBe('Enter key');
  } finally {
    pending.resolve();
    await act(async () => page.unmount());
  }
});

it('keeps a later removal after an overlapping Translator save (#560)', async () => {
  store.refuseDelete = false;
  const save = saveTranslationKey('replacement');
  const remove = forgetTranslationKey();
  expect((await save).outcome).toBe('done');
  expect((await remove).outcome).toBe('done');
  expect((await readTranslationKey()).outcome).toBe('absent');
});
