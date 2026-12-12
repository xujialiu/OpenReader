# Making room for indented passages

In Kanski, a figure sits inside a list and its caption has its own margins.
The three indents accumulate. A phone that has room for a line of prose may
show only a few words of the caption on each line.

**Remove book indents** is a switch immediately below Margins in Appearance.
It starts on, bringing paragraphs, quotations, lists, illustrations and
captions out to the reader's chosen margins and removing first-line indents.
The change takes effect on the open page and carries over to other books on
the same device. Turning it off restores the book's layout.

Numbered and bulleted lists keep their markers. Each nested level steps in
eight points and the combined step stops at twenty-four points. A reader can
still distinguish parent and child entries without losing another strip of
the page at every level. Table columns and the spacing within code retain
their meaning. Fixed-layout pages keep the positions of their text and
pictures.

## Seeing where a paragraph starts

When the last line of a paragraph fills the width of the page, the indent
on the next line may be the only clue that a new paragraph has begun.
Removing it can make two speakers in a dialogue look like one.

The design for [#483](https://github.com/xujialiu/OpenReader/issues/483)
leaves at least one blank line between consecutive paragraphs while
**Remove book indents** is on. This applies even when the next paragraph
already starts at the margin. It works the same way in every language,
including when a passage switches languages.

The blank line is as tall as a line of the text at the current Font Size
and Line Spacing. With Original, the book sets that height. If the book
leaves half a line, the reader adds the missing half. A full line or a
larger break stays as printed. Adding a full line every time would double
the gap in a book that already separates its paragraphs. Short exchanges
of dialogue take more room when they started with little or no space.

This covers ordinary prose, dialogue and successive paragraphs within a
single quotation. A line that wraps on a narrow screen and a line the
author breaks inside a paragraph both stay part of that paragraph.
Headings, list items, figure captions, tables, code and lines of verse
keep their own spacing. Turning the switch off restores the original gaps
as well as the indents.

Every format follows the paragraphs already on the reading page. In a TXT
Document each nonblank line of prose becomes a paragraph on import. If
someone pressed Return at the end of each line to fit an older screen,
those lines will look farther apart too. Guessing which ones to join
could run together two short turns of dialogue.

The extra space belongs to the reading page. Spaces typed at the start of
a paragraph still appear as before. Copying or sharing a passage adds no
blank lines, and the pause between spoken paragraphs stays the same.
