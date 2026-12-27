import { execFileSync } from 'node:child_process';
import { it } from 'vitest';

it('preserves the previous Debug Log before an iPhone update using local receipts only', () => {
  execFileSync('python3', ['-B', 'test/scripts/install_on_iphone_test.py'], { encoding: 'utf8', timeout: 30_000 });
}, 35_000);
