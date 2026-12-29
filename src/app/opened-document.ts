/**
 * A Document handed over by another app — Files, Mail, a messaging app.
 *
 * iOS delivers it as a `file:` URL, twice over: once in the scene's connection
 * options when the tap launched the app cold, and again as a `url` event when
 * the app was already running. Both arrive here as the same thing, because to
 * the owner they are the same act.
 *
 * ## `Linking` is imported here, and only for what arrives
 *
 * `src/app/controls.tsx` used to be able to say that **nothing in `src/app/`
 * imports `Linking`**, which was ADR 0017's ban on a tappable route to a
 * Provider's signup, checkable by eye. That sentence is no longer true and the
 * decision has not changed, so the property is now stated the way it will stay:
 * **nothing in `src/` calls `Linking.openURL` or `Linking.canOpenURL`** except
 * `src/app/own-site.ts`, which opens only the project's own privacy policy
 * (#110), and `test/app/no-outgoing-links.test.ts` fails if that stops being
 * true. This file
 * reads two things — the URL the app was opened with, and the URLs it is handed
 * afterwards — and opens none.
 *
 * ## File ownership
 *
 * Request a copy from file providers (#733). A file in Documents/Inbox belongs
 * to the app and must be cleared after import. Only that path authorises
 * removal. Leave any other location alone, even on a legacy in-place handoff.
 * Linking delivers only the URL string, without the openInPlace flag or the
 * native URL's security scope. Expo's File.exists can return false for a file
 * the user just opened in Preview. Report this during import (ADR 0019).
 */

import { File, Paths } from 'expo-file-system';
import { useEffect, useRef } from 'react';
import { Linking } from 'react-native';

import { isMarkdownArchive, sourceFormat } from './source-format';

/** A file another app has handed over, and whether it is ours to move. */
export interface HandedOverFile {
  file: File;
  /**
   * True when iOS put the file in this app's own `Documents/Inbox/`, which it
   * does for a share rather than an open-in-place. Those are the app's to clear
   * out; everything else is the owner's file where the owner keeps it.
   */
  move: boolean;
}

/** The directory iOS copies a shared document into. Apple requires the app to empty it; that is what `move` does. */
export function isInboxFile(file: File): boolean {
  const inbox = `${Paths.document.uri.replace(/\/+$/, '')}/Inbox/`;
  return file.uri.startsWith(inbox);
}

/**
 * Hand every supported Document another app sends to `onFile`, starting with the one that
 * launched the app.
 *
 * This subscribes **once** and never again: `Linking.getInitialURL()` answers
 * with the launch URL every time it is asked, so re-running this effect replays
 * it — which means the same book added to the Library twice and a second Reader
 * pushed over the first. `onFile` is therefore kept in a ref and read at call
 * time, the way `renderer/reader-bridge.ts` keeps its callbacks: current without
 * making the subscription depend on them.
 */
export function useHandedOverDocuments(onFile: (handed: HandedOverFile) => void): void {
  const onFileRef = useRef(onFile);
  useEffect(() => {
    onFileRef.current = onFile;
  }, [onFile]);

  useEffect(() => {
    let alive = true;

    const take = (url: string | null | undefined): void => {
      if (!alive || !url) return;
      const handed = handedOver(url);
      if (handed) onFileRef.current(handed);
    };

    // The cold-launch URL. Under the UIScene life cycle UIKit puts it in the
    // scene's connection options rather than the app delegate's launch options,
    // and `ExpoAppSceneDelegate` rebuilds the launch options React Native reads
    // — so this works only because ADR 0018's plugin is in place.
    void Linking.getInitialURL().then(take, () => {});

    const subscription = Linking.addEventListener('url', (event) => take(event.url));
    return () => {
      alive = false;
      subscription.remove();
    };
  }, []);
}

/**
 * The URL as a file this app should take, or null.
 *
 * Null for anything that is not a `file:` URL and files outside the supported formats.
 * A custom scheme is not an error here — it is a deep link nothing in this app
 * claims yet. Files can also hand over unsupported extensions under a
 * broad declaration such as plain text.
 */
function handedOver(url: string): HandedOverFile | null {
  if (!url.startsWith('file://')) return null;

  const file = new File(url);
  // Check access inside the import queue so a refusal reaches the reader (#733).
  // The extension distinguishes the source formats even when iOS offers a generic MIME type.
  if (!isMarkdownArchive(file.name) && !sourceFormat(file.name, file.type)) return null;

  return { file, move: isInboxFile(file) };
}
