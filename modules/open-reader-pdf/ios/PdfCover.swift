import Foundation
import ImageIO
import PDFKit
import UniformTypeIdentifiers

enum ReaderPdfCover {
  // A folder of Covers must not queue ahead of inspection or text extraction.
  static let queue = DispatchQueue(label: "openreader.pdf.cover", qos: .utility, autoreleaseFrequency: .workItem)

  private enum Failure: Error { case render }

  static func render(_ uri: String) throws -> Data {
    let document = try ReaderPdfSource.open(uri)
    guard let page = document.page(at: 0), let size = ReaderPdfPage(page)?.size else { throw Failure.render }
    let scale = 1024 / max(size.width, size.height)
    guard scale.isFinite else { throw Failure.render }
    let width = max(1, Int((size.width * scale).rounded()))
    let height = max(1, Int((size.height * scale).rounded()))
    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
          let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                  bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { throw Failure.render }

    // PDFPage.draw applies the crop and rotation, including imported annotations.
    // The page itself can be transparent, even entirely blank.
    context.setFillColor(gray: 1, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    context.scaleBy(x: CGFloat(width) / size.width, y: CGFloat(height) / size.height)
    page.draw(with: .cropBox, to: context)

    let jpeg = NSMutableData()
    guard let image = context.makeImage(),
          let destination = CGImageDestinationCreateWithData(jpeg, UTType.jpeg.identifier as CFString, 1, nil)
    else { throw Failure.render }
    CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { throw Failure.render }
    return jpeg as Data
  }
}
