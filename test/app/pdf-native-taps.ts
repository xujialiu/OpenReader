import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { PdfEvent } from '../../src/renderer/pdf-reader';

// Use the native handler's actual event sequence. Control the hit under the
// finger and native time independently of when JavaScript receives the events.
let events: Record<number, PdfEvent[]> | undefined;
export function nativePdfTaps() {
  if (events) return events;
  const source = readFileSync('modules/open-reader-pdf/ios/ReaderPdfView.swift', 'utf8');
  const handler = source.slice(source.indexOf('private func tapped('), source.indexOf('func viewForZooming('));
  const output = execFileSync('swift', ['-'], { encoding: 'utf8', input: `
import Foundation
import CoreGraphics
struct ProcessInfo {
  static var processInfo = ProcessInfo()
  var systemUptime = 0.0
}
struct UITapGestureRecognizer {
  let point: CGPoint
  func location(in view: Any) -> CGPoint { point }
}
struct ReaderPdfPage {
  static func localLink(on page: Int, at point: CGPoint) -> (page: Int, point: CGPoint)? { nil }
}
struct Canvas {
  let frames = [CGRect(x: 0, y: 0, width: 500, height: 600)]
  var book: Self { self }
  var document: Self { self }
  func page(at y: CGFloat) -> Int { 0 }
  func page(at index: Int) -> Int? { index }
  func transform(_ index: Int) -> CGAffineTransform { .identity }
  func marked(_ index: Int, _ offset: Int) -> Bool { false }
}
struct Handles {
  var order: Self { self }
  struct Hit { let offset = 2 }
  func hit(on page: Int, at point: CGPoint) -> Hit? { point.y == 84 ? Hit() : nil }
  func clear() -> Bool { false }
}
class View {
  let canvas: Canvas? = Canvas(), handles = Handles(), linksAsText = false
  var following: Int?, events: [[String: Any]] = []
  func onPdfEvent(_ event: [String: Any]) { events.append(event) }
  func goToDestination(_ index: Int, box: CGRect, position: CGFloat) {}
  func goToPage(_ index: Int) {}
  ${handler}
  var contacts: [String: [[String: Any]]] = [:]
  func touch(_ milliseconds: Int, y: CGFloat = 84) {
    events = []
    ProcessInfo.processInfo.systemUptime = Double(milliseconds) / 1000
    tapped(UITapGestureRecognizer(point: CGPoint(x: 60, y: y)))
    contacts[String(milliseconds)] = events
  }
}
let view = View()
view.touch(1000)
view.touch(1100, y: 120)
view.touch(1200)
view.touch(1300, y: 604)
view.touch(1350)
view.touch(1351)
view.touch(1500)
print(String(decoding: try JSONSerialization.data(withJSONObject: view.contacts), as: UTF8.self))
` });
  events = JSON.parse(output) as Record<number, PdfEvent[]>;
  return events;
}
