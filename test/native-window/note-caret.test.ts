import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it.runIf(process.platform === 'darwin')('keeps the edited line visible when the UIKit Note field reflows (#755)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openreader-note-caret-'));
  try {
    const sdk = execFileSync('xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { encoding: 'utf8' }).trim();
    const support = join(sdk, 'System/iOSSupport');
    const binary = join(dir, 'note');
    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    execFileSync('xcrun', ['--sdk', 'macosx', 'swiftc', '-sdk', sdk, '-target', arch + '-apple-ios17.2-macabi',
      '-F', join(support, 'System/Library/Frameworks'), '-I', join(support, 'usr/include'), '-L', join(support, 'usr/lib'),
      'modules/open-reader-window/ios/NoteCaret.swift', 'test/native-window/NoteCaretProbe.swift', '-o', binary]);
    expect(execFileSync(binary, [], { encoding: 'utf8' }).trim().split('\n')).toHaveLength(3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 60_000);
