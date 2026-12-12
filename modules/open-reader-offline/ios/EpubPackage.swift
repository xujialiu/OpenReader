import Foundation
import zlib

/// The shared ZIP directory parser supplies bounded batches. Only this queue reads
/// member bodies. The JS caller publishes the completed directory after reading
/// container.xml and checking the declared OPF.
enum EpubPackage {
  static let queue = DispatchQueue(label: "openreader.epub", qos: .utility)
  private static let chunk = 64 * 1024

  private struct Member: Decodable {
    let name: String
    let method, flags, offset, compressedSize, uncompressedSize, crc32: UInt32
  }

  private static func failure(_ message: String) -> NSError {
    NSError(domain: "OpenReaderEPUB", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
  }

  static func process(archive: String, directory: String, members: String, extract: Bool) throws -> Bool {
    guard let source = URL(string: archive), source.isFileURL,
          let root = URL(string: directory), root.isFileURL else { throw CocoaError(.fileReadInvalidFileName) }
    let entries = try JSONDecoder().decode([Member].self, from: Data(members.utf8))
    let input = extract ? try FileHandle(forReadingFrom: source) : nil
    defer { try? input?.close() }
    let archiveSize = try input?.seekToEnd() ?? 0
    let manager = FileManager.default
    for entry in entries {
      let folder = entry.name.hasSuffix("/")
      let path = folder ? String(entry.name.dropLast()) : entry.name
      guard !path.contains("\\"), !path.utf8.contains(0),
            path.split(separator: "/", omittingEmptySubsequences: false).allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." })
      else { throw failure("An EPUB member does not have a relative publication path.") }
      let target = root.appendingPathComponent(path, isDirectory: folder)
      if let input {
        try manager.createDirectory(at: folder ? target : target.deletingLastPathComponent(), withIntermediateDirectories: true)
        let output: FileHandle?
        if folder {
          output = nil
        } else {
          // Never replace a sibling, a directory or a case-equivalent file.
          let fd = try target.withUnsafeFileSystemRepresentation { path in
            guard let path else { throw CocoaError(.fileWriteInvalidFileName) }
            return open(path, O_WRONLY | O_CREAT | O_EXCL, 0o600)
          }
          guard fd >= 0 else {
            if errno == EEXIST { throw failure("EPUB members share a filesystem path.") }
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
          }
          output = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        }
        try transfer(entry, from: input, size: archiveSize, to: output)
        try output?.close()
      } else {
        guard let attributes = try? manager.attributesOfItem(atPath: target.path),
              attributes[.type] as? FileAttributeType == (folder ? .typeDirectory : .typeRegular),
              folder || (attributes[.size] as? NSNumber)?.uint64Value == UInt64(entry.uncompressedSize)
        else { return false }
      }
    }
    return true
  }

  private static func transfer(_ entry: Member, from input: FileHandle, size: UInt64, to output: FileHandle?) throws {
    guard entry.flags & 1 == 0, entry.method == 0 || entry.method == 8 else {
      throw failure("An EPUB member uses encryption or an unsupported compression method.")
    }
    try input.seek(toOffset: UInt64(entry.offset))
    guard let header = try input.read(upToCount: 30), header.count == 30 else { throw failure("Truncated ZIP header.") }
    func word(_ index: Int) -> UInt32 { UInt32(header[index]) | UInt32(header[index + 1]) << 8 }
    guard word(0) == 0x4b50, word(2) == 0x0403, word(6) == entry.flags, word(8) == entry.method else {
      throw failure("A document member has inconsistent ZIP headers.")
    }
    let start = UInt64(entry.offset) + 30 + UInt64(word(26)) + UInt64(word(28))
    guard start + UInt64(entry.compressedSize) <= size else {
      throw failure("A document member is outside the archive.")
    }
    try input.seek(toOffset: start)
    var total = 0
    var checksum: uLong = 0
    func write(_ bytes: UnsafeRawBufferPointer) throws {
      if bytes.isEmpty { return }
      total += bytes.count
      guard let output, total <= Int(entry.uncompressedSize) else { throw failure("An EPUB member has an invalid size.") }
      checksum = crc32(checksum, bytes.bindMemory(to: Bytef.self).baseAddress, uInt(bytes.count))
      try output.write(contentsOf: bytes)
    }

    let compressed = entry.method == 8
    var stream = z_stream()
    if compressed && inflateInit2_(&stream, -MAX_WBITS, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) != Z_OK {
      throw failure("Could not initialize EPUB decompression.")
    }
    defer { if compressed { inflateEnd(&stream) } }
    var buffer = [UInt8](repeating: 0, count: compressed ? chunk : 0)
    var remaining = Int(entry.compressedSize)
    var ended = false
    while remaining > 0 {
      try autoreleasepool {
        guard var data = try input.read(upToCount: min(remaining, chunk)), !data.isEmpty else {
          throw failure("An EPUB member is truncated.")
        }
        remaining -= data.count
        if !compressed {
          try data.withUnsafeBytes(write)
          return
        }
        try data.withUnsafeMutableBytes { (bytes: UnsafeMutableRawBufferPointer) in
          stream.next_in = bytes.bindMemory(to: Bytef.self).baseAddress
          stream.avail_in = uInt(bytes.count)
          try buffer.withUnsafeMutableBytes { (out: UnsafeMutableRawBufferPointer) in
            repeat {
              stream.next_out = out.bindMemory(to: Bytef.self).baseAddress
              stream.avail_out = uInt(out.count)
              let result = inflate(&stream, Z_NO_FLUSH)
              if result == Z_BUF_ERROR && stream.avail_in == 0 && remaining > 0 { break }
              guard result == Z_OK || result == Z_STREAM_END else { throw failure("Invalid EPUB DEFLATE stream.") }
              try write(UnsafeRawBufferPointer(rebasing: out[..<(out.count - Int(stream.avail_out))]))
              if result == Z_STREAM_END {
                guard remaining == 0 && stream.avail_in == 0 else { throw failure("Unexpected data after EPUB DEFLATE stream.") }
                ended = true
                break
              }
            } while stream.avail_in > 0 || stream.avail_out == 0
          }
        }
      }
    }
    guard (!compressed || ended), total == Int(entry.uncompressedSize), checksum == uLong(entry.crc32) else {
      throw failure("An EPUB member failed its size or CRC-32 check.")
    }
  }
}
