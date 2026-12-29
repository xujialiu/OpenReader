---
status: accepted
---

# Identify each Markdown manuscript with its referenced pictures

The [product design](../design/0106-reading-markdown-with-illustrations.md) extends [ADR 0097](0097-reading-txt-and-markdown.md). [#902](https://github.com/xujialiu/OpenReader/issues/902) and [#903](https://github.com/xujialiu/OpenReader/issues/903) track implementation and verification.

## The ZIP is an import source

Keep the source format `md` for each selected manuscript. Its original bytes and the local pictures it references belong to one Document. Store enough information to reproduce those relative references when sharing the single manuscript as ZIP. A picture can belong to several Documents. Removing one Document must leave the others readable and shareable.

Import indexes at most 10,000 members in a ZIP of at most 128 MiB. Only selected manuscripts and their local JPEG, PNG, GIF and WebP references need decompression. The in-memory limits are 8 MiB per manuscript, 16 MiB per picture and 32 MiB across its picture references. Verify sizes and CRCs before using the bytes. Storing the shareable subset alongside the Markdown and EPUB costs an extra copy of the pictures, but allows each Document to be deleted or shared independently.

The sample ZIP contains one 50,490-byte manuscript identical to the standalone input and a referenced 75,261-byte JPEG. A live duplicate currently reuses its stored EPUB. Identifying the illustrated manuscript by the text alone would keep the picture out of the reading copy after a standalone import. Identifying it by the entire archive would change its Reading Position whenever a sibling article changed. Sharing the input archive would also disclose unrelated files.

Use the existing Markdown Document Id for a manuscript with no resolved local pictures. For an illustrated one, include the original manuscript bytes and the mapping from its referenced image paths to their contents. Exclude the archive name, compression, entry order, parent directories common to the package and unrelated members. This keeps independent imports in agreement for [position sync](0031-positions-cross-products-by-document-id.md). A link to a sibling manuscript is a relationship between Documents. Following those links to compute identity would make edits propagate to other Documents and would fail on cycles.

## Resolve links within the selection

Resolve each reference relative to its manuscript inside the archive. Bind a link to the target Document Id and optional heading only when the selected target was successfully imported or matched an existing entry. This requires the result of the whole selection, including forward references, skipped duplicates and partial failures. A failed or unselected target cannot be substituted by a Library title. The association survives local [Folder changes](0069-documents-have-one-place-in-nested-folders.md). Shared Markdown preserves the original bytes. A shared EPUB retains the label without local routing information.

An existing source participates in linking even when the importer skips creating a duplicate. A subsequent selection can fill an unbound reference. It cannot redirect a bound reference to another Document Id. Report that conflict with the batch result. This rule makes link resolution independent of permission to replace an older reading copy.

Keep a return location for Browsing distinct from the Reading Position. When opening a second Document, end the first Reading under [ADR 0049](0049-the-reading-is-held-above-the-navigator-and-moved.md). Enter the target without a seek or Play. Returning must restore the page containing the link, even if Following had already stopped before the tap.

## Separate display from speech

The CommonMark conversion of the sample produced four paragraphs containing 75 pipe-delimited lines, zero body anchors and zero images. A table needs structured cells in the EPUB so that selection and Saved Highlights can still address its text. Apply the speech exclusion to Markdown tables in both Reading and Download. Existing EPUBs can use a table to lay out prose, so a global exclusion would remove reading material from other Documents.

## Links in imported content

The host Reader probe dispatched sentence taps for explicit HTTPS and email links with the Player expanded and Tap Lock off. The internal browsing rule in [#191](https://github.com/xujialiu/OpenReader/issues/191) excludes both. Opening a reader-confirmed HTTP, HTTPS or mailto destination from imported content would extend the application URL restriction in [ADR 0017](0017-no-provider-links-in-the-binary.md). The app’s own addresses remain restricted. No Document script can be required to display a table or formula, follow a link or retrieve a picture. [ADR 0077](0077-nothing-from-a-document-runs-as-script-in-the-readers-page.md) still applies.

## Replace a reading copy only after verifying the saved text

At present a live duplicate reuses its generated EPUB under [#792](https://github.com/xujialiu/OpenReader/issues/792). In the sample, four paragraphs would become tables and 121 inline expressions would acquire different markup. A matching Document Id cannot establish that an old range still names the same text.

On an explicit update during reimport, verify the [Reading Position](0008-positions-are-cfis-verified-by-text.md) and every [Saved Highlight and attached Note](0093-saving-passages-in-a-document.md) against the candidate copy before publishing it. Ambiguity or failure must leave the previous EPUB, its [prepared package](0099-opening-time.md) and saved records usable together. Retain Clips and use [Recheck](0027-whole-document-offline-narration.md) to measure coverage. Replacing a reading copy does not authorize new synthesis.
