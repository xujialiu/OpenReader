import type { File } from 'expo-file-system';
import { Alert } from 'react-native';

import { MARKDOWN_ARCHIVE_LIMIT, openMarkdownArchive } from '../core/document/markdown-archive';
import { decodePublicationText, textEncodingChoices } from '../core/document/text-encoding';
import { markdownReferences } from '../core/document/text-markdown';
import { titleFromFileName } from './document';
import { chooseManuscripts } from './markdown-choice';
import { connectManuscripts, type ImportedManuscript } from './markdown-links';
import type { AddOptions, Library } from './use-library';

type Added = NonNullable<Awaited<ReturnType<Library['add']>>>;

export async function importMarkdownArchive(library: Library, source: File, options: AddOptions,
  prepare: (entry: Added['entry']) => void, complete: () => void): Promise<Added | null> {
  // Hold the selected bytes across prompts. A file provider can replace or withdraw the file later.
  const folder = options.folder === undefined ? library.folders.getSnapshot().tree.current : options.folder;
  const root = titleFromFileName(source.name);
  if (source.size > MARKDOWN_ARCHIVE_LIMIT) throw new Error('Choose a Markdown ZIP of 128 MB or smaller.');
  const archive = openMarkdownArchive(await source.bytes());
  const { paths } = archive;
  if (!paths.length) throw new Error('This ZIP contains no Markdown files.');
  const selected = paths.length === 1 ? paths : await chooseManuscripts(paths);
  const batch = selected.length > 1;
  const imported: ImportedManuscript[] = [];
  const notices: string[] = [];
  const connect = () => connectManuscripts(imported, id => !!library.current(id));
  let added = 0;
  for (const path of selected) {
    try {
      const bytes = archive.manuscript(path);
      const choices = textEncodingChoices(bytes);
      const encoding = choices.length === 1 ? choices[0].encoding : await options.chooseEncoding?.(choices);
      if (!encoding) {
        if (batch) notices.push(`Skipped “${path}”.`);
        continue;
      }
      const { images, links } = markdownReferences(decodePublicationText(bytes, encoding));
      const manuscript = { ...await archive.prepare(path, images), bytes, path, encoding };
      const subfolders = batch ? [root, ...path.split('/').slice(0, -1)] : [];
      const result = await library.add(source, { ...options, move: false, folder, subfolders, manuscript });
      if (result) imported.push({ id: result.entry.id, path, links });
      if (!batch) {
        // Even the only selected manuscript may address itself by filename.
        const warnings = connect();
        if (warnings.length) library.report(warnings.join('\n\n'), 'import');
        return result;
      }
      if (!result) {
        notices.push(`Skipped “${path}”.`);
        continue;
      }
      if (result.duplicate) notices.push(`Already in Library: ${path}`);
      else {
        added++;
        prepare(result.entry);
      }
    } catch (error) {
      if (!batch) throw error;
      notices.push(`“${path}” — ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (batch) {
    notices.push(...connect());
    if (added) complete();
    if (notices.length) await new Promise<void>(resolve => {
      Alert.alert(`Imported ${added} of ${selected.length}`, notices.join('\n\n'),
        [{ text: 'OK', onPress: () => resolve() }], { cancelable: true, onDismiss: resolve });
    });
  }
  return null;
}
