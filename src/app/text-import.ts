import { isKindleFormat, needsReadingCopy } from '../core/document/identity';
import { generateKindleEpub } from '../core/document/kindle-publication';
import { generateTextEpub, textEncodingChoices } from '../core/document/text-publication';
import type { AddedDocument } from './document';

export interface EncodingChoice {
  encoding: string;
  preview: string;
}

/** Finish all asynchronous conversion before the Library commits either file or its entry. */
export async function prepareReadingCopy(added: AddedDocument, choose?: (choices: EncodingChoice[]) => Promise<string | null>): Promise<boolean> {
  const { identity: { id, format }, sourceBytes } = added;
  if (!sourceBytes || !needsReadingCopy(format)) return true;
  if (isKindleFormat(format)) {
    added.readingCopy = await generateKindleEpub(sourceBytes, added.title, id);
    return true;
  }
  const choices = added.manuscript ? [{ encoding: added.manuscript.encoding, preview: '' }] : textEncodingChoices(sourceBytes);
  let encoding: string | null;
  if (choices.length === 1) encoding = choices[0].encoding;
  else {
    if (!choose) throw new Error('Choose the text encoding to read this file.');
    encoding = await choose(choices);
  }
  if (encoding === null) return false;
  added.readingCopy = generateTextEpub(sourceBytes, format, encoding, added.title, id, added.manuscript?.images);
  return true;
}
