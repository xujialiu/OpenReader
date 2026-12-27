# The Library and the reader

## Landscape reading on ordinary iPhone

Stage an open Document in portrait with the Player expanded, playback paused and no notice forcing the Player open. Run the probe for a PDF and for a reflowable Document. It changes the device orientation, measures the title controls and Player rows, opens **More actions** and **Voice** by touch, then checks collapse, rotation and return to the Library. In dark appearance with a white PDF, inspect both landscape captures for page pixels at the top edge between the two glass buttons. Start a scroll between them and check that the page moves. Collapsing the buttons keeps the same viewport height.

```sh
bash test/manual-test/kit/run-probe.sh PhoneLandscapeReaderProbe SIMULATOR_UDID OUTPUT_DIR
```

For the two-row case, set a larger system text size on a narrow iPhone where the buttons require a second row, stage the Document again and pass `--mode two-rows`. Restore the prior text size afterwards. The probe does not play audio.

## Keyboard on entering a Note

Prepare a disposable Saved Highlight and open its Note editor. Establish a visible English software keyboard first. On the simulator a Mac key event can leave the keyboard keys in the accessibility tree below the bottom of the screen.

```sh
python3 test/manual-test/library-and-reader/note-keyboard.py SIMULATOR_UDID NEW_OUTPUT_DIR
```

The check touches Done and then the passage’s Add note or Edit note button once. It requires a Note field and a keyboard key inside the window after that touch, and captures the native tree and screenshot. No typing, second touch or keyboard toggle is allowed during that opening. It checks the interaction on an already prepared selection.

Inspect the screenshot for visible keycaps. The iOS QuickPath introduction can cover an in-window keyboard whose keys are already present in the accessibility tree. Dismiss its Continue button as setup and repeat the opening before judging the screenshot.

[Library Search (#332, #339)](library-search.md): no field until `…` > Search or
Command-F, the app's field measured against the phone's, global current-name
results, position restoration, result actions, selecting, moving and deleting
results, and keyboard checks; fixture cleanup, reliable queries and remaining
coverage limits. #338's flick tooling went with the pull in #339; its results
are in notes 2026-11-01.

## Cold Library opening

With the latest installed Debug app connected to Metro and the named Document
already in Library:

```sh
bash test/manual-test/kit/run-probe.sh LibraryOpenProbe SIMULATOR_UDID /tmp/openreader-library-open-01 --mode '仙逆'
```

This restarts the app to discard debugger overrides and in-memory caches,
physically taps the named Library row, and requires the reading player within
15 seconds. It captures the resulting UI and returns nonzero on failure. The
threshold detects issue #7's blocked opening; passing does not prove that every
chapter rendered. It never starts playback, modifies downloads, or supplies
credentials. Normal opening may update the Library's last-opened timestamp.
For comparison, run it with `A Short Test of Reading Aloud`. After a failed
opening that leaves the app unresponsive, restart it with `xcrun simctl` to
return to Library. Issue #7's original JSON plan was discarded with the owner's
explicit approval. Verify this path with fresh SQLite data as well as a large
prepared SQLite plan; a fresh empty store alone does not establish the absence
of per-text work. The catalog tests also cover 131,686 prepared texts.

## Library and reader actions drawer (long press, '...', Delete)

[Drawer placement (#361)](drawer-placement.md) gives the unattended native
large-bottom-gap reproduction, its screenshot-oracle host checks, and the
limits and failed controls of the isolated native sizing experiments.
[Isolated Mac verification](mac-drawer.md) covers the separately approved copy,
real pointer/window controls and the symptom-specific system Escape loop.

With the current Debug app connected to Metro and both `A Short Test of Reading
Aloud` and `仙逆` in the Library:

```sh
bash test/manual-test/kit/run-probe.sh LibraryActionsProbe SIMULATOR_UDID /tmp/openreader-library-actions-01 \
  -only-testing:testLibraryAndReaderActions
```

Without `-only-testing` it runs both methods, and the Contents one below fails
at once when `仙逆` is not on the shelf, which costs a long `xcodebuild` hang
(see Pitfalls). This uses real XCTest touches, entirely on the short English
fixture. It long-presses the Library row and taps its `...`, checking both raise
the same drawer, Rename/Download/Delete and **no Appearance** (#22: nothing
behind the Library shows a font change), with no system alert on the `...` tap.
It taps Delete, checks the `Delete this book?` confirmation, and **cancels** —
this mode never removes the fixture. It renames the fixture to a long title to
photograph the `...` button centred against a two-line row, then renames it
back and confirms the restoration survives a relaunch. It then opens the reader
itself and checks the Appearance/Rename/Download menu (no Delete row there) and
that all three still open from that entry point, including the persisted
Download view. In Appearance it takes Font Size from 16 to 20 and back,
capturing the page at 16 and at 20 (`reader-appearance-16`/`-20`): a pixel
comparison of the page above the sheet is what shows Appearance still changes
the page (measured 2026-09-22: 14.8% of that region changed, 14 lines of text
became 11). It never presses Play. It does **not** check the Contents note:
this fixture's nav hrefs do not match its spine (a pre-existing, unrelated
fact — see `core/document/contents.ts`), so every row is permanently
unreachable and `here` is always null here, regardless of position.

The Contents note is checked separately, read-only, against `仙逆`, whose nav
entries do resolve to real spine items:

```sh
bash test/manual-test/kit/run-probe.sh LibraryActionsProbe SIMULATOR_UDID /tmp/openreader-library-actions-01 \
  -only-testing:testContentsExactPrecision
```

(Reuses the project the first command generated.) It opens 仙逆, opens Contents, and requires a row to be marked
current before asserting that neither of the two approximate-precision
sentences appears. **Opening Contents immediately after the reader's "Choose a
Voice" button appears is too early**: `status.rendered` (what marks the row
when nothing has been actively read) arrives asynchronously after the WebView's
first render message, separately from the player footer mounting, and the
first measured run landed at the top of the 2,076-row list with nothing marked.
The probe now waits, then retries once after closing and reopening Contents.
Neither mode touches downloads, rename, or deletion.

## Two-finger range selection in the Library (#128, `LibraryTwoFingerProbe.swift`)

Drives the Library's two-finger range selection with the #57 synthesized
two-pointer technique, and reads the result off the accessibility tree: adds,
reverse retract, accumulate, one-finger non-selection, edge auto-scroll,
Cancel. Launches the app with `-RCT_jsLocation` pinned to this checkout's
Metro (a launch without it silently loads another Metro's older bundle), and
counts row bounds before asserting sweep totals. Recipe, corrected edge-band
checks and recognizer-priority diagnosis:
[library-two-finger.md](library-two-finger.md).

## Long-press lookup and translation (issue #73, `TranslationProbe.swift`)

With the current Debug app connected to Metro and `A Short Test of Reading Aloud` in the Library, build the disposable UI-test project and run `TranslationProbe.testSettingsDefaultsMenusAndPersistence` first, then `TranslationProbe.testLongPressDisabledThenEnabledDrawerAndCopy` and `TranslationProbe.testPronunciationButtonsTouchDictionaryAudio`:

```sh
bash test/manual-test/kit/run-probe.sh TranslationProbe SIMULATOR_UDID /tmp/openreader-translation-probe \
  -only-testing:testLongPressDisabledThenEnabledDrawerAndCopy
```

Change the final `-only-testing` method name for the other two methods. The pronunciation method uses `silence.sh`'s zero-volume simulator before the test, taps both dictionary audio buttons, and observes the app's pronunciation-active state; it does not press narration Play or prove narration pause/resume.

Method order matters for the drawer, not only for the selection state: every method whose precondition waits for the player footer (`testLongPressWhenEnabledAndReaderOpen` waits for `Choose a Voice`) fails while the lookup drawer from an earlier method is still open, because the drawer replaces the player footer in the accessibility tree. Run `testCloseCurrentLookupDrawer` — it ends with the drawer closed — or another drawer-closing method first (pitfalls/verification-runs.md, "Verifying #74"). To count long presses per run without a diagnostic build, read the simulator's own WebKit lines with `xcrun simctl spawn UDID log show --predicate 'process == "OpenReader" AND (eventMessage CONTAINS "Drag session requested" OR eventMessage CONTAINS "selectTextWithGranularity:atPoint")'`: one `Drag session requested` per long press, a `selectTextWithGranularity` line within tens of ms when the selection began. `longPressAnUnhighlightedLine` returns at the first line whose press opens the drawer, so consecutive successful presses usually land on the same first-line word; it does not vary words by itself.

The probe uses real settings taps, native selection long presses, drawer drags, copy, and service-menu touches. It proves Youdao dictionary content, UK/US pronunciation controls, a Google refusal with Retry, and an explicit Youdao switch. `testHandleDragOnPreparedReader` also proves that releasing a native handle changes the selected `The` word to Translation and displays Youdao's real `这个` response. Beta35 had a longer native selection that reached `This is a short test` with `Service, Youdao` but stayed on its spinner for more than 100 seconds; beta37's native wrapper release fix was retested with `testSelectionHandleExpansionTranslatesSentence` followed by `testPreparedHandleReleaseFinishesRequest`, and the root-owned green artifacts `/tmp/openreader-translation-fix-prepare2.xcresult` and `/tmp/openreader-translation-fix-release2.xcresult` show real selected sentence text with Youdao Chinese output (`只写第一句话`, then `第一个句子`).

Run the defaults method on fresh settings. It checks **Pause when selecting text** in General, then changes Long-press lookup and the language and service choices in Dictionary & Translation. The method leaves Long-press lookup off. Restore it before running an enabled lookup case.

## The Preferred Lookup Mode and word boundaries (#323/#274, `LookupModeProbe.swift`)

With the current Debug app connected to Metro, `Word Boundaries for Lookup`
(`../fixtures/lookup-words-fixture.ts`) in the Library, and consent for the
Free Dictionary API and Youdao already allowed:

```sh
bash test/manual-test/kit/run-probe.sh LookupModeProbe SIMULATOR_UDID /tmp/openreader-lookup-mode \
  -only-testing:LookupModeProbe/testSettingsEntryHeaderAndCurrentSwitches
bash test/manual-test/kit/run-probe.sh LookupModeProbe SIMULATOR_UDID /tmp/openreader-lookup-mode \
  -only-testing:LookupModeProbe/testExplicitTranslationPersistsAcrossRelaunch
```

The first method proves the renamed Settings entry and header
(`Dictionary & Translation`), Long-press lookup there and Pause when selecting text in General both on, `Direction, English → English`
and `Translate into, English`. The second long-presses the fixture's `hope`
(a real coordinate press above the drawer's top edge), taps Translation on the
real segmented control, cold-relaunches the app, and requires a new single-word
selection to open Translation with no second touch — the saved preference
applying, not the default.

The relaunch method needs Dictionary saved as the Preferred Lookup Mode before
it starts, so that its Translation tap is a real change. If rerunning after a
pass, explicitly switch back to Dictionary and close the drawer first. Tapping
the already-selected segment records nothing, including an automatic
Translation; that is the accepted native change-only behavior.

For the deeper mode matrix, use these additional manual procedures. They are
not an automated script:

- **Real touches**: long presses select the page's own words — `hope,`
  (punctuation), `Don't`, `reader’s`, a hyphen compound's part (`known`),
  `stays`, `学习`, `give`/`up`, `study`, `The` — and real handle drags expand
  `stays` to `stays a sin` (automatic Translation) and shrink to `st`
  (automatic Dictionary). Explicit segmented-control touches write
  `preferredMode` to the container's `Documents/settings.json` at the touch's
  second; read that file with the app terminated to date the write.
- **Programmatic, through the real page program** (the injected renderer code
  in the section iframe — real Safari `Intl.Segmenter`, no real touch):
  `test/manual-test/kit/hx.cjs` with a `js` command that `addRange`s the exact
  text in the iframe's document — full `well-known`, `well‑known` (U+2011),
  `give up`, `give up hope`, `学习语言`. A single long press in this fixture
  selected only part of a hyphenated compound. Exact programmatic ranges check
  the full boundary examples independently of that native selection behavior;
  the drawer's segmented state is the classification's output. Re-emitting the same range twice after an
  explicit Dictionary on `give up` is the same-text-release check: the mode
  must stay put.
- **What the drawer cannot prove about the service**: en-en dictionary routes
  to `api.dictionaryapi.dev`, and en-en translation still posts to the selected
  translator (`aidemo.youdao.com` for Youdao). A refused dictionary entry or a
  same-language translation the service cannot provide is not itself a mode
  failure. Verify mode, source and Retry independently; the Debug Log's
  `[lookup]` lines name mode, service, direction, URL and status for every request.
- **Geometry**: the drawer's Half-screen top is at y≈432 pt on an iPhone 17;
  long-press targets below it are under the drawer (pitfalls/webview.md). The
  fixture keeps its examples in one screen, so close the drawer (clear the
  iframe selection, swipe the grabber down) between examples.
- **What this recipe cannot prove**: it does not plant prior-version settings
  (the preserved-off/en-zh/zh-CN check needs `settings.json` planted with the
  app terminated), it does not re-test Consent's wording (allowed keys
  suppress the alert), and it never plays pronunciation audio.

## Player visibility and a missing lookup Drawer (#578)

Use the assigned portrait iPhone simulator with the Debug app connected to its own Metro. Open the first page of [Word Boundaries for Lookup](../fixtures/lookup-words-fixture.ts) with the title and first paragraph visible. Use Dictionary, English → English, the Free Dictionary API permission already resolved, a half-height Drawer and the expanded, paused Player. Clear any previous selection. Use a new output directory for each run.

```sh
mkdir -p "$OUT"
for mode in normal missing; do
  python3 test/manual-test/kit/ios_guard.py run --wait 900 --timeout 480 \
    --record "$OUT/guard-$mode.json" -- bash -euc '
      python3 test/manual-test/kit/ios_ready.py "$1" "$2" --metro "$3"
      node test/manual-test/library-and-reader/lookup-player.cjs "$1" "$4" "$3" "$5" "$6"
    ' phase "$SIMULATOR_UDID" "$READINESS" "http://127.0.0.1:$PORT" "$DEVICE_NAME" "$OUT/$mode" "$mode" || exit $?
done
```

Use the installer's `READINESS` directory. The driver measures both words through the WebView, checks a local dictionary response in Hermes and calls `Lookup578Probe.swift` for the touches. It blocks external requests while installed. Run the driver instead of invoking XCTest alone. After a failed run, check whether the test runner stopped the app, restore the same fixture and verify the transport before retrying. A successful run records both restorations, the native attachments and `events.log`.

- `normal` long-presses Examples and then Even in the same open Drawer. Both fixture results must be visible in sequence, with the same sheet key and no intervening close. It then dismisses, selects Even again, dismisses and checks the first More actions tap.
- `missing` withholds the first presentation at Expo's native sheet boundary. The selection must have an answer with the Player still on screen. Long-pressing Even must get another sheet key and show its result. This controlled failure cannot identify the native callback order on a physical phone.

Both checks replay the last settled WebView message with its original generation after dismissal. Require identical `before-replay.json` and `after-replay.json`, a paused Player, no active selection and no additional request. No audio is played.

## A long press that starts no selection, on the phone (#74, `long-press-watch.py`)

```sh
PMD3=/path/to/venv/bin/pymobiledevice3 python3 test/manual-test/library-and-reader/long-press-watch.py \
  live --udid IPHONE_UDID --out NEW_OUTPUT_DIR
python3 test/manual-test/library-and-reader/long-press-watch.py archive \
  --archive X.logarchive --start "YYYY-MM-DD HH:MM:SS" [--end "…"] --out NEW_OUTPUT_DIR
```

Prerequisites: a paired iPhone reachable by `devicectl`, pymobiledevice3 in a throwaway venv (pitfalls/physical-iphone.md), any build (Release included). For `archive`, a log collected with `pymobiledevice3 syslog collect OUT --udid IPHONE_UDID --start-time EPOCH` soon after the presses; WebKit's lines were gone from a day-old collection.

It classifies each long press on a page from WebKit's own lines: `Drag session requested` (about 0.65 s after touch-down) followed within 1.5 s by `Text interaction changing selection using '-[WKContentView(WKInteraction) selectTextWithGranularity…` is OK; no selection line is FAIL. `live` prints one line per press and, on FAIL, writes the preceding 90 s and the following 3 s of the app's non-network lines (WebKit, UIKit, `HX`, `[DEBUG-lp74]`) to `fail-YYYYMMDD-HHMMSS.log`, and echoes the last `HX` state line and any `[DEBUG-lp74] wk` decisions. It keeps the whole filtered stream in `raw-*.log`. Measured on 2026-09-29's archive (07:50–08:08): 8 FAIL then OK at 08:07:06.892, the same record as reading the lines by hand (engineering log, 2026-09-29 08:20).

The temporary `DEBUG-lp74` build of #74 (`modules/open-reader-debug-lp74`, removed after the fix; restore it with `git checkout 652f6a9 -- modules/open-reader-debug-lp74 src/app/walkthrough-harness.ts`, then `pod install` and a Release build) made the phone also persist, subsystem `top.xujialiu.openreader.lp74`: at touch-down (`down #N`) the first responder, every WKWebView with its content view's first-responder state, the touched WKContentView's interactions and recognizers, every recognizer in the window not in Possible, and the scroll views above the touch; while down, recognizer transitions (`gr #N`) and WKContentView's answers (`wk #N`: `gestureRecognizerShouldBegin:`, `hasSelectablePositionAtPoint:`, `textInteractionGesture:shouldBeginAtPoint:`, first-responder calls; which ones it could hook is logged once as `WKContentView hooks:`); `held #N` 1.2 s in and `lift #N` with the touch's recognizers and their states; and every `HX` line (`[DEBUG-lp74] js HX …`).

What it cannot prove: a press that WebKit never treats as a drag attempt (for example on a link or an image) is not counted at all; a press shorter than about 0.65 s is not a long press to WebKit and is not counted either. It says whether a selection started, not whether the lookup drawer then showed a result.

## Pinch and double tap on the reading page (#79, `zoom.sh`, `ZoomProbe.swift`)

```sh
bash test/manual-test/library-and-reader/zoom.sh SIMULATOR_UDID METRO_PORT METRO_LOG NEW_OUTPUT_DIR
bash test/manual-test/library-and-reader/zoom.sh SIMULATOR_UDID control NEW_OUTPUT_DIR
```

Prerequisites: `A Short Test of Reading Aloud` in the Library
(`short-test-fixture.ts`), a Debug app on that Metro, and `METRO_LOG` the file
that Metro's output goes to. Nothing is played.

For each gesture, the script relaunches the app with `-RCT_jsLocation`, opens
the fixture through the harness and waits for Metro to print `HX …
rendered=N`. `ZoomProbe` then pinches (`pinch(withScale: 3, velocity: 2)`
mid-screen) or double-taps a quarter of the way down, and photographs the page
before and after. The script asks the page for `visualViewport.scale`,
`innerWidth` and its viewport through `{"do":"js"}`, and prints `ZOOM pinch
scale=…` and `ZOOM doubletap scale=…`, read from Metro's `HX PROBE …` line
(#113). It exits 0 when both are 1, 1 when either gesture magnified the page,
and 2 when a step failed. It ends with a relaunch.

The probe also prints `ZOOM mark <gesture> before=X after=Y`, the player's
Following mark (A or M), read from the accessibility tree. The script exits 1
when a pinch turns A into M.

Expected since #79: both gestures read `scale=1 innerWidth=402` on an iPhone
17, and both marks read `before=A after=A`. The page's viewport reads
`width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no`.
Before #79, a pinch read 2.60 and `innerWidth=155`, and it turned A into M
(engineering log, 2026-09-28).

`control` serves a page with the reader's old viewport on port 8111 and pinches
it in Safari. It must magnify (measured 1.00 → 2.39), or a reader that stays at
1 proves nothing about the reader.

What it cannot prove:

- A double tap never magnified the page, even before #79, so its `scale=1`
  guards only against a regression.
- Screenshots are the only evidence that a gesture landed on text: the page is
  not in the accessibility tree (pitfalls/screenshots.md).
- XCTest's pinch puts both fingers down together, in one section document.
  A real pinch whose second finger lands a moment later, or in another
  section document, is not measured. `highlighter.ts` counts moves before the
  second finger lands as a one-finger drag.

## Duo chrome and Drawer width (#362)

[The native geometry and painted-title recipe](duo-chrome.md) covers the real rail item, compact top title, phone actions/lookup content width, the opaque-empty-bar clipping control, and the separate input/continuity gates. Its Python checks preserve native trees and accept explicit measured rail geometry; they are not substitutes for real taps or native painted-title evidence.

## The reader's title in the navigation bar (#85, `rename.sh`, `ReaderTitleProbe.swift`)

Set the display name with the app stopped and measure the bar from
full-res screenshots; the VoiceOver heading proof is the bundled AXe binary's
tree, since XCUITest cannot query headers:

```sh
bash test/manual-test/library-and-reader/rename.sh SIMULATOR_UDID "A long name…" PORT
node test/manual-test/kit/hx.cjs SIMULATOR_UDID '{"do":"open","id":"sha256:…"}'
python3 test/manual-test/kit/ink.py /tmp/title.png
TEST_RUNNER_OPENREADER_METRO_PORT=PORT bash test/manual-test/kit/run-probe.sh ReaderTitleProbe SIMULATOR_UDID NEW_OUTPUT_DIR
```

See [bar-title.md](bar-title.md) for the whole recipe: what to measure (two
centred lines inside the 54-pt bar, clear of both glasses, ellipsis past two
lines, short name equal to the native title by glyph-mask IoU), what each
check cannot prove, and the `-RCT_jsLocation` every probe launch needs.

## The share button in the actions drawer (#95, `ShareProbe.swift`)

With the current Debug app connected to Metro and a book whose title begins
`The First Legendary Beast Master` in the Library (a part of the owner's copy
in `~/Works/epub_books`, per **Real books**), run the methods one at a time,
in this order:

```sh
TEST_RUNNER_OPENREADER_METRO_PORT=PORT bash test/manual-test/kit/run-probe.sh ShareProbe SIMULATOR_UDID NEW_OUTPUT_DIR \
  -only-testing:LockScreenProbe/ShareProbe/testSheetClosesBackToOpenDrawer
```

1. `testSheetClosesBackToOpenDrawer`: Library `…` → Share → the system sheet
   over the drawer → its `Copy` cell closes it → the drawer is still open with
   Share back.
2. `testReaderDrawerShareOnlyOnMenu`: the reader's More actions shows Share at
   the same frame, and Appearance, Fonts (the `Font, <chosen>` row), Rename and
   Download do not.
3. `testLongTitleWrapsBeforeButtonAndShareName`: renames through the Rename
   page to the long name and checks that the title wraps before the button.
   Then `ls` the data container's `Library/Caches/share/` for
   `The First Legendary Beast Master, Volume Three - The Long Road Through the Northern Mountains and Beyond.epub`
   and `cmp` it against `Documents/library/sha256-*.epub`.
4. `testMissingFileShowsAttentionNote`: first overwrite `Documents/harness.json`
   (`printf '{"seq":9999,"do":"shelf"}'`, pitfalls/verification-runs.md) and
   move the kept `Documents/library/sha256-*.epub` out of the container, or
   the launch re-adds it. Then `testShareAgainAfterFileRestored`, with the file
   put back.

The sheet's own actions (Save to Files, AirDrop) cannot be driven from here
(pitfalls/mcp.md, "The share sheet's actions"). The bytes are proved by `cmp`
on the `Caches/share/` copy instead. On 2026-09-30 (iPhone 17, iOS 27.0) all
five methods passed. The Debug Log showed `copied in 4–13 ms` for a 1 MB book
and `sheet closed after 2589–3250 ms`.

## The reader's web content process ended (#120, `webcontent-killed.sh`)

With a Debug Mode app and a Document open in the Reader with its text on the
page:

```sh
bash test/manual-test/library-and-reader/webcontent-killed.sh SIMULATOR_UDID          # kill with the app in front
bash test/manual-test/library-and-reader/webcontent-killed.sh SIMULATOR_UDID --away   # in Settings during the kill, as on the phone
```

It reads the probe's answers from the app's own Debug Log (`[probe]` lines),
not Metro's log: on 2026-10-01 Metro 8160's log stopped at 23:03:52 while the
app stayed connected, and the first version, which read Metro's log, answered
`before: (no answer in 10 s)` three times (pitfalls/metro.md).

It asks the page with `kit/probes/page-alive.js`, `kill -9`s the device's one
WebContent process (the `WebContentExtension` child of its `launchd_sim`), waits
5 s (`--wait`), and asks again. PASS: epub.js is on the page with a displayed
view taller than zero and, when a sentence was highlighted before the kill (a
harness `{"do":"seek","utterance":N}` paints one while paused), the same
sentence highlighted after it; FAIL: anything else, a missing answer included.
Exit 0 / 1, 2 when the page has no text before the kill or there is not exactly
one WebContent process. It plays nothing and saves a screenshot to
`/tmp/openreader-webcontent-killed.png`.

On the phone (2026-10-01) iOS ended the process itself, with the app suspended
(`JETSAM_REASON_MEMORY_LONGIDLE_EXIT`), and WebKit reported it on the next
resume as `WebPageProxy::processDidTerminate … reason=Crash`; a `kill -9` is
the same report. Measured 2026-10-01 22:03 on iPhone 17 (iOS 27.0), "My Vampire
System 251-500": FAIL in 3 runs of 3 (twice in front, once `--away`), about 20 s
each, the screenshot blank under the navigation bar and the player, Metro
logging `WARN Webview Process Terminated`. Closing the Reader and opening the
book again, with nothing playing, brought the text back.

After the fix (ADR 0067, `1.0.0-beta10`), 6 of 6 PASS at 22:44–23:02: four in
front, two `--away`, one with nothing cued (the new page opened where the old
one was), the others with the sought sentence highlighted again.

A Reading playing through the kill is not in the script, because its sentence
moves on. By hand, with `player-and-reading-held/fake-kokoro.cjs` as the
Provider (setup in `place-and-following/background-crossing.md`), `silence.sh
check && hx.cjs … '{"do":"play"}'`, then the same `kill -9`, `page-alive.js`
8 s later, and a pause: on 2026-10-01 at 23:00:48 the Reading went on from
Utterance 302 to 306 with no note, and the new page showed the sentence being
spoken with its word highlighted. Four kills within a minute leave the page
blank on purpose (ADR 0067, decision 6): reopen the book before the next run.

What it cannot prove: what an idle-exit while suspended does beyond the kill
(the phone's wait was 85 minutes).

## Exact native name input (#123)

[Input integrity](input-integrity.md) gives the checked native-alert replacement
helper, real duplicate/warning/persisted-name loop, and versioned baseline
reproduction. It records the measured reproduction of the beta16 truncated-name
save (a rapid uninstrumented loop created `Fictio`; the 16:03:26.088 submit
probe caught draft `Fictio` against native `Fiction`), the beta18 submit-path
fix and its verification, the separately diagnosed automation-only replacement
append, and the failed XCTest activation attempts.

## Folders, moves and the duplicate alert (#121, design 0069)

Verified 2026-10-02 on commit 5b4bf61 (`1.0.0-beta13`), iPhone 17 (iOS 27.0)
simulator, a Debug build of that tree with its own Metro (`-RCT_jsLocation` on
every launch). Everything was driven by `kit/ax.py` real touches, pixel taps on
the picker derived from screenshots, and screenshots in
`/tmp/folder-tester-artifacts/` (this run's raw evidence, outside the
repository). Nothing played.

Staging pickable files: the document picker is a remote view whose rows AXe
cannot see (pitfalls/mcp.md), so seed Files' local storage the way
`downloads/two-finger.sh stage` does — launch Files once, then copy fixtures
into the `group.com.apple.FileProvider.LocalStorage` container under
`File Provider Storage/Staged`. The picker's Browse › On My iPhone then lists
them, remembers the folder it was last in, and hands the file over on a tap.

What was measured, all with real touches: the Add drawer's two rows; creation
in the browsed folder and the owner left in the list; blank and same-name
(including letter case) creation and rename refused with Save/Create disabled;
Cancel leaving everything as it was; entering and returning through
Library → Novels → Fiction with the title and back control following;
document and folder moves through the Move drawer's full-path footer
(`Library → Novels → Paper`), `Move here` disabled while the destination is
the source; a folder's own subtree absent from its move destinations; moving a
folder onto an existing sibling name refused with the drawer footer
"A folder with this name already exists here. Rename it first." and nothing
moved; a same-named folder allowed in a different parent; the duplicate import
alert naming the existing title and its full path
(`Location: Library → Novels → Fiction`), Cancel leaving the list and
Open existing document opening the reader, whose back returns to the folder; a
new file imported while inside a folder landing in that folder (checked on
screen and in `library-folders.json` through the harness `file` command); the
delete confirmation's exact counts ("3 documents and 2 subfolders") and
downloads warning, Cancel keeping everything, Delete removing the whole
subtree and their memberships; a relaunch reopening the remembered folder; and
a `current` pointing at a removed folder falling back to the Library root.

Known gap in the alert's affordance, found by this run: the validation message
(`RenameAlert`'s `Alert.Message`, e.g. "A folder with this name already exists
here. Rename it first.") never renders on iOS 27.0 — the button greys out but
no text appears (screenshot `04-collision-case-insensitive.png`). Refusal
still holds; the document rename never passes `validate`, so #117 never
exercised this path.

What it cannot prove: a handover arriving from another app (Files › Share →
OpenReader) was not driven — the share sheet is beyond the accessibility tools
(pitfalls/mcp.md); the picker import exercises the same `importDocument` and
`library.add` destination logic, and the walkthrough harness's `add` command
(`library.add` alone) never raises the duplicate alert by design. Moving a folder whose subtree contains the browsing location,
and a failed disk write during a move or delete, are covered by unit tests
(`test/core/folders.test.ts`, `test/app/library-folders.test.ts`), not here.

Beta16 (commit 6873200, 2026-10-02): the beta13 limitation above is closed with
real audio. A `file://` URL handed over with `xcrun simctl openurl` (an external
handover event, not a share-sheet touch — the app declares EPUB) imported into
the remembered folder AND opened the document; resending it raised "Document
already exists" with the quoted title and `Location: Library → Fiction`, and
Cancel kept one copy while Open existing document opened the original. Deleting
folder Fiction — whose document carried a real chapter download made against
the local fake TTS (`player-and-reading-held/fake-kokoro.cjs`, 24 clips /
301,848 bytes 'ready' on disk under `Documents/offline-narration-v2/`) — removed
that document's clip directory and catalog rows entirely, while the unrelated
root document's own download (19 clips) survived untouched on disk. The
confirmation dialog named the counts and the downloaded-audio warning
(b16-09 screenshot). Recipe note for the audio half: the fake provider needs
BOTH harness patches — settings (`provider`/`local`/`consent`) and, with the
document open, `{"do":"voice","provider":"local","voice":"af_bella"}` — before
the Download drawer's button enables; a settings-only voice leaves "Download
selected (N)" disabled (`enabled: false` in `axe describe-ui`) with no visible
reason. The beta16 alert flow itself: submit-then-warn — Create/Save stays
enabled on a colliding name, submitting presents a complete RN system alert
(`Name unavailable`, quoted name + explanation, Cancel / Back to editing);
Cancel mutates nothing; Back to editing re-presents the editor with the native
field text exactly as typed (draft survives), and editing then saves. Blank
still disables. The old pre-submit disabled-on-collision is gone by design.

Beta14 retest (commit 8058591, same day): the persistent `Alert.Message` slot
did not change what iOS 27.0 draws — with a colliding name typed, Save/Create
greys and no message appears, in the tree and in the screenshot
(`/tmp/folder-tester-artifacts/b14-01-conflict-message.png`). Creation with a
fresh name still works with the always-present slot. The 84-point rows, the
`Empty`/count second line and the layered blue Folder artwork were visible at
once in the same run.

## The move drawer's header revision (#151, `move-drawer.md`)

Verified 2026-10-10 at `fb131ae` (`1.0.0 (8)-beta1`) and re-verified the same
day at `094b522` (`1.0.0 (8)-beta2`, a bundle reload) on a dedicated iPhone
16 Pro simulator on iOS 27.0 (`move-151`), the Debug build on its own Metro
(8097), nothing played. The recipe
[move-drawer.md](move-drawer.md) records it: `Move` as the header's capsule at
one frame across root, folder and nested folder; grey (`enabled=False`,
touch-inert) at the source, inside a moved Folder and its descendant — since
beta2 as Files' grey capsule (`#d6d6d6`/`#505052` with a `#ffffff` word) —
and, where it can act, the plain capsule with its word in the App Colour
(pixel-sampled against `accent.ts` in both themes and both Highlight
presets); back labels `Back to <parent>`; a selection's move without a back
button at the root; folders-only lists that include the Folder being moved;
every reopening at the entries' own folder; `Could not move` as the phone's
alert over the sheet in the single-Folder and selection flows, the drawer
staying put after OK; successful moves in all three flows; Contents'
unreachable rows at exactly the 30 % disabled blend
(`unreachable-contents-fixture.py` rebuilds a fixture with unreachable rows,
which #125 took from the plain short-test fixture); Files' own Move sheet
sampled for comparison in light (disabled `#d6d6d6`/`#ffffff`, enabled
`#0087fd`/`#efffff`, greyed file label `#c5c5c7`); the header intact at
extra-extra-extra-large type. A beta1 finding — a touch on a Library `…`
behind the half-screen drawer switched the open drawer's subject while it
kept its Move page and browsed folder — was fixed and re-verified: the drawer
now shows the new entry's actions menu, and its `Move to…` opens at the new
entry's own folder.

## A swipe in from the left edge inside a Folder (#317, `folder-edge-swipe.sh`)

```sh
bash test/manual-test/library-and-reader/folder-edge-swipe.sh SIMULATOR_UDID           # folder: Inner → Outer → Library
bash test/manual-test/library-and-reader/folder-edge-swipe.sh SIMULATOR_UDID settings  # the control: Settings → Library
```

Needs the Debug app installed and its Metro running; it relaunches the app.
`folder` overwrites `Documents/library-folders.json` with Outer → Inner, Inner
being browsed (every Document goes back to the Library root, none is touched),
swipes in from the left edge twice and reads the bar's title after each.
`settings` opens Settings from the root and swipes once; it is what shows the
swipe reaches UIKit as the phone's own back gesture, so run it first: a
`folder` FAIL with a `settings` PASS is the app. About 7 s a run; prints
`PASS`/`FAIL` with the titles seen, exit 0 on PASS, 2 when the app never
reached its starting title. It plays nothing. It reads only where a swipe
ends, not how the screen moves under the finger.

On 1.0.1 (11) (2026-10-23, iPhone 17, iOS 26.5): `settings` PASS 3 of 3,
`folder` FAIL 3 of 3 (`Inner → Inner → Inner`). One level entered by a tap
fails the same way. The harness's `navstate` inside the Folder reads one route,
`Library`, at index 0: a Folder is the Library route's own state, so UIKit has
nothing to pop.

On 1.0.1 (14)-beta1-debug, the fix, where each Folder is a page of the stack
(ADR 0069), the same device and bundle read `folder` PASS 3 of 3 (`Inner →
Outer → Library`) and `settings` PASS. `navstate` after a relaunch inside Inner
read `Library`, `Folder` Outer, `Folder` Inner, and `library-folders.json`'s
`current` was `null` after the two swipes. Check the bundle Metro serves holds
the change first (pitfalls/metro.md, `CI=1`): a stale bundle reads FAIL here.

### The rest of the #317 behaviour (ios-tester, 2026-10-23, 1.0.1 (14)-beta1-debug)

Session-owned `iPhone 17 edgeswipe` (iOS 26.5, `8937CF48-74A1-4948-B803-744DEEAB4329`),
the parent worktree's Metro 8081, bundle checked for `reconcileFolderStack`, version
line read `1.0.1 (14)-beta1-debug`. No audio was played. Artifacts under `/tmp/or317-tester/`.

- **Push and back by real taps.** Root → Outer → Inner by row taps; each push
  slides in and the top-left button's label is the previous page's title
  (`Library` inside Outer, `Outer` inside Inner). Tapping it pops one level.
  `navstate` inside Inner reads three routes (`Library`, `Folder` f-outer,
  `Folder` f-inner, index 2).
- **The back button's menu** (hold the arrow: `axe touch --down`, 1.8 s,
  screenshot while down, then `--up`): Outer's page lists `Library`; Inner's
  page lists `Outer` and `Library` — the Folders above, back to the Library.
  Releasing on an entry navigates to it. A released screenshot shows nothing:
  photograph while the finger is down (pitfalls/mcp.md, #111).
- **A swipe released about a third of the way stays put.** The script's `axe
  drag` shortened to `--end-x 100` on Inner's page left the title `Inner` and
  a byte-identical `navstate`.
- **Relaunch inside Inner** opens on Inner (three routes); two swipes reach
  the Library root and `current` reads `null`.
- **An import lands in the Folder on screen.** A harness `add` of the short
  fixture while Inner's page was up answered `added sha256:ca8c…` and put the
  Document at `"documents": {"sha256:ca8c…": "f-inner"}`; the row listed on
  Inner. Opening it pushed the Reader (back label `Inner`, paused — no Play);
  the back button returned to Inner's page. The Reader's own left-edge swipe
  did not pop in three `axe drag` attempts while the back button pops — the
  Reader screen sets no `gestureEnabled` (unchanged code, a WebView page), so
  this is an automation/WebView question for an XCTest press-drag, not a #317
  regression; the contract's `back` path passes.
- **Selection.** `…` → Select on Inner's page: the title reads `1 selected`,
  Select/Deselect all stands where the back arrow was, and the same edge swipe
  changes nothing (title and `navstate` unchanged) until Cancel; after Cancel
  the arrow is back and the swipe pops.
- **Create folder lands in the Folder on screen.** Via Library actions →
  Create folder and the checked `alert-input.py` input (`Deeper`), the folder
  was created with `"parent": "f-inner"` and listed on Inner's page. One
  earlier attempt created `Nest6` in Outer instead: a Library actions drawer
  had been opened on Outer's page earlier in the session (these sheets float
  at the app's root and survive route changes, #240), and its create answered
  a later tap from Inner's page. Relaunch before a create when any drawer was
  opened on another page earlier; verify the drawer's own subject before
  touching inside it (pitfalls/mcp.md, #317 batch).
- **A drawer left open over the page it acts on.** With Inner's actions drawer
  open on Outer's page, tapping Inner's row pushes Inner's page and the drawer
  stays at the Drawer Height. `Move to…` → up to the root → into `Other` →
  `Move` set Inner's parent to `f-other` and reconciled the stack to `Library
  → Folder` f-other `→ Folder` f-inner (index 2); the edge swipe then pops to
  Other. `Delete` (its confirm alert names the drawer's subject) removed Inner
  and left exactly one `Library` route at index 0 with the root on screen — no
  red screen, no LogBox, no CDP warnings. The move page's rows use plain
  labels (`Other`), not the Library row labels (`Folder, Other, Empty`).
  After the move the back button read `Back` rather than the new parent's
  title, whose page was never shown; the swipe still went to it.
- **Not run:** the two-finger range sweep inside a Folder page
  (`LibraryTwoFingerProbe` seeds and measures the root, and would need adapted
  geometry and a probe build for this device); the sweep selection itself is
  unchanged code.

The parent's check of this run against its artifacts added three things:

- The move above was two moves. The first pressed `Move` at the Library root
  (`phase7-folders-after-move.json`: Inner's parent `null`; stack `Library →
  Folder(f-inner)`, index 1), which was correct for that destination; the
  second went into Other.
- After the move into Other the first edge swipe, at y = 437, did not pop
  (`phase7-tree-swipe-to-newparent.txt` still `Inner`); a second, at y = 300,
  did. The same steps then popped at the first swipe in 6 runs out of 6
  (`/tmp/or317/move-repro.sh`, before and after the beta2 change), so the
  miss is unexplained and not reproduced.
- The `Back` label was a defect, not a harness note: pages iOS had placed but
  never shown had no title, which also left a blank row in the back button's
  menu after a relaunch inside Inner. Fixed by
  `patches/react-native-screens+4.26.2.patch` (ADR 0069); next section.

### The back button names every page behind (#317, `folder-back-menu.sh`)

```sh
bash test/manual-test/library-and-reader/folder-back-menu.sh SIMULATOR_UDID relaunch [DIR]  # Outer → Inner, relaunched in Inner
bash test/manual-test/library-and-reader/folder-back-menu.sh SIMULATOR_UDID moved [DIR]     # Inner moved into Other from a drawer left open
```

Needs the Debug app and its Metro; `METRO_LOG` names Metro's log for the
harness's `navstate` (default `/tmp/or317/metro.log`). It overwrites
`library-folders.json`, relaunches, reads the stack, the back button's label
and the rows of its held long-press menu, and in `moved` swipes once. PASS is
`label Outer; menu Outer,Library` and `label Other; menu Other,Library; swipe
→ Other`. About 20 s (`relaunch`) and 35 s (`moved`). It plays nothing. A
blank menu row has no label, so a FAIL shows as a missing name. Exit 2
(BLOCKED) when a step it touches is not on screen; check first that touches
land at all (`pitfalls/mcp.md`, #317).

Red and green on 1.0.1 (14)-beta2-debug, `iPhone 17 edgeswipe`, in one
guarded phase (2026-10-23): with the patch reversed (`git apply -R`) and an
incremental build, `FAIL relaunch: … label Outer; menu Outer` and `FAIL moved:
… label Back; menu Library`. With it re-applied and rebuilt: `relaunch` PASS
2/2, `moved` PASS 3/3. Run it without the patch at a react-native-screens
upgrade to learn whether upstream now names unshown pages.

### The native patch on every stack (ios-tester, 2026-10-23, 1.0.1 (14)-beta2-debug)

Re-verification after `patches/react-native-screens+4.26.2.patch` (`fd19c09`),
whose `openReaderNameControllersBelowTop` runs on every push/pop/reset, so the
regression surface is every stack. Same device (`iPhone 17 edgeswipe`, iOS 26.5,
`8937CF48-74A1-4948-B803-744DEEAB4329`), parent worktree's Metro 8081, the
parent's build (installed app's binaries byte-identical to
`/tmp/or317/build/.../OpenReader.app`; `openReaderNameControllersBelowTop`
in `OpenReader.debug.dylib`; bundle checked for `folderPageNames`). Settings
read `Version 1.0.1 (14)-beta2-debug`; the Debug Log's launch line named
`OpenReader 1.0.1 (14)-beta2, native 1.0.1 (11), Debug Mode on, Metro bundle`
(the native number is the stale prebuild's — see below). No audio was played.
Artifacts under `/tmp/or317-tester2/`. New tool:
[`back-menu-read.sh`](back-menu-read.sh) — `folder-back-menu.sh`'s title/back-label/menu/navstate
reads, sourceable on any page (its `navstate` prints the route's first param
value, so `Acknowledgement(base64-js)` prints too).

- **Baseline, `folder-back-menu.sh` (2× each mode).** `relaunch` PASS both:
  `stack Library → Folder(f-outer) → Folder(f-inner); label Outer; menu
  Outer,Library`. `moved` PASS both: `stack Library → Folder(f-other) →
  Folder(f-inner); label Other; menu Other,Library; swipe → Other`.
  `folder-edge-swipe.sh folder` PASS (`Inner → Outer → Library`), `settings`
  PASS (`Settings → Library`).
- **Settings' own stacks.** Settings `Library`; General `Settings`, menu
  `Settings,Library`, left-edge swipe back to Settings; Providers → Fish Audio
  `Providers`, menu `Providers,Settings,Library`, swipe back;
  Acknowledgements → base64-js `Acknowledgements`, menu
  `Acknowledgements,Settings,Library`, back taps pop one level at a time
  (`navstate` index 3, `Acknowledgement(base64-js)`).
- **The Reader names its page behind.** From the Library root: the nav bar
  holds the Document's custom title (`A Short Test of Reading Aloud`, #85),
  back `Library`, menu `Library`; back tap returns. From Library → Outer →
  Inner (Document placed in Inner): back `Inner`, menu `Inner,Outer,Library`;
  back tap returns to Inner.
- **A deeper relaunch.** Seeded Language → English → Fiction, `current`
  Fiction: relaunch opened Fiction (4 routes, back `English`), menu
  `English,Language,Library`, and three left-edge swipes read English,
  Language, Library; `navstate` then one `Library` route, `current` `null`.
- **Folder pages after the patch.** Push by row taps (Outer: back `Library`;
  Inner: back `Outer`); back by tap and by swipe. Rename from Inner's row
  drawer opened on Outer's page while Inner's page was pushed (the moved
  choreography): the open page's heading tracked the new name at once, three
  times. Create folder from Inner's page's drawer saved `Deeper` exactly
  (checked `alert-input.py`, persisted `parent: f-inner`, row on Inner).
  Select mode (`0 selected`, Select all/Cancel where the arrow was) left the
  edge swipe with a byte-identical `navstate`; Cancel restored the arrow and
  the swipe popped.
- **The drawer-left-open delete.** Inner's drawer open on Outer's page, Inner's
  row tapped, `Delete`, confirm (`Delete "Inner"? This will delete 0 documents
  and 1 subfolder.`): the root on screen, exactly one `Library` route at index
  0, store cleaned, screenshot taken, no error/LogBox line in Metro's log
  (none since the run's baseline line 302).
- **Open finding, not #317's: the rename alert commits the keyboard's
  autocandidate at Save.** `alert-input.py` verified the field, the Save tap
  still stored `Qwrtz` → `Quartz`, `Innerq` → `Inner`, `Innerx` → `Inns`; the
  dictionary word `Deeper` saved exactly. Symptom, cause (the alert's
  `TextField` has autocorrection on; iOS commits the candidate at the tap and
  the app's submit reads the binding), and the assert-a-name workaround are in
  [pitfalls/typing-environment.md](../pitfalls/typing-environment.md). The
  #317 assertion itself — the open page's title tracks a live rename — held in
  every attempt.
- **Harness notes, not app findings.** One labelled back tap was lost right
  after the back menu's dismiss tap (the #103 lost-touch class); the tree re-
  read before the next touch landed it, and the same button popped
  deterministically twice after. The run's `CFBundleVersion` is the prebuild's
  `11` while the JS line is `(14)-beta2`: the `ios/` project was not
  re-prebuilt after the version bumps. Harmless on screen (the line is
  JS-driven), but a real upload pair would prebuild first.

## Library data preservation under storage failure (#260, #233, #261, `library-preservation.md`)

Record: [`library-preservation.md`](library-preservation.md). No script of its
own: the checks are seeded `library.json` states and `chmod 555` injections
over the container's `Documents`/`Documents/library`, harness `add` attempts,
and before/after hash diffs of every Library store, all written out step by
step in the record. What it established on 1.0.0 (9)-beta17: a healthy
import/rename/re-add/restore round-trip on real books; a frozen Library (truncated
and newer-version-without-entries) refusing imports before any store moves; a
real native refusal at the #261 staging step leaving the kept EPUB intact; a
refused rename leaving `library.json` and `display-names.json` consistent. It
also met two pitfalls (harness replay committing an orphan kept file after a
permission restore; kept files carrying cloned timestamps), recorded in the
root README's Pitfalls.

## Library Search's first acceptance checkpoint (#332, `LibrarySearchProbe.swift`)

With the current Debug app connected to Metro and `A Short Test of Reading
Aloud` in the Library:

```sh
bash test/manual-test/kit/run-probe.sh LibrarySearchProbe SIMULATOR_UDID /tmp/openreader-search-01 \
  -only-testing:LibrarySearchProbe/testColdLibraryShowsNoSearchField
bash test/manual-test/kit/run-probe.sh LibrarySearchProbe SIMULATOR_UDID /tmp/openreader-search-01 \
  -only-testing:LibrarySearchProbe/testTappingFieldFocusesAndTypes
bash test/manual-test/kit/run-probe.sh LibrarySearchProbe SIMULATOR_UDID /tmp/openreader-search-01 \
  -only-testing:LibrarySearchProbe/testActionsMenuSearchFocusesDirectly
```

Run the methods one at a time: each cold-launches the app itself, and the last
leaves the Library with a typed query in the field. The first method encodes
design 0090's presentation contract — a cold ordinary Library shows no search
field or magnifier — and on 1.0.3 (24)-beta1-debug (6f73fad) it **fails by
design**: the stacked native field stands at {{16, 117}, {370, 44}}, hittable,
on every cold Library presentation (the reported #332 checkpoint defect; the
empty Library shows it too). The second taps the field, types `Short`, and
requires the typed text read back from the field plus the fragment still
matching the fixture row — first-responder proof that does not rely on the
software keyboard, which a connected Mac keyboard can hide. The third opens
`…` › Search and requires input with no second tap on the field, then
`No documents found` for a no-match query; both passed on the same build.
What these cannot prove: pull-to-reveal on a non-standing field, scroll
restoration, cancellation identity, Folder-page behavior, lifetime across
background/relaunch, keyboard shortcuts, large text, iPad layout.

Two diagnostic methods (2026-10-28, unchanged beta1, parent follow-up) record
frames instead of asserting acceptance — `exists` is not visibility, so every
observation pairs `hittable` with the exact frame:

```sh
bash test/manual-test/kit/run-probe.sh LibrarySearchProbe SIMULATOR_UDID /tmp/openreader-search-01 \
  -only-testing:LibrarySearchProbe/testDiagnosticOneRowScrollFrames
bash test/manual-test/kit/run-probe.sh LibrarySearchProbe SIMULATOR_UDID /tmp/openreader-search-01 \
  -only-testing:LibrarySearchProbe/testDiagnosticLongListScrollFrames
```

The first runs on a one-row Library (no scroll range: nothing moves, field
frame constant). The second needs real scroll range: twelve temporary `Scroll
Diag NN of 12` fixtures staged through the Inbox + harness `add`. It found
that **neither coordinate press-drags nor `swipeUp(velocity: .fast)` scroll
this list at all** on this device — XCUITest taps and typing do land, so the
eaten synthetic gestures are the same bridge class as the eaten taps in
`pitfalls/mcp.md` — and that the collapse question must be answered by
driving the FlatList's own `scrollToOffset({offset: 400, animated: false})`
through `cdp.cjs --eval` (fiber walk for the 13-row FlatList instance, the
`reading.cjs` walk pattern). With the offset genuinely at 400 (rows 12–10 out
of view) the native field stayed standing, interactive, in an unchanged
header: `hidesSearchBarWhenScrolling` never collapses this bar, so the cold
defect is not an initial-layout state (H1) and not a re-expansion (H3) — the
list and the native header are disconnected for collapse purposes (H2),
consistent with `RNSScreenStackHeaderConfig.mm:607` mapping the prop onto a
`UINavigationItem` whose search bar UIKit never associates with the React
scroll view. The one-row/empty case cannot collapse at all: with content
shorter than the viewport no offset is reachable.

On this device's AXe/mobilebuildmcp bridge, synthetic swipes are eaten exactly
like the taps recorded for 2026-10-28; scroll-collapse checks must either use
the CDP drive above or a fresh device that accepts synthetic touches.

## Pending-lookup continuity: a held-response gate (#346)

The app's own lookup timeout is **15 seconds** — any hold longer than that
fails the lookup honestly ("The service took too long. Try again."), which is
not a fold effect. To hold a real response in flight across a fold and still
release it inside that window, install a test-only fetch wrapper in the app's
Hermes runtime over CDP **before** the lookup (the four
`lookup-fetch-gate-*.js` scripts here; `cdp.cjs --eval`, `OPENREADER_METRO`
set):

```sh
OPENREADER_METRO=http://127.0.0.1:8346 node test/manual-test/kit/cdp.cjs \
  --eval test/manual-test/library-and-reader/lookup-fetch-gate-install.js
```

The wrapper intercepts every English entry request to `api.dictionaryapi.dev`,
records its URL, calls the **original fetch once per request**, awaits the real response, and
holds its delivery on an explicit Promise until `gate-release.js` runs; the
abort signal is tracked (`aborted`) and rejects the held work without masking
cancellation; `gate-restore.js` puts the original fetch back. Read state with
`gate-state.js` (`{now, installed, count, waiting, aborted, requests}`). Each
request records its `url` plus `startedAt`, `heldAt`, `releasedAt` and `abortedAt` in the app's
clock. A release reports how many responses were actually delivered; an already
aborted promise cannot be reported as released. Label the held state
as **not a real network delay** — the response has arrived; only its delivery
is held.

Both CDP coordinators mark the gate with a unique run ID. They try to
restore it even when the install reply is lost. Check the final report for
`cleanup: restored`; a cleanup error leaves the attempt incomplete. The app
expires a coordinator's gate after four minutes, covering staging, lookup,
native review and teardown. This fallback leaves the 15-second lookup
deadline unchanged. Standalone installs still require explicit restoration.

Establish a normal-request control, calibrated word point, permitted recipient
and owned Device Hub identity before the timed sequence. The coordinator
`pending-lookup-fold.cjs` installs the gate itself, retains one CDP connection,
and writes `OUTPUT.ready`. Start the attach-only native long-press probe only
after that receipt. Run both as joined children of one foreground script under
`ios_guard.py`; the coordinator must run **alongside** the probe, not after
`run-probe.sh` returns. XCTest result collection can consume the entire request
deadline after the actual long press has already started it.

```sh
node test/manual-test/library-and-reader/pending-lookup-fold.cjs \
  "OWNED_DEVICE_NAME" http://127.0.0.1:METRO_PORT \
  /tmp/ATTEMPT/verified-fold.sh /tmp/ATTEMPT/pending-result.json
```

The caller supplies a bounded `verified-fold.sh` that checks the selected owned
window and performs one real closed-to-inner system pose action. It does not
launch the app or inject dimensions. The coordinator watches for a real held
response, refuses an already-aborted or too-old control, performs that action,
requires an actual app-window dimension change, and releases before twelve
seconds from the request start. It records both app-clock timestamps and window
measurements; it restores the original fetch even on a failed control. Use a
new output path for every attempt and preserve failures. Never delete an old
output to bypass the coordinator's overwrite refusal. The caller must propagate
its nonzero exit, not end with an unconditional success. A failed wait retains
`lastControlState`; the coordinator's top-level `startedAt` is its own start,
not proof that an app request started.

A successful coordinator result proves only timely response delivery across the
verified window change. The caller must still assert the selected text and
actual definition in the same native Drawer, with no duplicate request. Native
selection, task state and result visibility are separate observations. Never
combine the gate with `watchfetch`/`breakfetch`: they replace global fetch and
would stack wrappers. A timeout before the fold is an invalid control, never a
fold-induced application defect.

The press probe attaches to the running app and takes its point from a file
(`LookupFoldPressProbe`). Supply four numbers, `X Y WINDOW_WIDTH WINDOW_HEIGHT`,
through `PRESS_POINT_FILE`; when runner environment forwarding is unavailable,
write `/tmp/openreader-lookup-SIMULATOR_UDID.point` using the uppercase UUID.
The probe refuses missing input, a dead/background target, out-of-window points,
or geometry different from the calibration. Remove the point file afterwards.
Calibration from `lookup-word-frame.js` is answered
on the `[probe]` log line, not `[hx]`. Before a new control, **assert the old
Drawer is closed and the DOM selection is empty**; a completed drag command
alone does not establish either. An open Drawer changes the hit-test mapping.
If its drag-close channel fails, use reliable native navigation away from and
back to the held Reader, then recheck both preconditions and recalibrate.

The initially selected fixture word need not be `hope`: correlate the recorded
request URL with the actual before/after selected word and delivered definition.
Counting all requests to this service also catches an unintended change to a
different word after reflow; a hope-only predicate would silently miss it. The
renderer retains the exact range across redisplay; verify its boundaries with
`lookup-dom-range.js`, and label visual highlight/handle evidence separately.
Historical run measurements belong in `notes/`, not a current behavior claim.

## Share a full-screen illustration on iPad

Open a Document illustration full screen in a regular-width iPad simulator, then run:

```sh
bash test/manual-test/kit/run-probe.sh IllustrationShareProbe SIMULATOR_UDID OUTPUT_DIR -parallel-testing-enabled NO
```

The probe taps Share illustration, waits for the system Copy activity, captures the presentation, then taps outside it. The original button must be hittable at the same position after dismissal. No share destination is selected.

## Double-tap to choose a sentence (#555)

Start in Settings → General on a connected Debug simulator with the switch
off. Use the [shared guard and readiness checks](../kit/ios-verification.md).
Set `SIM` to the assigned UDID, `PORT` to its Metro port and `OUT` to a
disposable build directory outside the checkout. Preserve the run logs.

```sh
TEST_RUNNER_POS_ACTION=toggle TEST_RUNNER_POS_SETTLE=3 \
TEST_RUNNER_POS_LABEL='Double-tap to choose a sentence' \
TEST_RUNNER_POS_EXPECT_SWITCH='Double-tap to choose a sentence=1' \
bash test/manual-test/kit/run-probe.sh PositionChoiceProbe "$SIM" "$OUT/settings" \
  -only-testing:testRunAction
```

Open a Document and pause with the Player visible and Tap Lock off. Choose
a word in a different sentence. Set `X` and `Y` to its current app coordinates
in points. Check the initial cursor with the harness `say` command.

```sh
OPENREADER_METRO_PORT="$PORT" bash test/manual-test/library-and-reader/recorded-touch.sh \
  "$SIM" "$OUT/page" "$X" "$Y"
TEST_RUNNER_OPENREADER_METRO_PORT="$PORT" TEST_RUNNER_OPENREADER_TOUCH_MODE=double \
TEST_RUNNER_OPENREADER_TOUCH_X="$X" TEST_RUNNER_OPENREADER_TOUCH_Y="$Y" \
bash test/manual-test/kit/run-probe.sh ReaderTouchProbe "$SIM" "$OUT/page" \
  -only-testing:testTouchPoint
```

The single touch leaves the cursor alone. After the double tap, check for a
single new `[reading] seek to utterance N` line and confirm the target with
`say`. The Reading stays paused. With Tap Lock on, neither gesture changes
the cursor. Turn both options off and repeat the single tap on a different
sentence. It should move immediately. Remeasure coordinates after every move.

The XCTest result confirms delivery of the gesture. The app log and cursor
establish its effect. See [the touch timing pitfall](../pitfalls/simulators.md#double-taps-on-the-reading-page-555).

## PDF range drags (#624)

Use the synthetic four-page Night Sky or Field Notes on iPhone 17 Pro. Stage page 1 at full width with the top of the page just below the title bar, the Player expanded and the first line of page 2 visible above it. Start with no overlapping marks. Check the current Lookup service before selecting text. For Youdao use the Debug harness command `{"do":"breakfetch","host":"youdao.com","from":1}` and restore with `{"do":"unbreakfetch"}` after the probe.

Run `bash test/manual-test/kit/run-probe.sh PdfRangeProbe UDID OUTPUT --mode columns -only-testing:testDrag` under the shared workflow. Use mode `pages` for the page break. Inspect the screenshot and Copy selected visibility in the test log. The XCTest stages the selection only. Touch Highlight, dismiss the drawer and inspect the saved text and geometry. Expect one mark from “A thin crescent moon” through “the path along the ridge” or from “A narrow beam” through “disappears into the mist”, without intervening paragraphs, page number or running header. A green XCTest alone cannot establish that result.

## PDF tile edges (#730)

For Library tap, visible tile completion, swipe and Play measurements, use the [PDF opening probe](pdf-opening.md).

Use a booted iPhone simulator and the current Xcode iOS Simulator SDK. From the repository root, run the production canvas on a generated blank PDF. This probe needs no Metro, speech service or installed OpenReader.

```sh
OUT="$PWD/.tmp/pdf-tile-edges"
python3 test/manual-test/kit/ios_guard.py run --wait 90 --timeout 100 \
  --record "$OUT/guard.json" -- bash test/manual-test/library-and-reader/pdf-tile-edges.sh "$SIMULATOR_UDID" "$OUT"
```

Expect zero failures at 3.2×, 2.6×, 3.8× and fit width. The probe checks bitmap dimensions and corner colours on both plain and highlighted tiles. A 1025th row or column can leave a black line inside a page. For a screen check, follow the voice across a two-column paper. Check the words, their highlight and the spaces between them on both sides of a tile boundary. The probe cannot establish onscreen placement or timing.

## Inspect a paused iPhone Reader after a direct swap

Stage an expanded, paused Document. Run `bash test/manual-test/kit/run-probe.sh PhoneReaderSwapProbe SIMULATOR_UDID OUTPUT_DIR -only-testing:testRightToLeftSwap`. It checks the actual landscape window and the fixed upper-corner buttons on a right-to-left swap and leaves the device landscape left. Inspect both attachments for upright controls, absence of the Document title and readable content. The Play label alone cannot prove audio state. Restore portrait manually when landscape delivery is unnecessary.

For the return path, start in portrait Library with the desired row fully visible and run the same command with `--mode "DOCUMENT TITLE" -only-testing:testLibraryRoundTrip` instead of the swap method. Use a unique title. Inspect the retained Library image after Back. The Library must stay landscape and accept another tap on the Document.

## Record Library return through rotation and Back

Start in portrait Library with two read PDFs showing distinct known percentages, an unrelated EPUB and an unread PDF visible. Put the first PDF near the top so it stays hittable sideways. Use unique titles without a vertical bar. Start a continuous simulator recording before the test. In the same [guarded phase](../kit/ios-verification.md), run

```sh
bash test/manual-test/kit/run-probe.sh PhoneLibraryReturnProbe SIMULATOR_UDID OUTPUT_DIR \
  --mode 'left|PDF TITLE|EPUB TITLE' -only-testing:testReturnToLibrary
```

Use `right` for the other device direction. The probe attaches to the running app, taps the PDF, turns sideways, taps Back, turns upright in Library, then taps the EPUB and Back. It never plays audio. Stop recording with SIGINT after Library settles. Confirm rendered text in both Reader attachments. A passing XCTest establishes the route and eventual visibility of the tapped PDF percentage. Score both transients separately from the recording.

- Compare the artwork and action edges on several rows against the initial portrait frame throughout the upright turn. Track the navigation buttons too. Distinguish a moving rotation animation from rows still narrowed after the navigation buttons reach their portrait positions.
- Starting at the first legible subtitle prefixes during EPUB Back, verify both PDF percentages frame by frame through settle. Check that the EPUB keeps its own percentage and the unread PDF stays at Not started. Use original frame timestamps and report any gap across the change.

## Cancel and complete a landscape Back gesture

From portrait Library with the desired row fully visible, run `bash test/manual-test/kit/run-probe.sh PhoneReaderEdgeProbe SIMULATOR_UDID OUTPUT_DIR --mode "DOCUMENT TITLE" -only-testing:testInteractiveBack`. To bring a lower row into view first, start at the top and use `-only-testing:testStageRow` with a separate output directory. Use the title exactly as Library displays it, without the progress and format suffix.

The probe taps the row and turns the phone landscape right. It drags from the left edge to 19% and 83% of the width, holding each for 1.2 seconds before release. Capture a simulator screenshot during each hold to verify Library actually appears behind the moving Reader. A cancelled gesture and a missed gesture can leave identical final frames. Inspect the attachments after release for a readable landscape Reader and then landscape Library. The last tap must reopen the Document. No playback is required.

## Navigate to Settings while the phone stays sideways

Stage Library and run `bash test/manual-test/kit/run-probe.sh PhoneSidewaysNavigationProbe SIMULATOR_UDID OUTPUT_DIR`. The probe turns the device landscape right, taps Settings, checks for General, taps Back and checks for the Library settings button again. Inspect all three attachments, and check the orientation events between the taps for an unexpected portrait transition. It leaves the device sideways for a separate cold launch check. It does not launch the app or test startup.

## Scroll between the floating Reader buttons

Stage an expanded, paused Document with several screens of scrollable content and no setup notice. Use Night Sky R639 in dark appearance for the white PDF edge check, then a reflowable Document. Run `bash test/manual-test/kit/run-probe.sh PhoneReaderGapProbe SIMULATOR_UDID OUTPUT_DIR` for each. The probe leaves the phone landscape left. It scrolls up first to make room for a downward drag from the screen midpoint at the measured button center height.

Compare the before-gap and after-gap attachments. Require the page landmarks to move down under stationary controls, with no system sheet. A green test alone only proves gesture dispatch and Reader controls. Check hidden-left and hidden-right against the expanded captures for the same page origin. Read the top row between the buttons in display orientation, applying the PNG orientation metadata. For EPUB, use `kit/probes/duo-viewport.js` and `kit/probes/renderer-state.js` with the harness to compare the scroll container height to the landscape window height.
