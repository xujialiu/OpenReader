import { describe, expect, it } from 'vitest';

import { buildIdentity, type BuildVariant } from '../../src/build/build-variant';
import { inspectArtifact } from '../../scripts/build/artifact';

const source = '1.0.2 (13)-beta13';
const localOpf = 'book = ePub(file, { openAs: "opf" });';
const legacyReader = "if (type === 'epub' || type === 'opf' || type === 'binary')";
const store = ['OpenReaderStore', 'top.xujialiu.openreader.trial', 'top.xujialiu.openreader.unlock'];
function evidence(variant: BuildVariant, readerTemplate = '`' + localOpf + '`;') {
  const identity = buildIdentity(source, variant);
  return {
    plist: { CFBundleIdentifier: 'top.xujialiu.openreader', CFBundleShortVersionString: identity.version,
      CFBundleVersion: identity.buildNumber, OpenReaderBuildVariant: variant,
      ITSAppUsesNonExemptEncryption: false, UIDeviceFamily: [1, 2], UIRequiresFullScreen: false,
      NSMicrophoneUsageDescription: 'OpenReader does not record audio.', UIBackgroundModes: ['audio'] },
    bundle: Buffer.from(`"${source}"; "openreader-variant:${variant}";\n${readerTemplate}\n${identity.purchases ? JSON.stringify(store) : ''}`),
    nativeBinaryCount: 1,
    nativeStoreModules: identity.purchases ? ['OpenReader'] : [],
  };
}

describe('artifact identity and purchase footprint (#324)', () => {
  it.each([
    ['missing', ''], ['stale', legacyReader], ['mixed', localOpf + '\n' + legacyReader],
  ])('rejects a %s local OPF reader in the final artifact', (_name, template) => {
    expect(() => inspectArtifact(source, 'debug', evidence('debug', '`' + template + '`;'))).toThrow(/local OPF/);
  });

  it('accepts an escaped OPF template and an interpolated template (#1016)', () => {
    for (const template of [JSON.stringify('<script>' + localOpf + '</script>'), '`' + localOpf + '${extra}`']) {
      expect(inspectArtifact(source, 'debug', evidence('debug', template)).variant).toBe('debug');
    }
  });

  it('does not credit a JavaScript comment as the local OPF reader (#1016)', () => {
    expect(() => inspectArtifact(source, 'debug', evidence('debug', '// ' + localOpf))).toThrow(/local OPF/);
  });

  it('rejects an escaped legacy reader alongside the current reader (#1016)', () => {
    const mixed = '`' + localOpf + '`; ' + JSON.stringify(legacyReader).replaceAll("'", '\\x27');
    expect(() => inspectArtifact(source, 'debug', evidence('debug', mixed))).toThrow(/local OPF/);
  });

  it('does not credit the static portion of an interpolated role as a whole literal (#1016)', () => {
    const free = evidence('free');
    const bundle = Buffer.from(free.bundle.toString().replace('"openreader-variant:free"', '`openreader-variant:free${suffix}`'));
    expect(() => inspectArtifact(source, 'free', { ...free, bundle })).toThrow(/JavaScript identity/);
  });

  it.each(['formal', 'free', 'debug'] as const)('checks native and embedded evidence for %s', (variant) => {
    expect(inspectArtifact(source, variant, evidence(variant))).toMatchObject({ variant, nativeBinaryCount: 1 });
  });

  it('rejects a stale bundle, mixed JS identities and an uninspected native shell', () => {
    const free = evidence('free');
    expect(() => inspectArtifact(source, 'free', { ...free, bundle: Buffer.from('openreader-variant:free') })).toThrow(/APP_VERSION/);
    expect(() => inspectArtifact(source, 'free', { ...free, bundle: Buffer.concat([free.bundle, Buffer.from('openreader-variant:formal')]) })).toThrow(/JavaScript identity/);
    expect(() => inspectArtifact(source, 'free', { ...free, nativeBinaryCount: 0 })).toThrow(/Mach-O/);
  });

  it.each(['"openreader-variant:free-old"', '/* openreader-variant:free */'])(
    'rejects an artifact without a complete free role literal (#878) %s', marker => {
      const free = evidence('free');
      const bundle = Buffer.from(free.bundle.toString().replace('"openreader-variant:free"', marker));
      expect(() => inspectArtifact(source, 'free', { ...free, bundle })).toThrow(/JavaScript identity/);
    },
  );

  it('rejects a second JavaScript role hidden by a string escape (#878)', () => {
    const free = evidence('free');
    const bundle = Buffer.concat([free.bundle, Buffer.from('\n"openreader-variant:\\x64ebug";')]);
    expect(() => inspectArtifact(source, 'free', { ...free, bundle })).toThrow(/JavaScript identity/);
  });

  it('rejects wrong native metadata even when the bundle role is correct', () => {
    const free = evidence('free');
    for (const [field, value] of Object.entries({ CFBundleIdentifier: 'demo', CFBundleShortVersionString: '1.0.1', CFBundleVersion: '13', OpenReaderBuildVariant: 'formal' })) {
      expect(() => inspectArtifact(source, 'free', { ...free, plist: { ...free.plist, [field]: value } }), field).toThrow();
    }
  });

  it.each(['free', 'debug'] as const)('rejects native, UI, controller and cache leakage into %s', (variant) => {
    const clean = evidence(variant);
    expect(() => inspectArtifact(source, variant, { ...clean, nativeStoreModules: ['OpenReader.debug.dylib'] })).toThrow(/Native purchase/);
    for (const token of ['OpenReaderStore', 'top.xujialiu.openreader.trial', 'top.xujialiu.openreader.unlock', 'purchase.json', 'purchase-debug.json', 'Restore Purchase', 'Start Free Trial']) {
      expect(() => inspectArtifact(source, variant, { ...clean, bundle: Buffer.concat([clean.bundle, Buffer.from(token)]) }), token).toThrow(/Purchase/);
    }
  });

  it('rejects formal purchase evidence found only in a comment or longer strings (#993)', () => {
    const formal = evidence('formal');
    for (const invalid of ['// ' + store.join(' '), JSON.stringify(store.map(value => value + '-old'))]) {
      const bundle = Buffer.from(formal.bundle.toString().replace(JSON.stringify(store), invalid));
      expect(() => inspectArtifact(source, 'formal', { ...formal, bundle }), invalid).toThrow(/Purchase JavaScript/);
    }
  });

  it.each(['free', 'debug'] as const)('rejects escaped purchase literals in %s (#993)', variant => {
    const clean = evidence(variant);
    for (const token of [...store, 'purchase.json', 'purchase-debug.json', 'Restore Purchase', 'Start Free Trial']) {
      const escaped = '\\x' + token.charCodeAt(0).toString(16) + token.slice(1);
      const bundle = Buffer.from(clean.bundle.toString() + '"' + escaped + '";');
      expect(() => inspectArtifact(source, variant, { ...clean, bundle }), token).toThrow(/Purchase/);
    }
  });

  it('requires the formal copy to retain both sides of its real purchase capability', () => {
    const formal = evidence('formal');
    expect(() => inspectArtifact(source, 'formal', { ...formal, nativeStoreModules: [] })).toThrow(/Native purchase/);
    expect(() => inspectArtifact(source, 'formal', { ...formal, bundle: Buffer.from(`"${source}"; "openreader-variant:formal";`) })).toThrow(/Purchase JavaScript/);
  });
});
