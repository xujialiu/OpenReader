import { generateTextEpub, textEncodingChoices } from '../core/document/text-publication';
import type { AddedDocument } from './document';
import { documentFile } from './library';

export interface EncodingChoice {
  encoding: string;
  preview: string;
}

/** Finish all asynchronous conversion before the Library commits either file or its entry. */
export async function prepareTextImport(added: AddedDocument, choose?: (choices: EncodingChoice[]) => Promise<string | null>): Promise<boolean> {
  const { identity: { id, format }, textSource } = added;
  if (!textSource || format === 'epub' || documentFile(id, 'epub').exists) return true;
  const choices = textEncodingChoices(textSource);
  let encoding: string | null;
  if (choices.length === 1) encoding = choices[0].encoding;
  else {
    if (!choose) throw new Error('Choose the text encoding to read this file.');
    encoding = await choose(choices);
  }
  if (encoding === null) return false;
  added.readingCopy = await generateTextEpub(textSource, format, encoding, added.title, id);
  return true;
}
