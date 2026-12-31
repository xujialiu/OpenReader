/**
 * **Sync**: the Sync Folder, and the switch that proves it (issue #20).
 *
 * Off, the address, the username and the password can be typed. On, they are
 * frozen and the place follows the owner between devices. Turning it on runs
 * the connection check and it stays on only if the check passed — the same
 * shape a Provider's Enable has, for the same reason: the way to edit a thing
 * that is in use is to stop using it first, and the moment of turning it on is
 * the one place a check can run once rather than on every keystroke.
 *
 * The password goes to the Keychain as it is typed, the way a Provider's key
 * does, and never into the settings file. The Device Name is not here: it is a
 * fact about the device, not a choice (`library.ts`).
 *
 * One status line under the switch's card: what the last sync did, or why the
 * switch would not go on. It carries a fact each time — a time, a count, a
 * refusal — which is what a line has to do to be here at all. What is happening
 * now (`Checking the folder…`, or `Turn off to edit.` while it is on) is the line
 * under the switch's own label, and the switch comes before the folder, as a
 * Provider's comes before its fields (design 0041). A password the Keychain
 * would not keep is said under the Folder card, beside the field it is about.
 */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { forgetSyncPassword, readSyncPassword, saveSyncPassword } from '../keys/store';
import { syncWarning, type SyncOutcome } from '../core/sync/transport';

import { FieldRow, Footnote, SettingsGroup, SettingsPage, SwitchRow } from './controls';
import { useShell } from './routes';

/** The status line: the last sync in one sentence, or the reason the switch went back off. */
function statusLine(last: SyncOutcome | null, refused: string | null, folderMissing: boolean): string | null {
  if (refused) return refused;
  if (folderMissing) return 'The folder is not there yet. It is created at the first sync.';
  if (!last) return null;
  const when = new Date(last.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const warning = syncWarning(last);
  const detail = warning ? ` ${warning}` : '';
  if (last.result === 'ok') {
    const moved = last.adopted.length;
    const migration = last.completedLegacyMerge ? ' Future progress from devices still writing only to xujialiu-positions.json will no longer appear here.' : '';
    return `Synced at ${when}${moved ? `, ${moved} place${moved === 1 ? '' : 's'} updated` : ''}.${detail}${migration}`;
  }
  return `Sync at ${when} failed: ${last.error}${detail}`;
}

export function SyncScreen() {
  const { settings, setSettings, retrySettingsRead, sync, syncLast } = useShell();
  useEffect(() => { retrySettingsRead?.(); }, [retrySettingsRead]);
  const [password, setPassword] = useState('');
  const [passwordState, setPasswordState] = useState<'loading' | 'saving' | 'ready' | 'refused'>('loading');
  const passwordEdit = useRef(0);
  const config = useMemo(() => ({ url: settings.sync.url, username: settings.sync.username, password }),
    [settings.sync.url, settings.sync.username, password]);
  const [pending, setPending] = useState<typeof config | null>(null);
  const checking = pending === config;
  const activeCheck = useRef<symbol | null>(null);
  useLayoutEffect(() => () => { activeCheck.current = null; }, [config]);
  const [refused, setRefused] = useState<string | null>(null);
  /** What the Keychain said about the password, said under the Folder card rather than as the switch's refusal. */
  const [keychain, setKeychain] = useState<string | null>(null);
  /**
   * What the check found about the folder, and which run was the last one
   * when it found it. The folder line is true only until a run completes after
   * the check — the first sync creates the folder — so it is shown while
   * `syncLast` is still the outcome the check saw, and derived rather than
   * cleared, because the run's completion is the fact and not an event to
   * chase.
   */
  const [folderCheck, setFolderCheck] = useState<{ missing: boolean; before: SyncOutcome | null } | null>(null);
  const folderMissing = folderCheck !== null && folderCheck.missing && syncLast === folderCheck.before;

  useEffect(() => {
    let mounted = true;
    void readSyncPassword().then((lookup) => {
      if (!mounted) return;
      if (lookup.outcome === 'found') setPassword(lookup.secret);
      if (lookup.outcome === 'refused') setKeychain(`The Keychain would not say whether a password is saved: ${lookup.refusal.message}`);
      setPasswordState(lookup.outcome === 'refused' ? 'refused' : 'ready');
    });
    return () => {
      mounted = false;
    };
  }, []);

  const locked = settings.sync.enabled || checking || !!retrySettingsRead;

  // A field event and a switch press can share one render. Retire the
  // previous check immediately, and only check an edit after it renders (#1097).
  const latestEdit = useRef(0);
  const [shownEdit, setShownEdit] = useState(0);
  const editable = useRef(false);
  useLayoutEffect(() => {
    editable.current = !locked;
    return () => { editable.current = false; };
  }, [locked]);

  const beginEdit = () => {
    if (locked || !editable.current) return false;
    activeCheck.current = null;
    setRefused(null);
    setPending(null);
    setShownEdit(++latestEdit.current);
    return true;
  };

  const changeFolder = (key: 'url' | 'username', value: string) => {
    if (!beginEdit()) return;
    setSettings(was => was.sync.enabled ? was : { ...was, sync: { ...was.sync, [key]: value } });
  };

  const changePassword = (next: string) => {
    if (passwordState === 'loading' || !beginEdit()) return;
    // A sync reads the Keychain, even when the check used a typed draft.
    // Only the last edit can establish that the two agree (#539).
    const edit = ++passwordEdit.current;
    setPassword(next);
    setPasswordState('saving');
    setKeychain(null);
    void (next ? saveSyncPassword(next) : forgetSyncPassword()).then((change) => {
      if (edit !== passwordEdit.current) return;
      setPasswordState(change.outcome === 'refused' ? 'refused' : 'ready');
      setKeychain(change.outcome === 'refused' ? `The password could not be saved: ${change.refusal.message}` : null);
    });
  };

  /**
   * On is a claim that the folder answers, so the claim is checked before it is
   * made. Off is always allowed: it stops the next run and unfreezes the fields,
   * and the values stay where they are.
   */
  const toggle = async (on: boolean) => {
    if (on && (!editable.current || shownEdit !== latestEdit.current || passwordState !== 'ready')) return;
    const attempt = Symbol();
    activeCheck.current = on ? attempt : null;
    setRefused(null);
    if (!on) {
      setPending(null);
      setFolderCheck(null);
      setSettings((was) => ({ ...was, sync: { ...was.sync, enabled: false } }));
      return;
    }
    setPending(config);
    const checked = await sync.check(config.url, config.username, config.password);
    if (activeCheck.current !== attempt) return;
    activeCheck.current = null;
    setPending(null);
    if (!checked.ok) {
      setRefused(checked.reason);
      return;
    }
    setFolderCheck({ missing: checked.folderMissing, before: syncLast });
    // The first sync is the switch's own doing, and it runs from `use-sync.ts`
    // once these settings are in force — a poke from here would run before
    // they are, read the switch as off, and do nothing.
    setSettings((was) => was.sync.url === settings.sync.url && was.sync.username === settings.sync.username
      ? { ...was, sync: { ...was.sync, enabled: true } }
      : was);
  };

  const line = statusLine(syncLast, refused, folderMissing);

  return (
    <SettingsPage>
      <SettingsGroup footer={line
        ? <Footnote attention={!!refused || !!syncLast?.warning || syncLast?.result === 'error' || syncLast?.result === 'frozen'}>{line}</Footnote> : undefined}>
        <SwitchRow label="Keep my place across devices" value={settings.sync.enabled} disabled={checking || !!retrySettingsRead || (passwordState !== 'ready' && !settings.sync.enabled)}
          onChange={(on) => void toggle(on)}
          note={checking ? 'Checking the folder…' : settings.sync.enabled ? 'Turn off to edit.' : undefined} />
      </SettingsGroup>

      <SettingsGroup title="Folder" footer={keychain ? <Footnote attention>{keychain}</Footnote> : undefined}>
        <FieldRow
          label="Address"
          value={settings.sync.url}
          editable={!locked}
          keyboard="url"
          placeholder="https://"
          onChangeText={(url) => changeFolder('url', url)}
        />
        <FieldRow
          label="Username"
          value={settings.sync.username}
          editable={!locked}
          onChangeText={(username) => changeFolder('username', username)}
        />
        <FieldRow label="Password" value={password} editable={passwordState !== 'loading' && !locked} secure onChangeText={changePassword} placeholder="Not set" />
      </SettingsGroup>
    </SettingsPage>
  );
}
