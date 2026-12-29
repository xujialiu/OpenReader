import { isDeepStrictEqual } from 'node:util';

import { withInfoPlist, type ConfigPlugin } from 'expo/config-plugins';

/**
 * Register a viewer that imports a copy. Linking delivers a URL string without
 * the security scope needed to read the original in iCloud Drive (#733).
 * Alternate leaves the choice of default app to the system.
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
const pdfTypes = [...kindleTypes, viewer('PDF', 'com.adobe.pdf')];
const types = [...pdfTypes, viewer('Markdown ZIP', 'public.zip-archive')];

const withEpubDocumentTypes: ConfigPlugin = (config) =>
  withInfoPlist(config, (infoPlistConfig) => {
    const plist = infoPlistConfig.modResults;

    const existing = structuredClone(plist.CFBundleDocumentTypes);
    if (existing !== undefined && ![[epub], textTypes, kindleTypes, pdfTypes, types].some(known => isDeepStrictEqual(existing, known))) {
      throw new Error('[with-epub-document-types] Info.plist already contains CFBundleDocumentTypes with a different declaration.');
    }
    const imported = structuredClone(plist.UTImportedTypeDeclarations ?? []);
    if (!Array.isArray(imported)) throw new Error('Invalid imported file types.');
    for (const declaration of [markdown, ...kindle]) {
      const held = imported.find(type => typeof type === 'object' && type !== null && 'UTTypeIdentifier' in type && type.UTTypeIdentifier === declaration.UTTypeIdentifier);
      if (held && !isDeepStrictEqual(held, declaration)) throw new Error(`Conflicting ${declaration.UTTypeDescription} file type declaration.`);
      if (!held) imported.push(declaration);
    }
    // A recognised older viewer declaration also wrote this key as true.
    const inPlace = plist.LSSupportsOpeningDocumentsInPlace;
    if (inPlace !== undefined && inPlace !== false && !(inPlace === true && existing !== undefined)) {
      throw new Error(`[with-epub-document-types] Info.plist already sets LSSupportsOpeningDocumentsInPlace to ${inPlace}. Expected false.`);
    }
    plist.UTImportedTypeDeclarations = imported;
    plist.CFBundleDocumentTypes = types;
    plist.LSSupportsOpeningDocumentsInPlace = false;
    return infoPlistConfig;
  });

export default withEpubDocumentTypes;
