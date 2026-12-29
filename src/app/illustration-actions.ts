import * as Clipboard from 'expo-clipboard';
import { Directory, File, Paths } from 'expo-file-system';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import * as Sharing from 'expo-sharing';

export type IllustrationAction = 'share' | 'save' | 'copy';

const extensions: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
};

function removeCopy(file: File): void {
  try { if (file.exists) file.delete(); }
  catch { /* A later cleanup can retry. Photos may already have saved the picture. */ }
}

function removeExpiredCopies(outbox: Directory, now: number): void {
  try {
    for (const previous of outbox.list()) {
      if (!(previous instanceof File)) continue;
      const modified = previous.modificationTime;
      if (modified && modified < now - 86400000) removeCopy(previous);
    }
  } catch { /* Listing the cache can fail even when a new copy can be written. */ }
}

/** Use the publication's JPEG, PNG or GIF directly. For other formats, let the
 * viewer decode an embedded image and render the complete picture to PNG. */
export async function actOnIllustration(
  action: IllustrationAction,
  src: string,
  renderPng: (dataUri: string) => Promise<string>,
  stillOpen: () => boolean,
  shareAnchor?: () => Sharing.SharingOptions['anchor'],
): Promise<void> {
  const source = src.startsWith('file:') ? new File(src) : null;
  const header = source ? '' : src.slice(0, src.indexOf(','));
  let mime = source ? source.type : header.slice(5).split(';')[0].toLowerCase();
  let file = source;
  let bytes = '';

  if (!extensions[mime] || (!source && !/; *base64[\t\n\f\r ]*$/i.test(header))) {
    // The file contains the whole SVG. Its URL fragment selects the view (#569).
    const uri = source ? `data:${mime || 'image/png'};base64,${await source.base64()}${new URL(src).hash}` : src;
    if (!stillOpen()) return;
    bytes = await renderPng(uri);
    mime = 'image/png';
    file = null;
  } else if (!source) {
    // The viewer decodes a data URL. Native Copy and file writes take padded
    // base64, without URL escapes, line wrapping or the URL fragment (#565).
    const encoded = src.slice(header.length + 1).split('#', 1)[0];
    const base64 = decodeURIComponent(encoded).replace(/[\t\n\f\r ]/g, '');
    bytes = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
  }
  if (!stillOpen()) return;

  if (action === 'copy') {
    const base64 = file ? await file.base64() : bytes;
    if (stillOpen()) await Clipboard.setImageAsync(base64);
    return;
  }

  if (action === 'save') {
    const permission = await requestPermissionsAsync(true, []);
    if (!stillOpen()) return;
    if (!permission.granted) throw new Error('Allow OpenReader to add photos in Settings to save this illustration.');
  }

  // The share sheet can hand off a URI after it closes. Retain its last
  // embedded pictures for a day, separately from the short-lived Photos copy.
  const staged = !file;
  if (!file) {
    const outbox = new Directory(Paths.cache, 'illustration-' + action);
    outbox.create({ idempotent: true, intermediates: true });
    const now = Date.now();
    removeExpiredCopies(outbox, now);
    file = new File(outbox, 'Illustration-' + now + '.' + extensions[mime]);
  }
  let handedToSheet = false;
  try {
    if (staged) await file.write(bytes, { encoding: 'base64' });
    if (!stillOpen()) return;
    if (action === 'save') await Asset.create(file.uri);
    else {
      const anchor = shareAnchor?.();
      handedToSheet = true;
      await Sharing.shareAsync(file.uri, { mimeType: mime, anchor });
    }
  } finally {
    if (staged && !handedToSheet) removeCopy(file);
  }
}
