/**
 * Length of the common prefix of pattern and text at each offset in text.
 * The Z algorithm on pattern, a separator and text. Its rightmost matching
 * interval reuses earlier comparisons, even for thousands of identical words.
 * Strings are indexed in UTF-16, just like the renderer's offsets.
 */
function prefixLengths(pattern: ArrayLike<string>, text: ArrayLike<string>): Int32Array {
  const offset = pattern.length + 1;
  const lengths = new Int32Array(offset + text.length);
  let left = 0;
  let right = 0;
  for (let i = 1; i < lengths.length; i++) {
    const part = i < offset ? pattern : text;
    const start = i < offset ? i : i - offset;
    const limit = Math.min(pattern.length, part.length - start);
    let count = i < right ? Math.min(right - i, lengths[i - left]) : 0;
    while (count < limit && pattern[count] === part[start + count]) count++;
    lengths[i] = count;
    if (i + count > right) {
      left = i;
      right = i + count;
    }
  }
  return lengths.subarray(offset);
}

export function* occurrences(text: ArrayLike<string>, pattern: ArrayLike<string>) {
  if (!pattern.length || pattern.length > text.length) return;
  const lengths = prefixLengths(pattern, text);
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i] === pattern.length) yield i;
  }
}

/** All occurrences of an edge word with the strongest adjacent context on this side. */
function strongestEdges(text: readonly string[], word: string, context: readonly string[]) {
  const lengths = context.length ? prefixLengths(context, text) : null;
  let score = 0;
  const indices: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== word) continue;
    const count = lengths?.[i + 1] ?? 0;
    if (count < score) continue;
    if (count > score) indices.length = 0;
    score = count;
    indices.push(i);
  }
  return { score, indices };
}

/**
 * Prove a winner above the exhaustive LCS budget. Every paired word must
 * occur somewhere in the Block. Pairing *all* such quotation words attains
 * an upper bound on coverage. At that coverage the first and last words are
 * known, so the strongest possible prefix and suffix scores bound context too.
 *
 * Only a span attaining all three bounds can win here. Every tied span must
 * start and end at one of the corresponding edges. Check from the cheaper
 * side, greedily finding the shortest complete subsequence at each edge, then
 * reverse to check that the starting edge was necessary. The density limit
 * bounds each scan. If overlapping windows would cost more than two passes
 * in each direction, leave the search inconclusive before examining any.
 *
 * Null rules out even the minimum coverage. An empty iterable leaves other
 * possible alignments unverified. The caller preserves that uncertainty.
 */
export function boundedTokenSpans(
  quote: readonly string[], block: readonly string[], prefix: readonly string[], suffix: readonly string[],
  minimum: number, density: number,
): Iterable<{ start: number; end: number; paired: number }> | null {
  const remaining = new Map<string, number>();
  for (const word of block) remaining.set(word, (remaining.get(word) ?? 0) + 1);
  const required: string[] = [];
  let paired = 0;
  for (const word of quote) {
    const count = remaining.get(word);
    if (count === undefined) continue;
    required.push(word);
    if (count > 0) {
      paired++;
      remaining.set(word, count - 1);
    }
  }
  if (paired < minimum) return null;
  // Some occurrences of a repeated word must be omitted, but which of them
  // would change the subsequence. This search cannot certify that choice.
  if (paired < required.length) return [];
  if (!prefix.length && !suffix.length) return [];
  const left = strongestEdges([...block].reverse(), required[0], [...prefix].reverse());
  const right = strongestEdges(block, required[paired - 1], suffix);
  if (!left.score && !right.score) return [];
  const starts = left.indices.map(i => block.length - 1 - i);
  const forward = starts.length <= right.indices.length;
  const edges = forward ? starts : right.indices;
  const width = Math.min(block.length, Math.floor(paired / density));
  if (edges.length * width > 2 * block.length) return [];
  const opposite = new Set(forward ? right.indices : starts);

  function scan(from: number, step: number): number {
    let word = step === 1 ? 0 : paired - 1;
    const stop = Math.max(-1, Math.min(block.length, from + step * width));
    for (let i = from; i !== stop; i += step) {
      if (block[i] !== required[word]) continue;
      word += step;
      if (word === paired || word < 0) return i;
    }
    return -1;
  }

  function* candidates() {
    const step = forward ? 1 : -1;
    for (const edge of edges) {
      const other = scan(edge, step);
      if (!opposite.has(other) || scan(other, -step) !== edge) continue;
      yield { start: Math.min(edge, other), end: Math.max(edge, other), paired };
    }
  }
  return candidates();
}
