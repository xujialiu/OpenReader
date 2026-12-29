/**
 * Revision of the rules that turn Blocks into Utterances: sentence boundaries,
 * language resolution and rejoining. Raise it whenever those change saved text.
 * Separate from the renderer's BLOCK_WALK: either can invalidate a Download's
 * prepared text without changing the other (#240, #245, #241, #242).
 *
 * 2: brackets pair by type, an inch mark or clipped word is no quotation mark,
 * and a citation bracket alone continues no sentence (#183, #244, #243, #247).
 * 3: Reading and Download preparation cut oversized Utterances (#290).
 * 4: English–Chinese vocabulary entries and their examples are read separately (#380).
 * 5: German inward-facing guillemets keep the closing mark with the dialogue (#475).
 * 6: skip formatting whitespace after a floated English initial (#484).
 * 7: keep paragraph boundaries after quoted or bracketed sentence ends (#550).
 * 8: keep separate spine items apart even when their href repeats (#557).
 * 9: keep short bracket groups together at the length limit (#559).
 * 10: keep letters in a grapheme with leading whitespace (#564).
 * 11: keep closing German single quotation marks with the quoted text (#475).
 * 12: keep English titles after quotes or dashes with the name (#662)
 * and verified PDF section numbers with their headings (#706).
 * 13: keep decimal points between Unicode digits inside the number (#797).
 * 14: resume the length guard after an oversized grapheme (#803).
 * 15: recognize both spellings of the Greek question mark (#994).
 * 16: keep wrapped and initialed English names with their titles (#662).
 * 17: keep decimal and title repairs with trailing spaces (#1085).
 * 18: keep nonterminal supplementary characters in their sentence (#1086).
 * 19: recognize halfwidth and small CJK stops before digits and Latin (#240).
 * 20: keep decimal digits together across direction marks (#1092).
 * 21: treat spaced ellipses as one punctuation run (#241).
 * 22: recognize both Greek question marks under the Pontic fallback (#994).
 */
export const SEGMENTATION = 22;
