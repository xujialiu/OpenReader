#!/usr/bin/env python3
"""Reproduce the pinned offline PDF resources from Zotero 10.0.11's omni.ja."""
import argparse
import hashlib
from pathlib import Path
import tempfile
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
TARGET = ROOT / 'modules/open-reader-pdf/ios/ZoteroSDT'
DIGEST = ROOT / 'modules/open-reader-pdf/zotero-assets.sha256'
WORKER = '63becb265dfe30349f240e964d30b01b450e3e89ae8ba597ed0df26588911773'
EXPORT = b'  getStructuredDocumentText: () => (/* binding */ getStructuredDocumentText),'


def files(archive):
    for info in archive.infolist():
        name = info.filename
        if info.is_dir():
            continue
        if name.startswith('resource/document-worker/'):
            relative = name[len('resource/document-worker/'):]
            if relative == 'structured-document-text.js':
                continue  # The app consumes the logical structure directly.
        elif name.startswith(('resource/reader/pdf/web/standard_fonts/', 'resource/reader/pdf/web/cmaps/')):
            relative = name[len('resource/reader/pdf/web/'):]
        else:
            continue
        if '..' in Path(relative).parts or Path(relative).is_absolute():
            raise ValueError('Unexpected resource path')
        data = archive.read(info)
        if relative == 'worker.js':
            if hashlib.sha256(data).hexdigest() != WORKER or data.count(EXPORT) != 1:
                raise ValueError('Expected the Zotero 10.0.11 PDF worker')
            # Expose the same finalized SDT that getStructuredDocumentText passes to the pack writer.
            data = data.replace(EXPORT, EXPORT + b'\n  openReaderStructure: () => createStructuredDocumentText,')
            relative = 'worker.bundle'
        yield relative, data


def import_assets(source):
    expected = {name: digest for digest, name in (line.split('  ', 1) for line in DIGEST.read_text().splitlines())}
    with ZipFile(source) as archive, tempfile.TemporaryDirectory() as scratch:
        staged = Path(scratch)
        for name, data in files(archive):
            if hashlib.sha256(data).hexdigest() != expected.pop(name, None):
                raise ValueError(f'Unexpected resource or content: {name}')
            output = staged / name
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(data)
        if expected:
            raise ValueError(f'Missing resources: {sorted(expected)}')
        for item in staged.rglob('*'):
            if item.is_file():
                dest = TARGET / item.relative_to(staged)
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(item.read_bytes())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', nargs='?', default='/Applications/Zotero.app/Contents/Resources/app/omni.ja')
    import_assets(parser.parse_args().archive)
