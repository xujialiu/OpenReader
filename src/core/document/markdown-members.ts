import { Inflate, ZipPassThrough } from 'fflate';
import { memberDataOffset, type ArchiveBytes, type LocatedZipMember } from './zip';

/** Only inflate a selected member. A fixed output buffer alone can silently
 * truncate DEFLATE data when the directory understates its size. */
function inflate(input: Uint8Array, size: number) {
  const output = new Uint8Array(size);
  let used = 0;
  let stalled = 0;
  const stream = new Inflate(chunk => {
    if (used + chunk.length > size) throw new Error('A ZIP member exceeds its declared size.');
    output.set(chunk, used);
    used += chunk.length;
  });
  // As in EPUB extraction, limit expansion per push and allow a complete
  // stored DEFLATE block before rejecting a stream that retains its input.
  for (let at = 0; at < input.length; at += 2048) {
    const before = used;
    const end = Math.min(input.length, at + 2048);
    stream.push(input.subarray(at, end), end === input.length);
    stalled = before === used ? stalled + end - at : 0;
    if (stalled > 128 * 1024) throw new Error('A ZIP member could not be decompressed.');
  }
  if (!input.length || used !== size) throw new Error('A ZIP member is incomplete.');
  return output;
}

export function readMarkdownMember(archive: ArchiveBytes, member: LocatedZipMember, limit: number): Uint8Array {
  const { name, flags, method, compressedSize, uncompressedSize } = member;
  if ((flags & 1) || (method !== 0 && method !== 8))
    throw new Error('A ZIP member is encrypted or uses unsupported compression.');
  if (compressedSize > limit || uncompressedSize > limit)
    throw new Error('A file in this ZIP is too large to import.');

  const start = memberDataOffset(archive, member);
  const lengths = archive.read(member.offset + 26, 2);
  const localName = archive.read(member.offset + 30, name.length);
  if ((lengths[0] | lengths[1] << 8) !== name.length || !name.every((byte, i) => byte === localName[i]))
    throw new Error('A ZIP member has inconsistent names.');

  const input = archive.read(start, compressedSize);
  const bytes = method === 0 ? new Uint8Array(input) : inflate(input, uncompressedSize);
  // Use fflate’s ZIP checksum without retaining or compressing another copy.
  const check = new ZipPassThrough('');
  check.ondata = () => {};
  check.push(bytes, true);
  if (bytes.length !== uncompressedSize || (check.crc >>> 0) !== member.crc32)
    throw new Error('A ZIP member failed its size or CRC-32 check.');
  return bytes;
}
