# Percentage Margins in Appearance (#344, ADR 0085)

Margins uses the whole available reading window: 0%–25% **per side**, one
percentage point per step, new-install default 5%. Holding either button
repeats slowly and then faster without changing the step size. Release,
cancellation, Drawer closure and endpoints stop it; release adds no step.
Font Size's tap-only behavior and the Player/Library/Settings width caps stay.

## Prerequisites and admission

Read `../kit/ios-verification.md` and hold one guarded phase through readiness,
staging and native interactions. Target the explicit simulator and this tree's
Metro. Reuse an already installed compatible Debug native shell; confirm the
new Beta and live bundle. Do not uninstall or erase a device to test defaults.
Keep app data/backups and artifacts outside the repository. Use a real book
from `~/Works/epub_books` without altering its original.

Open a real chapter, not a centred frontispiece or an indented copyright notice.
The observed report uses Chapter I of Pride and Prejudice. Begin paused.
All geometry/control checks are silent. If verifying Following, complete the
provider/Consent control first, silence that simulator immediately before Play,
measure only the necessary layout transition and stop playback immediately.

## Host regressions

```sh
npx vitest run test/renderer/margins-percent.test.ts test/renderer/appearance.test.ts \
  test/app/margins-migration.test.ts test/app/provider-storage.test.ts \
  test/app/appearance-margins.test.ts test/app/held-reading-tap-lock.test.ts
```

These exercise storage round trips and one-time conversion, actual ReadingView
layout wiring, emitted CSS, and the actual Appearance controls with fake timers.
They do not establish native Pressable timing, browser CSS layout, or resize
continuity; those gates are below.

## Native controls

Open More actions → Appearance. Use real touches for both buttons, not only
harness settings patches. Save the displayed percentage and resulting layout.

`MarginsHoldProbe.swift` drives the stepper with real XCTest touches and is
the working pattern for the tap, hold, cancel and close checks. It attaches to
the already-running app (`XCUIApplication(bundleIdentifier:)`, the #311
pattern), never launches it, and writes timestamp marks with milliseconds to
`TEST_RUNNER_OPENREADER_PROBE_MARKS` (falling back to a temp directory) so an
external script can measure the hold cadence: every step persists synchronously
to `settings.json` (shell's `setSettings`), so a 30 ms poller of that file's
mtime and `appearance.margins` is the write series. First repeat ~400 ms, then
~200 ms gaps to ~1.2 s held, then ~75 ms gaps; release adds no write.

```sh
export TEST_RUNNER_OPENREADER_PROBE_MARKS=/tmp/THIS-RUN/probe-marks
bash test/manual-test/kit/run-probe.sh MarginsHoldProbe SIMULATOR_UDID OUTPUT_DIR \
  -only-testing:MarginsHoldProbe/test02HoldRepeatsThenReleaseAddsNoStep
```

The corrected `test03` uses a fast, short drag out of the button, then the
same drag with a longer dwell as a positive hold control. The corrected
`test04` opens standalone Appearance explicitly, observes two persisted
repeats during a real held touch, and closes that surface through its harness
handler. It requires actual disappearance and a stable mid-range value.
Pass `TEST_RUNNER_OPENREADER_PROBE_DATA` as the explicit target app's data
container. This is **handler-assisted closure**, not concurrent two-finger
native input. No external close watcher is needed. Use
`-collect-test-diagnostics never` to avoid post-failure diagnostic stalls.

The earlier ambiguous target, slow cancellation drag, endpoint-confounded
close and undelivered concurrent AXe close remain failed evidence in the
pitfalls/engineering log. The corrected pair passed two native tests with
zero failures; do not infer that every earlier result was valid.

- A short press changes exactly one percentage point.
- Hold long enough to see slow repeats followed by faster ones; values remain
  consecutive whole percentages. Capture intermediate values, not just an end.
- Release mid-range; verify no extra release step or later changes.
- Reach 0% and 25%; the outward button is disabled and the inward one works.
- Cancel a press before repetition, leave Appearance during repetition and
  close its Drawer during repetition. No timer may continue changing settings.
- Check number/percent/button fit at larger Dynamic Type. The highest sizes
  expose the existing fixed-height clipping in both steppers (#347); report
  that separately rather than calling those sizes passed.
- Font Size still changes only on an ordinary tap, not through held repeats.

## Geometry, rotation and window size

Capture the native reading window dimensions and an actual screenshot. Ask the
existing read-only harness for EPUB geometry:

```sh
node test/manual-test/kit/hx.cjs SIMULATOR_UDID '{}' \
  --code-file test/manual-test/settings/margins-probe.js
```

Require a newly timestamped `[probe]` answer in the app's Debug Log. Preserve
monotonically increasing harness sequence numbers across commands; removing the
file midway and recreating sequence 1 can silently replay an already seen id.
Remove the final harness file before delivery so relaunch cannot replay it.

At 0%, 5% and 25%, each displayed iframe and the native Reader must match the
available reading width, not an 800-point inner column. Computed body padding
must equal that width times the chosen percentage on both sides; body side
margins are zero. At a 1180-point landscape width, expected per-side padding is
0, 59 and 295 points respectively. A paragraph's internal indentation can add
space; ordinary Chapter I paragraphs must not acquire extra wrapper whitespace.

Rotate iPad portrait ↔ landscape and resize to a real narrow window. Verify
that the percentage remains unchanged, iframe widths match the new viewport,
and the computed padding follows that new width. A 5% choice is 41 points at
820 and 59 at 1180. Check Browsing preserves the upper visible passage and a
Reading Position is unchanged. Test Following separately with a working
provider, measured short playback and explicit stop. Use the existing exact-CFI
resize probes under `../place-and-following/` for passage evidence; do not
confuse a constant-width rotation with a real width-changing reflow.

The controls and page must also work in dark mode and in a phone-sized viewport.
A handler-assisted geometry setting is staging, not proof that the native
stepper or rotation input worked. `margins-geometry.py` turns the box checks
into a bounded assertion and saves its result/screenshot:

```sh
python3 test/manual-test/settings/margins-geometry.py SIMULATOR_UDID /tmp/THIS-RUN/landscape-5 \
  --width 1180 --percent 5 --set
```

Omit `--set` when verifying persistence after a native rotation or resize.
For the uncapped exact-CFI driver, pass `--wide-width 820` on an 11-inch iPad
in portrait (1180 in landscape), and the actual `--narrow-width`. The system
may need more than one return-handle drag; `--wide` accepts successive groups
of four coordinates. Inspect the real window instead of assuming one drag
maximized it.

After the explicit local-provider/Consent control, the bounded live test is:

```sh
python3 test/manual-test/settings/margins-following.py SIMULATOR_UDID /tmp/THIS-RUN/following \
  --metro http://127.0.0.1:PORT --axe /path/to/axe \
  --before-width 820 --after-width 375 --percent 5 --seconds 8 \
  --drag X Y TO_X TO_Y
```

Run inside the shared guard. The eight seconds cover two seconds of established
Following, one native one-second drag, and several seconds for subsequent cues.
The test sets only the simulator volume, runs bounded Play with a pause
watchdog/finally, checks monotone cue progression and visible highlight/geometry
at both widths, then clears its recorder. It does not configure providers,
answer Consent, restore changed test settings or certify exact Line Position
or long-duration timing. Summarize frames inside the WebView: the Debug Log
truncates raw frame arrays at 2 KB. Preserve and re-read an existing record
after a failed export rather than playing again just to collect the same data.

## Visible whitespace versus the paragraph boundary (#360)

A short line's end is not the text-column boundary. A one-line paragraph is
also its own last line; ordinary Justify does not stretch it to both edges.
Use `whitespace-probe.js` alongside `margins-probe.js` when the reported empty
area is beside text rather than an obviously narrow viewport:

```sh
node test/manual-test/kit/hx.cjs SIMULATOR_UDID \
  "$(node -p 'JSON.stringify({seq: Date.now()})')" \
  --code-file test/manual-test/settings/whitespace-probe.js
```

Run inside the admitted phase with a Document open and paused. Require a fresh
`[probe]` reply in that device's Debug Log, not an old Metro line. The explicit
epoch-millisecond sequence avoids restarting at 1 after earlier harness cleanup.
Remove the final `harness.json` after collecting the answer so relaunch cannot
replay it. The probe only reads; it neither changes the text nor starts audio.

It reports viewport/stage sizes, iframe-width extrema across all displayed
views, body padding/margins, visible paragraph edges and the rightmost visible
text rectangle with its paragraph box. Detailed summaries stop at three views;
`omittedViews` makes that limit explicit. Text rectangles are not necessarily
lines: inline elements can contribute several rectangles on one line. It
returns no book text. Header/Player occlusion, native side insets and a reading
policy verdict are deliberately not inferred from these DOM measurements.
Capture the active display and pair the answer with current native window and
safe-area measurements using the serial owned-LLDB path in
[the Duo geometry recipe](../place-and-following/duo-rotation.md).

For a native window width W, safe insets L/R and Margins m, the usable width is
W - L - R and ordinary body padding per side is (W - L - R) * m / 100. Add L
and `iframeLeft` to an iframe's paragraph/text coordinates before comparing
with the native window edges. Separate required safe space, chosen Margins,
publisher indents and unused last-line width. An arbitrary left/right visual
imbalance threshold detects an appearance; it is not a correctness rule.

Keep the original Document and settings as the reproduction. A diagnostic
long-paragraph control can distinguish unused line endings from a restricted
column, but changing text in the running page is not an app fix or a preserved
EPUB. Discard such edits by relaunching before final verification; confirm the
original settings and saved Reading Positions are unchanged. Do not remove
safe-area protection, merge paragraphs or stretch last lines merely to make a
short fixture fill the width.

`npx vitest run test/scripts/whitespace-probe.test.ts` checks the collector's
geometry/filtering, private-text omission and bounded output with DOM doubles.
It does not establish WebKit layout, a device reflow, or the absence of every
possible whitespace defect. Actual #360 original/control measurements are in
the engineering log and issue; existing formatting is retained without an app
change for that measured case.

## Migration and persistence

Back up the selected simulator's settings before staging, preserving unrelated
settings. Stop the target app before editing its file; do not edit a live file
and assume in-memory settings changed. Resolve the data container after any
installation. Do not log the whole settings object.

- Legacy `appearance.margins: 8` with no `marginsUnit`, in a 1180-point reader,
  must become `margins: 1, marginsUnit: "percent"` on its first measured opening.
- Visiting Library/Settings or saving an unrelated setting before opening a
  Document must preserve the pending old value as `marginsUnit: "points"`.
- A saved `8` explicitly marked `"percent"` must remain 8%, not migrate again.
- Relaunch, rotate and open another Document: keep the saved percentage.
- A new settings state starts at 5%; failed atomic writes preserve the old
  file/unit (host failure-injection coverage; never fill the owner's disk).

Restore the non-test settings after the migration scenario, retaining the
correctly migrated percentage and original library. Verify the delivered Beta
and ordinary reading page, playback stopped, with the parent-tree Metro live.

## Earlier fixed-point evidence (#84, superseded behavior)

The old recipe measured 8/16/32/48 **points**, with screenshot ink edges
8.0/394.0, 16.0/386.3, 32.0/370.0 and 48.0/354.0 on a 402-point iPhone in dark
mode, and matching 16/8 in light. Glyph antialiasing reached about 1.3 points
outside some rows. The highlighted sentence stayed at y 418.3 at 8, 16 and 48.
That established the old point rule, not percentage behavior on an iPad. Its
migration and default-16 observations belong to that earlier implementation.
`../kit/ink.py` still measures screenshot ink, not CSS boxes or input success.

## Remove book indents

On a portrait iPhone, open Kanski Chapter 16 at Figure 16.1. Set Margins to 5% and record the available width, body padding, image width and caption width. In Appearance, toggle **Remove book indents** below Margins. The image and caption should extend to the text margins, the body padding should retain its previous value, and turning the switch off should restore both widths. Reopen the app with the switch on and check it in another Document.

For list depth, use six numbered or bulleted lists nested inside one another. Relative to the outermost list, their content starts at 0, 8, 16, 24, 24 and 24 CSS pixels. Check that the markers keep their original types. Check a paragraph in a table cell and a preformatted code block for their original alignment, and a fixed-layout page for its original placement.

### Paragraphs with the switch on (#483)

With the Debug app and its Metro connected, generate the one-chapter EPUB and import it through the [walkthrough harness](../README.md#real-books). Open **The Last Ferry**, paused, with Font Size 24 and Line Spacing 1.25×. Run the probe before and after each native switch touch and read the matching HX PROBE answer in the Debug Log.

```sh
npx tsx test/manual-test/fixtures/paragraph-spacing-fixture.ts OUTPUT_DIRECTORY
node test/manual-test/kit/hx.cjs SIMULATOR_UDID '{}' --code-file test/manual-test/settings/paragraph-spacing-probe.js
```

At a 30px line height, the four gaps in the prose should go from 0, 15, 30, 60 to 30, 30, 30, 60 CSS pixels. The two margins inside the quotation collapse to 12px with the switch off and the gap reaches 30px when on. Verse, list and caption gaps stay at zero. With the switch still on, change Line Spacing to 1.5× and then Original. Both give a 36px line in this fixture. Turn the switch off and check for the original gaps and first-line indent. Capture the same passage with the switch off and on.

The probe measures the distance between consecutive content boxes. It cannot prove that a touch reached the switch, that every unmarked line of verse is identifiable, or that a highlight still paints.
