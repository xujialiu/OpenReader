import { createRequire } from 'node:module';
import esm from 'sentencex';
import { expect, it } from 'vitest';
import type { SplitSentences } from '../../../src/core/segmenter/sentences';

const cjs: SplitSentences = createRequire(import.meta.url)('sentencex');
const paragraph = (count: number) => 'This is a sentence of ordinary prose. '.repeat(count).trimEnd();

// A relative CPU-work budget rather than a wall-clock deadline: samples on a
// busy host should not depend on how much time other test workers get to run.
function medianCpu(split: SplitSentences, text: string, sentences: number) {
  const samples = Array.from({ length: 3 }, () => {
    const start = process.cpuUsage();
    const pieces = split('en', text);
    const { user, system } = process.cpuUsage(start);
    expect(pieces).toHaveLength(sentences);
    return user + system;
  });
  return samples.sort((a, b) => a - b)[1];
}

it.each([['ESM', esm], ['CJS', cjs]] as const)('#248 %s splitting work grows near linearly within one long Block', (_name, split) => {
  split('en', paragraph(200));
  const small = medianCpu(split, paragraph(500), 500);
  const large = medianCpu(split, paragraph(2000), 2000);
  // 4x the input. The original full-prefix scans grew roughly 16x. Give
  // linear work ample headroom for warmup, small samples and occasional GC.
  expect(large).toBeLessThan(8 * small + 5_000);
});

for (const [name, split] of [['ESM', esm], ['CJS', cjs]] as const) {
  it(`#248 ${name} advances past earlier quotes, brackets and addresses in one Block`, () => {
    const sample = (count: number) => '[Note.] Text. “Go.” End. Ada.Name@Lab.Example. Next. '.repeat(count).trimEnd();
    split('en', sample(100));
    const small = medianCpu(split, sample(256), 4 * 256);
    const large = medianCpu(split, sample(2048), 4 * 2048);
    // Eight times as much text used to require scanning each earlier range again.
    expect(large).toBeLessThan(16 * small + 10_000);
  });

  it.each(['', '@localhost'])(`#814 ${name} handles a long unbroken run ending in %j with near-linear work`, suffix => {
    const sample = (length: number) => 'a'.repeat(length) + suffix;
    split('en', sample(256));
    const small = medianCpu(split, sample(2048), 1);
    const large = medianCpu(split, sample(8192), 1);
    expect(large).toBeLessThan(8 * small + 5_000);
  });
}
