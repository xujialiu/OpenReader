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

  func companion(_ id: String, part: PdfDerivedCache.Part) -> PdfDerivedCache? {
    file(id).map { PdfDerivedCache(sourceURL: $0, part: part) }
  }

  func remove(_ id: String) {
    if let url = file(id) {
      try? FileManager.default.removeItem(at: url)
      for part in PdfDerivedCache.Part.allCases {
        try? FileManager.default.removeItem(at: PdfDerivedCache(sourceURL: url, part: part).url)
      }
    }
  }

  func extract(_ uri: String, id: String) throws -> String {
    try read(uri, id: id, layoutRevision: nil)[0]
  }

  func storePreparedPart(_ json: String, id: String, stamp: String, revision: String, part: PdfDerivedCache.Part = .layout) {
    guard let url = file(id), let prefix = Data(base64Encoded: stamp) else { return }
    PdfDerivedCache(sourceURL: url, part: part).write(json, stamp: prefix, revision: revision)
  }

  /// A miss returns only the source and optional write stamp. A layout hit also
  /// carries any narration and selection prepared during an earlier visit.
  func read(_ uri: String, id: String, layoutRevision: String?) throws -> [String] {
    // Library originals can be replaced outside this process. Never restore
    // pages from a previously readable file over a changed or missing source.
    guard let url = file(id), try ReaderPdfSource.inspect(uri) == id else {
      return [try ReaderPdfSource.extract(uri)]
    }

    // Bump the revision when native text, coordinates or the wire format change.
    let os = ProcessInfo.processInfo.operatingSystemVersionString
    let header = Data("OpenReader PDF source 3\n\(os)\n\(id)\n".utf8)
    func result(_ source: Data, _ stamp: Data) -> [String] {
      let text = String(decoding: source, as: UTF8.self)
      guard let revision = layoutRevision else { return [text] }
      var parts = [text, stamp.base64EncodedString()]
      if let layout = PdfDerivedCache(sourceURL: url, part: .layout).read(stamp: stamp, revision: revision) {
        parts.append(layout)
        for part in [PdfDerivedCache.Part.narration, .selection] {
          parts.append(PdfDerivedCache(sourceURL: url, part: part).read(stamp: stamp, revision: revision) ?? "")
        }
      }
      return parts
    }
    if let record = try? Data(contentsOf: url, options: .mappedIfSafe), record.starts(with: header) {
      let rest = record.dropFirst(header.count)
      let source = rest.dropFirst(SHA256.byteCount)
      if SHA256.hash(data: source).elementsEqual(rest.prefix(SHA256.byteCount)) {
        return result(source, record.prefix(header.count + SHA256.byteCount))
      }
    }

    let source = try ReaderPdfSource.extractData(uri)
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let stamp = header + Data(SHA256.hash(data: source))
      var record = stamp
      record.append(source)
      try record.write(to: url, options: .atomic)
      return result(source, stamp)
    } catch {
      // A full or unavailable cache must still deliver this extraction.
    }
    return [String(decoding: source, as: UTF8.self)]
  }
}
