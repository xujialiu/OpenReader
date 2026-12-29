import { writeReadingCopy } from './reading-copy';
import { decodePublicationText } from './text-encoding';
import { markdownHead, markdownSpine } from './text-markdown';
import { contentsList, TextSpine } from './text-spine';

export { textEncodingChoices } from './text-encoding';

// Require a chapter number at the start and a clear title boundary. Ordinary sentences
// mentioning a chapter, including "Chapter 2 explains …", stay in the reading text.
const englishChapter = /^chapter[ \t]+(?:\d{1,6}|[ivxlcdm]{1,10})(?:\s*[:—–-]\s*[^.!?;]{1,64})?$/i;
const chineseChapter = /^第[〇零一二三四五六七八九十百千万萬两兩廿卅0-9０-９]{1,12}[章回卷节節部](?:(?:[ \t\u3000]+|[：:—-]\s*)[^。！？；，、.!?;,]{1,40})?$/u;

function plainSpine(text: string, spine: TextSpine) {
  for (const match of text.matchAll(/[^\n]+/g)) {
    const line = match[0];
    const title = line.trim();
    if (!title) continue;
    if (title.length <= 90 && (englishChapter.test(title) || chineseChapter.test(title))) {
      spine.heading(1, title, true);
    } else {
      spine.block();
      spine.open('p');
    }
    spine.text(line);
    spine.close();
  }
}

/** A self-contained EPUB 3 reading copy. Spine order, markup, IDs and archive bytes are
 * deterministic for the same source and arguments, including across time zones. */
export function generateTextEpub(textBytes: Uint8Array, format: 'txt' | 'md', encoding: string, title: string, id: string): Uint8Array {
  const text = decodePublicationText(textBytes, encoding);
  if (!title.trim() || !id.trim()) throw new Error('A text publication needs a title and identifier.');
  const spine = new TextSpine();
  if (format === 'txt') plainSpine(text, spine);
  else if (format === 'md') markdownSpine(text, spine);
  else throw new Error('Unsupported text publication format.');
  if (!spine.hasReadingText) throw new Error('The document contains no readable content.');

  return writeReadingCopy({
    title, id, language: 'und', contents: contentsList(spine.sections, title),
    sections: spine.sections.map(section => ({
      href: section.href, title: section.headings[0]?.title || title,
      markdown: format === 'md', head: format === 'md' ? markdownHead : '',
      body: section.markup.map(part => typeof part === 'string' ? part : part()).join(''),
    })),
  });
}
