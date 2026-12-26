# Saving passages in a Document

The first version shipped in [issue #370](https://github.com/xujialiu/OpenReader/issues/370). The three-tab lookup Drawer described below is the design for [issue #372](https://github.com/xujialiu/OpenReader/issues/372).

The first version is for a reader who wants to keep a word or passage, then find it again after reopening the book. A Saved Highlight keeps the selected words marked on the page. Each Document has its own list of Saved Highlights, with a way back to the words in context. Written Notes were deferred from that version.

A single excerpt can span sentences and paragraphs within a chapter, so a question at the end of one paragraph and its answer in the next can be kept together. To keep text on both sides of a chapter boundary, the reader makes a separate selection in each chapter.

## Highlighting from a lookup

By default, a long press still opens the lookup result immediately. A reader who looks up a word can mark the selected text from the same Drawer. Requiring a menu choice before every lookup would add a tap even for someone who uses the dictionary throughout a book.

Dictionary, Translate and Highlight each have a tab, in that order. A new selection of one word opens the reader's Preferred Lookup Mode, including when the word is inside a Saved Highlight. A selection of several words opens Translate. Choosing Highlight leaves that lookup preference in place for the next selection.

Switching tabs keeps the Drawer at its current height. Highlight shows a single row of five coloured circles directly below the tabs. The original version repeated the selected passage beneath the colours.

The selection and copying changes in this section are the design for [issue #376](https://github.com/xujialiu/OpenReader/issues/376). A long press on Document text opens the Drawer directly. The reader can still drag the selection handles. Both the phone’s selection menu and OpenReader’s floating selection menu are hidden.

Dictionary, Translate and Highlight share a **Copy selected** button at the foot of the Drawer. It copies the full Document text between the handles, preserving paragraph breaks even in a passage too long to translate. It works while a definition or translation is loading or has failed. The button stays the same distance from the bottom as the selection actions in Highlights, Download and Manage. Definitions and translations scroll above it, with room to read the last line in full.

Copying keeps the Drawer open and the handles in place. The button briefly reads **Copied**, then returns to **Copy selected**. At the end of a definition or translation, **Copy result** copies that result.

Long-press lookup starts on for a new reader and keeps the reader’s saved choice on upgrade. Turning it off gives a long press a single-purpose Highlight Drawer. A fresh selection opens with five unselected colours. The reader can adjust the handles, copy the passage or dismiss the Drawer before choosing a colour. Only tapping a colour saves the passage. This path works offline and sends no text to a dictionary or Translation Service.

Selecting text for a highlight follows [the same speech rules as looking up a word](0051-looking-up-words-and-translating-text.md#speech-during-lookup), even with Long-press lookup off. With **Pause when selecting text** on, a long press pauses a playing Reading until the Drawer closes. With it off, speech continues while the reader adjusts or colours the selection. A Reading that was already paused stays paused. The Player keeps its open or collapsed state throughout.

## Writing a Note

The single-tap interaction for [issue #416](https://github.com/xujialiu/OpenReader/issues/416) starts on the reading page. Tapping a Saved Highlight with a Note opens the editor with the existing writing. Tapping one without a Note opens Highlight with the whole saved passage selected, its current colour marked and **Add note** available. Saving the Note returns to the passage. A marked word inside a book link opens its Saved Highlight first. Tapping a Saved Highlight to open Highlight or a Note follows the same rules for the Player and the interrupted Reading as a long press. Under the revised [Tap Lock design](0087-a-tap-on-the-page-can-be-locked.md), a saved passage can also be opened or long-pressed while the lock is on.

Each Note belongs to one Saved Highlight. **Add note** sits immediately to the right of **Copy selected** in Highlight, including the Highlight Drawer that opens directly with Long-press lookup off. Both buttons take equal width from the first time Highlight appears. With all five colours unselected, **Add note** is disabled. Choosing a colour saves the highlight and enables the button. Dictionary and Translate have the single **Copy selected** footer.

One tap on **Add note** brings up the tall, rounded Note editor and the phone’s software keyboard together, as in Books. The caret is already in the multiline writing area, ready for the first word. At the top left, **Note** and a quieter local time sit on the same line. A round checkmark at the top right finishes the edit. Below the header, the original words appear in quieter type with a vertical bar in the passage’s colour. The writing normally starts directly beneath the quote. An empty field reads **Add a note...**. In dark appearance the Drawer is charcoal and the button is white with a dark checkmark. [Apple Books guide](https://support.apple.com/guide/iphone/iph17bf340c1/ios)

When the keyboard or a short window leaves too little room for a line of writing below the quote, the editor puts the passage beside the draft. The passage can scroll independently. The lines are narrower, but the reader can see what they type at their chosen text size and reach the checkmark without closing the keyboard. Turning the phone keeps the draft in place.

After **Add note**, the checkmark saves the writing and closes both the editor and the Highlight Drawer. The reader can continue at the same passage. If saving fails, the editor stays open with the draft. After **Edit note** from the Drawer, the checkmark returns to the same selected passage in the Drawer, with the updated Note beneath the five colours. Clearing an existing Note keeps its highlight and restores **Add note**. Tapping the × on the selected colour removes the highlight and its Note immediately.

If opening the passage paused the Reading, the moment it resumes depends on how the reader opened the Note.

| How the Note opened | After a successful save | When speech resumes |
| --- | --- | --- |
| Tap a Saved Highlight with a Note | Back on the page | On return to the page |
| Choose **Add note** in Highlight | Back on the page | On return to the page |
| Long-press a marked word, then choose **Highlight** and **Edit note** | Back in Highlight | When the reader dismisses Highlight |

On the reading page and in the book’s Highlights list, a folded corner at the upper right of the coloured excerpt identifies a Note. A mark spanning several lines has one folded corner, at the end of the passage. The fold stays with the excerpt when selecting rows in the list. Clearing the Note removes the fold in both places. [Issue #385](https://github.com/xujialiu/OpenReader/issues/385)

## Choosing a colour

With Long-press lookup on, pressing the Highlight tab saves the passage immediately and shows the colour choices. The first such highlight is yellow. The next uses the last colour chosen. The five colours, in order, are yellow, green, pink, purple and blue.

In the Highlight tab, the circle for the passage's current colour carries a ×. Tapping another colour applies it immediately and moves the × to that circle. Tapping the × removes the whole Saved Highlight. The tab stays open with all five circles unmarked and the handles around the same passage. The reader can adjust the selection and tap a colour to save it again.

In the book's Highlights list, choosing a colour closes the palette. Tapping outside keeps the saved colour and dismisses the palette without sending that tap to the sentence underneath.

## Editing a saved passage

With Long-press lookup on, long-pressing a word inside a Saved Highlight selects that word for lookup. Opening Highlight expands the selection handles to the whole saved passage. For example, looking up “cloud” inside a yellow “white cloud” and then opening Highlight puts the handles around “white cloud” and marks yellow with a ×.

With Long-press lookup off, pressing “cloud” in that same passage opens Highlight directly with “white cloud” selected and yellow marked with a ×. The reader can copy the full passage, change its colour, drag a handle to edit its range or tap the × to remove it.

### Passages that share text

The design for [issue #412](https://github.com/xujialiu/OpenReader/issues/412) gives each saved character one colour and one entry in Highlights. Saving green “cloud soil” over yellow “white cloud” keeps one green “white cloud soil”. A selection that spans several existing marks joins all the passages it overlaps. Two passages that meet at an edge can keep their own colours and Notes.

Dragging the handles uses the same rule on release. The adjusted selection joins any other marks it overlaps, in the colour of the mark being edited. The handles settle around the full result. With no other mark in its way, the reader can still shorten a passage. A fresh press within a saved passage opens the whole mark for editing when the reader enters Highlight.

Overlapping passages saved by an earlier version become one entry when their chapter first loads in the colour of the most recently created mark in the group. That was the colour visible where it overlapped another mark. Each original Note contributes its writing to the combined Note, in the order of the original excerpts in the Document, with a blank line between contributions. The same ordering applies when passages are joined while reading. The × on the selected colour removes the full combined passage and its Note.

## When speech reaches a saved passage

While the moving speech highlight covers saved words, the page shows the reader's chosen speech colours and keeps a thin line beneath the saved words in the original colour of their selected circle. Even when the two colours happen to match, the line identifies the passage the reader saved. As the speech highlight moves away, the saved words regain their usual background colour.

## Finding a passage again

A diagonal marker with a broad, slanted tip identifies Highlights in the reader's more-actions menu. It lists coloured excerpts in their order in the Document, grouped by chapter. This helps distinguish two occurrences of the same word in different chapters. Each row has a menu to recolour or remove its Saved Highlight. Tapping the excerpt itself takes the page straight to the marked passage. The list stays open at its current height and scroll position so the reader can visit the next excerpt.

Recolouring is a single-excerpt action. Sharing excerpts is deferred.

Returning to an excerpt follows the same browsing rules as [choosing a chapter in Contents](0063-a-chapter-chosen-while-listening-only-takes-the-page-there.md). If the reader looks back at chapter three while listening to chapter eight, the voice carries on in chapter eight. A paused Reading stays paused, with its place kept for the next Play.

The first version keeps Saved Highlights on the device where they were made. Saving and revisiting a passage both work offline. A reader who continues the same book on another device can sync the Reading Position but will find these excerpts only on the original device.

When a reader taps a highlighted passage to edit its Note, briefly switching apps keeps the draft open. Done saves the edited text.

## Removing highlights

Undo is available for an individual removal from the Highlights list. In the Highlight tab the colour choices themselves let the reader mark the passage again. To remove several, the reader taps Select at the top right of Highlights, then taps anywhere on a row to toggle it. A two-finger sweep can start or extend a selection, as in the Library. The selection can include excerpts from several chapters. Select All includes every highlight in this Document, even those off screen.

In selection mode, Select all sits at the top left and becomes Deselect all when every excerpt is checked. Cancel stays at the top right. A red Delete selected button shows the count and stays at the bottom center as the reader scrolls. The space below it matches the space above Select all. Download and Manage use the same bottom position, so the button stays under the reader’s thumb across the three Drawers. One confirmation gives the total for the batch. Cancelling it leaves the rows checked so the reader can adjust the selection. Confirming removes the selected excerpts and returns to the ordinary list.

## Removing a book from the Library

Renaming a Document or moving it to another Folder keeps its Saved Highlights. When deleting a Document with Saved Highlights, the Library's deletion confirmation states how many highlights will be removed. Confirming deletes them along with the Library entry. Adding the same file again starts with an empty highlight list.
