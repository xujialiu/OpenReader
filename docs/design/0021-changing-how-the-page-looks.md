# Changing how the page looks, without losing your place in it

_The engineering half of this decision is
[ADR 0021](../adr/0021-appearance-is-one-stylesheet-the-page-already-has.md)._

_[Design 0030](0030-one-size-for-every-document.md) revises the size half of
this decision: the size is now one size for every Document, chosen by the owner,
and no longer a proportion of what each Document set. What follows about the font, about
the sheet rising over the page and about keeping the sentence in view stands._

_[Design 0034](0034-lines-that-meet-both-margins.md) adds a third row, how the
lines of a paragraph meet the margins, which starts on the owner's choice
rather than the book's. The panel now holds three things, not two._

_[Design 0056](0056-the-space-at-the-sides-of-the-page-is-yours.md) adds a
fourth row, the Margins: how much empty space lies at each side of the page,
which is also the owner's from the first page._

The reader's header has always had a control on the right for how the page
looks, and until now it opened onto an admission that there was nothing there
yet. It now holds two things: which font the book is shown in, and how big the
text is.

## Both start at "the document's own"

A book is made by someone. Its publisher chose a face and a size and, in a book
that was made with care, chose them for that book. So neither row starts on a
value of ours: both start on **the document's own**, and the book is shown
exactly as it asks to be shown until the owner says otherwise.

That is a choice with a cost, and the cost is the first impression. A reader
that picks a comfortable size for you out of the box looks better on the first
book you open — and it also silently overrules a designer on every book after
that, including the ones where it was worth keeping. The owner is one person
with one pair of eyes who will set this once; making them set it once is a
smaller price than never showing them what the book actually looks like.

It is also why "the document's own" is a **choice sitting in the row** rather
than a reset button somewhere else. It is the state both rows start in, so it
has to be visible as the thing currently chosen. A reset is a verb you have to
know to look for.

## A size is a percentage, not a number of points

The size row offers "a quarter bigger", "half again", "twice" — not "eighteen
points". What the owner is saying is *bigger than this book set it*, and that
sentence only makes sense against what the book set. A book that was typeset
small and a book that was typeset large both become comfortable at the same
percentage and would need two different point sizes.

The consequence is stated rather than hidden: a book that fixes the size of its
own paragraphs in a way that cannot be scaled from outside will not move. Neither
of the two books this was built against does that, and if one turns up the row
will do nothing on it — which is a thing to fix then, not to pretend about now.

There is no "100%" in the row. It would be a second way of saying "the
document's own": something that looks like a choice and changes nothing, which
the project's own rule says to remove rather than ship.

## The setting belongs to the owner, not to the book

Which voice reads a book belongs to that book. How big the text is does not: it
belongs to the owner's eyes, and their eyes do not change between books. So a
change made while reading one book applies to every book.

The alternative — per book — was turned down because of what it feels like on
the tenth book: every new book opens at a size the owner has already rejected
nine times, and there is no way to say "this, always" except by saying it again.

The choice is kept on this device when the app is closed, like every other
setting.

## Why it rises over the page instead of replacing it

A size is judged by looking at the text, so covering the text defeats the
judging. The panel slides up over the bottom of the page and the book stays on
screen above it, at whatever size has just been chosen. Nothing has to be
confirmed: the page changes as the choice is tapped, and the button at the
bottom is there to get out of the way rather than to apply anything.

## What happens to the sentence being read

Changing the size of every word in a book moves every line in it. If the app did
nothing about that, the sentence being spoken would slide off the screen the
moment the owner made it bigger — and it would slide *further* the bigger the
book, so the change would be least usable in exactly the book that needed it.

So after a change the page is brought back to the sentence being read, the same
way it is brought there when a new sentence starts. Measured on the owner's own
novel, the sentence stays within a pixel of the middle of the visible text
across a change that makes the book nearly three times taller. Without it, that
same change left the sentence more than two screens below where it could be
seen.

## Line Spacing on the reading page

The agreed design for [issue #413](https://github.com/xujialiu/OpenReader/issues/413) gives new and upgrading readers the same starting Line Spacing across books. A reader can switch back to each book’s own spacing at any time. A book already open at the time of the upgrade may therefore look tighter or looser on its next reading.

A numeric choice gives the full height of a line as a multiple of its font size. For example, at a Font Size of 24, choosing 1.5× gives ordinary prose a line height of 36. A reader can move from a tightly set novel to a loosely set one and get the same line height at the same Font Size.

The choice applies within paragraphs, lists, quotations and figure captions on the reading page. A caption set in smaller type uses the same multiple of its own letter size. The labels drawn into an illustration keep their original spacing. The book still sets the spacing within headings, tables and code. Word Lookup and Text Translation keep their own line spacing for the selected passage, definitions and translations.

The book sets the gaps between paragraphs. With [Remove book indents](0096-removing-book-indents.md#seeing-where-a-paragraph-starts) on, the design allows at least one blank line between consecutive paragraphs of prose. The current Line Spacing determines how tall that blank line is.

Line Spacing sits between Font Size and Margins. Its menu offers Original, 1×, 1.25×, 1.5×, 1.75× and 2×. It starts at 1.25× unless the reader has a saved choice. Choosing a value updates the visible page immediately and keeps that choice for the next book.
