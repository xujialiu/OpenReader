import { beforeEach, describe, expect, it, vi } from 'vitest';
import { documentLinkPrompt } from '../../src/app/document-link';

const native = vi.hoisted(() => ({
  alert: vi.fn<(title: string, href?: string, buttons?: { text: string; onPress(): void }[],
    options?: { onDismiss(): void }) => void>(),
  openURL: vi.fn<(href: string) => Promise<void>>(),
}));
vi.mock('react-native', () => ({ Alert: native, Linking: native }));

const open = () => native.alert.mock.calls.at(-1)![2]!.find(button => button.text === 'Open')!.onPress();
const web = 'https://example.org/paper?id=25#results';

describe('confirmed links in imported text (#902)', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it.each([web, 'HTTP://example.org/a%20b', 'mailto:editor@example.org?subject=Some%20questions'])(
    'shows the exact destination and opens it only once on request (%s)', href => {
      const tap = documentLinkPrompt(() => true);
      tap(href);
      tap(web);
      expect(native.alert).toHaveBeenCalledTimes(1);
      expect(native.alert.mock.calls[0][1]).toBe(href);
      expect(native.openURL).not.toHaveBeenCalled();
      open();
      open();
      expect(native.openURL).toHaveBeenCalledExactlyOnceWith(href);
    },
  );

  it.each(['Cancel', 'dismiss', 'left'])('retires the decision on %s', reason => {
    let shown = true;
    const tap = documentLinkPrompt(() => shown);
    tap(web);
    const [, , buttons, options] = native.alert.mock.calls[0];
    if (reason === 'Cancel') buttons!.find(button => button.text === 'Cancel')!.onPress();
    if (reason === 'dismiss') options!.onDismiss();
    if (reason === 'left') shown = false;
    open();
    expect(native.openURL).not.toHaveBeenCalled();
    tap(web);
    expect(native.alert).toHaveBeenCalledTimes(shown ? 2 : 1);
  });

  it('does not expose a system error containing the address', async () => {
    native.openURL.mockRejectedValueOnce(new Error(web));
    documentLinkPrompt(() => true)(web);
    await open();
    expect(native.alert.mock.calls[1]).toEqual(['Could not open the link.']);
  });

  it('leaves unsupported schemes, incomplete and misleading addresses inert', () => {
    const tap = documentLinkPrompt(() => true);
    for (const href of ['file:///a', 'data:text/plain,example', 'javascript:void(0)', 'tel:12', 'other.md',
      '//example.org', 'https:/', 'https:///', 'http://?a', 'mailto:', 'mailto:no-host', 'mailto://user@example.org',
      'https://example.org@other.example', web + '\u202e', web + '\n', web + ' broken', 'https://a\\b']) {
      tap(href);
    }
    expect(native.alert).not.toHaveBeenCalled();
    expect(native.openURL).not.toHaveBeenCalled();
  });
});
