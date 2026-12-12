/** Keep the reader's body padding and the internal layout of structured content. */
const page = 'html:not([data-openreader-fixed-layout]) body';
const protectedContent = ':where(:not(:is(table, pre, code, svg, math, ruby) *))';
const blocks = ':is(main, article, section, aside, header, footer, nav, div, p, blockquote, figure, figcaption, picture, img, dl, dt, dd, ol, ul, li, h1, h2, h3, h4, h5, h6)';
const list = ':is(ol, ul)';
const paragraphPadding = '--openreader-paragraph-padding';
const spaced = `[style*="${paragraphPadding}:"]`;

// The first list starts at the text margin. Levels two through four each add
// 8px. Subsequent levels inherit the resulting 24px without adding to it.
export const REMOVE_BOOK_INDENTS_CSS = `
${page} { text-indent: 0 !important; }
${page} ${spaced} { padding-block-start: var(${paragraphPadding}) !important; }
${page} ${blocks}${protectedContent} {
  margin-inline: 0 !important; padding-inline: 0 !important; text-indent: 0 !important;
}
${page} :is(img, svg)${protectedContent} { max-width: 100% !important; }
${page} li${protectedContent} { list-style-position: inside !important; }
${page} ${list} ${list}${protectedContent} { padding-inline-start: 8px !important; }
${page} ${list} ${list} ${list} ${list} ${list}${protectedContent} { padding-inline-start: 0 !important; }
`;

// Injected alongside walk() in the page. A Block can be a heading, a list
// item or one part of a mixed container. Only independent prose paragraphs
// need a replacement for the visual cue lost with the first-line indent.
export const PARAGRAPH_SPACING_SOURCE = String.raw`
  function proseContainer(el, known) {
    if (!el || el.nodeType !== 1) return null;
    if (known.has(el)) return known.get(el);
    var tag = el.tagName.toUpperCase();
    var type = el.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || el.getAttribute('epub:type') || '';
    var labels = type + ' ' + (el.getAttribute('class') || '');
    var container = null;
    if (!/^(OL|UL|DL|LI|FIGURE|TABLE|PRE|CODE|SVG|MATH|RUBY)$/.test(tag) &&
        !/(^|\s)(caption|list|listitem|table)(\s|$)/i.test(el.getAttribute('role') || '') &&
        !/(^|[\s:_-])(poem|poetry|verse|stanza|linegroup)([\s_-]|$)/i.test(labels)) {
      container = tag === 'BODY' ? el : proseContainer(el.parentNode, known);
      if (container && (tag === 'BLOCKQUOTE' || tag === 'SECTION' || tag === 'ARTICLE')) container = el;
    }
    known.set(el, container);
    return container;
  }

  // The walk omits empty paragraphs. Their height is in the gap between
  // boxes. A blank line inside either box is already part of that paragraph.
  function edgeBreak(node, step) {
    while (node && (node.nodeType === 8 || (node.nodeType === 3 && !/\S/.test(node.data)))) node = node[step];
    return node && node.nodeType === 1 && node.tagName.toUpperCase() === 'BR' ? node : null;
  }

  function spaceParagraphs(doc, map) {
    if (!map || !doc.querySelectorAll || doc.documentElement.hasAttribute('data-openreader-fixed-layout')) return;
    var property = '${paragraphPadding}';
    // Remove only our additions before measuring the book again. Leaving the
    // author's margin and padding declarations intact also makes Off exact.
    doc.querySelectorAll('${spaced}').forEach(function (el) {
      el.style.removeProperty(property);
    });
    if (APPEARANCE.indexOf(property) === -1) return;

    var eligible = new Map();
    var containers = new Map();
    var previous = null;
    var additions = [];
    map.forEach(function (block) {
      var el = block.element;
      var prior = previous;
      previous = null;
      if (block.item !== null || mixedOwners.has(el) || el.hasAttribute(OWN_ALIGNMENT) ||
          !bodyTextElement(el, eligible) || roleOf(el) !== 'paragraph') return;
      var container = proseContainer(el, containers);
      if (!container) return;
      var style = doc.defaultView.getComputedStyle(el);
      if (outOfFlow(style) || style.visibility === 'hidden' ||
          (style.display !== 'block' && style.display !== 'flow-root')) return;
      var box = el.getBoundingClientRect();
      if (!box.height || !box.width) return;
      var mode = style.writingMode;
      var start = mode === 'vertical-rl' ? -box.right : mode === 'vertical-lr' ? box.left : box.top;
      var end = mode === 'vertical-rl' ? -box.left : mode === 'vertical-lr' ? box.right : box.bottom;
      var last = edgeBreak(el.lastChild, 'previousSibling');
      if (!last || !edgeBreak(last.previousSibling, 'previousSibling')) {
        previous = { container: container, mode: mode, end: end - parseFloat(style.paddingBlockEnd) };
      }
      if (!prior || prior.container !== container || prior.mode !== mode || start < prior.end) return;
      if (edgeBreak(el.firstChild, 'nextSibling')) return;
      var before = el.previousElementSibling;
      if (before && /^(HR|IMG|FIGURE|SVG|TABLE)$/.test(before.tagName.toUpperCase())) return;

      // Border boxes already reflect margin collapse. Padding cannot collapse
      // into the preceding margin, so the missing fraction is added just once.
      var outside = start - prior.end;
      var padding = parseFloat(style.paddingBlockStart);
      var height = parseFloat(style.lineHeight);
      if (height > outside + padding) additions.push([el, (height - outside) + 'px']);
      else if (style.lineHeight === 'normal') {
        additions.push([el, 'max(' + padding + 'px, 1lh - ' + outside + 'px)']);
      }
    });
    additions.forEach(function (entry) { entry[0].style.setProperty(property, entry[1]); });
  }
`;
