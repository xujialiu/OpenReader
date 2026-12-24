// Host verification using the worker from a local Zotero installation.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { inflateRawSync } = require('node:zlib');

async function compare(pdf, reference) {
  const archive = path.join(process.env.ZOTERO_APP || '/Applications/Zotero.app', 'Contents/Resources/app/omni.ja');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'openreader-sdt-check-'));
  try {
    execFileSync('unzip', ['-q', archive, 'resource/document-worker/*',
      'resource/reader/pdf/web/cmaps/*', 'resource/reader/pdf/web/standard_fonts/*', '-d', temp]);
    const assets = path.join(temp, 'resource/document-worker');
    // Host globals expected by Zotero 10's desktop worker bundle.
    global.self = global;
    global.DOMMatrix = class {};
    global.PDFJSDev = { test: () => false, eval: () => '' };
    global.fetch = async () => { throw new Error('Only local worker assets are available'); };
    const { getStructuredDocumentText } = require(path.join(assets, 'worker.js'));
    const { openStructuredDocumentTextPack } = require(path.join(assets, 'structured-document-text.js'));
    const inputs = fs.readFileSync(pdf);
    const hash = createHash('md5').update(inputs).digest('hex');
    const load = name => {
      const root = /^(?:cmaps|standard_fonts)\//.test(name) ? path.join(temp, 'resource/reader/pdf/web') : assets;
      const file = path.resolve(root, name);
      if (!file.startsWith(root + path.sep)) throw new Error('Unexpected worker resource path');
      return fs.readFileSync(file);
    };
    const before = performance.now();
    const { buf } = await getStructuredDocumentText(new Uint8Array(inputs), {
      contentType: 'application/pdf', password: '', sourceHash: hash, dataProvider: load,
    });
    const elapsedMs = Math.round(performance.now() - before);
    const unpack = async bytes => (await openStructuredDocumentTextPack(bytes, { inflate: inflateRawSync })).materialize();
    const generated = await unpack(new Uint8Array(buf));
    const saved = await unpack(fs.readFileSync(reference));
    // Keep extracted passages out of diffs or console output on mismatch.
    const { isDeepStrictEqual } = require('node:util');
    for (const [label, actual, expected] of [
      ['schema', generated.schemaVersion, saved.schemaVersion],
      ['source', generated.metadata.source, saved.metadata.source],
      ['processor', generated.metadata.processor, saved.metadata.processor],
      ['catalog', generated.catalog, saved.catalog],
      ['content', generated.content, saved.content],
    ]) assert.ok(isDeepStrictEqual(actual, expected), 'SDT mismatch in ' + label);
    console.log(JSON.stringify({ pages: generated.catalog.pages.length, blocks: generated.content.length,
      processor: generated.metadata.processor, packBytes: buf.byteLength, elapsedMs, matchesReference: true }));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv.length !== 4) {
  console.error('Usage: node scripts/check-pdf-sdt.cjs FILE.pdf REFERENCE.sdt');
  process.exitCode = 2;
} else {
  compare(process.argv[2], process.argv[3]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
