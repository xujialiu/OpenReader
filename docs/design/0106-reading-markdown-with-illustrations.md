# Reading Markdown with illustrations, tables and mathematics

This design extends [Reading TXT and Markdown](0097-reading-txt-and-markdown.md). The two issues cover [the reading copy](https://github.com/xujialiu/OpenReader/issues/902) and [ZIP import](https://github.com/xujialiu/OpenReader/issues/903).

## Reading an article

A web address or email address written directly in the text becomes a link. The reading copy also preserves tables, strikethrough and task lists from GitHub Flavored Markdown. Existing headings, lists, quotations, links and code keep their structure.

Long labels wrap within their columns so the reader can compare a row name with its first value on a phone. A long title in the top left cell could otherwise fill the whole reading window with the first column. The reader can slide the table sideways to see the remaining columns while the surrounding paragraphs stay in place. Values remain selectable for highlighting.

Reading and Download skip table cells. A listener can follow the argument without hearing a long sequence of numbers detached from their headings. Details found only in the cells require looking at the table. A title written in the first row stays with the table and is silent. The same title in a paragraph above the table is read aloud, as are paragraphs of notes below it.

Common LaTeX expressions appear typeset offline, both within a sentence and on a line of their own. An author’s affiliation number appears as a superscript and measurements keep the symbols in their units. Reading and Download speak inline numbers, units and simple operations. They skip standalone superscript references and complex display equations. An expression that cannot be typeset remains visible in its original form. The listener hears no formatting commands.

## Following links

The text needs to contain a complete address. If a space cuts a DOI in two, the reader sees the original text. Guessing at the missing connection could send someone to a different paper.

On a Markdown or other EPUB reading page, tapping a web or email link shows its actual destination. The reader can cancel or ask the system to open it. This adds a tap even for a familiar site, but it lets the reader check where a label such as “Supplementary material” leads before leaving the page. Following the link leaves the Reading Position alone. The existing [Player and Tap Lock rules](0020-the-player-and-knowing-where-you-are.md#a-link-in-the-book-moves-the-page-and-nothing-else) still apply.

## Opening a ZIP

The reader can choose a ZIP in **Import file** or send it to OpenReader from Files. A ZIP containing a single Markdown manuscript goes straight to the usual import, even if the manuscript is in a subfolder. With several, the reader sees each `.md` and `.markdown` file by its path inside the ZIP. Two articles called “Introduction” are distinguishable before either is imported.

Nothing starts selected. The reader can choose individual manuscripts, **Select all** or **Deselect all**. **Import** becomes available with the first selection. **Cancel** leaves no files or Folders behind.

Each selected manuscript becomes a separate Document named after its file, with its own Contents and Reading Position. Selecting just one places it in the current Folder. Selecting several preserves their directory structure inside a Folder named after the ZIP. The number selected determines the destination, even if only one new Document is added. An existing Folder at the same path is reused. Only a new Document needs new Folders, so a repeated import leaves no empty branches.

In a batch, a Document already in the Library keeps its entry and location. If a different Document has the same name in the destination, the existing [Keep Both choice](0069-documents-have-one-place-in-nested-folders.md#two-documents-in-one-place-are-not-called-alike) applies. One failed import leaves the successful ones in place. Skipped and failed files are reported together at the end.

Each reading copy includes the local JPEG, PNG, GIF and WebP pictures its manuscript refers to inside the ZIP. They remain available offline. A missing, unsupported or remote picture contributes its alternative text. Opening a standalone Markdown file still requires only that file and uses the same alternative text when the picture is unavailable.

## Moving between manuscripts

Suppose A links to a heading in B. Selecting both connects the link to B, including when B is already in the Library. The connection survives **Rename** and **Move**. If B was left unchecked, could not be imported or cannot be identified uniquely, the text remains readable. A title that happens to match elsewhere in the Library is insufficient. Following a link never imports a manuscript.

Selecting A alone the first time and both articles later connects the missing link without adding a second A. If a different collection has the same A but another article at B’s path, the original link keeps its destination. The import result explains the conflict.

Opening B saves A’s Reading Position and ends its Reading, as [opening another Document](0049-the-reading-goes-on-in-the-library.md#when-the-reading-ends) normally does. The reader sees the linked heading in B without starting speech or changing B’s Reading Position. **Back** returns to the page in A that held the link, with speech paused. A reader who had browsed ahead to find the link can still resume at the earlier sentence.

## Recognising and sharing one article

The article with its illustrations and the same text without them are two Documents. Adding the illustrated edition therefore keeps both it and the earlier place in the text-only edition. Each has its own reading history. Repacking or renaming the ZIP, or changing unrelated files in it, leaves the article’s identity alone.

The Library shows **MD · Images** for a Markdown Document with local pictures and **MD** for one without them. Both editions can have long names that look identical when the last few words and the number added by **Keep Both** fall outside the row.

In the Library and the Reader, **Share** offers **Markdown** for the original manuscript and **EPUB** for the reading copy. The EPUB follows **Include highlights and notes**. A Document with local pictures also offers **ZIP** for the original manuscript together with its pictures. Sharing one article this way leaves every other manuscript and unrelated file behind.

Sharing A as Markdown or ZIP preserves its original reference to B. The recipient would need B separately to follow it. Sharing A as EPUB keeps the label as plain text and retains links within A and to external destinations.

## Updating an earlier reading copy

Reimporting the same Markdown Document offers a choice to update an older reading copy. The earlier copy stays in place unless the reader chooses the update and OpenReader can preserve the Reading Position, Saved Highlights and Notes. If two identical passages make the location of a Note uncertain, the reader keeps the earlier layout and the Note on its original passage.

An update keeps the saved audio. Recheck verifies what still matches. Filling gaps requires a new Download selection. Reimporting alone never asks a Provider to make replacement audio.
