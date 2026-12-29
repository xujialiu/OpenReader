import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';

import { APP_VERSION } from '../../src/build/app-version';
import { buildIdentity } from '../../src/build/build-variant';
import { inspectBundle, nativeEvidence } from '../../scripts/build/artifact';
import { bundleSources } from '../../scripts/build/source-map.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const folders: string[] = [];
const temporary = () => { const dir = mkdtempSync(path.join(tmpdir(), 'openreader-artifact-')); folders.push(dir); return dir; };
const macho = (text = '') => Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from(text)]);
afterEach(() => { for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it('inspects framework and debug-dylib binaries once through internal symlinks', () => {
  const app = temporary();
  mkdirSync(path.join(app, 'Frameworks', 'Store.framework', 'Versions', 'A'), { recursive: true });
  writeFileSync(path.join(app, 'OpenReader'), macho());
  writeFileSync(path.join(app, 'OpenReader.debug.dylib'), macho());
  writeFileSync(path.join(app, 'Frameworks/Store.framework/Versions/A/Store'), macho('OpenReaderStore'));
  symlinkSync('A', path.join(app, 'Frameworks/Store.framework/Versions/Current'));
  symlinkSync('Versions/Current/Store', path.join(app, 'Frameworks/Store.framework/Store'));
  const result = nativeEvidence(app);
  expect(result.nativeBinaryCount).toBe(3);
  expect(result.nativeStoreModules).toEqual(['Frameworks/Store.framework/Versions/A/Store']);
});

it('rejects external symlinks instead of silently skipping an uninspected binary', () => {
  const app = temporary(), outside = temporary();
  writeFileSync(path.join(outside, 'Store'), macho('OpenReaderStore'));
  symlinkSync(path.join(outside, 'Store'), path.join(app, 'Store'));
  expect(() => nativeEvidence(app)).toThrow(/symlink leaves/);
});

it('checks the source inventory as well as purchase strings', () => {
  const bundle = Buffer.from(`"${APP_VERSION}"; "openreader-variant:free"`);
  expect(inspectBundle(APP_VERSION, 'free', bundle, ['/src/app/purchase-free.ts']).sourceMapChecked).toBe(true);
  expect(() => inspectBundle(APP_VERSION, 'free', bundle, ['/src/purchase/products.ts'])).toThrow(/purchase graph/);
  expect(() => inspectBundle(APP_VERSION, 'free', bundle, [])).toThrow(/no modules/);
});

it.each([
  { sourceRoot: '/src/purchase', sources: ['products.ts'] },
  { sourceRoot: '.', sources: ['src/build/../app/purchase.ts'] },
  { sources: ['./modules/open-reader-store/index.ts'] },
])('checks the resolved source-map path in a free bundle (#873) %j', paths => {
  const bundle = Buffer.from(`"${APP_VERSION}"; "openreader-variant:free"`);
  const sources = bundleSources({ version: 3, ...paths });
  expect(() => inspectBundle(APP_VERSION, 'free', bundle, sources)).toThrow(/purchase graph/);
  const allowed = bundleSources({ version: 3, sourceRoot: './src/app', sources: ['purchase-free.ts'] });
  expect(inspectBundle(APP_VERSION, 'free', bundle, allowed).paidSources).toEqual([]);
});

it.each(['/src/app/purchase-free.ts', 'src/app/purchase-setup-free.ts', path.join(root, 'src/app/purchase-ui-free.tsx')])(
  'rejects a formal inventory containing %s even alongside paid modules (#998)', replacement => {
    const bundle = Buffer.from(`"${APP_VERSION}"; "openreader-variant:formal"; "OpenReaderStore";
      "top.xujialiu.openreader.trial"; "top.xujialiu.openreader.unlock";`);
    const sources = ['/src/purchase/products.ts', '/src/app/purchase.ts', '/src/app/purchase-setup.ts', '/src/app/purchase-ui.tsx'];
    expect(inspectBundle(APP_VERSION, 'formal', bundle, sources).paidSources).toEqual(sources);
    expect(() => inspectBundle(APP_VERSION, 'formal', bundle, [...sources, replacement])).toThrow(/purchase graph/);
  },
);

// Each CLI case starts two fresh Node processes with the TypeScript loader (#599).
const cliOptions = { timeout: 15_000 };
it.each(['flat', 'indexed'])('executes the bundle-check CLI with a %s map through a symlink and fails closed', cliOptions, (format) => {
  const dir = temporary();
  const bundle = path.join(dir, 'main.jsbundle');
  writeFileSync(bundle, `"${APP_VERSION}"; "openreader-variant:free"`);
  const flat = { version: 3, sources: ['/src/app/purchase-free.ts'] };
  const map = format === 'flat' ? flat : { version: 3, sections: [{ offset: { line: 0, column: 0 }, map: flat }] };
  writeFileSync(`${bundle}.map`, JSON.stringify(map));
  const entry = path.join(dir, 'check-bundle.ts');
  symlinkSync(path.join(root, 'scripts/verify-bundle.ts'), entry);
  const args = ['--require', 'tsx/cjs', entry, '--bundle', bundle, '--variant', 'free'];
  const result = JSON.parse(execFileSync(process.execPath, args, { cwd: root, encoding: 'utf8' }));
  expect(result).toMatchObject({ variant: 'free', sourceMapChecked: true, paidSources: [] });
  writeFileSync(bundle, `"${APP_VERSION}"; "openreader-variant:formal"`);
  const rejected = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  expect(rejected.status).not.toBe(0);
  expect(rejected.stderr).toContain('JavaScript identity');
});

it.skipIf(process.platform !== 'darwin')('executes the app verifier against a local fixture, including native metadata and the embedded bundle', cliOptions, () => {
  const dir = temporary(), app = path.join(dir, 'OpenReader.app');
  mkdirSync(app);
  const identity = buildIdentity(APP_VERSION, 'free');
  writeFileSync(path.join(app, 'Info.plist'), `<?xml version="1.0"?><plist version="1.0"><dict>
    <key>CFBundleIdentifier</key><string>top.xujialiu.openreader</string>
    <key>CFBundleExecutable</key><string>OpenReader</string>
    <key>CFBundleShortVersionString</key><string>${identity.version}</string>
    <key>CFBundleVersion</key><string>${identity.buildNumber}</string>
    <key>OpenReaderBuildVariant</key><string>free</string>
    <key>ITSAppUsesNonExemptEncryption</key><false/>
    <key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
    <key>UIRequiresFullScreen</key><false/>
    <key>NSMicrophoneUsageDescription</key><string>Not used.</string>
    <key>UIBackgroundModes</key><array><string>audio</string></array>
  </dict></plist>`);
  writeFileSync(path.join(app, 'OpenReader'), macho());
  writeFileSync(path.join(app, 'main.jsbundle'), `"${APP_VERSION}"; "openreader-variant:free";\n'book = ePub(file, { openAs: "opf" });';`);
  const args = ['--require', 'tsx/cjs', 'scripts/verify-build.ts', '--app', app, '--variant', 'free'];
  expect(JSON.parse(execFileSync(process.execPath, args, { cwd: root, encoding: 'utf8' }))).toMatchObject({ variant: 'free', nativeBinaryCount: 1 });
  // Non-ASCII text puts the WebView template in UTF-16 storage (#1016).
  const template = '阅读 <script>book = ePub(file, { openAs: "opf" });</script>';
  const compiled = compileFixture(`print("${APP_VERSION}", "openreader-variant:free", ${JSON.stringify(template)});`);
  expect(compiled.includes('book = ePub(file')).toBe(false);
  writeFileSync(path.join(app, 'main.jsbundle'), compiled);
  expect(JSON.parse(execFileSync(process.execPath, args, { cwd: root, encoding: 'utf8' }))).toMatchObject({ variant: 'free' });
  writeFileSync(path.join(app, 'OpenReader.debug.dylib'), macho('OpenReaderStore'));
  const rejected = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  expect(rejected.status).not.toBe(0);
  expect(rejected.stderr).toContain('Native purchase module');
});

it('also distinguishes complete literals in a plain Metro bundle and rejects ambiguous identities', () => {
  const version = '1.0.2 (13)-beta13';
  const js = Buffer.from(`show('${version}', 'openreader-variant:free');`);
  expect(inspectBundle(version, 'free', js).embeddedVersion).toBe(version);
  expect(() => inspectBundle('1.0.2 (13)', 'free', js)).toThrow(/APP_VERSION/);
  const mixed = Buffer.concat([js, Buffer.from('show("1.0.2 (13)");')]);
  expect(() => inspectBundle(version, 'free', mixed)).toThrow(/exactly one/);
});

function compileFixture(source: string) {
  const directory = temporary();
  const js = path.join(directory, 'version.js');
  const hbc = path.join(directory, 'version.hbc');
  const bin = process.platform === 'darwin' ? 'osx-bin/hermesc' : process.platform === 'win32' ? 'win64-bin/hermesc.exe' : 'linux64-bin/hermesc';
  const compiler = path.join(path.dirname(require.resolve('hermes-compiler/package.json')), 'hermesc', bin);
  writeFileSync(js, source);
  execFileSync(compiler, ['-emit-binary', '-out', hbc, js]);
  return readFileSync(hbc);
}

it('requires a whole Hermes role marker even when a longer literal contains its bytes (#878)', () => {
  const stale = compileFixture(`print("${APP_VERSION}", "openreader-variant:free-old");`);
  expect(stale.includes('openreader-variant:free')).toBe(true);
  expect(() => inspectBundle(APP_VERSION, 'free', stale)).toThrow(/JavaScript identity/);
  const mixed = compileFixture(`print("${APP_VERSION}", "openreader-variant:free", "openreader-variant:debug");`);
  expect(() => inspectBundle(APP_VERSION, 'free', mixed)).toThrow(/JavaScript identity/);
});

it('reads the complete Hermes version literal when one Beta starts with the name of another (#428)', () => {
  const bundle = compileFixture('print("1.0.2 (13)-beta13", "openreader-variant:free");');
  expect(inspectBundle('1.0.2 (13)-beta13', 'free', bundle).embeddedVersion).toBe('1.0.2 (13)-beta13');
  for (const stale of ['1.0.2 (13)-beta1', '1.0.2 (13)']) {
    expect(() => inspectBundle(stale, 'free', bundle)).toThrow(/APP_VERSION/);
  }
});

it('requires complete Hermes store and product identifiers in formal (#993)', () => {
  const bundle = (unlock: string) => compileFixture(
    `print("${APP_VERSION}", "openreader-variant:formal", "OpenReaderStore", "top.xujialiu.openreader.trial", "${unlock}");`,
  );
  const id = 'top.xujialiu.openreader.unlock';
  expect(() => inspectBundle(APP_VERSION, 'formal', bundle(id + '-old'))).toThrow(/Purchase JavaScript/);
  expect(inspectBundle(APP_VERSION, 'formal', bundle(id)).variant).toBe('formal');
});
