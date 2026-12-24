# OpenReader

A reader that speaks a Document aloud through a
text-to-speech provider the reader's owner chooses and pays for directly, and
that keeps its place in sync across the owner's phones, tablets and their
desktop copy of Zotero-OpenReader.

Everything the app runs on belongs to the owner: the provider is the owner's, the
keys are the owner's, the sync server is the owner's, and the documents stay the
owner's.

## Language

### What is read

**Document**:
One work the owner adds to the Library from a file and reads or listens to. An imported original and the reading copy OpenReader prepares for it belong to the same Document.
_Avoid_: book, attachment, item, file, publication

**Opening Time**:
The wait from choosing to open a Document until the intended page is stable, readable and responds to scrolling.
The intended page holds the saved Reading Position. Without one, it is the last page viewed locally for a PDF when known, otherwise the first page, even if that page is a cover.
_Avoid_: load time, startup time, time to first paint

**Document Id**:
A document's identity, derived from the document's own bytes and metadata
rather than from any library that holds it, so that two devices recognise the
same document without a shared catalogue.
_Avoid_: content id, hash, key, ISBN

**Cover**:
The picture that identifies a Document in the Library and Now Playing.
A PDF's Cover is its first page in file order, even when blank, while other
Documents have a Cover only if they declare one.
_Avoid_: thumbnail, artwork, cover image

**Contents**:
A document's own list of its parts, as rows a reader can open — the volumes and
chapters a book names for itself. A row may name a place that has no text on it.
_Avoid_: table of contents, TOC, navigation, index, outline, chapter list

**Block**:
A run of text the document itself presents as one unit — a paragraph, a
heading, a list item.
_Avoid_: segment, paragraph (as a type name), node

**Body Text**:
The text a document sets most of its characters in: its paragraphs, as against
its headings, notes and small print.
_Avoid_: running text, main text

**Structured Document Text (SDT)**:
Zotero’s representation of a document as ordered passages. It identifies elements such as a paragraph, caption or table and can connect parts of a passage across pages.

**PDF Reading Order**:
The sequence of passages a PDF offers for Reading and Download, including
headings, prose and separately identified table titles. Table cells, figure labels and figure captions are outside this order.
A sentence can continue in another column or on another page.
_Avoid_: Body Text, file order

**PDF Selection Order**:
The sequence of original passages between two selection endpoints on a PDF.
It can include material outside the PDF Reading Order, such as a table or footnote.
_Avoid_: speech order, file order

**Utterance**:
The unit of the document's text that becomes one synthesis request, in practice
one sentence. The unit of caching, of prefetching and of resuming.
_Avoid_: segment, sentence (as a type name), chunk, phrase

**Speakable**:
Said of text containing at least one letter or digit. Text that is not
speakable is never sent to a provider; it becomes silence.
_Avoid_: valid, non-empty, meaningful

### Speech

**Provider**:
A source of synthesized speech, reached over the network: a hosted service, a
server on the owner's own machine, or the operating system's own voices.
_Avoid_: engine, backend, service, vendor, TTS

**Enabled Provider**:
A provider the owner has made available for selection in the player.
_Avoid_: configured provider, in-use provider, default provider

**Model**:
One named system a Provider offers for turning text into speech, distinct from
its Voices: the same Voice can be spoken by different Models.
_Avoid_: voice, speaker, provider, engine

**Voice**:
One named speaker a provider offers. A voice belongs to exactly one provider.
_Avoid_: model, speaker, persona, default voice, document voice

**Language**:
One way of speaking that a Provider offers Voices in: a language and, where
the Provider has it in more than one place or script, which one. The Voice
drawer lists Languages between Provider and Voice.
_Avoid_: locale, dialect, accent, region

**Multilingual**:
The Language listed first in the Voice drawer, holding the voices that speak
whatever language they are given.
_Avoid_: Multiple languages, mul

**Gateway Headers**:
The credential a provider reached at an address of the owner's own needs in
order to get past whatever guards that address. It belongs to one provider, as
a key does, and is never sent to another.
_Avoid_: auth headers, token, proxy headers, custom headers, access token

**Speech Text**:
The form of an utterance's text that is actually sent to a provider to be
spoken. It differs from the utterance's own text only where the owner has asked
for enclosing brackets to be removed; a language hint may travel in front of it
but is not part of it. A provider's word timings are reported in its
coordinates and are turned back into the utterance's before anything is
highlighted.
_Avoid_: stripped text, cleaned text, normalized text, TTS text

**Language Hint**:
A note sent in front of a very short speech text, naming the language its voice
speaks, so that a provider given too few words to judge by does not read them
as another language. It is never spoken, and nothing is highlighted for it.
_Avoid_: cue, prefix, prompt, tag, language tag

**Clip**:
The audio a provider returns for one utterance.
_Avoid_: segment audio, blob, buffer, track

**Offline Narration**:
A document's spoken audio saved on the device for listening inside OpenReader
without a network connection.
_Avoid_: downloaded book, audiobook export, document download

**Download**:
The preparation of one Document's Offline Narration in one Voice and, for Fish
Audio, one Model, in the Document's order. The owner chooses chapters, or
pages for a PDF without usable Contents. Each selected part is waiting its
turn, being written, paused, failed or saved.
_Avoid_: task, job, queue

**Downloaded**:
Said of a selected chapter or page with complete Offline Narration in one
Voice and, for Fish Audio, one Model. Every Utterance has a saved Clip for
the Speech Text the owner's settings produce. A change to sentence boundaries
leaves the part Downloaded until Recheck confirms or removes that status.
An empty, incomplete or deleted part never counts, even when another part
keeps a shared Clip. Each Voice and Fish Audio Model counts separately.
_Avoid_: offline, saved, cached, available offline

**Recheck**:
The app cutting a chapter or page with saved Clips into Utterances again after an
update changed how it cuts them, to see how many of them its saved Clips still
cover. It sends nothing to a Provider and starts no Download.
_Avoid_: revalidation, re-preparation, migration, invalidation

**Sentences at once**:
How many sentences a Download asks one Provider for at the same time, in
reading order across chapter or page boundaries. Chosen per Provider.
_Avoid_: concurrency, parallelism, threads, batch size

**Word Timing**:
Where one spoken word falls inside a clip, and which characters of the
utterance it corresponds to. A clip either comes with them or does not; they
are never estimated or interpolated.
_Avoid_: timestamp, speech mark, boundary, alignment

**Highlight Level**:
How much text is marked as it is spoken: the word, or the whole utterance. A
clip that comes without word timings can only be highlighted at utterance
level.
_Avoid_: granularity, highlight mode

**Natural Pace**:
The speed a voice speaks at when nothing asks it to go faster. Every clip is
synthesized at natural pace; playback speed is applied when the clip is
played, never when it is requested.
_Avoid_: rate, default speed, 1x

**Pause between sentences**:
The silence added after an utterance, on top of whatever silence the voice
leaves at its own end. It is set at natural pace, so it shortens as playback
speeds up. Named as Zotero-OpenReader names it.
_Avoid_: gap, delay, sentence gap, break

**Pause between paragraphs**:
The whole silence added after an utterance when the next one begins a new
block (a paragraph, a heading or a list item), or when the document ends. It
replaces the pause between sentences at that point and is not added to it. Set
at natural pace, like the pause between sentences.
_Avoid_: paragraph gap, extra pause, paragraph delay

**Reading**:
One document being read aloud; there is at most one at a time. It begins with
Play, goes on when the owner leaves the reader while it plays, and ends when the
owner leaves the reader while it is paused, opens another document, or deletes
this one.
_Avoid_: session, playback, now playing

**Sleep Timer**:
The owner's request that the Reading pause by itself, either after a chosen
length of listening or when speech reaches the end of the Contents row it is in.
It belongs to one Reading and pauses it once.
_Avoid_: timer (alone), stop timer, auto-stop, sleep mode

### Keeping place and settings

**Library**:
The documents the owner has opened, listed so that returning to one is a tap.
It holds what the owner put there and nothing else — it is not browsable for
documents the owner does not have, and removing an entry leaves the file alone.
_Avoid_: shelf, catalogue, collection, bookshelf, recents

**Library Search**:
Finding Documents anywhere in the Library by the names the Library shows for
them, rather than by words inside their text.
_Avoid_: file search, full-text search, find in document

**Folder**:
A named place within the Library containing Documents and other Folders. Each
Document and Folder belongs to exactly one parent Folder or to the Library root.
_Avoid_: collection, tag, category, directory

**Share**:
Handing a copy of a Document or one of its illustrations to another app or
person through the phone's own share sheet. A shared Document carries its
Library name and can include the reader’s Saved Highlights and Notes. A shared
illustration contains the whole picture. The Library entry, Reading Position
and Offline Narration stay on the device.
_Avoid_: export, send

**Saved Highlight**:
A passage the reader deliberately marks in a Document to find and read again.
_Avoid_: spoken-word highlight, bookmark

**Note**:
The reader’s own words about a Saved Highlight in a Document.
_Avoid_: excerpt, Debug Note

**Reading Position**:
The sentence in a document the owner returns to, on this device or another.
One per document, held as a Locator and a Text Anchor together, not a list of
places the owner creates.
_Avoid_: bookmark, progress, location, savedPosition

**Reading Progress**:
How far through a Document its saved Reading Position lies, expressed as a
percentage. For a PDF the measure is the text included in the Reading.
It can decrease when the reader returns to an earlier sentence.
_Avoid_: furthest read, completion rate

**Browsing**:
Moving the page to another part of a document without moving the reading,
whether it plays or is paused. A PDF's last page viewed on this device is
distinct from its Reading Position.
_Avoid_: previewing, peeking, jumping, navigating

**Skip**:
Moving the reading back or forward by one sentence, or to the start of a
paragraph, rather than only moving the page as Browsing does. While paused,
the chosen sentence is where Play starts.
_Avoid_: jump, step, seek

**Following**:
The page moving itself so that the line being spoken stays at the line
position — a line at a time, or continuously as the words are spoken. Browsing
interrupts it.
_Avoid_: auto-scroll, tracking, centring, automatic mode

**Line Position**:
How far down the visible page the line being spoken is held while following, as
a share of that page's height. It belongs to the owner rather than to a
document.
_Avoid_: anchor, focus point, centre, offset

**Scrolling**:
How following moves the page: by line, a line at a time, or continuously, as
the words are spoken. It belongs to the owner rather than to a document.
_Avoid_: scroll mode, follow mode, scroll style

**Locator**:
Where a reading position points, in the document's own format: for an EPUB,
the paragraph its sentence is in. A paragraph, never a sentence.
_Avoid_: CFI (as a type name), path, selector, pointer

**Text Anchor**:
The quotation half of a reading position: its sentence, with a little of the
text either side of it, by which the place is found again and a locator is
checked.
_Avoid_: quote, snippet, excerpt, context

**Stamp**:
The wall-clock time something was last written, together with the Device Name
of whoever wrote it, used to decide which of two copies wins. A Library entry
and its Reading Position carry separate stamps: one orders the Library by
recency, and the other tells how new the position is.
_Avoid_: timestamp, ts, version, clock

**Device Name**:
The readable name a device signs its stamps with, so that a position can be
told to have come from the desktop or from a phone. Made once by the device
itself and never chosen or changed by the owner: a phone's names its kind and
ends in a few random characters.
_Avoid_: machine id, device id, host name

**Appearance**:
The owner's Highlight Colours for every Document and, for text that reflows,
the font, Font Size, Line Spacing, Margins, indents and Text Alignment.
The font starts out following the Document's choice. The font and Font
Size also apply to the selection and result of a Word Lookup or Text
Translation. Buttons and labels keep the app's type.
_Avoid_: theme, style, typography, display settings, font settings

**Font Size**:
The size the owner chooses for Body Text in every Document that reflows.
Magnifying a fixed page changes how large the whole page looks.
_Avoid_: scale, zoom, text size, percentage

**Line Spacing**:
The height of a line of reflowable prose, including a figure caption,
expressed as a multiple of the text's own font size or taken from the
Document's typesetting.
_Avoid_: paragraph spacing, leading

**Margins**:
The owner's chosen share of the available reading window's width left empty
on each side of reflowable Body Text, equal on both sides. A document's
internal indents, such as those on quotations and lists, come on top when Remove book indents is off.
_Avoid_: padding, gutter, side space, inset, page margin

**Remove book indents**:
An Appearance choice for reflowable text on this device that brings indented
content out to the reader’s Margins and uses space between paragraphs to
mark where the next one begins. Nested lists keep a small step between levels.
_Avoid_: zero margins, flatten pages

**Text Alignment**:
The owner's choice of setting reflowable Body Text flush with both Margins
or with the left one only. Text a Document centres or sets to the right
keeps the place the Document gave it.
_Avoid_: alignment (on its own), justification, text-align, paragraph alignment

**Highlight Colours**:
The colour and opacity the sentence being read and the word being spoken are
marked in. Part of Appearance, and the same under either theme.
_Avoid_: highlight style, highlight theme, highlight scheme

**App Colour**:
The colour of a check, a link or an action, wherever the phone would use its
own blue. It is the spoken word's highlight colour, made only as much darker or
lighter as it must be to be read.
_Avoid_: accent, system colour, tint, amber

**Theme**:
The owner's choice of light or dark for the app and reflowable pages,
following the phone's setting by default. PDF pages retain their original
colours and Highlight Colours stay the same under either Theme.
_Avoid_: appearance, dark mode, night mode, colour scheme, skin

**Shared Settings**:
The settings all of the owner's devices agree on, merged setting by setting so
that two devices changing different settings both keep their change.
_Avoid_: sync settings, global settings, preferences

**Settings Backup**:
One device's complete settings, written for that device alone and never
merged. Restoring one replaces settings rather than combining them.
_Avoid_: snapshot, export, sync

**Zotero-OpenReader**:
OpenReader's desktop counterpart: a Zotero plugin by the same author that reads
documents aloud and shares the sync folder with the app. Inside Zotero it is
called OpenReader too.
_Avoid_: Zotero-TTS (its former name), the plugin, desktop plugin, OpenReader
(for it)

**Sync Folder**:
The folder on the owner's own WebDAV server that holds shared settings and
the positions file. Shared with Zotero-OpenReader, which reads and writes the
same files.
_Avoid_: remote, cloud, server, bucket

**Positions File**:
The shared file in the sync folder, `openreader-positions.json`, that holds every
device's reading positions by document id, written by the phones and by
Zotero-OpenReader alike.
_Avoid_: sync file, remote library, catalogue, documents file

### Looking up and translating

**Word Lookup**:
Finding a dictionary's meanings for a selected word in a document, in the
language direction the owner chooses.
_Avoid_: translation (for dictionary definitions), synthesis

**Text Translation**:
Rendering a selected passage of a document in another language.
_Avoid_: word lookup, speech text

**Preferred Lookup Mode**:
The owner's explicit choice between Word Lookup and Text Translation, distinct
from the kind of result a selection calls for automatically.
_Avoid_: last-used mode, automatic mode

**Translation Service**:
A source of text translations, separate from a provider of synthesized speech.
_Avoid_: provider, voice, dictionary

**Pronunciation**:
A dictionary's spoken example of a word, separate from the document's narration.
_Avoid_: clip, voice, offline narration

### On the screen

**Drawer**:
A temporary surface over what the owner was looking at, holding the choices
or the list that belong to it. It rises from the bottom of the current app
window to the Drawer Height. On a touchscreen it can be pushed up for more
room and dragged down to close. At its opening height, what it does not
cover stays in view and in use.
_Avoid_: sheet, bottom sheet, modal, popup, panel

**Drawer Height**:
How much space a Drawer takes when it opens: a share of the current app
window's height. The same choice for every Drawer, and the owner's.
_Avoid_: sheet height, detent, drawer size

**Player**:
The Reading's controls, floating over the bottom of the page in the reader: the
voice, the transport, the contents, the speed, the Tap Lock and the Sleep
Timer. Collapsed, it is down to the Reading Button.
_Avoid_: control bar, toolbar, mini player, transport bar

**Reading Button**:
The round button that stands for the Reading: in the reader, what is left of
the Player when it is collapsed, and in the Library, the way back to the
document being read. It shows whether the Reading is playing, and a press
brings its controls back; it never plays or pauses.
_Avoid_: play button, mini player, floating button, now playing

**Tap Lock**:
The Player switch that protects the sentence being read or queued for the next
Play from a tap on body text. While it is on, the reader can browse, open
illustrations, follow text links, open Saved Highlights and long-press text for
highlighting or lookup. It lasts for the current visit to the reader, including
time spent with the screen locked or the app in the background.
_Avoid_: lock (alone), page lock, touch lock, screen lock

**Double-tap to choose a sentence**:
A touchscreen preference for choosing where to read from with two quick taps
on the same sentence in a Document.
_Avoid_: Tap Lock, double-tap lock

**Live Activity**:
The phone's own display of the Downloads going on while the app is not in
front, one for all of them, on the Lock Screen and in the Dynamic Island. The
phone draws it; it is not a notification, and OpenReader sends none.
_Avoid_: banner, notification, progress bar, island

**Now Playing**:
The phone's own display of the Reading outside the app: on the Lock Screen, in
the Dynamic Island and in Control Centre. The phone draws it from what the app
tells it.
_Avoid_: lock screen (for the whole of it), media controls, island

### The app on the owner's devices

**Consent**:
The owner's yes to one service receiving text from the app: a Provider
receiving a Document's text to speak it, or a dictionary or Translation Service
receiving a selection. Each service is asked about once, the first time it would
receive any, and the yes is kept on that device only. A server at an address the
owner typed is a service of its own.
_Avoid_: permission, approval, opt-in, agreement, privacy prompt

### Paying for speech

**Trial**:
Thirty days in which the App Store copy speaks without the Unlock, begun by the
owner the first time they ask it to speak. One per Apple Account; it never
begins again.
_Avoid_: free period, demo, evaluation, free version

**Unlock**:
The one-time purchase that keeps the App Store copy speaking for good: playing
a Reading, and making or playing Offline Narration. Opening, Browsing, Word
Lookup, Text Translation and sync are free without it. Narration saved during the Trial
stays on the device but does not play until it is bought.
_Avoid_: pro, premium, full version, licence, subscription

### The author's side

**Author**:
The person who made OpenReader and answers its email: Xujia Liu. Whoever reads
with the app is its owner; the author is one of them.
_Avoid_: developer, maintainer, creator; for whoever wrote a Document, say "the
document's author"

**Version**:
The three numbers the App Store knows a release by, such as 1.0.0. Only the
author changes it; uploads, submissions and new features leave it as it is.
_Avoid_: release (for the number), marketing version, `v1.0.0`

**Upload Set**:
The three copies prepared together for one publication, in order: the App Store
copy, the free TestFlight Beta, and the author's own copy with Debug Mode.
_Avoid_: pair, three versions, release (for the set)

**Build Number**:
The number of one upload to App Store Connect, shown in brackets after the
Version: 1.0.0 (5). Numbers rise across all Versions, and no number is used
twice. A Beta shows the number of the upload it leads to.
_Avoid_: build (alone), upload number

**Beta**:
One app change since the last complete Upload Set, counted from 1 again after
that set and shown after the Build Number as `-betaN`. An uploaded build
has none, although TestFlight calls every upload a beta.
_Avoid_: beta build, pre-release; "TestFlight beta" names the TestFlight Beta

**TestFlight Beta**:
The free, full-featured test copies of OpenReader available through the
author's public TestFlight link, without a Trial or Unlock. A newcomer gets
the newest build the author has put in it and Apple has passed, which is not
always the last upload.
_Avoid_: external testing, public beta, beta (alone: that is a Beta)

**Debug Mode**:
What a copy of the app on the author's own devices has and the App Store copy
never has: it keeps a Debug Log, and the line in Settings that names its
Version ends in `-debug`, as in 1.0.0 (12)-beta1-debug.
_Avoid_: debug build, diagnostic build, dev build, debug configuration, logging mode

**Debug Log**:
The record a build with Debug Mode keeps on the device of what the app did and
of the Debug Notes the author wrote, read back from the Mac after the author
reports a fault. It never holds a credential.
_Avoid_: log file, trace, diagnostics, crash log

**Debug Note**:
A few words the author writes, in a build with Debug Mode, about a fault at the
moment he meets it, kept in the Debug Log with that moment's time.
_Avoid_: bug report, comment, marker, bookmark, annotation, timestamp

**Demo App**:
A second OpenReader on the author's iPhone, installed beside his own under another
identity and starting empty, so a recording for App Review touches none of his
documents, settings or keys. The line in Settings that names its Version ends in
`-demo`, as in 1.0.0 (5)-beta5-demo.
_Avoid_: demo version, demo build, test app, second app
