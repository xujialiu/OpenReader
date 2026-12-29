import ExpoModulesCore
import Foundation

private struct ReaderPdfInsets: Record {
  @Field var top: CGFloat = 0
  @Field var bottom: CGFloat = 0
  @Field var openBottom: CGFloat?
}

public final class OpenReaderPdfModule: Module {

  public func definition() -> ModuleDefinition {
    Name("OpenReaderPdf")

    Function("multipleLookupWords") { (text: String) -> Bool in
      PdfLookup.multipleWords(text)
    }

    AsyncFunction("inspect") { (uri: String) -> String in
      try ReaderPdfSource.inspect(uri)
    }.runOnQueue(ReaderPdfSource.queue)

    AsyncFunction("cover") { (uri: String) -> Data in
      try ReaderPdfCover.render(uri)
    }.runOnQueue(ReaderPdfCover.queue)

    AsyncFunction("extract") { (uri: String) -> String in
      try ReaderPdfSource.extract(uri)
    }.runOnQueue(ReaderPdfSource.queue)

    AsyncFunction("extractCached") { (uri: String, id: String) -> String in
      if let cache = PdfExtractionCache.local { return try cache.extract(uri, id: id) }
      return try ReaderPdfSource.extract(uri)
    }.runOnQueue(ReaderPdfSource.queue)

    AsyncFunction("readForLayout") { (uri: String, id: String, revision: String) -> [String] in
      if let cache = PdfExtractionCache.local { return try cache.read(uri, id: id, layoutRevision: revision) }
      return [try ReaderPdfSource.extract(uri)]
    }.runOnQueue(ReaderPdfSource.queue)

    AsyncFunction("readSdt") { (uri: String, id: String, stamp: String) async throws -> String in
      try await PdfSDTStore.shared.read(uri: uri, id: id, stamp: stamp)
    }

    AsyncFunction("storePreparedPart") { (id: String, stamp: String, revision: String, part: String, json: String) -> Void in
      guard let kind = PdfDerivedCache.Part(rawValue: part), kind != .sdt else { return }
      PdfExtractionCache.local?.storePreparedPart(json, id: id, stamp: stamp, revision: revision, part: kind)
    }.runOnQueue(ReaderPdfSource.queue)

    AsyncFunction("forgetExtraction") { (id: String) -> Void in
      PdfExtractionCache.local?.remove(id)
    }.runOnQueue(ReaderPdfSource.queue)

    AsyncFunction("annotate") { (uri: String, destination: String, marks: String) in
      try ReaderPdfSource.export(uri, destination, marks)
    }.runOnQueue(ReaderPdfSource.queue)

    View(ReaderPdfView.self) {
      Events("onPdfEvent")
      Prop("measureOpeningTiles", false) { (view: ReaderPdfView, enabled: Bool) in
        view.measureOpeningTiles = enabled
      }
      Prop("uri") { (view: ReaderPdfView, uri: String) in
        view.open(uri)
      }
      Prop("initialPage", 0) { (view: ReaderPdfView, page: Int) in
        view.initialPage = page
      }
      Prop("initialInsets") { (view: ReaderPdfView, insets: ReaderPdfInsets) in
        view.setInsets(top: insets.top, bottom: insets.bottom, openBottom: insets.openBottom)
      }
      AsyncFunction("command") { (view: ReaderPdfView, json: String) in
        view.command(json)
      }
    }
  }
}
