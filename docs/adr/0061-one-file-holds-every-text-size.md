---
status: accepted
---

# One file holds every text size: the phone's styles, without their leading

_The product argument is [design 0061](../design/0061-the-apps-words-are-set-in-the-phones-text-styles.md).
Issue #99. The lookup drawer's selected text and result are to follow
Appearance instead (#98)._

## What was done

- `src/app/text-styles.ts` exports `TEXT` and `TEXT_EMPHASIZED`: for each of
  `title2`, `title3`, `headline`, `body`, `callout`, `subhead`, `footnote` and
  `caption1`, an object with `fontSize` and `fontWeight` and nothing else.
  Styles spread one and add colour and layout:
  `{ ...TEXT.body, color: INK.text }`. Text that changes weight and nothing
  else when it is chosen takes the weight alone,
  `fontWeight: TEXT_EMPHASIZED.body.fontWeight`.
- Every file in `src/app` refers to it. `SETTINGS.fontSize` (17) in
  `controls.tsx` and `TITLE_SIZE` (17) in `reader-title.tsx` are gone. The
  native-stack bars get `headerTitleStyle: { ...barTitle(fontScale), color }`
  in `shell.tsx` (#100): the phone still draws the title, handed Headline's
  weight and a size that follows the text size as its own bar titles do
  (`fontScale` from `useWindowDimensions`, so a change of text size while the
  app runs reaches it). `barTitle` is `round(17 × fontScale)` with `fontScale`
  held between 1 and 1.235: the phone's own About title measured 17 pt at
  `large` and below, 19 at `extra-large`, 21 at `extra-extra-large` and above
  (notes, 2026-09-30 12:05). Whole points, because react-native-screens 4.26.2
  takes `titleFontSize` as `Int32` and drew 20.995 at 20 (12:15). Before #100
  the app passed only the colour, and react-native-screens then fixed the title
  at `boldSystemFontOfSize:17` whatever the text size (11:53).
- `test/app/text-styles.test.ts` reads every `.ts`/`.tsx` in `src/app` except
  `text-styles.ts` and fails on `fontSize:` or `lineHeight:` anywhere, and on
  `fontWeight:` not followed by `TEXT.` or `TEXT_EMPHASIZED.`
  (`/\b(fontSize|lineHeight)\s*:|\bfontWeight\s*:(?!\s*TEXT(_EMPHASIZED)?\.)/g`).
  The negative lookahead has to follow the colon directly: written after
  `:\s*`, the `\s*` backtracks to zero and the lookahead sees the space. It pins
  the values of `headline`, `body`, `subhead`, `footnote`, `caption1` and
  `title2` emphasized, that no style carries `lineHeight`, and the bars'
  `headerTitleStyle`, and `barTitle` at every text size's multiplier.
- The renderer's page CSS is not covered: its sizes are Appearance's.

## The numbers, and where they come from

Apple's Human Interface Guidelines, Typography, table "iOS, iPadOS Dynamic Type
sizes", tab "Large (default)", read on 2026-09-30 from
`https://developer.apple.com/tutorials/data/design/human-interface-guidelines/typography.json`
(the HTML page is rendered by JavaScript; the JSON behind it has the tables):

| Style | Weight | Size | Leading | Emphasized |
| --- | --- | --- | --- | --- |
| Large Title | Regular | 34 | 41 | Bold |
| Title 1 | Regular | 28 | 34 | Bold |
| Title 2 | Regular | 22 | 28 | Bold |
| Title 3 | Regular | 20 | 25 | Semibold |
| Headline | Semibold | 17 | 22 | Semibold |
| Body | Regular | 17 | 22 | Semibold |
| Callout | Regular | 16 | 21 | Semibold |
| Subhead | Regular | 15 | 20 | Semibold |
| Footnote | Regular | 13 | 18 | Semibold |
| Caption 1 | Regular | 12 | 16 | Semibold |
| Caption 2 | Regular | 11 | 13 | Semibold |

`text-styles.ts` keeps the eight the app uses, as React Native weights (Regular
`'400'`, Semibold `'600'`, Bold `'700'`).

## Why no leading

The trial (`0.0.2-beta65`) set each style's `lineHeight` to the table's leading.
The phone does not draw its own text on it. The pixel measurement of iOS 27.0's
own Settings (notes, 2026-09-23 17:18) found "a footer is 13 pt on a 16 pt line
(lines 48 px apart)", where the table says Footnote 18. SF Pro's own line
height at 13 pt is about 15.5 (ascender 0.952 plus descender 0.241 of the size).
A `Text` with no `lineHeight` gets the font's own through TextKit, as a
`UILabel` does, so `text-styles.ts` sets none (`0.0.2-beta66`). Whether the
phone rounds 15.5 up to 16 for a `UILabel`, and what its multi-line Body lists
measure, has not been measured.

The settings group title had `lineHeight: 22` with `marginBottom: 6`, fitted to
the phone's "7 pt above its card, ink to card". With the font's own line height
(about 20.3 at 17 pt) the title's box is about 1.7 pt shorter; the distance to
the card was not measured again.

## The mapping

| Text | Before | Style |
| --- | --- | --- |
| Drawer titles (`sheet.tsx`), bar titles, the reader's title | 18/700; the phone's; 17/600 | `headline` |
| Library row name (`DocumentRow`) | 17/500/23 | `callout` emphasized (16/600); `headline` in the first two builds, which the owner found large in the list on the phone (beta68) |
| Settings group title | 17/600/22 | `headline` |
| Speed in the bubble (`player.tsx` `rate`) | 17/600 | `headline` |
| Download's main button | 16/600 | `headline` |
| Contents headings | 16/700 | `headline` |
| Settings rows, values, fields, text rows, actions | 17 | `body` |
| Drawer rows: actions, Appearance, Fonts, Download chapters, Contents, Voice names; Rename's field | 15–17 | `body` (chosen/current/parents: emphasized weight) |
| Lookup: definition (until #98), Play, Retry, Copy | 17/25; 16 | `body` |
| Header text button (`HeaderButton` without an icon; no caller uses it) | 16/600 | `body` |
| Settings row note, waiting text, lookup errors and phonetic, Download's voice line and links, Voice chips | 14–15 | `subhead` (chosen chip: emphasized) |
| Player: speed on its button; voice name | 15/600; 14/500 | `subhead` emphasized; `subhead` |
| Lookup: Dictionary/Translation | 14/600 | `subhead` emphasized |
| `Note`, Library progress, settings footers, General's link, Download's secondary lines and errors, lookup source | 13 (lines 16–19) | `footnote` |
| Player: A/M letter | 13/500 | `footnote` emphasized |
| Player notes | 12/17 | `caption1` |
| Library empty title / sentence | 20/700; 15/22 | `title3` emphasized; `subhead` |
| Lookup: the selected text (until #98) | 22/600 | `title2` emphasized |

## Not measured

- React Native scales every `fontSize` by one multiplier for the phone's text
  size (`allowFontScaling`), where iOS scales each text style by its own amount.
  At the default size the two agree; above it they do not, by amounts not
  measured here.
- The titles above pages are the exception: they follow the phone's own rule,
  measured (`barTitle`, above).
- The original `accessibility-extra-extra-extra-large` (3.571×) player overflow
  (speed `1 !`, clipped A/M; notes, 2026-09-30 12:15) is addressed by the
  layout work below; final physical-device acceptance remains the owner's.

## Content-sized rows and a reflowing player (#62, #114, #101, #102)

`RowWords` shares the settings/menu/navigation label and value layout. Yoga
wraps the value below the label when they do not fit together; either can wrap
in full at the available width. Accessories occupy their own column. There is
no character-count heuristic, font-size cap or list-only ellipsis.

`ChoiceMenu` measures its noninteractive label in ordinary React Native layout,
then gives that height to its absolutely overlaid native Host. The measurement
copy has no accessibility elements or touch handling; the menu is the one
accessible button. This costs a second, invisible rendering of a pure label,
so children must remain noninteractive and free of side effects. It avoids a
circular measurement: the previous RNHostView filled a fixed-height SwiftUI
parent, so measuring inside it would measure the imposed height. A fontScale
change remounts the label's layout boundary, not the screen or reading state.
The same boundary serves General, Translation and drawer menu rows.

The exact SDK 57 [Host](https://docs.expo.dev/versions/v57.0.0/sdk/ui/swift-ui/host.md)
and [RNHostView](https://docs.expo.dev/versions/v57.0.0/sdk/ui/swift-ui/rnhostview.md)
document content sizing, but qualify it by intrinsic sizes and parent proposals.
This change does not assume that making both hosts match contents resolves a
full-width label's size.

`playerLayout` grows the speed target with fontScale and keeps the compact
transport's two ends equal. When those ends and the five transport controls
cannot fit, Contents and speed take another row. The Voice now moves only
when its own head is crowded, independently of the transport (#348, below).
A/M sizes to its letters. The Player grows with its content and never
scrolls as a whole; past the navigation bar only its notes scroll (#312,
below). Only the player's content boundary remounts on a text-size change; the
Reading and document remain mounted. The player remains an absolute overlay.

On 2026-10-02, iPhone 17 / iOS 27.0 simulator: the pre-change General screenshot
failed the visible-text check for `Pause between paragraphs` at XXL. After the
change the whole label and `2000 ms` were visible, and the menu's ten values
remained accessible in order and selectable by touch. At maximum accessibility
size the speed's full `1.50×` and A were visible, with a full-width Voice row.
Screenshots and OCR are simulator evidence, not proof of physical rendering.
`test/manual-test/settings/dynamic-type.md` separates those checks from the
owner's final acceptance.

The #102 Library failure was not reproduced in the initial foreground or
background/re-entry check. The current shared LibraryRow already uses
`useWindowDimensions().fontScale` to update its height (introduced by #121).
No speculative Library layout change is made; live transitions and progress
visibility remain required regression and owner-acceptance checks.

### The Player grows rather than scrolls (#312)

Until #312 the whole open Player sat in one `ScrollView` with `maxHeight` 75 %
of the window, meant to scroll only once its content passed that. It set no
`alwaysBounceVertical`, and React Native 0.86.3 defaults it to `!horizontal`
(`ScrollView.js`), i.e. `true` for a vertical one, which on iOS bounces even
when the content is smaller than the frame. So at every size a drag on the
Player slid its controls up inside the panel and they sprang back. Measured on
an iPhone 17 (iOS 26.5) with `test/manual-test/player-and-reading-held/player-drag.py`:
a 200-point drag moved Play -44.7 to -53.7 pt mid-drag, with or without a note;
`alwaysBounceVertical={false}` alone took it to 0.0 pt.

The owner then chose no scrolling at all, rather than bouncing only past 75 %:

- The open Player is laid out at the bottom of a `box-none` room that runs from
  the navigation bar's bottom (`barHeight`, the bar is always shown while the
  Player is open, #67) to the bottom of the reader's box. It has `flexShrink: 1`
  and grows with its content up to that room; the part of the room it does not
  cover is still the page.
- In ordinary iPhone landscape (#758), the Document uses the full height.
  The Player room starts below the two floating Reader buttons, 48 points
  below the safe top. This leaves the first line of a long message within
  reach. The top reservation sent to the renderer remains zero.
- Notes are the only scroll view, `alwaysBounceVertical={false}`, `flexGrow: 0`,
  `flexShrink: 1`: they give way first and scroll only when the room is full.
  The controls (`flexShrink: 0`) are never inside a scroll view.
- At `accessibility-extra-extra-extra-large` a 210-character note fills the
  room: the Player's top meets the bar, the note is cut off and scrolls, and a
  drag on the head row or the transport moves nothing (0 changed pixel rows).
- `test/app/player-drag.test.ts` pins that shape; it cannot see the native
  bounce, which only the device script measures.

A Player that may reach the bar can cover the whole page while a note is shown,
and a Player with a note does not collapse (#67). The 75 % cap had the same
kind of cost, smaller.

### Six gaps of at least 3 points (#218; historical dimensions)

`playerLayout` keeps the transport on one row while its seven controls fit
with six gaps of at least 3 points between them:
`width − 24 ≥ 2 × endWidth + 4 × 44 + 52 + 6 × 3`. Until #218 it asked for
4 points. At the default text size the controls take 2 × 58 + 4 × 44 + 52 =
344 points, so 4-point gaps put the line at 392 points. A 390-point phone
(iPhone 12, 12 Pro, 13, 13 Pro, 14 and 16e) has 366 points inside the
Player's padding, gaps of 3.67, and was given the split Player: the Voice on
a row of its own, and Contents and the speed on another below the transport.
That is four rows where 393 and 402 points have two, and by the style sheet's
heights (two 44-point rows, two 6-point gaps) 100 points taller than the
134.67-point Player ADR 0050 measured.

With 3 points, every width from 386 points up keeps two rows at the default
size. A 375-point phone (SE, 12 mini, 13 mini) has 351 points, gaps of 1.17,
and keeps the split Player at every size. At larger sizes the same rule
leaves a few more widths on one row, each with gaps of at least 3 points: 402
at xLarge (fontScale 1.118), 414 at xxLarge (1.235), 428 and 430 at xxxLarge
(1.353). The 44-point targets and the 58-point ends do not shrink; only the
space between them does. `test/app/player-layout.test.ts` pins 390 on one row
and 375 split at fontScale 1, and checks the 3-point gaps across its sweep of
widths and sizes.

### A transport shortage does not spend two rows (#348)

The current floating card has 12-point side clearance, 8-point horizontal padding and 52-point transport ends at ordinary text size. Previously recorded Duo outer geometry is a 466-point window minus an 84-point side inset: 382 usable points, a 358-point card and 342 nominal content points before its borders. Seven targets and six 3-point gaps need 350. The single transport-fit predicate therefore moved both Voice and Contents/speed into their own rows, matching the reported four-row shape. This arithmetic is not a fresh paired measurement of the supplied screenshot.

`cardWidth` starts with the existing clearance and 600-point cap. Only if widening can recover the compact transport does it return the smallest whole-point width that fits the targets, six 3-point gaps, padding and both native hairline borders. Clearance never drops below 6 points per usable side, and the cap never grows. If even that cannot recover the row, the usual clearance stays. With half-point borders the 382-point usable case becomes a 367-point card, leaving 7.5 points per side and 350 actual content points. A 390-point phone also stays compact after border accounting; already-roomy windows retain their card geometry. No Document or system-safe-area width is borrowed.

`splitTransport` controls only Contents/speed. `splitVoice` independently reserves equal head sides, two 4-point gaps and at least one scaled transport-end width for the Voice label. The full label still wraps and follows system text scaling. Thus an ordinary 375-point usable window keeps Voice in the head and uses three structural rows; at maximum accessibility scale on the Duo outer width the Voice still receives its own row. Head sides may themselves wrap in extremely narrow accessibility layouts instead of overlapping. These are content-sized arrangements, not promises of exactly two, three or four rendered text lines.

`Player` passes the same current border width into card selection and row fitting. Its measured `onHeight` and `onOpenHeight` callbacks remain the renderer's occlusion and Line Position inputs; no estimated height, remount of the Reading or change to Font Size/Margins is introduced. Tests include the previously omitted standalone Voice row, exact compact boundaries, cap/clearance/target/gap invariants, independent head/transport choices, side switches, long-label scaling and measured-height callback propagation. React Native/SwiftUI layout and supplied height events are explicit host doubles. Separate native evidence for `1.0.4 (30)-beta16-debug` measures the folded card at `(7.66667, 555.333, 367, 102.667)` versus baseline `(12, 471.333, 358, 186.667)`, both ending at 658 in the same 678-point window. Occupied bands are therefore 122.667 versus 206.667: 84 points recovered. Earlier estimates of 136/220 are withdrawn in the engineering log. The actual 3x hairline is 0.333, not the host double's 0.5. These scoped Duo measurements do not establish every device/interaction gate.

### The speed trigger must fill its real touch area (#348)

The candidate speed AX rectangle is 52 by 42.333, although `rateHeight` and its RN Host reserve at least 44 points. Fine real-tap probes distinguish that visible rectangle from the activation region: repeated non-opening points 43.667 points apart bracket an inside opening control, excluding a contiguous 44-point vertical activation region at the button's centre. Exact equality between AX and the hit area is not claimed. Baseline AX height 38 alone does not prove the old hit boundary or establish regression attribution.

Completing the actual 44-point target is part of this repair, without changing typography, transport widths, card height or native popover behavior. Both observed trigger bottoms end at 644, the 678-point window's bottom safe edge after its 34-point inset, while the Player has already placed its own card clear of the home bar. `SpeedBubble` now gives its fixed Host `ignoreSafeArea="container"`, as the existing Sleep Timer Host does, to avoid a second container inset; keyboard safe-area behavior remains unchanged. The correction changes no rate/row/card size or popover placement policy. The real minimum-region regression fails on unchanged beta16 with three assertions (42.333-point AX height and two failed in-region edge taps, despite a successful centre control). Native beta17 verification on the same signed shell restores the AX/target frame to 52 by 44 without changing the card's 367 by 102.667 rectangle or its 122.667-point occupied band. The identical minimum-region test that failed on beta16 passes with real centre, top and bottom taps: y623.667, y602.0 and y645.333 all open the native popover. The lower successful point is beyond the former y644 safe edge. Only the Host opt-out changes; the source/native result confirms duplicate container-safe-area avoidance, not insufficient transport spacing. A passing Host-prop guard alone would not have established that.

The focused Duo minimum-region run reports one test/zero failures in 15.880 seconds; two-row geometry, speed adjustment and collapse/show report three/zero in 24.421 seconds. A separate iPad Air / iOS 26.5 run completes the retained gate: six/zero in 58.052 seconds, covering ordinary geometry, Contents/Voice/speed access, collapse/show and the same real 44-point target. The largest accessibility layout is observed with the complete two-line Voice in the head and Contents/speed on their own row. Invoking the ordinary two-row helper there produces three assertions by design mismatch; that failed run is retained, not described as an application failure or passed test. Restoring ordinary text passes its geometry check again (one/zero, 7.652 seconds).

Final native Settings navigation verifies `Version 1.0.4 (30)-beta17-debug` (one/zero, 7.223 seconds); the Reader is explicitly reopened before the final speed check (one/zero, 12.018 seconds). The final clean screenshot and paused/no-notes state are retained, with the parent-worktree Metro serving the delivery. All XCTest counts above agree with completed Passed summaries. Automation/phase failures remain in the engineering log, including an unreadable opening-leg native sample; the following measured inner-to-outer leg passes in the same process. Prior complete beta16 fold evidence is not relabelled as a wholly passing beta17 driver run. The supervisor's 45-minute deadline interrupted later record-writing, not those completed native checks. No physical-Duo, Mac, 390-point native or playing-audio certification follows from this scoped verification.
