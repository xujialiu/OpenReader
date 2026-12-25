import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Run the shipping Swift policy against Apple's orientation enums on the Mac.
// Actual rotation under system lock and navigation use the iPhone runtime.
it.runIf(process.platform === 'darwin')('reports a watched ordinary iPhone’s original top edge through 180° turns', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openreader-phone-policy-'));
  try {
    const main = join(dir, 'main.swift');
    writeFileSync(main, `
import UIKit
func traits(_ orientation: UIInterfaceOrientation, edge: String = "none", watch: Bool = true,
            idiom: UIUserInterfaceIdiom = .phone, mac: Bool = false, hinge: Bool? = false) -> ReaderWindowTraits {
  ReaderWindowTraits(edge: edge, watchPhoneEdge: watch, idiom: idiom, isIOSAppOnMac: mac,
                     hasHinge: hinge, orientation: orientation)
}
let turns: [UIInterfaceOrientation] = [.portrait, .landscapeRight, .landscapeLeft, .landscapeRight, .portrait, .unknown]
let changes = turns.map { traits($0) }
precondition(changes.map { $0.phoneLandscapeEdge } == [nil, "left", "right", "left", nil, nil])
precondition(changes[1] != changes[2] && changes[1] == changes[3])
precondition(changes[1].event["edge"] as? String == "none")
precondition(changes[1].event["phoneLandscapeEdge"] as? String == "left")
precondition(changes[4].event["phoneLandscapeEdge"] is NSNull)
for turn in turns {
  precondition(traits(turn, watch: false).phoneLandscapeEdge == nil)
  precondition(traits(turn, hinge: true).phoneLandscapeEdge == nil)
  precondition(traits(turn, hinge: nil).phoneLandscapeEdge == nil)
  precondition(traits(turn, idiom: .pad).phoneLandscapeEdge == nil)
  precondition(traits(turn, idiom: .mac).phoneLandscapeEdge == nil)
  precondition(traits(turn, mac: true).phoneLandscapeEdge == nil)
  for edge in ["leading", "trailing"] {
    let duo = traits(turn, edge: edge, watch: false, hinge: true)
    precondition(duo.event["edge"] as? String == edge)
    precondition(duo.event["phoneLandscapeEdge"] is NSNull)
    precondition(traits(turn, edge: edge).phoneLandscapeEdge == nil)
  }
}
print("passed")
`);
    const sdk = execFileSync('xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { encoding: 'utf8' }).trim();
    const support = join(sdk, 'System/iOSSupport');
    const binary = join(dir, 'policy');
    const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
    execFileSync('xcrun', ['--sdk', 'macosx', 'swiftc', '-sdk', sdk, '-target', `${arch}-apple-ios17.2-macabi`,
      '-F', join(support, 'System/Library/Frameworks'), '-I', join(support, 'usr/include'), '-L', join(support, 'usr/lib'),
      'modules/open-reader-window/ios/ReaderWindowTraits.swift', main, '-o', binary]);
    expect(execFileSync(binary, [], { encoding: 'utf8' }).trim()).toBe('passed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
