import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Run the shipping Swift policy against Apple's orientation enums on the Mac.
// Actual rotation under system lock and navigation use the iPhone runtime.
it.runIf(process.platform === 'darwin')('selects scene masks and returns the original top edge through 180° turns', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openreader-phone-policy-'));
  try {
    const main = join(dir, 'main.swift');
    writeFileSync(main, `
import UIKit
func policy(_ idiom: UIUserInterfaceIdiom = .phone, mac: Bool = false, hinge: Bool = false, focused: Bool) -> ReaderPhonePolicy? {
  ReaderPhonePolicy(idiom: idiom, isIOSAppOnMac: mac, hasHinge: hinge, readerFocused: focused)
}
let reader = policy(focused: true)!
precondition(reader.orientations == [.portrait, .landscapeLeft, .landscapeRight])
let turns: [UIInterfaceOrientation] = [.portrait, .landscapeRight, .landscapeLeft, .landscapeRight, .portrait, .unknown]
let edges = turns.map { reader.originalTopEdge(in: $0) }
precondition(edges == [nil, "left", "right", "left", nil, nil])
let traits = edges.map { ReaderWindowTraits(edge: "none", phoneLandscapeEdge: $0) }
precondition(traits[1] != traits[2] && traits[1] == traits[3])
precondition(traits[1].event["edge"] as? String == "none")
precondition(traits[1].event["phoneLandscapeEdge"] as? String == "left")
precondition(traits[4].event["phoneLandscapeEdge"] is NSNull)
let library = policy(focused: false)!
precondition(library.orientations == .portrait && library.originalTopEdge(in: .landscapeLeft) == nil)
for focus in [true, false] {
  let duo = policy(hinge: true, focused: focus)!
  precondition(duo.orientations == .all && duo.originalTopEdge(in: .landscapeRight) == nil)
  precondition(policy(.pad, focused: focus) == nil && policy(.mac, focused: focus) == nil)
  precondition(policy(.phone, mac: true, focused: focus) == nil)
}
print("passed")
`);
    const sdk = execFileSync('xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { encoding: 'utf8' }).trim();
    const support = join(sdk, 'System/iOSSupport');
    const binary = join(dir, 'policy');
    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    execFileSync('xcrun', ['--sdk', 'macosx', 'swiftc', '-sdk', sdk, '-target', `${arch}-apple-ios17.2-macabi`,
      '-F', join(support, 'System/Library/Frameworks'), '-I', join(support, 'usr/include'), '-L', join(support, 'usr/lib'),
      'modules/open-reader-window/ios/ReaderPhonePolicy.swift', main, '-o', binary]);
    expect(execFileSync(binary, [], { encoding: 'utf8' }).trim()).toBe('passed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
