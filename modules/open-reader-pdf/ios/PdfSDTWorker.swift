import Foundation
import WebKit

/// An offscreen, nonpersistent WebKit instance. Its custom origin serves only
/// the current PDF snapshot and the versioned resources in the application.
@MainActor
final class PdfSDTWorker: NSObject, WKURLSchemeHandler, WKNavigationDelegate {
  private static let scheme = "openreader-sdt"
  private let resources: URL
  private let input: Data
  private let sourceHash: String
  private var view: WKWebView?
  private var result: CheckedContinuation<String, Error>?
  private var transfers: [ObjectIdentifier: Task<Void, Never>] = [:]

  init(resources: URL, input: Data, hash: String) {
    self.resources = resources.standardizedFileURL
    self.input = input
    self.sourceHash = hash
  }

  func read() async throws -> String {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.setURLSchemeHandler(self, forURLScheme: Self.scheme)
    let view = WKWebView(frame: .zero, configuration: config)
    self.view = view
    view.navigationDelegate = self
    defer {
      view.navigationDelegate = nil
      view.stopLoading()
      transfers.values.forEach { $0.cancel() }
      transfers.removeAll()
      self.view = nil
    }
    return try await withCheckedThrowingContinuation { continuation in
      result = continuation
      view.load(URLRequest(url: URL(string: "openreader-sdt://local/index.html")!))
    }
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    decisionHandler(action.request.url?.absoluteString == "openreader-sdt://local/index.html" ? .allow : .cancel)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    webView.callAsyncJavaScript("return await readDocument(hash)", arguments: ["hash": sourceHash],
                                in: nil, in: .page) { [weak self] value in
      guard let self, let continuation = self.result else { return }
      self.result = nil
      switch value {
      case .success(let value):
        if let json = value as? String { continuation.resume(returning: json) }
        else { continuation.resume(throwing: CocoaError(.fileReadCorruptFile)) }
      case .failure(let error):
        continuation.resume(throwing: error)
      }
    }
  }

  private func fail(_ error: Error) {
    result?.resume(throwing: error)
    result = nil
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { fail(error) }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail(error) }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { fail(URLError(.cannotDecodeContentData)) }

  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    guard let url = task.request.url, url.host == "local", url.scheme == Self.scheme,
          task.request.httpMethod == "GET" else { task.didFailWithError(URLError(.badURL)); return }
    let path = String(url.path.dropFirst())
    let key = ObjectIdentifier(task)
    transfers[key] = Task { @MainActor in
      defer { transfers.removeValue(forKey: key) }
      do {
        let bytes: Data
        if path == "input.pdf" { bytes = input }
        else {
          let asset = resources.appendingPathComponent(path).standardizedFileURL
          guard asset.path.hasPrefix(resources.path + "/") else { throw URLError(.badURL) }
          bytes = try Data(contentsOf: asset, options: .mappedIfSafe)
        }
        let mime = ["html": "text/html", "js": "application/javascript", "bundle": "application/javascript",
                    "wasm": "application/wasm", "pdf": "application/pdf"][url.pathExtension] ?? "application/octet-stream"
        guard !Task.isCancelled else { return }
        let headers = ["Content-Type": mime, "Content-Length": String(bytes.count)]
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!)
        // Avoid a single hundreds-of-megabytes IPC message on illustrated books.
        let chunk = 2 * 1024 * 1024
        for start in stride(from: 0, to: bytes.count, by: chunk) {
          if Task.isCancelled { return }
          task.didReceive(bytes[start..<min(bytes.count, start + chunk)])
          await Task.yield()
        }
        if !Task.isCancelled { task.didFinish() }
      } catch {
        if !Task.isCancelled { task.didFailWithError(error) }
      }
    }
  }

  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
    transfers[ObjectIdentifier(task)]?.cancel()
  }
}
