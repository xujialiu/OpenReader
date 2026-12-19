import { isDeepStrictEqual } from 'node:util';

import { withInfoPlist, type ConfigPlugin } from 'expo/config-plugins';

/**
 * CFBundleDocumentTypes registers the viewer in Files and other apps. Opening in
 * place hands our app the owner's file URL; an Inbox copy can instead be moved
 * after import. Linking drops the native openInPlace flag, so opened-document
 * checks the URL against the app's own Inbox. Alternate leaves the choice of
 * default app to the system. Keep an older generated EPUB declaration upgradable.
 */
const viewer = (name: string, contentType: string) => ({
  CFBundleTypeName: name,
  CFBundleTypeRole: 'Viewer',
  LSHandlerRank: 'Alternate',
  LSItemContentTypes: [contentType],
});

const epub = viewer('EPUB', 'org.idpf.epub-container');
const markdownType = 'net.daringfireball.markdown';
const textTypes = [epub, viewer('Plain Text', 'public.plain-text'), viewer('Markdown', markdownType)];
const markdown = {
  UTTypeIdentifier: markdownType,
  UTTypeDescription: 'Markdown',
  UTTypeConformsTo: ['public.plain-text'],
  UTTypeTagSpecification: {
    'public.filename-extension': ['md', 'markdown'],
    'public.mime-type': 'text/markdown',
  },
};

const kindle = [
  ['mobi', 'com.mobipocket.ebook', 'application/x-mobipocket-ebook'],
  ['azw', 'com.amazon.azw', 'application/vnd.amazon.ebook'],
  ['azw3', 'com.amazon.azw3', 'application/vnd.amazon.mobi8-ebook'],
].map(([ext, identifier, mime]) => ({
  UTTypeIdentifier: identifier,
  UTTypeDescription: ext.toUpperCase(),
  UTTypeConformsTo: ['public.data'],
  UTTypeTagSpecification: { 'public.filename-extension': [ext], 'public.mime-type': mime },
}));
const kindleTypes = [...textTypes, ...kindle.map(type => viewer(type.UTTypeDescription, type.UTTypeIdentifier))];
const types = [...kindleTypes, viewer('PDF', 'com.adobe.pdf')];

const withEpubDocumentTypes: ConfigPlugin = (config) =>
  withInfoPlist(config, (infoPlistConfig) => {
    const plist = infoPlistConfig.modResults;

    const existing = structuredClone(plist.CFBundleDocumentTypes);
    if (existing !== undefined && ![[epub], textTypes, kindleTypes, types].some(known => isDeepStrictEqual(existing, known))) {
      throw new Error('[with-epub-document-types] Info.plist already contains CFBundleDocumentTypes with a different declaration.');
    }
    const imported = structuredClone(plist.UTImportedTypeDeclarations ?? []);
    if (!Array.isArray(imported)) throw new Error('Invalid imported file types.');
    for (const declaration of [markdown, ...kindle]) {
      const held = imported.find(type => typeof type === 'object' && type !== null && 'UTTypeIdentifier' in type && type.UTTypeIdentifier === declaration.UTTypeIdentifier);
      if (held && !isDeepStrictEqual(held, declaration)) throw new Error(`Conflicting ${declaration.UTTypeDescription} file type declaration.`);
      if (!held) imported.push(declaration);
    }
    if (plist.LSSupportsOpeningDocumentsInPlace !== undefined && plist.LSSupportsOpeningDocumentsInPlace !== true) {
      throw new Error(`[with-epub-document-types] Info.plist already sets LSSupportsOpeningDocumentsInPlace to ${plist.LSSupportsOpeningDocumentsInPlace}. Expected true.`);
    }
    plist.UTImportedTypeDeclarations = imported;
    plist.CFBundleDocumentTypes = types;
    plist.LSSupportsOpeningDocumentsInPlace = true;
    return infoPlistConfig;
  });

export default withEpubDocumentTypes;
