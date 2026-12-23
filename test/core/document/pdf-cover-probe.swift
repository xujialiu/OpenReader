import AppKit
import ImageIO
import UniformTypeIdentifiers

// Decode only JPEG and sample from the top left of the finished picture.
@main
enum CoverProbe {
  static func main() throws {
    let uri = URL(fileURLWithPath: CommandLine.arguments[1]).absoluteString
    guard let jpeg = try? ReaderPdfCover.render(uri) else {
      print("null")
      return
    }
    let source = CGImageSourceCreateWithData(jpeg as CFData, nil)!
    precondition(CGImageSourceGetType(source) as String? == UTType.jpeg.identifier)
    let bitmap = NSBitmapImageRep(data: jpeg)!
    let w = bitmap.pixelsWide, h = bitmap.pixelsHigh
    // Compare the JPEG's own samples before NSColor applies the display profile.
    func rgb(_ x: Int, _ y: Int) -> [Double] {
      var pixel = [Int](repeating: 0, count: bitmap.samplesPerPixel)
      bitmap.getPixel(&pixel, atX: x, y: y)
      return pixel.prefix(3).map { Double($0) / 255 }
    }
    let samples = [rgb(8, 8), rgb(w - 9, 8), rgb(8, h - 9), rgb(w - 9, h - 9), rgb(w / 2, h / 2)]
    let result: [String: Any] = ["width": w, "height": h, "samples": samples]
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
  }
}
