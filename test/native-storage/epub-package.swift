import Foundation

/// Receives the same member batch as the Expo module in the app.
@main
struct EpubPackageProbe {
  static func main() {
    let args = CommandLine.arguments
    let members = String(decoding: FileHandle.standardInput.readDataToEndOfFile(), as: UTF8.self)
    do {
      let ok = try EpubPackage.process(archive: args[1], directory: args[2], members: members, extract: args[3] == "true")
      print(ok ? "complete" : "missing")
    } catch {
      print(error.localizedDescription)
      exit(1)
    }
  }
}
