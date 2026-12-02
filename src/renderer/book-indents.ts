/** Keep the reader's body padding and the internal layout of structured content. */
const page = 'html:not([data-openreader-fixed-layout]) body';
const protectedContent = ':where(:not(:is(table, pre, code, svg, math, ruby) *))';
const blocks = ':is(main, article, section, aside, header, footer, nav, div, p, blockquote, figure, figcaption, picture, img, dl, dt, dd, ol, ul, li, h1, h2, h3, h4, h5, h6)';
const list = ':is(ol, ul)';

// The first list starts at the text margin. Levels two through four each add
// 8px. Subsequent levels inherit the resulting 24px without adding to it.
export const REMOVE_BOOK_INDENTS_CSS = `
${page} { text-indent: 0 !important; }
${page} ${blocks}${protectedContent} {
  margin-inline: 0 !important; padding-inline: 0 !important; text-indent: 0 !important;
}
${page} :is(img, svg)${protectedContent} { max-width: 100% !important; }
${page} li${protectedContent} { list-style-position: inside !important; }
${page} ${list} ${list}${protectedContent} { padding-inline-start: 8px !important; }
${page} ${list} ${list} ${list} ${list} ${list}${protectedContent} { padding-inline-start: 0 !important; }
`;
