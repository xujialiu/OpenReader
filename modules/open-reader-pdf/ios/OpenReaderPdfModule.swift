import ExpoModulesCore
import Foundation

public final class OpenReaderPdfModule: Module {

  public func definition() -> ModuleDefinition {
    Name("OpenReaderPdf")

    AsyncFunction("inspect") { (uri: String) -> String in
      try ReaderPdfSource.inspect(uri)
    }.runOnQueue(ReaderPdfSource.queue)

    AsyncFunction("extract") { (uri: String) -> String in
      try ReaderPdfSource.extract(uri)
    }.runOnQueue(ReaderPdfSource.queue)

    AsyncFunction("annotate") { (uri: String, destination: String, marks: String) in
      try ReaderPdfSource.export(uri, destination, marks)
    }.runOnQueue(ReaderPdfSource.queue)

    View(ReaderPdfView.self) {
      Events("onPdfEvent")
      Prop("uri") { (view: ReaderPdfView, uri: String) in
        view.open(uri)
      }
      Prop("initialPage", 0) { (view: ReaderPdfView, page: Int) in
        view.initialPage = page
      }
      AsyncFunction("command") { (view: ReaderPdfView, json: String) in
        view.command(json)
      }
    }
  }
}
