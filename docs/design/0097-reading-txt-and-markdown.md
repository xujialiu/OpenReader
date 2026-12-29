# Reading TXT and Markdown

TXT and Markdown join EPUB in the Library. Someone with a long plain-text novel or a manuscript written in Markdown can add the file they already have. Each appears once in the Library. OpenReader keeps the original and prepares an EPUB copy for reading on the device. This lets the reader keep the manuscript in its original form and share a formatted edition from the same Library entry.

Both formats are ready to release when a reader can tap a sentence to start listening, see the highlight follow the spoken words, listen to downloaded narration offline and return to the saved sentence after reopening. Opening the same source document on another device and syncing must also return to that sentence.

## Opening a TXT novel

TXT import reads UTF-8, UTF-16 with a byte-order mark, and common legacy Simplified and Traditional Chinese encodings. When more than one encoding is plausible, the reader chooses from previews of the decoded text. The original bytes remain available for sharing.

A chapter title on its own line, such as “第一章 风起” or “Chapter 2”, can become a Contents entry. A sentence that mentions a chapter stays in its paragraph. A novel with no recognizable headings can still be read and heard in order.

## Opening a Markdown manuscript

OpenReader accepts a single Markdown file. Its headings form the Contents. Lists, quotations, links and code retain their structure in the reading copy. A reference to an external image contributes its alternative text. This lets someone read the manuscript offline with just the file they imported.

The [extended Markdown design](0106-reading-markdown-with-illustrations.md) covers tables, links, mathematics and importing several manuscripts together from a ZIP.

## Choosing a file to share

In both the Library and reader actions, Share offers the imported format and EPUB before opening the system share sheet. A TXT novel offers **TXT** and **EPUB**. A Markdown manuscript offers **Markdown** and **EPUB**. An imported EPUB goes straight to the system share sheet.

Choosing the imported text format shares the original bytes, including its encoding and Markdown syntax where applicable. Choosing EPUB shares the reading copy, with Saved Highlights and Notes governed by the existing **Include highlights and notes** setting. Both choices use the Document’s Library name.

The implementation is tracked in [issue 478](https://github.com/xujialiu/OpenReader/issues/478). The engineering decision is in [ADR 0097](../adr/0097-reading-txt-and-markdown.md).
