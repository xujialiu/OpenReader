import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { pdfFile, stream } from './pdf-fixture';

it.runIf(process.platform === 'darwin')('runs the bundled offline WebKit worker on the original PDF (#636)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openreader-sdt-'));
  try {
    const bytes = pdfFile([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 480] /Resources << /Font << /F 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      stream('BT /F 12 Tf 40 300 Td (The river meets the sea.) Tj ET'),
    ]);
    const hash = createHash('md5').update(bytes).digest('hex');
    const pdf = join(dir, 'book.pdf');
    const probe = join(dir, 'main.swift');
    writeFileSync(pdf, bytes);
    writeFileSync(probe, `
import AppKit
let args = CommandLine.arguments
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
Task { @MainActor in
  do {
    let data = try Data(contentsOf: URL(fileURLWithPath: args[1]))
    let worker = PdfSDTWorker(resources: URL(fileURLWithPath: args[2], isDirectory: true), input: data, hash: args[3])
    let output = try await worker.read()
    FileHandle.standardOutput.write(Data(output.utf8))
    exit(0)
  } catch { exit(1) }
}
app.run()
`);
    const exe = join(dir, 'read');
    execFileSync('swiftc', ['modules/open-reader-pdf/ios/PdfSDTWorker.swift', probe, '-o', exe]);
    const read = (resources: string) => execFileSync(exe, [pdf, resources, hash], { encoding: 'utf8', timeout: 25000 });
    const doc = JSON.parse(read(resolve('modules/open-reader-pdf/ios/ZoteroSDT')));
    expect(doc.metadata.processor).toEqual({ type: 'pdf', version: 14 });
    expect(doc.metadata.source.hash).toBe(hash);
    expect(doc.catalog.pages).toHaveLength(1);
    expect(doc.content).toEqual(expect.arrayContaining([expect.objectContaining({
      content: expect.arrayContaining([expect.objectContaining({ text: 'The river meets the sea.' })]),
    })]));
    expect(() => read(dir)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60000);
