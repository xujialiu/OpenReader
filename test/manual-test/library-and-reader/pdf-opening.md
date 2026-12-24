# PDF Opening Time and Play readiness

Measure two intervals from the release of a real Library row tap. Opening Time ends when the intended page is stable, readable and accepts scrolling. Play readiness ends when the expanded Player's Play is enabled and hittable. Use a configured Voice that can read this Document. Neither interval requires starting speech.

## Stage comparable visits

Use the same PDF, device, OS, build, orientation, fit width, Player height and Voice throughout a comparison. Record a reference screenshot with the expected page and offset independently verified against the original. For a saved Reading Position, verify the **specific sentence**. Page indices in the probe are zero-based. Keep original files, reference images, recordings and raw logs in the ignored attempt directory. Use disposable Library entries for import controls.

| Visit | Before tapping the Library row |
| --- | --- |
| Immediately imported | Start recording **before** adding the original to a clean test Library. Tap its newly registered row as soon as it appears. Record registration-to-tap separately, along with extraction-cache presence. A duplicate that offers to open the existing entry is a different path. Expect the cover for a new PDF. |
| Fresh process with persistent cache | Complete a prior open. Establish and record the saved sentence, leave paused, and confirm the extraction record exists. Terminate and relaunch the same installed copy without clearing its data. Record PID or launch evidence. Tap the row and check whether Library progress already obtained or started its layout. |
| Last Browsing page | Use a Document with **no Reading Position**. Browse to a distinctive deep page without choosing a sentence or playing. Leave paused. Confirm the Library still says “Not started” and the locally saved page has the expected index. Reopen the row. Record separately whether the process was restarted. |
| Warm revisit | Open the same target, leave **while paused**, wait for the Debug Log's `[document] closed`, then tap its row again in the same PID. Verify a new open and the layout source. Restore the test target after each swipe before repeating. |

On a simulator, the data container comes from `xcrun simctl get_app_container "$SIMULATOR_UDID" "$BUNDLE" data`. Use the Library's Document Id without its `sha256:` prefix for `Library/Caches/openreader-pdf-sources/<digest>` and `Documents/pdf-page-<digest>`. Record the cache size and modification time before/after the attempt. A replaced or absent record cannot establish a persistent-cache hit. The Reader's `reader-layout` line distinguishes a new layout request, joining an in-flight request, and reuse from memory. A process restart can still produce a memory hit at the tap. Keep the observed class in the result.

A qualifying Debug trace has `library-row held=false`, a new `[document] opening`, and a new native ready for the same Document. Returning via the Reading Button or tapping the row while its Reading is parked has a separate lifecycle.

Use **Import file** or a real Files handoff to measure production import preparation. The Debug harness's `add` command registers an entry directly through the Library store and skips idle PDF preparation. Label a tap on such an entry as a staged cold control. Include the handoff-to-registration interval and the registration-to-tap lead when comparing normal imports.

## Capture the two observations

Use the [shared simulator lane and readiness check](../kit/ios-verification.md) on the assigned simulator. A Debug build containing **both the JS and native changes** provides the diagnostic milestones. Screen measurements work on an older comparison build as well. Use a stable capture with frame timestamps, an expanded Player, Tap Lock off and unobstructed content. Capture a full-resolution screenshot from the same recording setup for each reference.

1. Start a recording at the Library. On a simulator run `xcrun simctl io "$SIMULATOR_UDID" recordVideo "$OUT/open.mov"` and stop the recorder with SIGINT. On a phone use a timestamped screen recording with an independently observed input interval, or a fixed camera that also sees the touch. On builds without input timestamps, bound the release between a known pre-touch Library frame and the first response to that touch. Include the entire uncertainty interval. A recording that begins after the tap cannot supply the origin.
2. Tap the actual Document row. On the simulator, `python3 test/manual-test/kit/ax.py "$SIMULATOR_UDID" touch "$ROW_LABEL"` sends a 0.2-second touch to the row's exact accessibility label. Start fresh capture before this step. For an immediate-import trial have the operator ready at registration. A probe build or accessibility lookup after registration adds time to the registration-to-tap interval.
3. For Opening Time, watch the unobscured PDF from edge to edge. At the intended stable page, swipe once **inside the PDF**, in a direction with further pages. Confirm recognizable content moves with that swipe and no subsequent automatic jump undoes it. Recheck the original sentence or Browsing page in the pre-swipe frame. An early swipe that changes the restoration outcome is a separate failed attempt. Swipe promptly to tighten the upper bound. Retain partial tiles, blank intervals, wrong destinations and failed swipes.
4. For Play, repeat from the same starting state without swiping. Keep the Player expanded, wait for enabled Play, verify its accessibility state and stop recording. The attach-only simulator XCTest taps a staged row and verifies Play is enabled and hittable. Start the recording before the command. For immediate import use the direct touch so the XCTest build cannot delay opening.

```sh
bash test/manual-test/kit/run-probe.sh LibraryOpenProbe "$SIMULATOR_UDID" "$OUT/play-probe" \
  --bundle "$BUNDLE" --mode "$TITLE" -only-testing:testPdfPlayFromStagedLibrary
```

Keep the zero-failure execution line and enabled-Play attachment. The XCTest timeout bounds the check. Its polling and runtime are outside the Play metric. A readiness result is about the control. First audio requires a separate playback measurement.

## Score the recording

Install Python 3 with Pillow, ffmpeg and ffprobe on the host. Set `OUT` to this attempt's absolute directory under `.tmp/`. The commands below take pixel coordinates and zero-based frame indices. Set the variables from **this** capture. Inspect the exported frames and their original presentation timestamps in `pts.json`, including variable-rate recordings.

```sh
kit=test/manual-test/library-and-reader/pdf-opening.py
python3 "$kit" frames "$OUT/open.mov" "$OUT/open-frames"
python3 "$kit" measure "$OUT/open-frames" --reference "$OUT/target.png" \
  --tap "$BEFORE_RELEASE" "$AFTER_RELEASE" --viewport "$LEFT" "$TOP" "$RIGHT" "$BOTTOM" \
  --swipe "$LAST_PRE_SWIPE" --moved "$FIRST_MOVED" > "$OUT/opening.json"
python3 "$kit" frames "$OUT/play.mov" "$OUT/play-frames"
python3 "$kit" measure "$OUT/play-frames" --reference "$OUT/enabled-play.png" \
  --tap "$PLAY_BEFORE_RELEASE" "$PLAY_AFTER_RELEASE" --play "$PL" "$PT" "$PR" "$PB" > "$OUT/play.json"
```

For `--viewport`, cover the entire unobscured PDF including adjacent visible tiles and page boundaries. For `--play`, include the glyph and button fill. Check that Library, a partial/wrong page, and disabled Play each fail their respective match, and that a known settled control passes. The scorer compares the largest 8×8-patch mean channel difference to the reference (default tolerance 8 on 0–255). Document any calibration and visually inspect the first matching frame. A blank page, flat colour, moving camera, obstructed viewport, or indistinguishable control needs independent visual evidence or a new capture. Inspect actual motion direction and recognizable detail after the swipe.

`targetPixels.ms` brackets the onset of the last uninterrupted matching interval before the swipe. `openingTimeBoundsMs` spans the preceding nonmatching frame through observed real displacement. It includes tap and frame uncertainty and can include operator reaction time. `visiblePlay.ms` separately brackets the enabled appearance that persists through the end of its clip. Both metrics may be scored in one clip if the gesture does not change the Player. A missing metric stays null. Compare individual paired trials, their spread and failed attempts.

## Compare native and JS milestones

Copy the Debug Log with [debug-log.py](../kit/debug-log.py) on a phone, or from `Library/Application Support/debug-log` in the simulator container. Capture the byte offset before the trial and include any new rolled files. Allow the Debug Log's flush to complete. Give the analyser only the fresh lines for this trial.

```sh
python3 "$kit" trace "$OUT/attempt.log" --page "$EXPECTED_INDEX" > "$OUT/stages.json"
```

The clock origin is the RN iOS native touch release in uptime milliseconds. The native ready event samples uptime and wall time together to align the JS log stamps. A clock change, held Reading, missing input timestamp or mixed trials invalidates this comparison. `geometryLoopMs` covers PDFKit page geometry. Native ready follows canvas creation and tile dispatch. `attached` follows JS restoration/dispatch, while `play-enabled` records a React commit with the actual enabled prop. At the first one-finger drag, the canvas checks the current resolution's installed images cover the visible PDF area, excluding overscan. It reports the latest assignment among those images, their page indices and the first real scroll offset change greater than one point. Image assignment can precede final placement and presentation. When gestures or tiles are missing, retain the remaining milestones and inspect the recording.

For a Debug build that logs the `prepared` milestone, `sourceRequestMs` includes the native queue, source and cache work, bridge transfer and return to JavaScript. An import may already be in flight at the tap. `layoutPreparationMs` covers JavaScript layout materialization, and `readerAttachMs` covers the synchronous attach call. These are durations with different starting points. Memory hits skip the source request.

## Host control

On an Apple Silicon Mac with Xcode, run the actual offscreen canvas at 402×620 points and 3× in a Mac Catalyst process. It visits the cover and then the specified target. A fresh invocation creates a fresh process.

```sh
mkdir -p "$OUT"
sdk=$(xcrun --sdk macosx --show-sdk-path)
xcrun --sdk macosx swiftc -O -target arm64-apple-ios17.2-macabi \
  -F "$sdk/System/iOSSupport/System/Library/Frameworks" -I "$sdk/System/iOSSupport/usr/include" \
  -L "$sdk/System/iOSSupport/usr/lib" modules/open-reader-pdf/ios/{PdfSource,PdfSpacing,PdfPrivateGlyph,ReaderPdfViewText,ReaderPdfViewCanvas}.swift \
  test/manual-test/library-and-reader/PdfOpeningCanvas.swift -o "$OUT/canvas"
"$OUT/canvas" "$LOCAL_PDF" "$EXPECTED_INDEX"
python3 test/manual-test/library-and-reader/test_pdf_opening.py -v
```

The host control polls image coverage every 2 ms. It reports geometry and tile completion independently of app startup, React Native, screen presentation, Voice setup and user input.
