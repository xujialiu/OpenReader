import { createElement, createContext } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AddDrawer } from '../../src/app/folder-actions';
import { RenameAlert } from '../../src/app/rename-alert';

const createFolder = vi.hoisted(() => vi.fn());
vi.mock('../../src/app/routes', () => ({
  useShell: () => ({ library: { folderSnapshot: { tree: { folders: [] } }, folders: { create: createFolder } } }),
}));
vi.mock('../../src/app/drawer', () => ({
  Drawer: 'Drawer', DrawerScroll: 'DrawerScroll', DrawerRow: 'Row', DrawerRowText: 'Label',
}));
const warning = vi.hoisted(() => vi.fn());
const native = vi.hoisted(() => ({ value: '', get() { return this.value; } }));
vi.mock('react-native', () => ({ StyleSheet: { create: (styles: unknown) => styles }, Alert: { alert: warning } }));
vi.mock('../../src/app/controls', () => ({ SchemeContext: createContext(null) }));
vi.mock('@expo/ui/swift-ui/modifiers', () => ({
  disabled: (value: boolean) => ({ disabled: value }),
  autocorrectionDisabled: (value: boolean) => ({ autocorrectionDisabled: value }),
}));
vi.mock('@expo/ui/swift-ui', () => {
  const host = (name: string) => function MockNative({ children, ...props }: Record<string, unknown> & { children?: React.ReactNode }) {
    return createElement(name, props, children);
  };
  return { Alert: Object.assign(host('Alert'), { Trigger: host('Trigger'), Actions: host('Actions') }),
    Button: host('Button'), Host: host('Host'), Text: host('Text'), TextField: host('TextField'), useNativeState: () => native };
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
beforeEach(() => { warning.mockReset(); native.value = ''; });

async function editor() {
  let view!: ReactTestRenderer;
  const onSave = vi.fn();
  const onCancel = vi.fn();
  await act(async () => { view = create(createElement(RenameAlert, {
    name: '', onCancel, onSave, title: 'Create folder', saveLabel: 'Create',
    validate: (name) => name.trim().toLowerCase() === 'work' ? 'A folder with this name already exists here. Rename it first.' : null,
  })); });
  return { view, onSave, onCancel,
    alert: () => view.root.findAll((node) => String(node.type) === 'Alert')[0],
    save: () => view.root.findAll((node) => String(node.type) === 'Button' && node.props.label === 'Create')[0],
    type: (name: string) => act(async () => {
      native.value = name;
      view.root.findAll((node) => String(node.type) === 'TextField')[0].props.onTextChange(name);
    }),
    unmount: () => act(async () => view.unmount()),
  };
}

describe('submit-time folder name validation (#121)', () => {
  it('disables automatic spelling replacement on the shared name field (#318)', async () => {
    const e = await editor();
    // Configuration guard only: the real keyboard → Save → persisted-name
    // loop in manual-test/library-and-reader/name-save.py proves the behavior.
    const field = e.view.root.findAll((node) => String(node.type) === 'TextField')[0];
    expect(field.props.modifiers ?? []).toContainEqual({ autocorrectionDisabled: true });
    await e.unmount();
  });
  it('saves the native field when the JS draft missed its final character (#123)', async () => {
    const e = await editor();
    await e.type('Fictio');
    native.value = 'Fiction';
    await act(async () => e.save().props.onPress());
    expect(e.onSave).toHaveBeenCalledExactlyOnceWith('Fiction');
    await e.unmount();
  });
  it('validates and quotes native text even through an older submit callback (#123)', async () => {
    const e = await editor();
    await e.type('Wor');
    const submit = e.save().props.onPress;
    native.value = 'Work';
    await act(async () => submit());
    expect(e.onSave).not.toHaveBeenCalled();
    expect(warning.mock.calls[0][1]).toContain('“Work”');
    await e.unmount();
  });
  it('does not save a native blank even when the JS draft is nonblank (#123)', async () => {
    const e = await editor();
    await e.type('Old');
    native.value = '  ';
    await act(async () => e.save().props.onPress());
    expect(e.onSave).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
    await e.unmount();
  });
  it('can open Create folder again after a blank native submission (#1089)', async () => {
    let view!: ReactTestRenderer;
    await act(async () => { view = create(createElement(AddDrawer, {
      visible: true, folder: null, onClose() {}, onImport() {}, onSearch() {},
    })); });
    const open = () => act(async () => view.root.find(node => String(node.type) === 'Row' && node.props.icon === 'folder').props.onPress());
    const alert = () => view.root.findAll(node => String(node.type) === 'Alert')[0];
    try {
      await open();
      const first = alert();
      await act(async () => view.root.find(node => String(node.type) === 'TextField').props.onTextChange('Draft'));
      const submit = view.root.find(node => String(node.type) === 'Button' && node.props.label === 'Create');
      expect(submit.props.modifiers).toEqual([{ disabled: false }]);
      native.value = ' ';
      await act(async () => { submit.props.onPress(); first.props.onIsPresentedChange(false); });
      expect(createFolder).not.toHaveBeenCalled();
      expect(alert()).toBeUndefined();
      await open();
      expect(alert().props.isPresented).toBe(true);
      expect(alert()).not.toBe(first);
    } finally { await act(async () => view.unmount()); }
  });

  it('keeps blank disabled, but allows submitting a collision so its complete warning can be shown', async () => {
    const e = await editor();
    expect(e.save().props.modifiers).toEqual([{ disabled: true }]);
    await e.type('   ');
    await act(async () => e.save().props.onPress());
    expect(e.onSave).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled();
    await e.type('Work');
    expect(e.save().props.modifiers).toEqual([{ disabled: false }]);
    expect(warning).not.toHaveBeenCalled();
    await act(async () => e.save().props.onPress());
    expect(e.onSave).not.toHaveBeenCalled();
    expect(e.alert().props.isPresented).toBe(false);
    expect(warning.mock.calls[0][1]).toContain('“Work”');
    expect(warning.mock.calls[0][1]).toContain('already exists');
    await e.unmount();
  });
  it('returns to the same editor and draft, and allows correcting then saving the name', async () => {
    const e = await editor();
    const initial = e.alert();
    await e.type('Work');
    await act(async () => e.save().props.onPress());
    await act(async () => warning.mock.calls[0][2][1].onPress());
    expect(e.alert()).toBe(initial);
    expect(e.alert().props.isPresented).toBe(true);
    // No typing after reopening: submitting again still checks the same draft.
    await act(async () => e.save().props.onPress());
    expect(warning.mock.calls[1][1]).toContain('“Work”');
    await act(async () => warning.mock.calls[1][2][1].onPress());
    await e.type('New folder');
    await act(async () => e.save().props.onPress());
    expect(e.onSave).toHaveBeenCalledExactlyOnceWith('New folder');
    await e.unmount();
  });
  it('cancels from the warning without creating or renaming anything', async () => {
    const e = await editor();
    await e.type('Work');
    await act(async () => e.save().props.onPress());
    await act(async () => warning.mock.calls[0][2][0].onPress());
    expect(e.onCancel).toHaveBeenCalledOnce();
    expect(e.onSave).not.toHaveBeenCalled();
    await e.unmount();
  });
});
