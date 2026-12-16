// node --require tsx/cjs test/manual-test/settings/font-inheritance.cjs > /tmp/font-probe.js
// Generate an isolated phone-hx / hx probe from the current renderer. It never
// installs a highlighter or applies candidate CSS to the open book.
const { highlighterSource, appearanceCss, DEFAULT_APPEARANCE } = require('../../../src/renderer/highlighter.ts');
const source = highlighterSource();
function between(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  if (from < 0 || to < 0) throw new Error('Missing source boundary ' + start);
  return source.slice(from, to);
}
const settings = [24, 16, 32, 12, 24].map(size => appearanceCss({ ...DEFAULT_APPEARANCE, size }, 16));
console.log(`function probe() {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;width:402px;height:280px;border:0;top:0;left:0';
  frame.setAttribute('aria-hidden', 'true');
  const count = document.querySelectorAll('iframe').length;
  const results = [], failures = [];
  try {
    document.body.appendChild(frame);
    const doc = frame.contentDocument, win = frame.contentWindow;
    var maps = new WeakMap();
    ${between('var CSS_TEXT = ', 'var SETTLE_FRAMES = ')}
    ${between('var STYLE_ID = ', 'function post(')}
    ${between('var HEADING = ', '\n')}
    ${between('function bodyTextElement(', '/* The download indexer')}
    ${between('function markOwnAlignment(', '/* Every section on the page, restyled')}
    const own = doc.head.appendChild(doc.createElement('style'));
    own.textContent = 'body{font-size:1.125em}p{font-size:.88889em}h2{font-size:2rem}small{font-size:12px}';
    doc.body.innerHTML = '<h2>Title</h2><p>Prose <em><b>nested</b></em> <small>note</small></p>';
    const p = doc.querySelector('p');
    const css = ${JSON.stringify(settings)};
    [24, 16, 32, 12, 24].forEach(function(size, index) {
      APPEARANCE = css[index];
      ensureStyle(doc);
      const sizes = sizesOf({window:win,document:doc}, [{parts:[{node:p.firstChild}]}]);
      const values = ['p','em','b','small','h2'].map(function(tag) {
        return parseFloat(win.getComputedStyle(doc.querySelector(tag)).fontSize);
      });
      values.push(sizes[0] && sizes[0][0], parseFloat(win.getComputedStyle(p).lineHeight));
      const expected = [size,size,size,size*.75,size*2,16,size*1.25];
      if (!values.every(function(px,i){return Math.abs(px-expected[i])<.03})) failures.push(index);
      results.push(values.map(function(px){return Math.round(px*100)/100}));
    });
  } finally { frame.remove(); }
  return JSON.stringify({pass: !failures.length && document.querySelectorAll('iframe').length === count, failures, results});
}`);
