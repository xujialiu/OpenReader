# Reading a PDF on its original pages

The first PDF release should let a reader tap a sentence on the original page and follow the highlight there as the voice speaks. A figure stays beside its explanation and a page number still leads to the passage someone else cited. Reflowing the text would make small type easier to read on a phone, at the cost of moving the words away from those landmarks. The first release has one view of the Document.

## Reading small print

Pages fit the width of the window initially and scroll vertically in one continuous run. A pinch magnifies the page, including diagrams and small labels. This is a PDF exception to [one Font Size](0030-one-size-for-every-document.md) and [the rule that a pinch does nothing](0052-a-pinch-does-nothing-on-the-page.md). Changing the type alone would move words away from their places on the page.

Following keeps the chosen magnification. When the voice moves from the bottom of one column to the top of the next, the page moves to bring the next words into view above the Player. Returning to full width at every break would make the reader enlarge each column again.

With [Word Timings](0005-word-level-highlighting-is-required.md), the highlight follows the spoken word across the break. Without them, mark the whole sentence on its original lines and [show the beginning first](0050-the-page-follows-the-line-being-spoken.md) if it cannot all fit. The app cannot tell when the voice has reached the second page in that sentence.

The PDF keeps its original colours under either Theme. Inverting the whole page could change what a colour in a figure means. A white page therefore stays bright in a dark room, a deliberate exception to [reading in the dark](0022-reading-in-the-dark.md). The controls around the page still follow Theme.

## Opening a Document

The reader can add a PDF from Files or through **Import file** in the Library. As with [other imports](0099-opening-time.md), adding a Document leaves the reader free to keep listening until they choose to open it.

The first release accepts PDFs that open without a password and allow text extraction. If either condition fails, import should explain the reason and leave the Library unchanged. This rules out even a paper whose password the reader knows.

The same PDF under a new name is the same Document. Changing the file's contents makes a separate Document, even if the only change is an added annotation. This can leave two similar papers in the Library, but a revised edition cannot silently inherit a place in the old one.

## Recognising a PDF by its Cover

Use the first page in file order as the [Cover of every PDF](https://github.com/xujialiu/OpenReader/issues/739), including those already in the Library. There is no need to import them again. A paper can start with prose, a scan with a photograph and a book with a blank page. Even a blank page counts. Looking ahead for a title or the page labelled “1” could give a book a different Cover from the page the reader sees on first opening.

The Library and [Now Playing](0016-the-lock-screen-controls-are-our-own.md) show the same Cover. That makes a paper recognisable while listening. It also means a name, a result or a visible annotation on the first page of the imported PDF can appear on the Lock Screen, in the Dynamic Island and in Control Centre. Saved Highlights and Notes added in OpenReader stay off the Cover.

Fit the whole page in the space available, keeping its original proportions, orientation and colours under either Theme. A landscape slide looks small in a Library row, but filling the space would cut off the ends of its title. In Now Playing the unused space above and below a landscape page is black, just like the space beside a portrait page.

Prepare each Cover on this device when first needed and reuse it. A Library row may briefly show the book icon, but a reader with hundreds of papers can use the Library without waiting for every Cover. Importing, opening and playing a PDF can all proceed while its Cover is being prepared.

Now Playing waits for the result so the app icon never flashes before the Cover. On a complex first page, the sound may start before the Lock Screen controls appear. If the page cannot be drawn, keep the book icon in the Library and show the app icon in Now Playing. Try again the next time the Cover is needed.

Removing a PDF from the Library removes its Cover from this device too. If the reader removes a private report while the first page is still being prepared, no picture of it should be left behind.

## Which words can be heard

On a first open, a Document with a single sentence can enable **Play** as soon as that sentence is ready. When more text follows, the Reading should continue from the opening sentence into the next one. A textbook with a short heading should carry straight on into its prose. The reader can browse the printed pages while OpenReader prepares the text.

Speech uses the text already present in the PDF. A scan with a usable text layer qualifies. If the scan says one thing and its text layer says another, the voice can repeat the error. The first release leaves recognition of words in images to whoever prepares the PDF. A reader can open and browse an entire volume of photographed pages even when none of them has text to read aloud.

Consider a report with text on pages 1 and 3 and a photographed letter on page 2. Continue from page 1 to page 3 and tell the reader that page 2 was skipped. Stopping for every picture would break the flow. Passing over a whole letter silently would leave the listener thinking they heard everything. A picture beside prose leaves the prose readable.

Show the skipped pages once in the Player. For three consecutive pages, one line reads **Skipped pages 4–6**. If the screen is locked or the Player is collapsed, keep the notice until the reader next sees the expanded Player. The voice continues without speaking the notice.

## Reading across columns and pages

Both long single-column Documents and ordinary two-column papers count for release. After a title spanning both columns, the voice should read down the left column before moving to the top of the right. A sentence that continues there or on the next page should sound like one sentence. Tapping either half should choose that same sentence, and the highlight should follow the words across the break.

Continuous reading includes titles, headings and prose. Leave repeated headers and footers, page numbers, citation markers, footnotes, stand-alone equations and the bibliography on the page. Reading each of those in turn can interrupt an argument for minutes.

The current reader’s policy is to skip figures and tables together with their titles, captions and attached notes in Reading and Download. The [planned reading order](0104-zotero-structured-document-text-for-pdf-reading.md) includes a table title when identified separately. A sentence can continue below a diagram or on the next page without a detour through the labels or cells. Someone listening without looking at the page will miss details given only in these regions. The printed text stays visible and selectable. A reference to a figure or table in a sentence stays in that sentence.

For example, in “In 2024, the dose was 5 mg [12]”, the voice should keep the year, amount and unit, and omit the citation. The same number in “12 patients” belongs to the sentence. Keep doubtful cases in the Reading. Hearing an occasional running header is preferable to missing a section heading or a line of prose.

The reader can still select the words of a footnote or reference that the voice passes over. Tapping those words leaves the Reading where it is. That also means the reader cannot start a separate Reading of the footnote.

## Selecting on the original page

The first release includes Word Lookup, Text Translation, Copy selected, Saved Highlights and Notes. Long-pressing text should give the same [selection actions](0093-saving-passages-in-a-document.md) as in other Documents. A selection down the left column must leave adjacent lines in the right column alone. After zooming or reopening, a Saved Highlight should still mark the selected occurrence of a repeated phrase.

A reader can select the end of one column and the beginning of the next together. The same applies across adjacent pages. One selection makes one Saved Highlight with room for one Note, so a question on one page and its answer on the next stay together.

Highlights and comments already in the imported PDF stay visible and read-only. Only passages marked in OpenReader for this Document can be edited in **Highlights**. This keeps a colleague's comments intact. Bringing a shared copy back into the Library also makes the marks in that copy read-only.

## Sharing the PDF

From the Library or the reading page, [Share](0059-a-book-can-be-shared-as-it-was-added.md) follows **Include highlights and notes**. With it on, a recipient can see OpenReader's Saved Highlights and Notes in a copy of the PDF. Turning it off keeps new Notes private by sharing the original, including any comments already in that file. The original in the Library stays unchanged in either case.

## Looking up a page

Contents should offer the PDF's own entries when present and a way to enter a page number even when the Document has no entries. With a Reading Position already established, either action is [Browsing](0063-a-chapter-chosen-while-listening-only-takes-the-page-there.md). Looking up a figure on page 12 while listening to page 4 should leave the voice on page 4. A reader who wants to listen from page 12 can choose a sentence there.

Count from 1 in file order for both page entry and skipped-page notices. Show a PDF's own page label alongside that number when it adds information. For example, if four opening pages precede the page labelled “1”, enter 5 to reach it. This keeps every page reachable even when labels repeat.

With no saved or chosen sentence, **Play** starts with the first sentence on the current page. If it began on the page before, read it from the beginning. If the page has no text to speak, look forward for the next readable passage. A reader who browsed to page 30 before pressing **Play** should never be sent back to the cover.

## Listening offline

[Download](0027-whole-document-offline-narration.md) should offer the chapters in Contents. For a PDF without a usable Contents list, the reader can select individual pages. A reader preparing for a journey can then pay for just the part of a long report they want to hear. A page with nothing to read aloud needs no audio.

If a sentence starts on page 4 and ends on page 5, choosing either page includes the entire sentence. Choosing only page 5 can therefore cost the extra words on page 4. Choosing both should pay for the sentence once and play it once. Removing the audio for page 4 must leave that sentence available offline on page 5 if the reader kept that page.

## Returning to a sentence

On first opening, show the first page, including a cover. A PDF without a Reading Position reopens on the last page viewed on this device. This extends the [opening rule](0099-opening-time.md) so that someone halfway through a scanned volume can put it down and return. Browsing never overwrites a saved sentence. When there is one, it takes precedence on reopening. Only the sentence travels through Sync.

After pausing on an iPhone, a reader who independently adds the same PDF on an iPad and uses Sync should hear the same sentence on resuming. Reopening on the original device should work without a connection. [The saved words must match](0008-resuming-where-you-actually-stopped.md), including when the same line occurs in two columns.

Reading Progress in the Library measures where the saved sentence begins in the words available for listening. Ten pages of photographs add no spoken text, and a sentence on two pages counts once. Leave the percentage out when the saved sentence cannot be verified or the full length is unknown. A scanned volume with no readable text can therefore remember a page without showing a percentage.

The first release covers OpenReader devices. Someone switching between OpenReader and Zotero-OpenReader will still have two separate places in the PDF. A reader can use the page number to find the passage on the desktop in the meantime.

The original reading experience in [issue 624](https://github.com/xujialiu/OpenReader/issues/624) revisits the reasons [decision 0007](0007-epub-first-other-formats-later.md) deferred PDF. The engineering record is in [ADR 0103](../adr/0103-reading-pdfs.md).
