/**
 * WebKit 330675 (#589). In affected engines, resolving a descendant's font
 * applies text-size-adjust to an already adjusted inherited size. Test the
 * behavior once per Reader, including a weight change as in WebKit's repro.
 * This runs in the section before walk(), with the probe removed synchronously.
 */
export const FONT_INHERITANCE_SOURCE = String.raw`
  var compoundsAdjustment;

  function repeatsTextAdjustment(doc) {
    if (compoundsAdjustment !== undefined) return compoundsAdjustment;
    var parent = doc.createElement('span');
    var child = doc.createElement('span');
    parent.style.cssText = 'all:initial!important;position:absolute!important;visibility:hidden!important;font-size:16px!important;-webkit-text-size-adjust:150%!important';
    child.style.cssText = 'all:unset!important;font-weight:700!important;-webkit-text-size-adjust:150%!important';
    child.textContent = 'M';
    parent.appendChild(child);
    doc.body.appendChild(parent);
    try {
      var win = doc.defaultView;
      var base = parseFloat(win.getComputedStyle(parent).fontSize);
      var nested = parseFloat(win.getComputedStyle(child).fontSize);
      compoundsAdjustment = nested > base * 1.25;
    } finally {
      parent.remove();
    }
    return compoundsAdjustment;
  }

  // Give WebKit independent, unadjusted px inputs. Its one remaining
  // adjustment also scales fixed line heights and leaves sizesOf's divisor
  // intact. Replacing style.textContent drops these CSSOM rules before the
  // next measurement, including when returning to the original Font Size.
  function pinBookFontSizes(doc, sheet) {
    if (!sheet || !doc.body || !repeatsTextAdjustment(doc)) return;
    var adjust = doc.defaultView.getComputedStyle(doc.documentElement).getPropertyValue('-webkit-text-size-adjust');
    if (parseFloat(adjust) === 100) return;
    var neutral = sheet.insertRule('html, body, body * { -webkit-text-size-adjust: 100% !important; text-size-adjust: 100% !important; }', sheet.cssRules.length);
    var sizes = new Map();
    try {
      var win = doc.defaultView;
      doc.querySelectorAll('html, body, body *').forEach(function (el) {
        var px = parseFloat(win.getComputedStyle(el).fontSize);
        if (!Number.isFinite(px)) return;
        if (!sizes.has(px)) sizes.set(px, []);
        sizes.get(px).push(el);
      });
    } finally {
      sheet.deleteRule(neutral);
    }
    sizes.forEach(function (elements, px) {
      var key = String(px);
      elements.forEach(function (el) {
        if (el.getAttribute('data-openreader-font') !== key) el.setAttribute('data-openreader-font', key);
      });
      sheet.insertRule('[data-openreader-font="' + key + '"] { font-size: ' + key + 'px !important; }', sheet.cssRules.length);
    });
  }
`;
