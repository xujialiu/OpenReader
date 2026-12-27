import ts from 'typescript';
import { APP_VERSION_PATTERN } from '../../src/build/build-variant';

const HERMES_MAGIC = Buffer.from('c61fbc03c103191f', 'hex');

/** BytecodeFileFormat.h in the Hermes compiler shipped with SDK 58 (HBC 99).
 * Hermes can overlap strings in storage. Only a table entry supplies both boundaries.
 */
function scanHermes(bundle: Buffer, literal: (value: string) => void): void {
  if (bundle.length < 128 || bundle.readUInt32LE(8) !== 99) {
    throw new Error('Cannot verify APP_VERSION in this Hermes bytecode format.');
  }
  const functionCount = bundle.readUInt32LE(40);
  const kindCount = bundle.readUInt32LE(44);
  const identifierCount = bundle.readUInt32LE(48);
  const stringCount = bundle.readUInt32LE(52);
  const overflowCount = bundle.readUInt32LE(56);
  const storageSize = bundle.readUInt32LE(60);
  const entries = 128 + 12 * functionCount + 4 * (kindCount + identifierCount);
  const overflow = entries + 4 * stringCount;
  const storage = overflow + 8 * overflowCount;
  const invalid = () => new Error('Cannot verify APP_VERSION in a truncated Hermes string table.');
  if (bundle.readUInt32LE(32) > bundle.length || storage + storageSize > bundle.length) throw invalid();

  for (let at = entries; at < overflow; at += 4) {
    const entry = bundle.readUInt32LE(at);
    const utf16 = (entry & 1) !== 0;
    let offset = (entry >>> 1) & 0x7fffff;
    let length = entry >>> 24;
    if (length === 255) {
      if (offset >= overflowCount) throw invalid();
      const large = overflow + 8 * offset;
      offset = bundle.readUInt32LE(large);
      length = bundle.readUInt32LE(large + 4);
    }
    const bytes = length * (utf16 ? 2 : 1);
    if (offset + bytes > storageSize) throw invalid();
    const start = storage + offset;
    // Candidates start with a digit (version) or the 'o' of openreader-variant.
    if (length === 0 || ((bundle[start] < 48 || bundle[start] > 57) && bundle[start] !== 0x6f)) continue;
    literal(bundle.toString(utf16 ? 'utf16le' : 'latin1', start, start + bytes));
  }
}

/** Plain Metro JavaScript and compiled Hermes both have string literal boundaries. */
function scanJavascript(bundle: Buffer, literal: (value: string) => void): void {
  const source = ts.createSourceFile('main.jsbundle', bundle.toString('utf8'), ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node)) literal(node.text);
    else ts.forEachChild(node, visit);
  };
  visit(source);
}

export function embeddedIdentity(bundle: Buffer) {
  const hermes = bundle.subarray(0, HERMES_MAGIC.length).equals(HERMES_MAGIC);
  const versions = new Set<string>();
  const markers = new Set<string>();
  const scan = hermes ? scanHermes : scanJavascript;
  scan(bundle, value => {
    if (APP_VERSION_PATTERN.test(value)) versions.add(value);
    if (value.startsWith('openreader-variant:')) markers.add(value);
  });
  if (versions.size !== 1) throw new Error('The bundle must contain exactly one distinct APP_VERSION literal.');
  return { version: [...versions][0], markers };
}
