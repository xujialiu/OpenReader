---
status: accepted
---

# Map the Reading to the original PDF pages

The [PDF design](../design/0103-reading-pdfs.md) requires a tap on either half of a sentence across two pages to choose the same Utterance. It also allows a reader to select a footnote excluded from speech. Keep the original pages for display and selection. Derive one reading order locally for Reading and Download, with a mapping from the text of each Utterance back to its source ranges on those pages.

[ADR 0104](0104-zotero-structured-document-text-for-pdf-reading.md) selects Zotero Structured Document Text as the source of element types, passage order and cross-page continuations for the planned reader. The implementation described here remains the shipped path.

## Native pages

PDFKit displays the original and supplies text selections on Apple devices. [ADR 0011](0011-epub-renders-in-a-webview-via-epubjs.md) anticipated a PDF.js WebView. PDFKit lets a selection drive both the on-screen highlight and the quadrilaterals written to a PDF copy. The cost is an Apple-specific renderer alongside the EPUB WebView.

The offsets are UTF-16 indices in each PDFPage string. A line can have several runs when it spans a wide gutter. Use range selections for geometry because character bounds can diverge from the string indices after ligatures and inserted line breaks. Keep every selectable range on the original page even when it has no place in the speech sequence.

## Reuse native extraction across launches

After a new PDF enters the Library, an idle request starts preparing its native source. Opening the same Document or starting a Download promotes a queued request or joins one already extracting. Waiting imports stay in JavaScript so the next foreground Document can go ahead of them. A native extraction already in progress runs to completion. Only a consumer that needs the layout triggers JSON parsing and layout construction. A failed preparation leaves the original available for retry.

Reading, Library progress and Download share the PDFKit source cached in `Library/Caches/openreader-pdf-sources` (#740). On a new in-memory load, check the original's readability and Document Id. Each disk record binds the extracted UTF-8 bytes to that Id, the OS version and the native extraction revision, and carries a SHA-256 checksum of the payload. Bump the revision when native text, geometry or the encoded schema changes.

The layout, Utterances and PDF Selection Order can each be reused across processes (#741). Store these results as separate LZ4 records when first computed. Bind them to the verified source checksum, derived format, PDF reading-order revision and segmentation revision. Reuse Utterances only for the matching language. A missing or unusable component is rebuilt on demand. Every reopen still verifies the saved sentence against its Text Anchor. On the 971-page control, the three records used 4,998,479 additional bytes.

Missing, obsolete or damaged records are regenerated. Atomic replacement and deletion share the serial extraction queue. The original PDF remains sufficient when storage is full or the system purges the cache. A 971-page source occupied 10.1 MB and took roughly ten seconds to extract on the host. A cache hit including verification of the original took 63–66 ms.

For a cache miss on a PDF of at least 192 pages and at most 96 MiB, two to four workers read the same immutable input. Each uses its own PDFDocument. The workers divide a 192-page budget so that increasing concurrency shortens the lifetime of each PDFDocument. Worker count depends on page count and active processors. Low Power Mode or serious thermal pressure limits it to two. Join the results in file order. Other sizes, unavailable snapshots and failed batches use serial extraction.

On the 971-page Mac control, the original two-worker implementation and a narrower punctuation search reduced median complete native extraction and cache publication from 11,561 to 4,920 ms. All 21,641 Utterances and 57,317 projected ranges matched the serial control. In a separate paired run the adaptive implementation took 3,527 ms against 5,071 ms with two workers, with identical decoded sources.

## Recover a moved Reading Position without holding up Library (#766)

Keep [Locator and Text Anchor verification](0008-positions-are-cfis-verified-by-text.md) first. When the Locator fails, scan the NFC text for possible literal occurrences before paying for word comparison across the book. Search the same joined Blocks and original spellings as the full matcher. A substring is only a candidate. Verify its boundaries and rank all hits by context, refusing ties. An exact hit outranks every aligned hit. With no verified exact result the ordinary word comparison still runs.

The resolver retains the current winner and ties when it yields. Reader and Library give input a turn after about 6 ms or 2,048 candidates, checking the budget every 16 candidates. A single expensive comparison can exceed that interval. Leaving the paused Reader, replacing it, choosing another sentence or adopting a new position cancels the obsolete search. A drag preserves the browsed page, even if no page boundary was crossed. Play can wait for the current decision. The local page is a fallback after verification, and a recovered sentence alone never earns a newer Stamp.

## The first page supplies the Cover

The [PDF Cover](../design/0103-reading-pdfs.md#recognising-a-pdf-by-its-cover) uses page zero of the stored original (#739). PDFKit draws the rotated crop box onto white, including annotations already visible in the file. Opening a separate PDFDocument keeps the reader's selection and OpenReader marks out of the picture. An image-only scan and an empty page both work without text extraction.

The Cover has its own serial queue. Using the queue for inspection and extraction could put a Folder of first pages ahead of the next import or Reading. The longest side is 1024 pixels, the limit of the [Now Playing square](0016-now-playing-is-our-own-native-module.md). The native operation returns the JPEG bytes so the caller can discard a late result before writing the [local Cover](0026-a-coherent-reading-interface.md#covers-are-derived-device-local-data).

## Why page boundaries cannot be speech boundaries

The EPUB reading copies in [ADR 0097](0097-reading-txt-and-markdown.md) and [ADR 0098](0098-reading-kindle-files.md) let the renderer recover each Block from text nodes and an element CFI. A reflowed copy alone loses the relation to the lines the reader taps on the PDF. Assigning one EPUB section per PDF page would also split sentences. The existing join rule in `src/core/segmenter/rejoin.ts` rejects a change of section or section index.

Keep page coordinates independent of magnification. Removing a repeated heading or joining a word broken across lines can leave one spoken range with several source ranges. A tap, Following and a Word Timing all need the same correspondence. In the absence of Word Timings, mark the Utterance under [ADR 0005](0005-word-level-highlighting-is-required.md). A Saved Highlight can span pages and include text outside the Reading, so its source ranges must survive independently of speech segmentation.

PDFKit left gaps of 1.214 and 1.192 points between the three spoken slices of “retinal” on one printed line (#742). Omit U+00AD from speech. When painting an Utterance or a timed word, include discretionary hyphens in the preceding range and join the following selected text on the same printed line. A wrapped word keeps a separate rectangle on each line.

Download uses the same Utterances as live Reading. Both pages touched by a sentence can require its Clip. The Download must count that dependency on each selected page while synthesizing and playing the sentence once. Removing one page releases only its own claim on shared audio.

## Identity and resume

The Document Id is `sha256:` followed by the lowercase hexadecimal SHA-256 digest of the UTF-8 bytes of `openreader-pdf-v1`, one LF byte and the original PDF bytes, streamed in order. An independent import must give the same result regardless of filename, extracted text, magnification or device. Persist OpenReader marks separately. Write them only to the copy prepared for Share when **Include highlights and notes** applies. Reimporting a changed copy gives it its own Document Id.

A PDF Locator has the form `pdf:1:page:start`, with two unsigned decimal integers in canonical form. Page and start are zero-based. They identify the page and UTF-16 offset of the Block's first retained source character. A [Text Anchor](0008-positions-are-cfis-verified-by-text.md) verifies the sentence, including any continuation over the page boundary. A failed match calls for a search by quotation and context. A tie stays unresolved. Keep the last page viewed local and separate from the stamped Reading Position.

[ADR 0031](0031-positions-cross-products-by-document-id.md) and [section 6 of the shared specification](https://github.com/xujialiu/Zotero-OpenReader/blob/main/docs/spec/SYNC-FORMAT.md#61-shape) reserve `pdf`. Until a joint dialect is agreed, the Library format is `pdf` and OpenReader writes `openreader-pdf-v1` to the format field of a version 1 Positions File. This leaves the reserved value untouched. The other fields follow ADR 0031, with a null publicationId. Only a well-formed Locator in the OpenReader dialect is eligible for adoption. Unknown formats and locators are carried through. The carried `page=3` fixture in `test/core/sync/fixtures/xujialiu-positions.v1.carried.json` exercises preservation only.

First-release interoperability covers independently imported PDFs on OpenReader devices. Zotero-OpenReader's attachment-based PDF positions remain separate. Cross-product resume is outside [issue 624](https://github.com/xujialiu/OpenReader/issues/624).

## Selection endpoints can be reversed in the source

On a two-column page a drag from the lower left to the upper right yielded the native interval [232,558). The intended passage started at offset 557 and ended at 233 because the PDF interleaved groups of lines from both columns. A cross-page drag also included the page number and the next running header.

Use the physical line order for the selection between the two touched characters, reversing the endpoints at composed character boundaries when needed. Exclude running matter between them. A direct selection in the margin can still use the native ranges. Keep tables, footnotes and other selectable lines outside the narration available to selection. When Saved Highlights overlap, compute the union in source coordinates and order the result by visible lines before saving it.

## Printed gaps and physical locations

Keep PDFKit's UTF-16 indices authoritative even when they collapse adjacent glyphs or omit word spacing. A second pass over text positioning operators can supply insertions between those indices. Accept spacing evidence only on a matching run and keep uncertain text unchanged. Each side of an insertion retains a separate source range. Selection may display the recovered text, while previously saved excerpts remain valid against their original slices. Check either form before handing the original slices to native annotation export.

Use the same column boundaries for Reading and selection. Estimate recurring margins from the lines, including a possible third column, and reassess when a page changes layout across a clear gap. Keep confirmed grids in physical row order for selection. A heading excluded from speech can still have its own physical destination in Contents. Omit it from the Download chapter partition so that it cannot take ownership of nearby prose. Advance the PDF plan revision when these rules change.

## A change of columns on one page

A body line can end at x=300 pt with the next column starting at x=312 pt, while three columns below it begin at x=72, 232 and 392 pt. A single split for the page can put the middle of the lower section through the left column above it. Measure vertical separation against the type sizes on both sides. Within a separated band, allow two lines per column to establish three overlapping stacks when another band independently establishes a different margin. A paragraph gap alone leaves the shared margin intact.

## Keep physical offsets when resolving a text region

Claim a page offset once. PDFKit can repeat a suffix of a line or return adjacent ranges with one character in common. Take the longest range at each start and trim covered prefixes before deriving either order. Two equal quotations at distinct positions keep both locations.

A narrow table and neighbouring prose can share a baseline. Test alignment inside the table's own band. Stop when ordinary text columns resume. Keep the caption and expand the cells in row order for selection. A compact author note needs a separate run in the same column, smaller type and both institutional and contact evidence. Small print alone remains readable.

A second extractor's block is evidence about layout. It cannot supply a PDFKit offset by itself. Even a unique matching block can contain the quotation twice. The [alignment experiment](https://github.com/xujialiu/OpenReader/issues/636#issuecomment-7871342507) found unmatched or ambiguous fragments on most target pages. Keep the original ranges for speech, selection and export. Skip layout processing when the page has no text. Do not run OCR.

## Separate printed spacing from changes of type

Two matching fragments on one page can represent a line by itself and the same words inside a longer line. Use line context to disambiguate a joined fragment. A simple font's widths and two horizontal text matrices can also establish a gap when the words use separate text operators. Require the adjoining letters to match one location and the baseline and scale to agree. Uniform tracking inside a word supplies no such boundary. Preserve the PDFKit expansion of a ligature in every case.

A raised reference and its surrounding prose can share a line rectangle. Without a link, check the smaller font and higher baseline over the marker against the exact same UTF-16 page text. Some text layers flatten the type. Accept punctuation as a fallback only with a separate numbered reference column, recurring citation syntax and matching entry numbers. An isolated number stays in Reading.

A table can span two columns of a three-column article. Bound it at the recurring text margin next to the caption. Count repeated measurements inside a single native range as evidence alongside separately aligned cells. Keep caption fragments together and retain the grid and attached statistical notes in PDF Selection Order. The PDF plan revision changes when the resulting speech changes.

## Recover a line from an oversized selection

A PDFKit line on a two-column page measured 712 pt high. Selecting a single character still returned the full height. The horizontal advances survived. For a wide, unusually tall range, check points along both ends of the rectangle against the native line selection. Only move the range when several points identify the same original UTF-16 interval at one end with a clear advantage over the other. Estimate the line height from the typical horizontal advance. Keep ambiguous geometry and the page text unchanged.

Repeated Han text margins in overlapping columns can outweigh a narrower continuation next to an illustration. A flow chart can extend into the gutter, with its caption starting to the left of the right column. Require multiple rows of small labels, accompanying prose and a caption to group the chart. Keep the labels in PDF Selection Order immediately before the caption. A wide table beside continuing prose can likewise reach across the gutter. Check the header and repeated cell margins before ordering its rows with the right column.

Geometry cannot correct a font mapping. A printed figure number 1 yielded a percent sign in PDFKit and 7 in two other extractions. Keep the supplied text. Recovering the original numeral would need a reliable mapping or separate recognition.

## Figure text and captions

Tagged PDFs can supply a printed layout box for a Figure or Table. Resolve the structure element to one physical page, including page references on its descendants. Empty cells add no page. Rotate and crop the box with the same transform used for PDFKit selections. A whole line inside that box, allowing one point of typographic overhang, stays available for selection and is excluded from Reading and Download. Layout still sees the lines when recognizing attached captions. A line crossing a boundary, a shared box spanning pages, or a figure covering at least 90% of the crop area goes through the existing layout rules. This preserves selectable prose over a page-sized background image. Native source cache revision 2 and PDF plan revision 12 retire the older results (#743).

In a textbook a right-column panel marker joined the final line of prose. The next page contained two plots with a shared caption under the left plot. PDFKit returned 39 separate ranges inside the plots. The earlier rule for moving a leading or trailing caption could not join a sentence with both captions in the middle.

Group figure labels before detecting columns. Use the caption, the distribution of small labels and repeated panel keys or scale values. A panel letter near the foot of the page can repeat on unrelated plates, so identify the group before removing repeated margins. Follow a wrapped caption along its own margin and across fragments on the same baseline. Keep the caption in the column calculation and its labels immediately before it in PDF Selection Order. Exclude both from Reading and Download before forming Blocks. A line beginning with a reference such as “Fig. 2 shows” remains eligible for Reading. One report had a 150.3 pt field on a 612 pt page. The previous 23% limit stopped the scan at 140.8 pt, leaving five upper fields in Reading. A confirmed numeric grid can support a wider field above it. For unnumbered labels, check the spread of the group and the space to the caption. A symbol changed one caption line from 10.7 pt to 14.3 pt with no change of margin. Allow a tight continuation across that change of height.

## Tables and repeated lines

Keep table titles, descriptions, cells and attached notes in PDF Selection Order only. A compact run with the title’s type and repeating margins can contain a single list or long prose cells. Check for a second table title on the same row before inferring a full-width table. A bare number on a line after “see” can belong to a wrapped table reference. PDF plan revision 10 invalidates earlier speech sequences.

Two pages printed the same sentence ending in different columns near the lower edge. Before removing a repeated line as a footer, check whether a line of the same type in its own column ends mid-sentence immediately above it.

## Private glyphs in embedded fonts

Two fonts on a single page mapped the same U+E01F to different glyphs. The first printed fi in “field” and the second printed fl in “reflect”. Another face gave both glyphs a width of 509 units per em. The attributed page returned a fallback Helvetica font with no glyph for the code. Neither the Unicode value nor a measured width identifies the spelling.

For small Identity-H CIDFontType0C subsets, check the explicit ToUnicode map and resolve the CID name in the embedded font through Core Text. Require agreement with its declared advance. Compare the resulting path with individually reviewed outlines. The lookup key is the first 12 bytes of SHA-256 over little-endian Int32 path element kinds followed by their points, with coordinates rounded to tenths at 1000 pt. To review a new shape, render that outline and compare it with the printed word in context before adding its key. No font file or outline is bundled. Leave unknown visible outlines alone. A verified empty glyph with a word-space advance between letters can supply a space.

Track the pen across font changes, including adjustments between two adjacent glyphs. In “fifth” one array drew fi and ft with a separate adjustment between them. Require the expected private unit, both horizontal edges and baseline to agree at exactly one PDFKit interval. Keep that interval for annotation export. Expand the spelling after layout, map all its letters to the original glyph, and project earlier quotations through the added offsets. PDF plan revision 11 refreshes the spoken text.
