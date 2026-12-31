---
status: accepted
---

# Share PDF Reading Positions by original bytes, physical page and verified text

Extend [ADR 0031](0031-positions-cross-products-by-document-id.md) and
[ADR 0103](0103-reading-pdfs.md) in the existing six-field Positions File.
Use the original PDF Document Id and `openreader-pdf-v1`. The format value
`pdf` stays reserved. A reader that does not understand a Locator carries
the item through. No filename transition or file version change is needed.

OpenReader’s `pdf:1:P:start` names the first retained PDFKit offset in a
Block. When no such mapping exists, `pdf:sdt:P:block` names a layout Block.
Both pages are zero-based and a Block can continue onto a later page.
Neither final number is a Zotero character offset. Zotero can locate the
opening character of the quotation on a physical page. `pdf:page:P` names
that page in file order. The desktop’s existing point alone cannot establish
the quotation or even which edition supplied it.

For a page Locator restrict the start of the full Text Anchor to that page.
An equally strong occurrence elsewhere on the page makes the result
ambiguous. Searching other pages could select the only surviving copy of
a passage skipped by this reader. The prepared layout retains excluded SDT
passages for this comparison. When a skipped passage wins or ties the best
spoken match, the Reader keeps the local sentence. Prepared layout format
2 replaces cached layouts without changing the Download plan.
A quotation can cross page and sentence
boundaries. Resume at the Utterance containing its first character.

Keep an unverified page item and its Stamp in device-local `pdf-incoming.json`
alongside the local Reading Position until the Reader confirms it. This lets Sync preserve the newest
item across a restart without destroying the fallback. Resolving the same
sentence in a different segmentation does not earn a newer Stamp.

[Product decision](../design/0107-sharing-pdf-reading-positions.md) ·
[Shared contract](https://github.com/xujialiu/Zotero-OpenReader/blob/main/docs/spec/SYNC-FORMAT.md) ·
[Zotero 10 and 11 evidence](https://github.com/xujialiu/Zotero-OpenReader/issues/670#issuecomment-8251339764)
