# Font Size against Documents that set their own sizes (#17)

Font Size is the size of every Document's body text (ADR 0030). The short fixture and 仙逆 set no body text size of their own, so they cannot show the difference between that and the old root percentage. `sized-fixtures.ts` writes two Documents that can, each with a first chapter of more than 2,000 non-space characters, so it is decided on its first page (`CHARACTERS_TO_DECIDE`):

```sh
npx tsx test/manual-test/fixtures/sized-fixtures.ts /tmp/openreader-sized-fixtures
```

- `Sized Fixture Rem`: `html { font-size: 62.5% }` with the paragraphs at `1.6rem`, so the body text is 16px, and its own `body { -webkit-text-size-adjust: 100% }`.
- `Sized Fixture Small`: `body { font-size: 12px }`.

Both have an `x-small` badge in each heading and a `12px` note.

To put them on a simulator without the picker, copy them into the app's `Documents/Inbox/` (`xcrun simctl get_app_container SIMULATOR_UDID top.xujialiu.openreader data`) and write the walkthrough harness's `{"seq":N,"do":"add","file":"Sized Fixture Rem.epub"}` to `Documents/harness.json`, with a new `seq` for every command. The Library entry is named after the file. `{"do":"shut"}` and then `{"do":"open","id":"sha256:…"}` open one. A `{"do":"js","code":"return …"}` answer arrives in the Metro log as its own line, `HX PROBE …` (#113).

Read these in each section document: `getComputedStyle(…).fontSize` of `p`, `h1`, `.badge` and `.note`, and `getPropertyValue('-webkit-text-size-adjust')` of the root. `{"do":"settings","patch":{"appearance":{"font":null,"size":20}}}` changes the size through the same `setSettings` the sheet calls. The expected values are in `notes/NOTES_2026-09-21.md` (11:31). The Rem fixture's body text lands on the chosen size, with its heading, badge and note in proportion. The Small fixture's is 12px, and it reads 133.33% at 16. The first open of Small is shown at 12px until its first chapter has been counted, then redrawn once at 16. Each Document's decided size is in `Documents/body-text-sizes.json` (`{"version":3,"sizes":{…}}`, ADR 0092). Versions 1 and 2 are ignored. Front matter or repeated WebKit adjustment could have supplied an incorrect baseline (ADR 0092 and ADR 0102). Delete an entry to have it counted again on the next open. The short fixture has 883 characters in all, so it is never decided and is counted again on every open.

The same measurement on an iPad simulator needs the patched library. `postinstall` applies `patches/@epubjs-react-native+core+1.4.8.patch`, which asks the reader's WebView for its mobile content mode. Without it, an iPad reports the percentage and draws every size unchanged (ADR 0030).

What this does not establish: the stepper's own touches, the number between − and +, the highlight still painting after a change, and the spoken Utterance staying centred. Those need real touches and screenshots.

## Real Documents with front matter longer than the threshold (#363)

Use the owner's original `Atomic Habits.epub` and `My Vampire System 1-250.epub`, copied into a session-owned simulator through the **Real books** recipe. Keep the originals unchanged and outside the repository. The current Debug app and a connected worktree-specific Metro are prerequisites; no Provider or playback is required.

1. Open each Document from its beginning, then browse to prose (Atomic Habits' introduction, spine 5; My Vampire System's first chapter, spine 2). At Font Size 24 the computed dominant prose size must be within 0.03px of 24 in both. Before #363, Atomic Habits reads 30.016px because its copyright/Contents already cross the 2,000-character threshold. The reader's manager can render front matter ahead on its own. Use fresh renderer/probe evidence to establish which sections have been sampled; the Reading's `section=` status is not the rendered section. Before eligible prose arrives, the Document must have no decided size even after copyright (spine 2) and Contents (spine 4) have been sampled.
2. Read computed sizes without copying book text:

   ```sh
   node test/manual-test/kit/hx.cjs SIMULATOR_UDID '{}' --code-file test/manual-test/settings/body-text-probe.js
   ```

   Read the fresh `HX PROBE` answer from the Debug Log/Metro and match `section` to the prose section, not an adjacent Contents/cover view. The probe reports dominant size/count, smallest sampled size, headings and adjustment, not semantic Body Text eligibility. It scans up to 5,000 non-space characters plus the node reaching that bound. It is a measurement, not a touch test.
3. Check Font Size 16, 24 and 32 on both. Heading/body and note/body ratios must stay constant where those elements exist. Use real Appearance stepper touches for at least one change, then check the visible page and computed result. Do not flatten special sizes.
4. Reopen both and confirm the version-3 cache supplies approximately 15.01px for Atomic Habits and 16px for My Vampire System. A small rounding error in the final size is expected from the existing hundredth-pixel baseline rounding. Compare both cache bytes and modification time around the reopen, and read the computed size as soon as prose is present; identical bytes alone cannot distinguish a reused answer from the same answer rewritten.
5. For migration, terminate only the session-owned app, stage a version-1 `body-text-sizes.json` with Atomic Habits wrongly recorded as 12px, then relaunch/open prose. Require a version-2 corrected answer and the same chosen Appearance. Preserve/compare settings and the Library/Reading Positions around this check; no owner-device file may be edited. Record whether the position control is non-null: unchanged nulls do not prove preservation of an existing saved position. Compare settings by parsed values, not serialized key order.
6. Set a paused sentence highlight, change size through Appearance, and verify the highlight still paints on the same text after reflow. This needs real input and a screenshot, not only a correct `CSS.highlights` range.

A standalone WKWebView replay of original XHTML/styles/resources can isolate sampling failures, but its stand-in rendition/manager is not full-app acceptance. The host stand-in tests cover eligibility and old-cache rejection, not drawn sizes. A still-unmarked non-body passage styled as prose remains an evidence limit (ADR 0092).

## The stepper, the highlight and the iPad with real touches (`FontSizeProbe.swift`)

`FontSizeProbe.swift`, through `kit/run-probe.sh`: a new output directory generates the project, and an existing one reuses it.

```sh
bash test/manual-test/kit/run-probe.sh FontSizeProbe SIMULATOR_UDID /tmp/openreader-font-size-01 -only-testing:testStepperLadderDisabledEndsAndFontPage
```

- `testStepperLadderDisabledEndsAndFontPage` opens the short fixture with a real tap and walks the ladder 16 → 12 → 32 → 16, asserting every number between − and +. It also asserts that − is disabled at 12 and + at 32, that the "Use document appearance" line is gone, and the round trip through the Fonts page. It leaves the sheet open at 16 so the theme can be switched with the harness for light and dark screenshots of the same sheet. `testCloseAppearanceSheet` then closes it.
- `testHighlightPersistsAndRecentersAfterFontSizeChange` sets a highlight with a coordinate tap on the short fixture's body text, never pressing Play. It then takes the size to 24 in eight taps, screenshots before and after, and restores 16. Judge the re-centring from the two screenshots.
- `testStepFontSizeUpTo32` takes a reader that is already open, at 16, to 32 in sixteen taps. It is for comparing the page across Documents opened with the harness.
- `testHighlightPaintSurvivesSizeChangeOnOriginalBook` is the #363 original-book variant of the highlight test: a real tap on the open prose section sets the paused sentence, eight real stepper touches take 16 to 24, and before/after captures judge the paint (see the recipe section below).
- `testFontSizeAndReaderBehaviourOnIPad` runs on the iPad. From a reader the harness opened, it opens and closes Contents, taps a word, swipes, and goes 16 → 24 → 16.

Prerequisites: the latest Debug app on this worktree's Metro, Font Size 16, and the short fixture in the Library. The two tests that start from an open reader need a Document opened first with the harness's `shut` and `open`. The coordinate taps were chosen from this fixture's own screenshots; a tap that lands between two lines silently does nothing, by design.

What it cannot establish:

- The first open of `Sized Fixture Small`, shown at 12px and then redrawn once at 16. That happens faster than `simctl io … screenshot` can catch.
- Whether a swipe scrolls epub.js's page. The iPad's synthetic swipe produced no visible scroll, which was not pursued.

## Full-app verification of #363 with real touches (`FontSizeProbe.swift`)

`testHighlightPaintSurvivesSizeChangeOnOriginalBook` assumes a reader already open on prose at Font Size 16. It uses a real coordinate tap to set a paused-sentence highlight, makes eight real stepper touches to 24 with native readback, captures the before/after paint, and restores the starting size. Its normalized tap point is calibrated to Atomic Habits' introduction on an iPhone 16; recalibrate from fresh screenshots for another layout. `testStepFontSizeUpTo32` makes sixteen real touches from 16 to 32.

`Back from Appearance` returns to the More actions sheet rather than dismissing every Drawer. Inspect the current tree and dismiss that sheet through its grabber before another body-text tap. A partly obscured after-reflow screenshot can establish only the visible part of the highlight, not its entire range. Match screenshots to the current XCTest attachment manifest and inspect raw action/failure lines; do not infer paint or exact text equality from a passed test or a range object alone. Run-specific measurements and coverage limits belong in the engineering log.

## Inherited sizes on iOS 27.3 (#589)

With an open Reader in Debug Mode, generate an isolated probe using the candidate checkout. Obtain permission for the temporary hidden frame on a physical phone. Use the phone guide for foreground and harness cleanup requirements.

```sh
node --require tsx/cjs test/manual-test/settings/font-inheritance.cjs > /tmp/font-probe.js
node test/manual-test/kit/phone-hx.cjs IPHONE_UDID '{}' --code-file /tmp/font-probe.js
```

On a simulator use kit/hx.cjs with the simulator UDID and inspect the fresh Debug Log answer. Require pass true. Each row gives paragraph, emphasis, nested bold, fixed note, rem heading, recovered original size and line height. At 24 the expected row is 24, 24, 24, 18, 48, 16, 30. Repeat at 16, 32, 12 and 24. An affected uncorrected engine gives 54, 81, 121.5, 18, 72, 36, 67.5 at 24. The probe executes the checkout’s section stylesheet and sampling functions. It leaves the open book untouched and cannot verify the installed app's bridge, persistence or stepper. Use the full-app checks above for those.
