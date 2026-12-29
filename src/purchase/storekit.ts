import { storeNative } from '../../modules/open-reader-store';
import { parseSource, sameSource, type Store } from './store';

/**
 * The App Store itself, through our own StoreKit 2 module (#148, ADR 0075).
 * Without the module, which only a build for another platform lacks, every
 * product is out of reach and nothing is owned.
 */
export function storeKitStore(): Store {
  const native = storeNative;
  if (!native) {
    const missing = () => Promise.reject(new Error('This build has no StoreKit module.'));
    return {
      products: missing,
      purchase: missing,
      snapshot: missing,
      sync: missing,
      listen: () => () => {},
    };
  }
  return {
    products: (ids) => native.products([...ids]),
    purchase: (id) => native.purchase(id),
    async snapshot(ids) {
      const snapshot = await native.snapshot([...ids]);
      // The app can identify an empty read. It cannot lend its identity to
      // a live transaction that has none of its own (#810).
      let liveOnly = false;
      for (const item of snapshot.owned) {
        const source = parseSource(item.source);
        if (!source) liveOnly = true;
        else if (!sameSource(source, snapshot.source)) throw new Error('The purchase sources do not agree.');
      }
      return liveOnly ? { ...snapshot, source: null, liveOnlySource: snapshot.source } : snapshot;
    },
    sync: () => native.sync(),
    listen(listener) {
      const subscription = native.addListener('transaction', listener);
      return () => subscription.remove();
    },
  };
}

/** For the Debug Log: what StoreKit says this copy of the app was installed from. */
export function storeEnvironment(): Promise<string> {
  return storeNative ? storeNative.environment() : Promise.resolve('no StoreKit module');
}
