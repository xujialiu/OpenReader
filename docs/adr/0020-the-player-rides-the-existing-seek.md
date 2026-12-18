---
status: accepted
---

# The player rides the seek that already exists

The provider configuration UI, player eligibility and new-document voice default
are revised by [ADR 0026](0026-a-coherent-reading-interface.md). The contents
list's place among the six seeks below is revised by
[ADR 0044](0044-a-paused-contents-row-browses.md): while the reading is paused, a
row is Browsing and names no Utterance. What collapsing leaves is revised by
[ADR 0048](0048-the-bar-floats-and-the-page-keeps-room-for-it.md): the
navigation bar goes with the player, and the one button left, the Reading
Button, shows the player and never plays or pauses. The skip debounce is
removed by #86: every seek stops the sound and reaches the engine at the press
(below, "The sound stops at the press, and nothing waits"). Where a row opens
inside a file that several rows share is revised by #307 (below, "A row opens
at its fragment"). Historical measurements below are retained unchanged.

_The product argument is
`docs/design/0020-the-player-and-knowing-where-you-are.md`._

Six controls (tap-a-word, previous/next sentence, previous/next paragraph, the
contents list) are six ways of naming one Utterance. All of them end in the same
call, which is already written, already has the semantics they need, and has
never had a caller:

```ts
// src/playback/engine.ts:89
seek(utterance: number): void
```

Its implementation (`engine.ts:353-360`) is `restart(utterance); pump();` — the
queue is cleared, the clock re-anchored, and playback continues if it was
playing, deliberately without a `resume()`. `src/app/use-reading.ts` exposes
`{ bridge, status, opened, play, pause, readingPosition }` (`:107-127`) and never
reaches it. Exposing it is most of this ADR.

The only control that is not a seek is the speed, which is `engine`'s rate.

## Built, 2026-09-20 — what the ADR did not know

Everything below this heading was added after the player was built and measured on
the device. Measurements are in `notes/NOTES_2026-09-20.md`; what is here is what
they forced.

### The hit-test snaps, so "no text node" is not a thing the platform will say

This ADR said "a tap that lands on no text node does nothing" and assumed the
hit-test would say so. **It does not.** `caretPositionFromPoint` — and
`caretRangeFromPoint` beside it — answers with *the nearest caret position*, not
with the position at the point. Measured: a click at (2.0, 23.4), inside the
body's own left padding and over no text at all, returned a text node in the
heading beside it and moved the reading to that heading's Utterance. At (1, 1) the
same, with `elementFromPoint` returning `HTML` and the heading's own box measured
at 33.5/21.4/368.5/59.4.

So the tap carries a second test: **the point must lie inside the box of the Block
it resolved to.** The Block's box rather than the character's, deliberately — a tap
between two lines of a paragraph, or past the end of a short last line, is inside
the paragraph and is an ordinary "read from about here"; a tap in the margin, or on
the empty page below the last paragraph, is inside nothing and does nothing. The
before/after pair is in the notes.

Both spellings of the hit-test are called, standard first. That is not a capability
check with a second behaviour behind it — they return the same node and the same
offset — and neither being present is reported rather than swallowed.

### What crosses, and in which direction

- `TapMessage` carries **a Block id and a code-unit offset into that Block**, never
  an Utterance: the WebView does not have the Utterance list. `cursor.ts`'s
  `utteranceAt` resolves it on the React Native side, which is where the rest of
  the coordinate chain already lives, and it is a pure function with tests.
- Its three answers, in order: the span that **contains** the offset (half-open,
  so a boundary belongs to the sentence it starts); otherwise the nearest span
  **ending at or before** it, which is the sentence a tapped space follows;
  otherwise the first span starting after it, for a Block's leading whitespace.
  Null anywhere else, and null means the bridge makes no call at all.
- The half-open end is only observable where two spans are **adjacent**, which is
  every sentence boundary in Chinese and none in English: `sentencex` trims the
  space between two English sentences and leaves a one-character gap between their
  spans. The test is Chinese for that reason.
- `DocumentMessage.hrefs` ships as specified. Measured on the device: **2,077
  hrefs** on the owner's book, beside `toc` of 15 top-level navigation entries.

### The overlay's height is a message, and it is not re-centred on arrival

`InsetMessage` carries the player's own measured height in CSS pixels, which are
React Native points because the library's template sets `initial-scale=1.0`.
`centre()` subtracts it from `clientHeight` and aims at the middle of what is left.

**Nothing is re-centred when the inset changes**, and that is the decision rather
than an omission: the player collapsing moves the middle of the visible text, and
scrolling to the new middle would move the text under the reader — the one thing
floating the player over the page exists to prevent. Measured: the spoken
Utterance's top stayed at **263.96 px** through expand → collapse → expand, not a
pixel either way. The new inset applies from the next Utterance.

At the end of the Document (#371), the scroll container has an `::after`
when its last child is the view for `book.spine.last()`, the last linear spine
item. Its height is the larger of the open and current Player measurements,
plus 8 CSS pixels. An inset that grows this space while the page is already
at the bottom carries it to the new limit. On the iPhone 17 Pro the end-of-book
note increased the scroll height from 2669 to 2701 px. Leaving the page at
its old limit of 1857 px put the note over the last sentence.

Measured centring error after the change, read out of the registered `Highlight`'s
own ranges on the owner's book, `clientHeight` 758:

| player | inset | error vs the visible middle | error vs the container's middle |
| --- | --- | --- | --- |
| expanded | 267.67 | +0.090, +0.277, +0.065 px | −133.74, −133.56, −133.77 px |
| collapsed | 44.0 | +0.575, +0.766 px | −21.43, −21.23 px |

The baseline was 0.05–0.97 px over four Utterances (2026-09-19, 20:05). It is
preserved in both states. The right-hand column is half the inset, which is what
the sentence being spoken would have been pushed down by without the change.

One consequence of the message being lost is guarded: the player measures itself
before the WebView has finished loading, and `highlightCall` into a function that
does not exist yet is a silent no-op — so the bridge keeps the last inset and sends
it again when the document message says the program has installed.

The inset is the height of the **band** the player occupies, not of the area it
paints. Collapsed, the button sits at one end of a band that is mostly clear, and
the centring aims at a scalar; the error that costs is one button's height of extra
margin at the bottom, in the direction that keeps the spoken sentence visible.

### The debounce is guarded twice, and the second guard is the one that carries it

600 ms, Zotero's own number. Measured on the device: five presses of
previous-sentence produce **one** `engine.seek`, 612 ms later, while the highlight
moves on every press. With the debounce removed and nothing else changed, the same
five presses produce **five** seeks in 24 ms — five restarts and five synthesis
requests, four of them thrown away.

Removing only the `clearTimeout` still produced one seek, because the first timer
to fire takes the pending target and leaves null behind for the rest. Worth stating
so that neither half is removed as redundant: the timer keeps one call, the payload
keeps one target, and a caller that pressed five times has moved five sentences
because each press counts from the **pending** position rather than from where the
engine still is.

The highlight moving immediately is `bridge.show`: the same `SpeakMessage` the
clock sends, with `words: null` and a zero duration. The WebView's own loop starts
only when there are words, so nothing spins and nothing is estimated — the sentence
is lit whole until its Clip arrives and replaces it with the real timings.

### The sound stops at the press, and nothing waits (#86, 2026-09-29)

The debounce above deferred `engine.seek`, and `engine.seek` → `restart` →
`graph.clear()` is the first thing that stops the source node. So for the 600 ms
after a tap or a skip the old sentence played on under a highlight that had
already moved, and an `onBufferEnded` inside those 600 ms cued the next old
Utterance, which moved the highlight and `atRef` back to the old reading until the
new Clip was cued.

This ADR recorded Zotero's debounce and its immediate highlight and missed the
line between them. In Zotero 10.0.3, `_skipTo` calls `_stop()`, which stops and
disconnects the source node, **before** `_speak('skip')`; only the speak is
debounced, trailing edge only (notes/NOTES_2026-09-29.md, 19:04). Zotero's 600
has no comment giving a reason, and nothing here ever measured it.

The owner chose no wait at all over both Zotero's shape (stop, then speak 600 ms
after the last press) and a leading-edge one (the first press at once, later
presses within 600 ms gathered). So `seekTo` calls `engine.seek` at the press;
`SKIP_DEBOUNCE_MS`, the pending target and Play's flush of it are gone, and a skip
counts from `atRef`, which the previous press has already moved and which no old
callback can move back, because `graph.clear()` bumps the source generation.

The cost is the one the counterfactual above measured: five quick presses are five
seeks. Each asks for its target and the read-ahead behind it, two at a time, and
requests a seek leaves behind are not cancelled: they finish into the memory
cache. Next-sentence bursts mostly land on Clips the read-ahead already holds;
five quick next-paragraph presses can put about ten requests in flight, eight for
sentences passed over, which can reach Azure's free-tier 20 requests a minute
(#40). Cancelling them was turned down: a Provider may still charge for a request
it has received, the per-minute count is not reduced, and the cache would lose
them. So was holding at most two requests across seeks: a single tap would then
wait behind the read-ahead already in flight.

A Contents row whose section has not reported has no Utterance to seek to. While
playing it now calls `engine.silence()`: `restart` at the cursor, which stops the
sound, and a `waiting` flag under which `pump` fetches and queues nothing and
`prepareSwitch` arms nothing, because the front of the empty queue is the
sentence the owner has just left. `load` does not end it, since a section above
reporting and renumbering the list reloads at the carried cursor, which is the old
sentence; only `seek` does. `playing` stays true, so the player shows the wait as
buffering. A tapped word or a skip during the wait gives the row up
(`pointAt` clears `pendingSectionRef`), so the chapter reporting later does not
take the reading away from where the owner pointed since.

A row whose section has no text, a volume's title page, used to leave the old
voice reading on, and silenced it would wait for ever. The owner chose to read on
past it: `readingFromRow` (`src/app/segment.ts`) walks from the row's section
through the sections that have reported without text to the first with an
Utterance, or to the first that has not reported, which `followRow` asks the
renderer for with `goToSection`, since no sentence has reached it to trigger
`renderAhead`. A section counts as reported if `reportedSectionsRef` holds it or a
Block of it is in hand. The walk is only for a row pressed while playing
(`pendingSectionRef.onward`); paused, in a book with no place yet, a row names its
own section and no further, as before. On the owner's book the title page of
第二卷 修真血影 is `Text/chapter56.xhtml`, whose body is a hidden `<h1>` and
`<p>&#160;</p>`; the walk lands on 第55章 夺基大法, `Text/chapter57.xhtml`. If no
section from the row to the end has text, the reading pauses, the engine is
sought back to `atRef` to end the silence, and the player says that nothing after
this point can be read aloud. A Browsing row pressed during a silenced wait ends
it the same way.

### A contents tap is two steps, and the second one has a case the first misses

While playing, and in a Document with no Reading Position yet. Paused, it is one
step, the page's, since ADR 0044.

The page moves first and always; the reading follows when the section reports its
Blocks. Measured: a tap 496 chapters ahead put the page on spine item 500 and the
reading on Utterance 165 — that section's first — four seconds later.

The case that is not obvious: **a section that has already rendered reports nothing
again.** `blocks.ts` returns its index unchanged when a section's text has not
changed, so `onBlocks` never fires and a listener waiting for it would wait for
ever. So the first step asks whether the app already holds an Utterance for that
section and seeks now if it does; only an unrendered section is waited for. A
section that has reported and holds no text — a volume's title page, of which the
owner's book has thirteen — is finished with rather than waited for.

That second step also adopts the longer Utterance list **immediately** rather than
at the next Clip boundary, which is the one exception to the rule in
`use-reading.ts`'s `adopt`. The deferral exists so that a section arriving
mid-reading does not restart the sentence being spoken; here the owner has asked to
leave that sentence, and the Utterance being seeked to exists only in the new list.

### The voice list asks for everything but the Voice

`configuredProviders` lists a Provider when `missingBeforeVoice` is empty — which
is `readiness` without the Voice, including the model. A Provider that could list
its voices but not speak with them would be a trap: the picker offers it, the owner
picks, and Play stops on "OpenAI needs a model". Measured against the real Keychain
on the device: `["fish", "local"]`.

**`local` is offered on a first run, and that is the default address rather than an
accident.** `DEFAULT_SETTINGS.local.baseURL` is the local engine's own default, so
the one Provider needing no credential is configured out of the box; tapping it
says what the server said, which is the honest outcome when there is no server
there.

The Voice's **locale** is shown beside it only once that Provider's list has been
asked for. It is not a property of the id — three of the five Providers report no
locale at all — and fetching a list so that a caption could be complete would be
spending the owner's quota on a caption (philosophy rule 4). Lists are cached per
Provider for the session, because Speechify paginates and Fish merges up to three
sources.

### The stepper repeats by taking more steps, not by repeating faster

Every rate change re-sends the whole Word Timing array to the WebView
(`engine.setRate` → `cue` + `correct`), so a held button is a message cadence on
the bridge that ADR 0005 is about. The repeat is held at eight a second and the
**number of steps per repeat** grows instead — one for the first eight repeats,
then three — which is what `stepRate`'s count parameter exists for. Measured: one
tap is 1.50 → 1.55, and a hold of about 2.5 s is 1.50 → 3.15, with 1.50 → 3.00
inside the first two seconds.

### Where the player's own state lives

_Revised by [ADR 0048](0048-the-bar-floats-and-the-page-keeps-room-for-it.md)
(#67): the collapsed button no longer plays or pauses, so the measurement at
the end of the first paragraph below describes the old button. An explicit Pause opens both controls.
[ADR 0051](0051-looking-up-words-and-translating-text.md) records the separate
selection pause that preserves the collapsed state._

`collapsed` belongs to the reader screen, beside the two sheets' visibility, and
not to the player. The reason is decision 4: **pausing re-opens the player**, and
the pause is the screen's — a state inside the player would have to be told about a
pause that happened anywhere else. Measured through the button's own handler:
collapsed and paused → press → playing and still collapsed; press again → paused
and open.

The status line and the notes are **inside** the player, which the layout above
does not mention. Philosophy rule 1 is honest signals and a player that cannot say
whether it is highlighting the word or the sentence leaves the owner to guess at
the one thing this app is for; putting them in the player means collapsing hides
them with everything else, which is what collapsing is for.

### One more thing the engine had to be told

`build()` loads the engine at the playback cursor rather than at 0. A word
tapped or a chapter chosen **before Play was ever pressed** has already moved
that cursor, and loading at 0 would silently read the book from its beginning
instead. The cursor is not necessarily a Reading Position: #96 (ADR 0044)
keeps a paused choice only as Play's start, saving it once speech starts there.

## Tap-to-seek, and why it cannot be a long press

A word is located the way a Word Timing already is: the tapped point hit-tests to
a text node, the enclosing Block's id and the offset within it give a span, and
`segmentBlocks`' span invariant maps that to an Utterance index. No new
coordinate system.

**It must be a tap, not a long press**, because a long press on text is iOS's
selection gesture and suppressing it means `user-select: none` — which silently
stops `::highlight()` from painting. That was bisected on the device under this
exact layout (`notes/NOTES_2026-09-19.md`, the 20:10 entry: `text` paints,
`none` draws nothing with the same Ranges registered, `text` paints again). So
text selection stays enabled and the long press belongs to the platform.

A tap that lands on no text node does nothing. It is explicitly **not** a
toggle for the player's visibility: see the design file.

### Two touches can identify one sentence (#555)

The page knows where a finger landed. Only the app has the Utterances.
On the iPhone 17 Pro simulator running iOS 27, a native double tap on one
paragraph produced two `touchstart` events 66 ms apart, two `touchend` events
and a single `click` with pointer type `mouse`. Listening for two clicks
therefore lost the first tap. The control with two separate XCTest `tap()`
calls delivered separate clicks, but the contacts were over 350 ms apart.

When **Double-tap to choose a sentence** is on, a passive `touchend` listener
reports each short, stationary contact through the ordinary hit test and
Tap Lock. It excludes gestures owned by selection, links, illustrations
and Saved Highlights. Their click handlers stay in place. The extra click
after a finger touch cannot choose a sentence again. A real mouse press
is identified by its earlier `pointerdown`. Switching the setting off restores
the click path. The bridge resends the choice when the page opens again.

The bridge waits for two consecutive contacts starting at most 350 ms apart.
A drag or a miss uses a contact number even though it sends no tap. Using
the event time keeps a busy React Native thread from turning two slow taps
into a double tap when it catches up.

`utteranceAt` resolves each hit. The first span's Block id and start offset
identify the sentence through renumbering as earlier sections arrive.
Two copies of the same words have different starts. Comparing click positions
would rule out two words on different lines of one sentence. A mismatch
starts another pair and a match consumes both touches. A first tap cannot
call `pointAt`, end Browsing, restart speech or save a paused choice.

Clicks from a mouse or trackpad keep the single-click path. General hides
the switch when [`ProcessInfo.isiOSAppOnMac`](https://developer.apple.com/documentation/foundation/processinfo/isiosapponmac)
identifies the iPad app on a Mac. This app does not use Mac Catalyst
([ADR 0085](0085-the-app-fits-ipad-and-mac-windows.md)).

### A link epub.js follows is Browsing, not a tap (#191)

epub.js gives every `a[href]` of a section an `onclick` that hands the link to
`rendition.display` and returns false, unless the href starts with `mailto:` or
holds `://` (its Contents' `linksHandler`, in the bundled `epubjs.js`). Returning
false cancels the click's default and does not stop it, so the click went on to
the section document's listener, `tapped()`, which hit-tested it to the link's
text and posted `openreader:tap`. One tap was answered twice. Measured in an
offscreen `WKWebView` running the library's template (the issue has the run):
with the app's answer 30 ms or 2.5 s after the click, the revealed `speak` for
the link's sentence displayed its section again and the page ended where it
began; with the answer in the same turn the page ended at the target with the
reading on the link's line. Paused, the tap also became the Reading Position and
went out with the next sync.

The owner's rule is a Contents row's (ADR 0044, ADR 0063): the page goes to the
target and stays, and the reading does not move. So `tapped()` first asks
`linkFollowed()`: a click epub.js has cancelled on a link it follows (`linkOf`,
the same href rule) posts no tap and does what the `'browse'` message does,
`setBrowsing(true); halt();`. Browsing is not optional: without it, run in the
same harness, the next sentence of a playing Reading took the page back from the
target, because epub.js's own display leaves the page following and a cue that
begins on a page that follows displays the reading's Block. It is asked before
the lookup guard, because epub.js follows the link whatever that guard says;
during a lookup it sets the Browsing the lookup's close gives back.

With the Player collapsed and Tap Lock off, `linksAsText` keeps the link's
sentence selectable during both playback and paused Browsing (#590).
`linkHeld()`, a capture-phase click listener on each
section document, runs before the link's `onclick`, cancels the click and stops
it, and hands it to `tapped()` as an ordinary tap on the link's text.
`linkFollowed()` declines while `linksAsText` is true, so that cancelled click is not
taken for a followed link. A link whose href holds `://` gets no `onclick` from
epub.js and is not examined here.

Run in `test/renderer/link-in-document.test.ts` over the real program and
epub.js's own link handler cut out of the installed bundle.

## Previous paragraph diverges from Zotero, and this is the one place it does

Zotero's reader bundle (read from `/Applications/Zotero.app/Contents/Resources/
app/omni.ja` → `resource/reader/reader.js:39424-39438`) skips an extra paragraph
when the position is mid-paragraph, with the comment "so paragraphs are treated
as a single unit for skipping". Zotero-TTS is a pass-through and inherits it
(`src/core/shortcut-actions.ts:59-64`, `src/ui/read-aloud-shortcuts.ts:296-310`).

We do not. Previous-paragraph goes to the current paragraph's first Utterance
when the position is not already there, and to the previous paragraph's first
Utterance when it is. The reason is a duration asymmetry, not taste: a sentence
here is one to two seconds and a paragraph in the owner's novel runs to half a
minute, so Zotero's rule makes "read that paragraph again" unreachable in one
press while costing nothing at sentence granularity.

Copied from Zotero unchanged, each verified in its source:

- **No time threshold.** Previous-sentence is index − 1 however far into the
  current Utterance the clock is (`reader.js:39417-39439`, pure index arithmetic;
  the only thresholds nearby are the 5 s/20 s pause-resume backoff at
  `reader.js:40203-40212`, which is English-only and unrelated).
- **Sections are not boundaries.** Zotero's `_segments` is one document-wide
  array built from the materialised tree (`reader.js:84021`, `:84061`), so ±1
  crosses a spine item with no special case. Ours is the Utterance list, which
  has the same property.
- **Clamped at the document ends, and clamping re-speaks.** `_skipTo` stops and
  re-speaks unconditionally (`reader.js:39460-39470`), so previous-sentence at
  index 0 restarts index 0.
- **Paused navigation moves the highlight and does not resume**
  (`reader.js:39460-39470`; `_speakInternal` returns early while paused,
  `:40155-40172`).
- **Rapid presses coalesce.** _No longer followed since #86: see "The sound
  stops at the press, and nothing waits" above._ Zotero debounces the fetch by 600 ms
  (`SKIP_DEBOUNCE_DELAY`, `reader.js:39904`, applied `:40222`) while moving the
  highlight immediately. We need the same, for the same reason: five taps must
  not be five synthesis requests.

Controls are never disabled at boundaries — Zotero's popup carries no `disabled`
prop on any of the five (`reader.js:38694-38740`), and the plugin's own player
disables them only when no session is open (`addon/content/player-controls.js:58`).

## Where a paragraph begins, read off the spans

A paragraph is a Block, and the four skips are `src/playback/navigation.ts`: pure
functions over the Utterance list returning the index for `seek`. The rule they
need is "the Utterance that starts a paragraph", and it is **not** "the first
Utterance whose first span's Block differs from the one before it", because the
repair layer can weld a sentence across two Blocks (`segmenter/rejoin.ts`). It is:

> the first Utterance to speak any character of a Block — the one that begins in a
> Block the reading has not been in yet.

Which is already written, in `gap.ts`'s `startsNewBlock`, so `navigation.ts` calls
it instead of restating it. That is the load-bearing part: the extra 200 ms of
silence the reader *hears* at a paragraph and the Utterance the paragraph button
*lands on* are then one boundary rather than two sources of one fact.

The span invariant that makes it well defined: `blockRuns` partitions the Blocks
into contiguous ascending runs, `sentenceSpans` cuts each run's text into ordered
non-overlapping spans, and `spansIn` maps a span to the members it intersects in
ascending order — so across the whole list
`utterances[i].spans[0].block >= utterances[i - 1].spans[last].block`, with
equality exactly when the Utterance begins *inside* a Block whose first characters
an earlier Utterance already spoke. There is therefore no Utterance boundary at
that Block's start and nothing for a skip to seek to: the Block folds into the
paragraph the repair layer welded it to, which is the conclusion the repair layer
had already reached about the document.

One case the data cannot answer, recorded rather than guessed at. If a run's
Blocks were welded but no single Utterance spans the join — a `maxLength` cap
cutting at the inserted space, or a splitter that chose to end a sentence there —
the join leaves no trace in the spans at all, and both this and `gap.ts` read it as
an ordinary paragraph boundary. Nothing outside the segmenter's own tests passes
`maxLength` today, and the two agreeing is the property worth keeping either way.

## The overlay moves the centring target

ADR 0011 centres the spoken Utterance against `rendition.manager.container`'s
`clientHeight`. The player floats over the bottom of that container, so the
visual centre of the _uncovered_ text is not the container's centre, and
`centre()` must subtract the covered height.

**This is a live coupling, not a note for later.** The covered height changes
when the player collapses to one button and when it expands, so the offset is an
input to the centring rather than a constant — and the centring runs once per
Utterance on the Clip cue, so a stale offset is not self-correcting. The
measured baseline to preserve: 0.05–0.97 px error over four Utterances on the
owner's book, and an Utterance taller than the viewport pins its top instead
(`notes/NOTES_2026-09-19.md`, 20:05).

## The contents list is already on the bridge

`@epubjs-react-native`'s template posts `onNavigationLoaded` with `item.toc`
(`lib/module/template.js:230-235`), `View.js:267-277` stores it, and `useReader()`
returns it typed `Section[]` of `{ id, href, label, parent?, subitems }`. Nothing
in `src/` references it: the renderer uses only the spine.

Measured on the owner's book (34,453,009 bytes, `仙逆 (耳根).epub`):

- EPUB **2.0**, no navigation document — `toc.ncx` only (412,498 bytes raw), which
  epub.js handles: `loadNavigation` prefers `navPath`, falls back to `ncxPath`,
  and a book with neither yields an **empty `Navigation` that resolves normally
  rather than an error**.
- **2,076 `navPoint`s, nested exactly two levels**: 15 top level (cover,
  introduction, 13 volumes), 2,061 chapters beneath. Volumes hold 54 to 343
  chapters.
- Labels are short: min 2, max 22, mean 10.7 characters.
- Serialised in the library's own shape: **262,240 UTF-8 bytes**. It already
  crosses at load, so the list costs nothing new.

Two levels and 2,076 rows is a sectioned list, not a drill-down: it must mount
scrolled to the current chapter with that row marked, because with the progress
bar gone this is the only thing that answers "where am I".

## The contents list needs one more thing on the bridge, and it is the spine's hrefs

_Added with `src/core/document/contents.ts`. Measurements in
`notes/NOTES_2026-09-19.md`, the 23:19 entry._

A row's destination can only be a **spine index**, for `goToSection`. A navigation
entry is an `href`, and turning an href into an index needs the spine's own hrefs —
which `DocumentMessage` does not carry (`spine: number` and nothing else), and
which `RenderedSection.href` delivers one section at a time, far too late for a
list that opens before most sections have rendered. So the WebView must post the
spine's hrefs in spine order, once, beside the length it already posts.
`highlighter.ts` already reads one of them per section in `adopt`, so this is a
field, not a mechanism. Measured: 2,077 hrefs, **50,812 UTF-8 bytes** as a JSON
array. (The `toc` array on its own measures 241,468 bytes read out of `toc.ncx`.)

Nothing can mint a **CFI** for a row: a CFI is a path into a rendered document's
DOM. So there is no third currency, and `#fragment` is dropped — `part1.xhtml#ch3`
seeks to the top of `part1.xhtml`. (Until #307, below: a row now opens at its
fragment.)

**The two hrefs are matched as strings, and that is safe for a stated reason.**
epub.js resolves neither the navigation's hrefs (`Navigation.ncxItem` returns the
raw `<content src>`) nor the spine's (the raw manifest href) against anything, and
they are relative to different files. Here `OEBPS/toc.ncx` sits beside
`OEBPS/content.opf` and the spellings are byte-identical. The lookup is epub.js's
own table from `Spine.append` — the href, `decodeURI` of it and `encodeURI` of it,
all three keyed to one index — with two deliberate differences: the **first**
occurrence of a repeated href wins, because the earlier item is the one in document
order and it keeps a row's target from going backwards as the list goes forwards;
and neither conversion may throw, where epub.js raises `URIError` out of `unpack`
and loses the whole book over one malformed escape. A book whose navigation lives
in another directory therefore resolves **every** row to null rather than one, which
is a state to report rather than a list of rows that quietly do nothing.

### EPUB 3 path spelling correction (#125, 2026-10-03)

The raw-href measurement above describes NCX, not the current bundled EPUB 3
parser. Running `@epubjs-react-native/core`'s bundled epub.js against Gutenberg
1342 (`1342.epub3.images`, SHA-256
`d401ad6b118e84d01b8dd1a3d034fd41784feb14c50f1f7a0fc17f3263fa8e9f`)
produced `/1306980130634175271_1342-h-0.htm.xhtml#pgepubid00022` from
`navItem`'s `tocPath.join`, while the spine href lacks the leading slash.
The navigation, NCX and package are all in `OEBPS/`; the original archive's
links resolve correctly. The app's unmatched-path message did not establish
that the navigation was in a different folder.

The lookup now registers a leading-slash alias for each relative spine spelling,
including encoding variants, while retaining the first-match rule. It neither
strips directory components nor aliases external URLs. NCX base resolution and
fragment-level navigation remain outside this correction. The failure message
reports an unmatched list without asserting an unmeasured cause.

### Where the reading is, and the granularity that is actually available

Of the three ways the reading can be named — a Block id, a CFI, a spine index —
only the **spine index** connects to a navigation entry. The Block id carries it as
a decimal prefix (`highlighter.ts:334` mints `sectionIndex + '.' + ordinal`) and a
CFI's first component encodes the spine position, but both are second spellings of
a number `ReportedBlock.sectionIndex` already sends, and decoding the CFI would put
epub.js's CFI dialect inside `src/core/` — which is exactly what ADR 0008 keeps
out.

The rule: **the row whose spine item is the latest one at or before the reading's,
and the first such row in document order.** Written that way rather than "the last
row at or before the reading" because the two differ on a navigation not in spine
order, where the second returns whichever row happens to come last — an arbitrary
answer that reads like a considered one. On the owner's book the order never goes
backwards (0 decreases across 2,076 entries) and the two agree.

It resolves at spine-item granularity **and no finer**, so the answer carries how
coarse it is:

- `exact` — one row names the spine item the reading is in.
- `shared` — several do, and the **first** is reported. Rows sharing a spine item
  differ only by their fragment, a fragment names an element, and where an element
  falls needs the rendered document. Naming a later sibling while the reading is
  above it would be the confident wrong answer this ADR calls the expensive
  defect; the coarse answer that contains the reading is the right trade. The
  owner's book has **zero** fragments so this never arises there — and a book that
  puts a part's title and its chapters in one file is ordinary. _Refined below,
  "Inside a shared file, once the page has said" (#212): the first row does not
  contain the reading when the rows are sibling chapters, and the page now says
  where each starts._
- `before` — no row names it, so the nearest row before it is reported. Happens on
  the owner's book exactly once: 2,077 spine items, 2,076 entries, and the one with
  no entry is spine item 1, `Text/copyright.xhtml`. Reading it reports the cover.

Only `shared` and `before` are said out loud under the list. `exact` is not: there
the mark on the row is already the whole answer, and a sentence repeating it is the
one the owner reads twice. `precisionLine` therefore takes the two coarse values
and the caller renders no note at all for the third — the coarseness is what needed
saying, never the mark.

### Inside a shared file, once the page has said (#212)

`shared` turned out to be the common case rather than the rare one, and the
answer it gave was not the one this ADR argued for. The coarse row "contains the
reading" when the rows sharing a file are a part and its chapters. When they are
sibling chapters, the first of them is one chapter among several, and naming it
is the confident wrong answer the rule was written to avoid. The Gutenberg Pride
and Prejudice (SHA-256 above) puts its 63 rows, all at one level, into 7 of its 9
files; the lock screen named the first chapter of the file for 46 of its 61
chapters and the title heading's row for 10. Of 193 EPUBs on the development Mac,
70 have Contents entries with a fragment (#190).

So the rows of a shared file are now told apart, by the page, which is the only
side that can place an element:

- **The page reports where each fragment starts.** With a section's Blocks,
  `BlocksMessage.anchors` carries, for every Contents fragment found in that
  section's document, the ordinal of the first Block whose first text lies
  inside the fragment's element or after it. It is the rule a Download cuts
  chapters by (`anchorBlock` in `highlighter.ts`, ADR 0027), so the Contents,
  the lock screen and the Download drawer cannot name different chapters. The
  page reads the fragments from `book.navigation.toc`, which `book.ready` loads
  before anything is displayed; a book whose Contents names no fragment sends
  nothing new. Pairs, not an object: a fragment is the Document's own string, and
  `constructor` would read back from a parsed object as a function.
- **The reading carries its Block.** `ReadingStatus.block` is the ordinal of the
  current Utterance's first Block among its own section's Blocks, counted from
  the reported Blocks (`blockInSection`), never parsed out of the Block id.
- **The rule refines `shared` and nothing else.** Among the rows naming the
  reading's file, the current one is the row whose fragment starts latest at or
  before the reading's Block, `exact`. A row without a fragment starts at Block
  0; of two rows starting at one Block the later in document order wins, which is
  a chapter under its part; a row whose fragment the page did not find is passed
  over. Reading above every placed row gives `before`, naming the last row of
  the latest file before, since the reading is past all of them. With no row
  placed, or before the page has said, the answer stays `shared`. One row naming
  a file stays `exact` wherever its fragment starts.
- **The lock screen names a `shared` row only when it holds the others**: every
  other row naming the file sits under it. Otherwise the line is empty.
- **The place handed on settles per chapter.** `anchoredStart` moves the
  reading's Block back to the latest anchor at or before it. The rule compares
  the reading only with where rows start, so the answer is the same, and the
  place the reader hands to the host (and so to the Download drawer) changes
  when the reading crosses a chapter rather than at every sentence.

Run over that book's own files on the stand-in page (tag-default `display`, the
book's stylesheets not applied, `notes/NOTES_2026-10-17.md`): every one of the 63
rows is named when the reading is two Blocks into it. Without the page's answer,
the lock screen now names only the licence's row, the one file a single row
names, and leaves the other lines empty.

Not changed: a row is still opened at the top of its file. Following the fragment
would need the page to scroll to an element it may not have laid out yet, and is
a change of its own. #307 made it ("A row opens at its fragment", below).

The `shared` sentence under the Contents list said the marked row was "the part
being read". With sibling chapters that was false, and it now says only that the
first row is marked and that the one being read may come after it.

Two facts about the library's own data that the list must not trust. Its `Section`
type says `id: string`; `ncxItem` computes `getAttribute('id') || false`, so a
`navPoint` with no id yields the boolean `false`, and a navigation document's
`navItem` falls back to the href, so two entries in one file share an id. Nesting
therefore comes from `subitems` and never from `parent`, which is that same id. And
`toc.ncx`'s own `<meta name="dtb:depth" content="3"/>` says three levels where the
file has two, so the depth comes from walking the tree.

Flatten and locate on all 2,076 entries: **0.772 ms** and **0.003 ms** median under
Node on the desk — and two thirds of the flatten is building the spine table, not
walking the tree.

### A row opens at its fragment (#307)

In the Gutenberg Pride and Prejudice, 61 chapters sit in 7 files and every row
names a fragment. 56 of its 63 rows are not the first row of their file, and each
of them opened at the top of its file. The bridge asked for
`goToLocation(String(index))`, so the fragment never left the app. On the owner's
iPhone every Contents tap logged `the app asks epub.js to display section 1
(browse)`, while a link inside the Document logged its own
`…1342-h-5.htm.xhtml#CHAPTER_LX` (`notes/NOTES_2026-10-20.md`).

- **The fragment goes with the row.** `contents-sheet.tsx` calls
  `onGo(section, fragment)` with `ContentsRow.fragment`. `Reading.goToSection`
  and the bridge's `goToSection` and `browse` take it beside the spine index.
- **The page is asked for `<spine href>#<fragment>`.** The href is the spine's
  own spelling, which the Document message already carries. The Contents
  entry's spelling would not do: epub.js's EPUB 3 `navItem` puts a leading `/`
  on it (#125), and `Spine.get` would not find that. `Spine.get` splits the
  target at its first `#` and looks up the part before it.
  `DefaultViewManager.display(section, target)` keeps a target that is not the
  section's own href. It lays the section out, or scrolls to it when it is
  already on the page (where `landBelowBar` keeps the bar's space), then calls
  `moveTo(view.locationOf(target))`. `Contents.locationOf` hands everything
  after the `#` to `getElementById`. So the fragment goes decoded, as
  `fragmentOf` spells it, which is the element's id. A link inside the Document
  makes the same display (#191). A row with no fragment, or a press before the
  Document message, still sends the index. The target is the spine index or the
  spine's own href, never something the list mints, so there is still no third
  currency.
- **A reading that follows the row starts at the fragment.** That is a book
  with no Reading Position yet, or one playing with no sentence yet; Browsing
  is unchanged (ADR 0044, ADR 0063). The reading starts at the first Utterance
  whose first Block is the fragment's anchor (`BlocksMessage.anchors`, #212) or
  a later Block of that section (`firstUtteranceOfSection`'s `from`). A section
  read on to past a page with no text (#86) starts at its top. A fragment the
  page did not find in the section is the top of the section, as before. A
  heading is never welded to the Block before it (`rejoin.ts`), so a chapter's
  first Utterance is its heading's own.
- **The bridge hands a Blocks message's anchors on before its Blocks.** A row
  that waited for its section takes its second step inside `onBlocks`. Before
  the change, the anchors in that same message had not yet arrived there. With
  the old order put back, the "once the file reports" case of
  `test/app/contents-row-fragment.test.ts` lands on Utterance 0, the title page.
  `use-reading.ts` keeps them in `anchorsRef`, because `status.anchors` is a
  render behind.
- **The view is fitted to its document before epub.js locates the fragment.**
  On the simulator, a row to a file laid out for the first time could land far
  above its heading, and stay there. For CHAPTER XXX. at the move,
  `locationOf` gave the heading's true top, 97,383 px. But the new view's frame
  was 74,711 px tall against a document of 119,833, so `scrollBy` stopped at the
  container's end, 73,953, with the heading 23,430 px further down. epub.js's
  own `expand()` fitted the frame 16 ms later and left the scroll where it was.
  All 24 images above the heading were already `complete`, and the document's
  height did not change afterwards. A row to a file already on the page always
  landed, because its frame already fitted. `locateInWholeView` in the page
  program makes `View.prototype.locationOf` call `expand()` first.
  `locationOf` is read only in `DefaultViewManager.display`'s two paths, so
  nothing else moves. The fit can still lag on its own if a document grows
  after the move: an image whose size is known only once it loads. This book
  did not need that, and the page does not re-place a fragment after it lands
  (`notes/NOTES_2026-10-20.md`, `test/renderer/fragment-landing.test.ts`).

## Voices: the locale dimension is missing from half the providers

`VoiceInfo` is `{ id, label, locale }` with `MULTILINGUAL = 'mul'`
(`src/core/providers/types.ts:80-92`).

| Provider          | Voice list                                       | Locale                                              | Lists without a key?      |
| ----------------- | ------------------------------------------------ | --------------------------------------------------- | ------------------------- |
| `openai-official` | 11 hardcoded names (`openai.ts:18-30`)           | none, all `mul`                                     | **No**                    |
| `compatible`      | typed ids → server's `/v1/audio/voices` → the 11 | none, all `mul`                                     | Yes, but needs a base URL |
| `speechify`       | paginated fetch (`speechify.ts:369-386`)         | real, encoded `locale/id` (`:103`)                  | No (`:370`)               |
| `fish`            | up to three merged sources (`fish.ts:635-644`)   | real, from `languages` (`:271-275`)                 | No (`:761`)               |
| `local` (Kokoro)  | server's `/v1/audio/voices`                      | derived from a name prefix (`local/kokoro.ts:9-25`) | Yes, but needs a base URL |

**`openai-official` cannot list voices without a key, and the code's own comment
is misleading about why.** `listVoices` throws only on 401/403 and otherwise
falls through to the hardcoded names (`openai-compatible.ts:285-302`), and the
comment says "OpenAI itself answers 404" — which is true _with_ a valid key.
OpenAI authenticates before it routes. Measured 2026-09-19:

```
GET https://api.openai.com/v1/audio/voices   no Authorization   -> 401
GET https://api.openai.com/v1/audio/voices   invalid key        -> 401
```

So the fallback is unreachable unauthenticated, and the picker must treat
`openai-official` as key-requiring. The two that need no key need a base URL
instead, so the unconfigured reason is not one message but two.

Consequences for the picker: only configured providers appear at all (design
file); the locale level is a one-entry list reading "multilingual" where the
provider has no locale, so the picker's shape does not change per provider; and
voice lists are cached per provider rather than re-fetched per open, because
Speechify paginates and Fish merges up to three sources.

## Rate: expose what the engine already clamps to

`src/playback/rate.ts` sets `MAX_PLAYBACK_RATE = 4` because that is
`WsolaTimeStretcher::MAX_PLAYBACK_RATE` and the audio thread clamps to it, and
`MIN_PLAYBACK_RATE = 0.25` because below that `heardSeconds` turns a rounding
error into a visible offset. The clamp is load-bearing: a rate above 4 reaching
`scaleTimings` would play at 4× while the timings were divided by the larger
number, drifting the highlight by a constantly growing amount.

The stepper exposes **0.50 to 4.00 in steps of 0.05**, holding to repeat. It does
not invent a narrower product limit, because a second limit that disagrees with
`rate.ts` is a second thing to keep true. `READING_RATES` (`src/app/settings.ts:84`,
`[1, 1.5, 2, 2.5, 3]`) is replaced, and `rate.ts`'s comment that "the app's range
is 1.5–3×" is stale in two directions and goes with it.

The floor is the one place the stepper is narrower than the engine: it stops at
0.50 while `MIN_PLAYBACK_RATE` stays 0.25, because a rate restored from a file or
synced from the desktop plugin is clamped by the engine and not by what a button
can reach. That is one limit with two audiences, not two limits.

**The step is walked on an integer grid, in hundredths.** 0.05 is not
representable in binary, so repeated addition accumulates: `1.7 + 0.05` is
`1.7500000000000002`, which no decimal literal denotes, is unequal to the `1.75` a
settings file holds, is displayed with sixteen digits, and is divided into every
Word Timing by `scaleTimings`. So the position is an integer, the arithmetic is on
the integer, and the rate is one division at the end — `n / 100` is a single
correctly-rounded operation on two exactly-representable integers and yields the
identical double to writing the literal. Seventy presses from 0.50 land exactly on
4.00, and every value in between satisfies `Number(v.toFixed(2)) === v`, which is
the test.

## Real Word Timings do not fit inside the audio, and the receiver is what clamps

Measured 2026-09-19 at 23:24, the first time this project's timing arithmetic was
run on timings a server actually produced (notes/NOTES_2026-09-19.md has the
tables). Three sentences per provider through the real `prepareClip`,
`scaleTimings`, `heardSeconds` and `engine.ts`'s `cue()`.

No real timing was out of order, overlapping, zero-length, or past the end of its
text. Two assumptions were wrong anyway:

- **Kokoro-FastAPI's last word ends 0.109–0.156 s past the end of the audio it
  sent**, on every clip, and its first word can start at −0.0068 s. The 19:05
  entry's proposed fix — drop the timing for a full stop, which is not Speakable —
  does not reach it: `core/align.ts` already folds a punctuation-only server word
  into the word before it, so the overrun now lives inside the last real word's
  `end`.
- **Fish Audio is the other way**, ending 0.194–0.281 s early on the same
  sentences, and leaves silences of up to **0.480 s between two timings** at a
  comma where Kokoro leaves none at all.

Neither is corrected in `playback/`. A Provider's number is the measurement, and
clamping one here is the estimate ADR 0005 forbids; `ClipCue` says so at the seam
instead, and the receiver holds its interpolation inside `[0, duration]` and treats
a gap between two timings as "the previous word stays lit". That is right for both
providers, where either provider's own shape would be wrong for the other.

It is also bounded rather than accumulating, which is why it is a caveat and not a
breach of PHILOSOPHY rule 2: `scaleTimings` divides the timing and `heardSeconds`
divides the duration by the *same* clamped rate, so the sign of the comparison
cannot change with the rate — only the magnitude, as `overshoot / rate`. One
measurement at 1.00× settles 1.50× and 3.00×, and the next `ClipCue` at the buffer
boundary re-anchors everything.
