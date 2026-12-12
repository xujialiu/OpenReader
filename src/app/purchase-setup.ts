/** Formal-variant StoreKit startup. Metro substitutes a storage-free no-op for free/Debug (#324). */
import { Directory, File, Paths } from 'expo-file-system';
import { AppState } from 'react-native';

import { offlineNative } from '../../modules/open-reader-offline';
import { debugLog } from '../debug/debug-log';
import { PURCHASE_LOCK } from '../purchase/mode';
import { createPurchases, type Purchases } from '../purchase/purchases';
import { purchaseCacheStore } from '../purchase/cache';
import { storeKitStore } from '../purchase/storekit';
import { configurePurchases } from './purchase';
import { alertAsker } from './purchase-alert';

const folder = () => new Directory(Paths.document.parentDirectory, 'Library', 'Application Support');
const RECORD = 'purchase.json';

function readRecord(): unknown {
  const directory = folder();
  const file = new File(directory, RECORD);
  if (!file.exists) {
    // Expo also returns false when access is denied. Only a newly created
    // directory or a successful listing can establish that the file is absent.
    if (!directory.exists) {
      directory.create();
      return null;
    }
    if (!directory.list().some((entry) => entry.name === RECORD)) return null;
  }
  return JSON.parse(file.textSync());
}

function writeRecord(value: unknown): void {
  // A failed in-place write can leave even a first launch with an unreadable
  // backup. Keep the last complete file or no file at all (#549).
  if (!offlineNative) throw new Error('Atomic purchase storage is unavailable.');
  folder().create({ intermediates: true, idempotent: true });
  offlineNative.writeJson(new File(folder(), RECORD).uri, JSON.stringify(value));
}

let current: Purchases | null = null;

function configure(): void {
  if (!PURCHASE_LOCK) {
    configurePurchases(null);
    return;
  }
  current = createPurchases({
    lockOn: true,
    store: storeKitStore(),
    record: purchaseCacheStore(readRecord, writeRecord),
    ask: alertAsker,
    now: () => Date.now(),
    log: (line) => debugLog('purchase', line),
  });
  configurePurchases(current);
}

export function startPurchases(): () => void {
  configure();
  const foreground = AppState.addEventListener('change', (state) => {
    if (state === 'active') void current?.refresh();
  });
  return () => {
    foreground.remove();
    current = null;
    configurePurchases(null);
  };
}
