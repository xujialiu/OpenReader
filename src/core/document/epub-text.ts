/** EPUB XML and CSS use UTF-8 or UTF-16. The ZIP directory names use UTF-8 separately. */
export function decodeEpubText(bytes: Uint8Array, options?: TextDecoderOptions): string {
  const [first, second] = bytes;
  // The second pair of signatures also accepts an XML declaration in explicit LE/BE without a BOM.
  let encoding = 'utf-8';
  if ((first === 0xff && second === 0xfe) || (first === 0x3c && second === 0)) encoding = 'utf-16le';
  if ((first === 0xfe && second === 0xff) || (first === 0 && second === 0x3c)) encoding = 'utf-16be';
  return new TextDecoder(encoding, options).decode(bytes);
}

// ZIP member names are literal UTF-8. A leading U+FEFF is part of the name (#987).
const memberNames = new TextDecoder('utf-8', { ignoreBOM: true });
export function decodeEpubMemberName(bytes: Uint8Array): string {
  return memberNames.decode(bytes);
}
