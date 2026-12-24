import Foundation
import CryptoKit

/// One WebKit document at a time bounds the working set when several Library
/// rows and the Reader ask for different books. The JS loader joins same-id jobs.
actor PdfSDTStore {
  static let shared = PdfSDTStore()
  private static let revision = "zotero-pdf-14.1"
  private var tail: Task<Void, Never>?
  private var sequence = 0

  func read(uri: String, id: String, stamp: String) async throws -> String {
    let previous = tail
    sequence += 1
    let number = sequence
    let task = Task {
      await previous?.value
      return try await Self.prepare(uri: uri, id: id, stamp: stamp)
    }
    tail = Task { _ = await task.result }
    defer { if number == sequence { tail = nil } }
    return try await task.value
  }

  private enum Input {
    case cached(String)
    case snapshot(Data, String)
  }

  private static func onSourceQueue<T>(_ body: @escaping () throws -> T) async throws -> T {
    try await withCheckedThrowingContinuation { continuation in
      ReaderPdfSource.queue.async { continuation.resume(with: Result(catching: body)) }
    }
  }

  private static func prepare(uri: String, id: String, stamp: String) async throws -> String {
    let prefix = Data(base64Encoded: stamp) ?? Data()
    let cache = PdfExtractionCache.local?.companion(id, part: .sdt)
    let input: Input = try await onSourceQueue {
      guard let url = try ReaderPdfSource.open(uri).documentURL else { throw CocoaError(.fileReadUnknown) }
      let data = try Data(contentsOf: url, options: .mappedIfSafe)
      guard ReaderPdfSource.identity(data) == id else { throw CocoaError(.fileReadCorruptFile) }
      if !prefix.isEmpty, let cached = cache?.read(stamp: prefix, revision: revision) { return .cached(cached) }
      // Zotero records the MD5 of the original in its SDT source metadata.
      let md5 = Insecure.MD5.hash(data: data).map { String(format: "%02x", $0) }.joined()
      return .snapshot(data, md5)
    }
    switch input {
    case .cached(let json): return json
    case .snapshot(let data, let md5):
      guard let assets = Bundle.main.url(forResource: "ZoteroSDT", withExtension: nil) else {
        throw CocoaError(.fileNoSuchFile)
      }
      let worker = await PdfSDTWorker(resources: assets, input: data, hash: md5)
      let json = try await worker.read()
      if !prefix.isEmpty {
        try await onSourceQueue { cache?.write(json, stamp: prefix, revision: revision) }
      }
      return json
    }
  }
}
