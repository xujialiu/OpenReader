import { highlighterSource } from '../../src/renderer/highlighter';

// The standalone manager tests need the same CFI conversion as the full page.
const program = highlighterSource();
function declaration(name: string): string {
  const begin = program.indexOf('  function ' + name + '(');
  const end = program.indexOf('\n  }\n', begin);
  if (begin < 0 || end < 0) throw new Error('Missing highlighter function ' + name);
  return program.slice(begin, end + '\n  }\n'.length);
}

export const RESIZE_PROGRAM = declaration('selectionPath') + declaration('keepPlaceOnResize') +
  '\nkeepPlaceOnResize(rendition.manager);\n';
