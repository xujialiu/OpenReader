import type { ExportedConfig, ExportedConfigWithProps, InfoPlist } from 'expo/config-plugins';
import { describe, expect, it } from 'vitest';

import withEpubDocumentTypes from '../../plugins/with-epub-document-types';

/**
 * ADR 0019, the half that is not JavaScript: iOS is told this app opens EPUBs,
 * or the app is absent from Files' "Open in" and from every share sheet — with
 * no error, anywhere, to explain the absence.
 *
 * The plugin runs at prebuild, which no other test in this suite reaches, so
 * this is the only thing that would notice it being undone. It is plain
 * TypeScript against a plain object, so unlike the rest of `src/app/` it can be
 * run here at all.
 *
 * Both refusals are tested as well as both writes. They follow ADR 0018's
 * fail-closed config-plugin rule — every edit fails the prebuild if what
 * it expects is not there — and a refusal nobody has watched fire is a comment.
 */

/** A generated Info.plist, as the mod receives it. Only `modResults` is read by this plugin. */
function generated(plist: InfoPlist): ExportedConfigWithProps<InfoPlist> {
  return { name: 'OpenReader', slug: 'openreader', modResults: plist } as ExportedConfigWithProps<InfoPlist>;
}

async function run(plist: InfoPlist): Promise<InfoPlist> {
  const config = withEpubDocumentTypes({ name: 'OpenReader', slug: 'openreader' }) as ExportedConfig;
  const mod = config.mods?.ios?.infoPlist;
  if (!mod) throw new Error('The plugin registered no iOS Info.plist mod at all.');
  const result = await mod(generated(plist));
  return result.modResults;
}

describe('ADR 0019: iOS is told this app opens EPUBs', () => {
  it('declares each supported source format and its Apple type', async () => {
    const plist = await run({});
    // The system's own type on Apple platforms — `UTType(mimeType:
    // "application/epub+zip")` resolves to it, which is what the file picker in
    // src/app/document.ts already relies on. Declaring a type of our own would
    // be a second declaration of one fact.
    expect(plist.CFBundleDocumentTypes).toEqual([
      {
        CFBundleTypeName: 'EPUB',
        CFBundleTypeRole: 'Viewer',
        LSHandlerRank: 'Alternate',
        LSItemContentTypes: ['org.idpf.epub-container'],
      },
      { CFBundleTypeName: 'Plain Text', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', LSItemContentTypes: ['public.plain-text'] },
      { CFBundleTypeName: 'Markdown', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', LSItemContentTypes: ['net.daringfireball.markdown'] },
      ...[['MOBI', 'com.mobipocket.ebook'], ['AZW', 'com.amazon.azw'], ['AZW3', 'com.amazon.azw3']].map(([name, type]) => ({
        CFBundleTypeName: name, CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', LSItemContentTypes: [type],
      })),
      { CFBundleTypeName: 'PDF', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', LSItemContentTypes: ['com.adobe.pdf'] },
      { CFBundleTypeName: 'Markdown ZIP', CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Alternate', LSItemContentTypes: ['public.zip-archive'] },
    ]);
  });

  it('requests a readable copy from file providers, including after a prebuild upgrade (#733)', async () => {
    const plist = await run({});
    expect(plist.LSSupportsOpeningDocumentsInPlace).toBe(false);
    const previous = { ...structuredClone(plist), LSSupportsOpeningDocumentsInPlace: true };
    expect(await run(previous)).toEqual(plist);
  });

  it('leaves everything else in the generated Info.plist alone', async () => {
    const plist = await run({ CFBundleDisplayName: 'OpenReader', UIBackgroundModes: ['audio'] });
    expect(plist.CFBundleDisplayName).toBe('OpenReader');
    expect(plist.UIBackgroundModes).toEqual(['audio']);
  });

  it('accepts its EPUB declaration and in-place flag on the next prebuild', async () => {
    const previous = await run({});
    const parsed = structuredClone(previous);
    const types = parsed.CFBundleDocumentTypes;
    if (!Array.isArray(types)) throw new Error("Expected the generated document types array");
    parsed.CFBundleDocumentTypes = types.map(type => Object.assign(Object.create(null), type));
    expect(await run(parsed)).toEqual(previous);
  });

  it('upgrades the previous declarations without importing a custom PDF type', async () => {
    const current = await run({});
    const previous = structuredClone(current);
    const types = previous.CFBundleDocumentTypes;
    if (!Array.isArray(types)) throw new Error('Expected the generated document types array');
    types.pop();
    expect(await run(previous)).toEqual(current);
    types.pop();
    expect(await run(previous)).toEqual(current);
    expect(current.UTImportedTypeDeclarations).not.toContainEqual(expect.objectContaining({ UTTypeIdentifier: 'com.adobe.pdf' }));
  });

  it('fails the prebuild when something else already declares document types', async () => {
    await expect(run({ CFBundleDocumentTypes: [] })).rejects.toThrow(/already contains\s+CFBundleDocumentTypes/);
  });

  it('fails the prebuild when something else already sets the in-place key', async () => {
    await expect(run({ LSSupportsOpeningDocumentsInPlace: true })).rejects.toThrow(/already sets\s+LSSupportsOpeningDocumentsInPlace/);
  });
});
