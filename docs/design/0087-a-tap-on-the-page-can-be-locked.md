# A tap on the page can be locked

_The engineering half of this decision is
[ADR 0087](../adr/0087-the-tap-lock-is-one-flag-in-the-page.md). Issues #325
and #336. It extends the rules for choosing a sentence and following a link in
[decision 0020](0020-the-player-and-knowing-where-you-are.md)._

## What changed

The player's top row has a padlock, just right of the A that says whether the
page is following the reading. Open and drawn like the player's other buttons,
it changes nothing. One tap closes it and draws it in the colour of the app's
checks, the colour the owner chose for the spoken word; the next tap opens it
again. Nothing asks for confirmation.

The closed padlock protects the sentence being read. A thumb brushing the text
while the book is playing leaves the voice on its sentence. While paused, the
same tap leaves the next Play at the sentence already chosen. This also applies
with the player folded away. A double tap cannot override the padlock.

With the Player open, the reader can still browse the book while listening.
A tap on a text link follows it. A tap on an illustration opens the picture, including when the
picture is itself a link. A tap on a Saved Highlight opens the passage or its
Note. A long press still selects text for highlighting, word lookup or
translation. These actions have their usual effect with the padlock closed.

These taps and long presses also work when the locked Player is folded away.
Under [issue #590](https://github.com/xujialiu/OpenReader/issues/590), vertical
swipes on the page follow [the same rule](0050-the-page-follows-the-line-being-spoken.md#looking-away-while-listening)
with Tap Lock on or off. With the Player collapsed, a vertical swipe moves
the page only while speech is stopped. A reader can protect
the next sentence from a stray tap and still look ahead in silence.

Closing a picture during speech brings the page back to the sentence being read.
[Full-screen illustrations](0095-full-screen-illustrations.md) describes the gestures.

The lock is for one visit to the book. It stays closed while the owner stays
in the reader, with the screen locked or the app in the background in between,
and it opens again by itself when the owner goes back to the library, even
with the book still being read aloud, when another book is opened, and
whenever the app starts again. It is never sent to the owner's other devices.

## Who it is for

The owner listens with the phone in hand, in bed or on the move. A tap on the
words is how the reading is pointed at a sentence, and a stray tap is
indistinguishable from a meant one: the voice jumps to wherever a thumb
brushed, and the sentence that was being read has to be found again by hand.
Paused, a stray tap silently changes where Play will start. Decision 0020 made
the blank space between paragraphs do nothing for this reason; the lock does
the same for the words, when the owner says so.

## What it costs

- **The player changed shape to make room.** The padlock and the sleep timer's
  moon ([decision 0088](0088-the-reading-can-pause-by-itself.md)) first had a
  row of their own at the bottom of the player, and the player grew by about a
  line and a half of the book. The owner found it covered too much, and its
  bottom row sat in the phone's rounded corners, just above the home bar,
  where a thumb reaching for the lock could brush the bar instead. So the
  player is now a card, after the owner's other reading app, Speechify: a
  little in from the sides of the screen, rounded at every corner, and lifted
  clear of the home bar, with the page showing around it. The padlock sits
  beside the A and the moon beside the arrow that folds the player away, so
  the card has two rows instead of three. On the owner's phone the open
  player and the strip under it take less of the page than the player did
  before either button existed.
- **The voice's name has less room.** Between the two pairs of buttons it has
  room for about twenty letters on the narrower phones; a longer name goes on
  to a second line and the card grows by that line. At the largest text sizes
  the name has a row of its own, as it already did.
- **A strip of the page shows under the card.** Part of a line of the book
  can be seen in the gap between the card and the home bar. No sentence is
  read there: the line being spoken is held above the card.
- **With the player folded away, tapping body text gives no feedback about
  the lock.** The round button left on the page shows only whether the book is
  being read. To see the lock, the owner opens the player.
- **Locked, the only way to point the reading at a sentence is the player**:
  the sentence and paragraph buttons, and the contents.
- **The lock has to be closed again for each listen.** Going back to the
  library, even for a moment while the book reads on, opens it. So does the
  phone ending the app in the background while nothing is being read: the
  app cannot tell that from the owner closing it, and coming back is a new
  start. While the book is being read the phone keeps the app running, so a
  night of listening with the screen locked keeps the lock.

## Turned down

- **Locking the whole page** would prevent a reader from looking up a word
  while listening or looking ahead while paused. Tap Lock protects the
  sentence from a stray tap. Folding the Player away during speech already
  guards against an accidental swipe.
- **Blocking links under the lock**, as the first version did, prevented a
  listener from following a reference while the voice carried on. Protecting
  the spoken sentence leaves room to explore another passage.
- **A mark on the folded player's round button, or a flash where a locked tap
  lands.** The lock is said once, by the padlock. The round button says one
  thing, whether the book is being read, and a flash would be a second way of
  saying what the padlock already says.
- **A row of its own at the bottom of the player**, the first version. It made
  the player a line and a half taller, and it put the padlock and the moon in
  the screen's rounded corners beside the home bar. Making that row shorter
  and lower only moved the buttons further into the corner and closer to the
  bar.
- **The player across the full width, down to the bottom of the screen**, as
  it was. It is what let its buttons reach the home bar. As a card it keeps
  every button clear of it.
- **Keeping the lock closed until the owner opens it**, across books and
  after the app is closed, as it first was. A lock closed one night was still
  closed when the owner opened another book days later; tapping its words
  did nothing, with nothing to say why, and the book looked broken (#336).
  The padlock is in plain sight only while the player is open, and nobody
  looks for a lock they do not remember closing.
- **Opening the lock when the screen locks or the app goes to the
  background.** Listening in bed, the owner locks the screen and wakes it
  again in the middle of the same listen; opening the lock there would bring
  back the stray taps it exists to stop.
- **Saying so when a locked tap lands**, now that the lock is easier to
  forget. Opening it again on leaving the book means it is never left over
  from another day, and the padlock still says it once.
