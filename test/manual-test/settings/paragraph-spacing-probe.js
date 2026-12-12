// The Last Ferry fixture only. Return geometry, never the words on the page.
/* global rendition */
// eslint-disable-next-line no-unused-vars
function probe() {
  const doc = rendition.getContents().find(c => c.document.getElementById('zero'))?.document;
  if (!doc) throw new Error('Open The Last Ferry before measuring paragraph spacing.');
  function paragraph(id) {
    const el = doc.getElementById(id);
    const box = el.getBoundingClientRect();
    const style = doc.defaultView.getComputedStyle(el);
    return {
      start: box.top + parseFloat(style.paddingTop), end: box.bottom - parseFloat(style.paddingBottom),
      line: style.lineHeight, indent: style.textIndent,
    };
  }
  const gap = (from, to) => paragraph(to).start - paragraph(from).end;
  const first = paragraph('first');
  return JSON.stringify({
    line: first.line, indent: first.indent,
    prose: [gap('first', 'zero'), gap('zero', 'half'), gap('half', 'full'), gap('full', 'double')],
    quotation: gap('quote', 'reply'), verse: gap('verse1', 'verse2'),
    list: gap('item1', 'item2'), caption: gap('caption1', 'caption2'),
  });
}
