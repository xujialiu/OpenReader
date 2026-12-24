import CryptoKit
import Foundation

/// All reads, replacements and removals run on ReaderPdfSource.queue.
struct PdfExtractionCache {
  let directory: URL

  static let local = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first.map {
    PdfExtractionCache(directory: $0.appendingPathComponent("openreader-pdf-sources", isDirectory: true))
  }

  private func file(_ id: String) -> URL? {
    let digest = id.dropFirst(7)
    guard id.hasPrefix("sha256:"), digest.utf8.count == 64,
          digest.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
    return directory.appendingPathComponent(String(digest))
  }

  func remove(_ id: String) {
    if let url = file(id) { try? FileManager.default.removeItem(at: url) }
  }

  func extract(_ uri: String, id: String) throws -> String {
    // Library originals can be replaced outside this process. Never restore
    // pages from a previously readable file over a changed or missing source.
    guard let url = file(id), try ReaderPdfSource.inspect(uri) == id else {
      return try ReaderPdfSource.extract(uri)
    }

    // Bump the revision when native text, coordinates or the wire format change.
    let os = ProcessInfo.processInfo.operatingSystemVersionString
    let header = Data("OpenReader PDF source 1\n\(os)\n\(id)\n".utf8)
    if let record = try? Data(contentsOf: url, options: .mappedIfSafe), record.starts(with: header) {
      let rest = record.dropFirst(header.count)
      let source = rest.dropFirst(SHA256.byteCount)
      if SHA256.hash(data: source).elementsEqual(rest.prefix(SHA256.byteCount)) {
        return String(decoding: source, as: UTF8.self)
      }
    }

    let source = try ReaderPdfSource.extractData(uri)
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      var record = header
      record.append(contentsOf: SHA256.hash(data: source))
      record.append(source)
      try record.write(to: url, options: .atomic)
    } catch {
      // A full or unavailable cache must still deliver this extraction.
    }
    return String(decoding: source, as: UTF8.self)
  }
}
