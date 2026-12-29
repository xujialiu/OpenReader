import type { PdfSource } from './pdf';

export function spelling(text: string) {
  return text.normalize('NFKC').toLowerCase();
}

// Preserve the space in a suspended compound ("two- or three-day").
// A closed spelling elsewhere can also confirm a wrap in capitals.
export function hyphenBreak(a: string, b: string, spellings: Set<string>): 'keep' | 'remove' | 'space' {
  if (/(?:https?:\/\/|www\.)\S+$/iu.test(a)) return 'keep';
  const start = a.match(/(\p{L}+)[-‐]$/u)?.[1];
  const end = b.match(/^\p{L}+/u)?.[0];
  if (!start || !end) return 'keep';
  const left = spelling(start), right = spelling(end);
  if (/^(?:and|or)\s+\p{L}+[-‐‑]\p{L}/u.test(b)) return 'space';
  if (spellings.has(left + '-' + right)) return 'keep';
  if (spellings.has(left + right)) return 'remove';
  if (!/^\p{Ll}/u.test(end)) return 'keep';
  if (/\p{L}[-‐‑](?:of|to|in|and|on|the)[-‐]$/iu.test(a)) return 'keep';
  if (/^(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)$/u.test(left) &&
      /^(?:one|two|three|four|five|six|seven|eight|nine|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)$/u.test(right)) return 'keep';
  if ((left === 'ex' && spellings.has('non-' + right)) ||
      /^(?:self|alpha|beta|gamma)$/u.test(left) ||
      (/^(?:non|multi)$/u.test(left) && right.length >= 5)) return 'keep';
  // Require evidence of hyphenation on both sides. The components of a
  // closed word such as "newspaper" can both occur as separate words.
  const prefix = spellings.has(left + '-') || /\p{L}[-‐‑]\p{L}+[-‐]$/u.test(a);
  const suffix = spellings.has('-' + right) || /^\p{L}+[-‐‑]\p{L}/u.test(b);
  return prefix && suffix ? 'keep' : 'remove';
}

export function documentSpellings(source: PdfSource): Set<string> {
  const spellings = new Set<string>();
  function collect(text: string) {
    for (const match of spelling(text).matchAll(/\p{L}+(?:[-‐]\p{L}+)*/gu)) {
      const word = match[0];
      if (!/[-‐]/u.test(word)) {
        spellings.add(word);
        continue;
      }
      const parts = word.split(/[-‐]/u);
      for (let i = 1; i < parts.length; i++) {
        spellings.add(parts[i - 1] + '-' + parts[i]);
        spellings.add(parts[i - 1] + '-');
        spellings.add('-' + parts[i]);
      }
    }
  }
  for (const page of source.pages) collect(page.text);
  for (const entry of source.outline) collect(entry.title);
  return spellings;
}
