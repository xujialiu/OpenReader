#!/bin/bash
set -euo pipefail
device=${1:?pass a booted simulator UDID}
out=${2:?pass an absolute output directory}
python3 test/manual-test/kit/ios_guard.py check-owner
mkdir -p "$out"
native=modules/open-reader-pdf/ios
xcrun --sdk iphonesimulator swiftc -target "$(uname -m)-apple-ios17.2-simulator" -parse-as-library \
  "$native"/{PdfSource,PdfSpacing,PdfPrivateGlyph,ReaderPdfViewText,ReaderPdfViewCanvas}.swift \
  test/manual-test/library-and-reader/PdfTileEdges.swift -o "$out/edges"
xcrun simctl spawn "$device" "$out/edges"
