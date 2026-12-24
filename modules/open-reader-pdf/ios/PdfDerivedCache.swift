import CryptoKit
import Foundation

/// Disposable companions to the verified native source record. All operations
/// use ReaderPdfSource.queue, including removal and late writes.
struct PdfDerivedCache {
  enum Part: String, CaseIterable { case layout, narration, selection, sdt }
  let sourceURL: URL
  let part: Part
  var url: URL { sourceURL.appendingPathExtension(part.rawValue) }

  private func header(_ stamp: Data, _ revision: String) -> Data {
    Data("OpenReader PDF \(part.rawValue) \(revision)\n".utf8) + stamp
  }

  func read(stamp: Data, revision: String) -> String? {
    autoreleasepool {
      let prefix = header(stamp, revision)
      guard let record = try? Data(contentsOf: url, options: .mappedIfSafe), record.starts(with: prefix) else { return nil }
      let body = record.dropFirst(prefix.count)
      let compressed = body.dropFirst(SHA256.byteCount)
      guard !compressed.isEmpty, SHA256.hash(data: compressed).elementsEqual(body.prefix(SHA256.byteCount)),
            let json = try? (compressed as NSData).decompressed(using: .lz4) else { return nil }
      return String(data: json as Data, encoding: .utf8)
    }
  }

  func write(_ json: String, stamp: Data, revision: String) {
    // A JS consumer may finish after deletion. Publish only beside the exact
    // source header and checksum returned to it, never recreate that record.
    guard let file = try? FileHandle(forReadingFrom: sourceURL) else { return }
    defer { try? file.close() }
    guard !stamp.isEmpty, (try? file.read(upToCount: stamp.count)) == stamp,
          let compressed = try? (Data(json.utf8) as NSData).compressed(using: .lz4) as Data else { return }
    var record = header(stamp, revision)
    record.append(contentsOf: SHA256.hash(data: compressed))
    record.append(compressed)
    try? record.write(to: url, options: .atomic)
  }
}
