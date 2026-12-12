import { describe, expect, it } from 'vitest';

import {
  appearanceCss,
  DEFAULT_APPEARANCE,
  FONT_SIZES,
  LINE_SPACINGS,
  MARGINS,
  OWN_ALIGNMENT,
  stepFontSize,
  stepMargins,
  highlightCss,
  READING_FONTS,
  TEXT_ALIGNMENTS,
  UTTERANCE_HIGHLIGHT,
  WORD_HIGHLIGHT,
} from '../../src/renderer/highlighter';
import { REMOVE_BOOK_INDENTS_CSS } from '../../src/renderer/book-indents';
import { standInPage } from './stand-in-page';
import { pin } from '../structural';
import { DEFAULT_HIGHLIGHT_COLOURS, HIGHLIGHT_PRESETS, type HighlightColours } from '../../src/renderer/highlight-colours';

/** The rules that preserve the Document’s headings and align its prose. */
const headingRules = ['start', 'left', '-webkit-left', 'justify'].map(value =>
  `:where([data-openreader-own-alignment="${value}"]) { text-align: ${value} !important; }\n`
).join('');
const aligned = (value: 'start' | 'justify') =>
  'body *:not(h1, h2, h3, h4, h5, h6, h1 *, h2 *, h3 *, h4 *, h5 *, h6 *, [data-openreader-own-alignment]) ' +
  '{ text-align: ' + value + ' !important; }\n' + headingRules;

const bookSpaced = ':is(h1, h2, h3, h4, h5, h6, [role~="heading"], table, pre, code, nav, header, footer, figure, svg, math, ruby)';
const caption = ':is(figcaption, [role~="caption"])';
const protectedCaptionContent = bookSpaced.replace(', figure', '');
const spaced = (n: number) =>
  `${caption} { --openreader-book-leading: initial; }\n` +
  `:is(body, body *):not(${bookSpaced} *), :is(${caption}, ${caption} *):not(${protectedCaptionContent} *) { line-height: var(--openreader-book-leading, ${n}) !important; }\n`;


/** The one Margins rule, as `appearanceCss` writes it, for the value given. */
const margined = (percent: number) =>
  'body { margin-left: 0 !important; margin-right: 0 !important; ' +
  'padding-left: ' + percent + '% !important; padding-right: ' + percent + '% !important; }\n';

/**
 * **Font Size** (CONTEXT.md): how big the body text of every Document is shown,
 * the owner's and never the Document's (#17, ADR 0030).
 */
describe('Font Size', () => {
  it('offers 12 to 24 a pixel at a time, then two at a time up to 32', () => {
    // The owner's ladder (#17): fine where people read, coarser where the steps
    // would otherwise take a dozen taps to cross.
    expect(FONT_SIZES).toEqual([12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 26, 28, 30, 32]);
  });

  it('moves one step per tap, across the change of step, and stops at either end', () => {
    expect(stepFontSize(16, 1)).toBe(17);
    expect(stepFontSize(16, -1)).toBe(15);
    expect(stepFontSize(24, 1)).toBe(26);
    expect(stepFontSize(26, -1)).toBe(24);
    // Null is a button with nowhere to go, which the sheet shows as disabled.
    expect(stepFontSize(32, 1)).toBeNull();
    expect(stepFontSize(12, -1)).toBeNull();
  });
});

/**
 * The stylesheet **Appearance** installs, which is the only thing the sheet
 * actually does (ADR 0019).
 *
 * It is pure and it runs under Node, which is the point of building the CSS on
 * this side of the bridge rather than in the WebView program: what a rule may say
 * is then decided somewhere a test can read it. The one property that matters
 * most cannot be checked any other way — a declaration of `user-select` anywhere
 * in a document silently stops `::highlight()` from painting, with no error and
 * nothing in the registry to look at (`highlighter.ts`, 2026-09-19), and this is
 * a stylesheet the owner's choices build.
 */
describe('Appearance as a stylesheet', () => {
  it('starts every Document at 24 with 5% Margins and justified body text', () => {
    // The font still starts on the Document's own; size/alignment/margins do not.
    expect(DEFAULT_APPEARANCE).toEqual({ font: null, size: 24, lineSpacing: 1.25, removeBookIndents: true, margins: 5, marginsUnit: 'percent', textAlignment: 'justify', highlight: DEFAULT_HIGHLIGHT_COLOURS });
    expect(REMOVE_BOOK_INDENTS_CSS).not.toMatch(/user-select|touch-callout|::highlight/);
    expect(appearanceCss(DEFAULT_APPEARANCE, 16)).toBe(
      'html, body, body * { -webkit-text-size-adjust: 150% !important; }\n' +
        'html, body, body * { text-size-adjust: 150% !important; }\n' +
        spaced(1.25) + aligned('justify') +
        margined(5) + REMOVE_BOOK_INDENTS_CSS,
    );
  });

  it('multiplies every size the Document set by one percentage, so its body text lands on the Font Size', () => {
    // text-size-adjust multiplies em, rem, px and keyword sizes alike, measured on
    // the iOS 27.0 simulator (ADR 0030). On every element, not only the root: a
    // Document's own `body { -webkit-text-size-adjust: 100% }` beat a root-only
    // rule and left the text at its own size, while the same value on every
    // element did not compound through nesting.
    expect(appearanceCss({ ...DEFAULT_APPEARANCE, size: 24 }, 16)).toBe(
      'html, body, body * { -webkit-text-size-adjust: 150% !important; }\n' +
        'html, body, body * { text-size-adjust: 150% !important; }\n' +
        spaced(1.25) + aligned('justify') +
        margined(5) + REMOVE_BOOK_INDENTS_CSS,
    );
    // A Document that sets its body text at 12px is brought to the owner's 16,
    // rather than kept smaller than every other Document.
    expect(appearanceCss({ ...DEFAULT_APPEARANCE, size: 16 }, 12)).toContain('text-size-adjust: 133.3333% !important;');
    expect(appearanceCss({ ...DEFAULT_APPEARANCE, size: 17 }, 16)).toContain('text-size-adjust: 106.25% !important;');
  });

  it('limits the Line Spacing rule to the five offered multiples and removes it for Original', () => {
    expect(LINE_SPACINGS).toEqual(['original', 1, 1.25, 1.5, 1.75, 2]);
    const original = appearanceCss({ ...DEFAULT_APPEARANCE, lineSpacing: 'original' });
    expect(original).not.toContain('line-height:');
    for (const lineSpacing of [1, 1.25, 1.5, 1.75, 2] as const) {
      const css = appearanceCss({ ...DEFAULT_APPEARANCE, lineSpacing });
      expect(css).toContain(spaced(lineSpacing));
      expect(css.replace(spaced(lineSpacing), '')).toBe(original);
    }
    expect(appearanceCss({ ...DEFAULT_APPEARANCE, lineSpacing: '2; color: red' as never })).toBe(appearanceCss(DEFAULT_APPEARANCE));
  });

  it('changes the font on the descendants too, because a book names one on the elements holding its text', () => {
    // `font-family` inherits, so a rule on the two roots alone is beaten by any
    // Document that names a face on a `p`, a `div` or a `span`. The owner's novel
    // names one on `body` and on `div` (notes/NOTES_2026-09-20.md, 03:16).
    const css = appearanceCss({ ...DEFAULT_APPEARANCE, font: 'georgia' }, 16);
    expect(css).toContain('html, body, body * { font-family: Georgia, serif !important; }');
    expect(css).not.toContain('font-size');
  });

  it('cannot declare user-select, whatever it is given', () => {
    // The rule that fails as nothing happening. Every combination the sheet can
    // produce, over body text sizes a Document could measure at and some it
    // should not.
    const fonts = [null, ...READING_FONTS.map((font) => font.id)];
    const alignments = new Set([aligned('start'), aligned('justify')].flatMap(rule => rule.trimEnd().split('\n')));
    const marginRules = new Set(MARGINS.map((points) => margined(points).trimEnd()));
    const checked = new Set<string>();
    for (const font of fonts) {
      for (const size of FONT_SIZES) {
        for (const margins of MARGINS) {
          for (const textAlignment of TEXT_ALIGNMENTS) {
            for (const bodyTextSize of [16, 12, 10, 20, 32, 4, 100, Number.NaN]) {
              const css = appearanceCss({ ...DEFAULT_APPEARANCE, font, size, margins, lineSpacing: 'original', removeBookIndents: false, textAlignment, highlight: DEFAULT_HIGHLIGHT_COLOURS }, bodyTextSize);
              // Generate every combination, but run the same assertions only
              // once per distinct line. No forbidden token spans lines (#544).
              for (const declaration of css.split('\n')) {
                if (!declaration || checked.has(declaration)) continue;
                checked.add(declaration);
                expect(declaration).not.toMatch(/user-select|touch-callout|::highlight/);
                if (declaration.includes('text-align:')) {
                  expect(alignments.has(declaration)).toBe(true);
                  continue;
                }
                if (declaration.startsWith('body {')) {
                  expect(marginRules.has(declaration)).toBe(true);
                  continue;
                }
                expect(declaration).toMatch(
                  /^html, body, body \* \{ (-webkit-text-size-adjust|text-size-adjust|font-family): [^;]+ !important; \}$/,
                );
              }
            }
          }
        }
      }
    }
    // The selectability the highlight needs is in the other half of the sheet, and
    // that half is not built from anything the owner chose.
    //
    // The leading newline and indent are load-bearing: `user-select: text
    // !important;` is a substring of the `-webkit-` line above it, so the bare
    // marker was answered by that line and the standard property — the one iOS
    // Safari honours — could be deleted with this rule still green. The exhaustive
    // form of this is in `rules.test.ts`.
    pin(highlightCss(DEFAULT_HIGHLIGHT_COLOURS), '\n  user-select: text !important;', 'the stylesheet highlightCss builds');
  });

  it('builds nothing at all from a font it does not know, rather than a rule out of the name', () => {
    // The list is what makes this uninjectable: an id is looked up, never
    // interpolated. The cast is what a settings file from another build would do.
    const css = appearanceCss({ ...DEFAULT_APPEARANCE, font: 'Georgia; } body { display: none } p {' as never }, 16);
    expect(css).not.toContain('font-family');
    expect(css).not.toContain('display');
  });

  it('keeps the percentage between a quarter and four times, and reads a body size that is no size as 16', () => {
    // A measurement gone wrong must not make a book unreadable, and a number
    // that is not a size must not reach a stylesheet as `NaN%`.
    expect(appearanceCss({ ...DEFAULT_APPEARANCE, size: 32 }, 4)).toContain('text-size-adjust: 400% !important;');
    expect(appearanceCss({ ...DEFAULT_APPEARANCE, size: 12 }, 64)).toContain('text-size-adjust: 25% !important;');
    // Null is a Document not measured yet, which is taken to be 16 until it is.
    for (const bodyTextSize of [null, undefined, Number.NaN, 0, -16, Number.POSITIVE_INFINITY]) {
      expect(appearanceCss({ ...DEFAULT_APPEARANCE, size: 20 }, bodyTextSize)).toContain('text-size-adjust: 125% !important;');
    }
    expect(appearanceCss({ ...DEFAULT_APPEARANCE, size: Number.NaN as never }, 16)).toContain('text-size-adjust: 100% !important;');
  });

  it('ends every font stack in a generic family, so something is always found', () => {
    // The rule that survived ADR 0029, and the one that was load bearing all
    // along: WebKit falls through a stack per script, so the generic at the end
    // is what a Chinese book gets where the named face has no glyphs for it.
    // `Georgia, serif` lays Latin out in Georgia and Chinese out in the system's
    // own serif CJK face, in the same paragraph.
    //
    // The prohibition on naming a CJK face is gone. It was never the same claim:
    // the danger was a stack with no generic behind it, and `Songti SC, serif`
    // has one. What it cost was an owner reading Chinese being unable to pick a
    // Chinese face at all.
    for (const font of READING_FONTS) {
      expect(font.stack).toMatch(/(serif|sans-serif)$/);
    }
  });

  it('offers both kinds of CJK face through the generics, without naming one', () => {
    // The list named 苹方, 宋体, 楷体 and 圆体 for one commit. Three of the four
    // are absent from `UIFont.familyNames` on the iOS 27.0 simulator runtime, so
    // those rows rendered as the system font and changed nothing (ADR 0029).
    //
    // Nothing is lost by their absence, and this is what says so: a Chinese book
    // still reaches a serif CJK face and a modern one, through the generic at
    // the end of a Latin stack, which is exactly what the three categories that
    // preceded this list gave it.
    const ends = new Set(READING_FONTS.map((font) => font.stack.split(', ').at(-1)));
    expect(ends).toContain('serif');
    expect(ends).toContain('sans-serif');
    for (const font of READING_FONTS) {
      expect(font.label).not.toMatch(/[一-鿿]/);
    }
  });
});

/**
 * **Text Alignment** (CONTEXT.md): how the lines of body text meet the margins,
 * the owner's and never the Document's (#32, ADR 0034).
 */
describe('Text Alignment', () => {
  it('offers Left, then Justify', () => {
    // The order the menu lists them in, which is the order every alignment
    // control uses.
    expect(TEXT_ALIGNMENTS).toEqual(['left', 'justify']);
  });

  it('justifies body text, or sets it from the margin a line starts on when the owner chose Left', () => {
    expect(appearanceCss({ ...DEFAULT_APPEARANCE, textAlignment: 'justify' }, 16)).toContain(aligned('justify'));
    // `start` rather than `left`: the word names what the owner sees, and a
    // right-to-left Document would still be ragged on the side its lines end.
    expect(appearanceCss({ ...DEFAULT_APPEARANCE, textAlignment: 'left' }, 16)).toContain(aligned('start'));
    // One rule either way, and after the font's, so the font rule above it is
    // unchanged by the choice.
    const css = appearanceCss({ ...DEFAULT_APPEARANCE, font: 'georgia', size: 16, lineSpacing: 1, margins: 16, textAlignment: 'left', highlight: DEFAULT_HIGHLIGHT_COLOURS }, 16);
    expect(css.split('\n').filter(line => line.startsWith('body *:not('))).toHaveLength(1);
    expect(css.indexOf('text-align:')).toBeGreaterThan(css.indexOf('font-family:'));
  });

  it('never reaches a heading, what is inside one, or what the Document aligned itself', () => {
    // Justifying a one-line centred title sets it flush left — it is the last
    // line of its block — so the rule must not reach one at all. The program
    // marks what the Document centres or sets right with OWN_ALIGNMENT before
    // this stylesheet arrives; the rule passes over the mark, on the roots too.
    const css = appearanceCss(DEFAULT_APPEARANCE, 16);
    expect(OWN_ALIGNMENT).toBe('data-openreader-own-alignment');
    for (const excluded of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h1 *', 'h6 *', '[' + OWN_ALIGNMENT + ']']) {
      expect(css).toContain(excluded);
    }
    // And not on the roots: a heading that declares nothing inherits from
    // `body`, and with the owner's value there it computed `justify` on the
    // device (notes 2026-09-22). Every element holding body text is reached
    // directly instead.
    const rule = css.split('\n').find((line) => line.includes('text-align:'));
    expect(rule?.startsWith('body *:not(')).toBe(true);
    expect(rule).not.toMatch(/(^|, )(html|body)(:not\([^)]*\))?(, | \{)/);
  });

  it('restores the original alignment of nested headings while their wrappers follow Appearance (#257)', () => {
    const page = standInPage();
    const { document } = page.addSection(1, '<section><h1>Title</h1><p>Prose</p></section>' +
      '<div style="text-align:justify"><h2><span>Subtitle</span></h2></div>');
    page.sweep();
    for (const [tag, value] of [['h1', 'start'], ['h2', 'justify']]) {
      const heading = document.getElementsByTagName(tag)[0];
      expect(heading.getAttribute(OWN_ALIGNMENT)).toBe(value);
      for (const textAlignment of TEXT_ALIGNMENTS) {
        const css = appearanceCss({ ...DEFAULT_APPEARANCE, textAlignment });
        expect(css).toContain(`[${OWN_ALIGNMENT}="${value}"]`);
        expect(css).toContain(aligned(textAlignment === 'left' ? 'start' : 'justify'));
      }
    }
    for (const tag of ['section', 'p', 'div', 'span']) {
      expect(document.getElementsByTagName(tag)[0].hasAttribute(OWN_ALIGNMENT)).toBe(false);
    }
  });

  it('reads an alignment it does not know as Justify, rather than writing it into a rule', () => {
    // Two words written in highlighter.ts are all that can reach the stylesheet.
    // The cast is what a settings file from another build would do.
    for (const textAlignment of ['center', 'right; } body { display: none } p {', '', undefined] as never[]) {
      const css = appearanceCss({ ...DEFAULT_APPEARANCE, textAlignment }, 16);
      expect(css).toContain(aligned('justify'));
      expect(css).not.toContain('display');
      expect(css).not.toContain('center');
    }
  });
});

/**
 * **Margins** (CONTEXT.md): the empty space between a Document's text and each
 * side of the screen, the owner's and never the Document's (#84, ADR 0056).
 */
describe('Margins', () => {
  it('offers 0 to 25 percent, one percentage point at a time', () => {
    expect(MARGINS).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25]);
  });

  it('moves one step per tap and stops at either end', () => {
    expect(stepMargins(16, 1)).toBe(17);
    expect(stepMargins(16, -1)).toBe(15);
    // Null is a button with nowhere to go, which the sheet shows as disabled.
    expect(stepMargins(25, 1)).toBeNull();
    expect(stepMargins(0, -1)).toBeNull();
  });

  it('sets the same padding on both sides of the body, and clears the body\'s own side margins', () => {
    // epub.js writes `padding: 0 <width / 12>px` on each section's body as an
    // inline style, which a stylesheet rule with !important beats; the side
    // margins go to 0 so a Document's own `!important` body margin cannot add
    // to the owner's.
    for (const margins of MARGINS) {
      const css = appearanceCss({ ...DEFAULT_APPEARANCE, margins }, 16);
      expect(css).toContain(margined(margins));
      expect(css.match(/padding-(?:left|right):/g)).toHaveLength(2);
    }
  });

  it('reaches the body alone, so a Document\'s own indents come on top', () => {
    // A quotation's or a list's indent is inside the body and is the Document's.
    const rule = appearanceCss({ ...DEFAULT_APPEARANCE, removeBookIndents: false }, 16).split('\n').find((line) => line.includes('padding'));
    expect(rule?.startsWith('body { ')).toBe(true);
  });

  it('reads Margins it does not know as the default, 5%, rather than writing them into a rule', () => {
    // A number on the ladder is all that can reach the stylesheet. The cast is
    // what a settings file from another build would do.
    for (const margins of [26, 48, 15.5, 50, -8, Number.NaN, '16', '8px; } body { display: none } p {', null, undefined] as never[]) {
      const css = appearanceCss({ ...DEFAULT_APPEARANCE, margins }, 16);
      expect(css).toContain(margined(5));
      expect(css).not.toContain('display');
      expect(css.match(/padding-left/g)).toHaveLength(1);
    }
  });
});

/**
 * The owner's **Highlight Colours** (CONTEXT.md, #118) as the page's stylesheet:
 * `highlightCss`, the same under either theme.
 */
describe('Highlight Colours as a stylesheet', () => {
  /** The two `::highlight()` rules of the sheet, without `SELECTABLE`. */
  const highlightRules = (colours: HighlightColours) =>
    highlightCss(colours).split('\n').filter((line) => line.startsWith('::highlight('));

  /** `top` at `alpha` over the opaque `under`, per channel, as WebKit composites a background. */
  const over = (top: [number, number, number], alpha: number, under: [number, number, number]) =>
    top.map((channel, i) => channel * alpha + under[i] * (1 - alpha)) as [number, number, number];
  const hex = (rgb: [number, number, number]) => '#' + rgb.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('');

  it('marks the sentence and the word in Blue, the default, at its opacities', () => {
    expect(highlightRules(DEFAULT_HIGHLIGHT_COLOURS)).toEqual([
      '::highlight(' + UTTERANCE_HIGHLIGHT + ') { background-color: rgba(114, 123, 250, 0.22); }',
      '::highlight(' + WORD_HIGHLIGHT + ') { background-color: rgba(114, 126, 250, 0.38); }',
    ]);
    expect(DEFAULT_HIGHLIGHT_COLOURS).toEqual(HIGHLIGHT_PRESETS.blue);
  });

  it('marks them in the softened Amber shared by both themes', () => {
    expect(highlightRules(HIGHLIGHT_PRESETS.amber)).toEqual([
      '::highlight(' + UTTERANCE_HIGHLIGHT + ') { background-color: rgba(228, 173, 56, 0.18); }',
      '::highlight(' + WORD_HIGHLIGHT + ') { background-color: rgba(217, 147, 36, 0.38); }',
    ]);
  });

  it('writes an opacity of 0 as a transparent rule rather than leaving the rule out', () => {
    // A word at 0 is a reading marked by the sentence alone (owner's Q11). The
    // rule stays, so the sheet has the same shape whatever the owner chose.
    const colours = { sentence: { color: '#434665', opacity: 0 }, word: { color: '#4456de', opacity: 0 } };
    expect(highlightRules(colours)).toEqual([
      '::highlight(' + UTTERANCE_HIGHLIGHT + ') { background-color: rgba(67, 70, 101, 0); }',
      '::highlight(' + WORD_HIGHLIGHT + ') { background-color: rgba(68, 86, 222, 0); }',
    ]);
    expect(highlightRules({ ...colours, word: { color: '#ffffff', opacity: 100 } })[1]).toBe(
      '::highlight(' + WORD_HIGHLIGHT + ') { background-color: rgba(255, 255, 255, 1); }',
    );
  });

  it('composites the revised Blue preset on the white page and the dark one', () => {
    // The word paints over the sentence (registered second), and both over the
    // page. These are the colours a screenshot of a highlighted word should hold.
    const blue = HIGHLIGHT_PRESETS.blue;
    const sentenceRgb: [number, number, number] = [114, 123, 250];
    const wordRgb: [number, number, number] = [114, 126, 250];
    for (const [page, sentence, word] of [
      [[255, 255, 255], '#e0e2fe', '#b6bcfc'],
      // CSS retains fractional channels until the final composite, unlike
      // the native preview's intermediate 8-bit sentence colour.
      [[0x11, 0x11, 0x14], '#262847', '#43498b'],
    ] as const) {
      const underWord = over(sentenceRgb, blue.sentence.opacity / 100, [...page]);
      expect(hex(underWord)).toBe(sentence);
      expect(hex(over(wordRgb, blue.word.opacity / 100, underWord))).toBe(word);
    }
  });

  it('begins with the selectability the highlight needs, and declares nothing else, whatever it is given', () => {
    // A settings file from another build, or one written by hand, must not be
    // able to put a declaration of its own into the page: the colours are read
    // through the model, and `rgba` writes only numbers.
    const hostile = [
      DEFAULT_HIGHLIGHT_COLOURS,
      HIGHLIGHT_PRESETS.amber,
      { sentence: { color: '#ffc400; } body { user-select: none } x {', opacity: 22 }, word: { color: 'red', opacity: '62); user-select: none; (' } },
      { sentence: { color: '#4456DE', opacity: Number.NaN }, word: { color: '#4456de80', opacity: -40 } },
      { sentence: null, word: 'user-select: none' },
      null,
      'body { user-select: none }',
    ] as never[];
    const selectable = highlightCss(DEFAULT_HIGHLIGHT_COLOURS).slice(0, highlightCss(DEFAULT_HIGHLIGHT_COLOURS).indexOf('}') + 2);
    for (const colours of hostile) {
      const css = highlightCss(colours);
      expect(css.startsWith(selectable)).toBe(true);
      const rest = css.slice(selectable.length);
      expect(rest).not.toMatch(/user-select|touch-callout|display/);
      const rules = rest.trim().split('\n');
      expect(rules.pop()).toBe('[data-or-mixed-text]::highlight(openreader-utterance), [data-or-mixed-text]::highlight(openreader-word) { background-color: transparent; }');
      expect(rules).toHaveLength(2);
      for (const rule of rules) {
        expect(rule).toMatch(/^::highlight\(openreader-(utterance|word)\) \{ background-color: rgba\(\d{1,3}, \d{1,3}, \d{1,3}, (0|1|0\.\d+)\); \}$/);
      }
    }
    // What does not read as a colour is the default's; what does, is kept.
    expect(highlightCss({ sentence: { color: '#4456DE', opacity: Number.NaN }, word: { color: '#4456de80', opacity: -40 } } as never)).toContain(
      '::highlight(' + UTTERANCE_HIGHLIGHT + ') { background-color: rgba(68, 86, 222, 0.22); }',
    );
  });
});
