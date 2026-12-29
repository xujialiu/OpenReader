---
status: accepted
---

# Keep the imported source and generate an EPUB for reading

TXT and Markdown import retains the original bytes and the source format on one Document. The importer generates an EPUB locally for the existing reader. Share can then present an output format before passing a file to the system. The generated EPUB belongs to the source Document in the Library.

This extends [ADR 0007](0007-epub-first-formats-stay-pluggable.md). A separate renderer per text format would also have to supply the positions and text ranges used by Following, resume and Offline Narration. Generating an EPUB reuses those paths at the cost of storing two representations and keeping locations stable when the reading copy is regenerated. The release check includes resolving the same saved sentence from an independent import on another device.

## Identity and saved positions

TXT and Markdown use the original bytes and source format to identify a Document on each device. Fixed 64 KiB leaves allow the importer to yield between digest operations. The final SHA-256 covers the versioned format prefix, byte length and ordered leaf hashes. Renaming a file preserves its Document Id. Importing identical bytes as TXT and Markdown gives each interpretation its own Reading Position.

The Library and Positions File record the source format. Both formats use the EPUB locator dialect when reading their stored positions. The generated EPUB occupies the archive path already used by the reader, indexing for offline narration and reading progress. The original and reading copy are placed before registering the Library entry. A refused registration rolls back both placements.

The product decision is in [design 0097](../design/0097-reading-txt-and-markdown.md).

[ADR 0106](0106-reading-markdown-with-illustrations.md) addresses Markdown with referenced local pictures, links between selected manuscripts and upgrades to existing reading copies.
