import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Exercise the native viewport math with CoreGraphics on the host. UIKit
// provides the canvas-to-scroll conversion on the device.
function viewport(probe: string) {
  const source = readFileSync('modules/open-reader-pdf/ios/ReaderPdfView.swift', 'utf8');
  const geometry = source.slice(source.indexOf('struct ReaderPdfViewport'), source.indexOf('extension UIScrollView'));
  return execFileSync('swift', ['-'], {
    input: 'import CoreGraphics\n' + geometry + probe, encoding: 'utf8',
  }).trim().split('\n');
}

it.runIf(process.platform === 'darwin')('keeps magnified targets visible through resize, inset and column changes', () => {
  const lines = viewport(`
let portrait = ReaderPdfViewport(size: CGSize(width: 320, height: 700),
    content: CGSize(width: 640, height: 5000), top: 50, bottom: 150)
let landscape = ReaderPdfViewport(size: CGSize(width: 700, height: 320),
    content: CGSize(width: 1400, height: 10937.5), top: 50, bottom: 150)
let word = CGRect(x: 80, y: 1210, width: 42, height: 20)
let first = CGRect(x: 60, y: 1450, width: 160, height: 20)
let last = CGRect(x: 290, y: 1000, width: 65, height: 20)
func check(_ view: ReaderPdfViewport, _ boxes: [CGRect], _ scale: CGFloat = 1) {
  let target = ReaderPdfTarget(boxes, position: 0.5)!
  let transform = CGAffineTransform(scaleX: scale, y: scale)
  let offset = view.reveal(target.first.applying(transform), position: target.position,
                           passage: target.passage.applying(transform), from: CGPoint(x: 250, y: 0))
  let window = view.visible(from: offset)
  print(window.contains(target.first.applying(transform)), window.contains(target.passage.applying(transform)))
}
check(portrait, [word])
check(landscape, [word], 700 / 320)
check(portrait, [first, last])
check(portrait, [last, first])
check(portrait, [first, last], 1.7)
check(portrait, [CGRect(x: 0, y: 0, width: 10, height: 10)])
check(portrait, [CGRect(x: 630, y: 4990, width: 10, height: 10)])
check(landscape, [first, last])
print(ReaderPdfTarget([], position: 0.5) == nil)
let notice = ReaderPdfViewport(size: portrait.size, content: portrait.content, top: 50, bottom: 240)
for controls: CGFloat in [150, 190] {
  let offset = notice.reveal(word, position: 0.5, passage: word, from: .zero, openBottom: controls)
  print(word.midY - offset.y)
}
`);
  expect(lines).toEqual(['true true', 'true true', 'true true', 'true true', 'true false',
    'true true', 'true true', 'true false', 'true', '300.0', '280.0']);
}, 30_000);

it.runIf(process.platform === 'darwin')('recovers only at the visible beginning, outside the bar and Player', () => {
  const lines = viewport(`
let view = ReaderPdfViewport(size: CGSize(width: 320, height: 700),
    content: CGSize(width: 640, height: 5000), top: 50, bottom: 150)
let first = CGRect(x: 360, y: 610, width: 240, height: 20)
for point in [CGPoint(x: 300, y: 420), CGPoint(x: 0, y: 420), CGPoint(x: 400, y: 420),
              CGPoint(x: 300, y: 580), CGPoint(x: 300, y: 50)] {
  print(view.showsBeginning(first, from: point))
}
`);
  expect(lines).toEqual(['true', 'false', 'false', 'false', 'false']);
}, 30_000);

it.runIf(process.platform === 'darwin')('uses the measured prefix in either direction at the active scale', () => {
  const lines = viewport(`
let view = ReaderPdfViewport(size: CGSize(width: 320, height: 700),
    content: CGSize(width: 640, height: 5000), top: 50, bottom: 150)
let full = CGRect(x: 60, y: 640, width: 200, height: 20)
let left = CGRect(x: 60, y: 640, width: 50, height: 20)
let right = CGRect(x: 210, y: 640, width: 50, height: 20)
for (word, prefix) in [(left.offsetBy(dx: 50, dy: 0), [left]), (right.offsetBy(dx: -50, dy: 0), [right]),
                       (left, []), (left, [right, left]), (left, [left.offsetBy(dx: 0, dy: 30)])] {
  let share = ReaderPdfTarget.progress(word: word, line: [full], prefix: prefix)
  let box = word.applying(CGAffineTransform(scaleX: 2, y: 2))
  let offset = view.reveal(box, position: 0.5, passage: box, from: .zero, progress: share)
  print(box.midY - offset.y)
}
`);
  expect(lines).toEqual(['290.0', '290.0', '300.0', '300.0', '300.0']);
}, 30_000);
