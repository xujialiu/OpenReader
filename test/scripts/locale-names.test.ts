import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';

it('generates the same Language table through a symlink and stays silent on import (#876)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openreader-languages-'));
  try {
    const script = join(dir, 'scripts/locale-names.mjs');
    const link = join(dir, 'linked.mjs');
    const table = join(dir, 'src/core/locale-name-table.ts');
    mkdirSync(join(dir, 'scripts'));
    mkdirSync(join(dir, 'src/core'), { recursive: true });
    copyFileSync(new URL('../../scripts/locale-names.mjs', import.meta.url), script);
    symlinkSync(script, link);

    // Keep the exhaustive ICU checks in the core suite. One named Language is
    // enough here to establish that the generator ran and wrote the right file.
    const setup = `
      Intl.getCanonicalLocales = tag => [tag];
      Intl.DisplayNames.prototype.of = tag => tag === 'en' ? 'English' : tag;
    `;
    const run = (...args: string[]) => execFileSync(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(setup), ...args,
    ], { env: { NODE_ENV: 'test' }, encoding: 'utf8' });
    expect(run('--input-type=module', '-e', `import ${JSON.stringify(pathToFileURL(link).href)};`)).toBe('');
    expect(existsSync(table)).toBe(false);
    const summary = run(script);
    const expected = readFileSync(table, 'utf8');
    expect(expected).toContain('"en": "English"');
    unlinkSync(table);
    expect(run(link)).toBe(summary);
    expect(readFileSync(table, 'utf8')).toBe(expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);
