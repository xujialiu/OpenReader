---
status: accepted
---

# Keep the Kindle original and generate a local EPUB reading copy

For a supported reflowable Kindle import, the Library retains the original bytes and associates a locally generated EPUB with the same Document. The existing EPUB reader can then provide Contents, Following, Saved Highlights, Notes and Offline Narration. A dedicated Kindle renderer would have to provide text ranges for those features and locations for resume on a second device. The two-copy design costs storage and requires conversion to preserve navigation targets and reading order.

Share offers the original bytes or the reading copy. The EPUB uses the existing **Include highlights and notes** preference. This extends the approach used for [TXT and Markdown](0097-reading-txt-and-markdown.md).

The accepted [product design](../design/0098-reading-kindle-files.md) specifies the release checks. The source identity hashes the original bytes with one Kindle prefix across the three filename extensions. The generated EPUB uses the ordinary EPUB identity rule when independently imported. Device verification is tracked in [issue 479](https://github.com/xujialiu/OpenReader/issues/479).
