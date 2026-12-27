# The kit

What every area uses:

- [ios-verification.md](ios-verification.md): shared admission, readiness,
  one recovery and bounded process-tree cleanup (`ios_guard.py`, `ios_ready.py`).
- `run-probe.sh`: runs any XCTest probe under that guard (below).
- `owned-lldb.sh`: resolves OpenReader within an explicit simulator and verifies
  that PID's executable belongs to the same simulator before LLDB attaches
  (below).
- `project.rb`: generates the disposable XCTest project `run-probe.sh` and the
  area scripts build, finding a probe by its file name.
- [`silence.sh`](silence.sh): one simulator's volume plist, set to zero and
  checked ([manual-test index](../README.md#silence-the-simulator-never-the-mac)).
- [`silence-observe.py`](silence-observe.py): bounded, read-only volume-plist
  samples with raw receipts; [diagnostic controls](../duo-verification/diagnostics.md#read-only-observer-and-host-checks)
  give the invocation and limits. It neither changes volume nor proves
  continuing native silence.
- `lock-device.sh` with `DeviceLockProbe.swift`: the simulator's lock button,
  Home, and the lock screen's own Play and Pause (`downloads/download-away.md`,
  `downloads/download-beside-reading.md`).
- `cdp.cjs`: a warning capture or one expression evaluated in the running app
  (below); `cdp-rtt.cjs` and `cdp-profile.cjs` time its JavaScript thread.
- `hx.cjs`: one command to the walkthrough harness; `--code-file` sends a
  probe file's `function probe()` as a `js` command.
- `probe-answers.py`: capture a Debug Log byte offset before sending a
  probe and collect complete answers across file rotation
  ([Reader example](../library-and-reader/bar-title.md)). To print Word Lookup
  events from that offset, run `python3 test/manual-test/kit/probe-answers.py
  lookup SIMULATOR_UDID --offset-file OFFSET_FILE`. For host fixtures, supply
  the same `--log-file PATH` to both commands. A numbered path selects the
  series in that folder. Keep one sender active because the log has no request IDs.
- `ink.py`: text-edge and highlight-band measurements from a screenshot, in
  points at its 3× scale (margins.md, bar-title.md).
- `reading.cjs`: the reading handler's state, pause, and a short Play (below);
  `play-shots.cjs` takes screenshots at chosen moments of one.
- `download-chapter.cjs`: downloads chosen chapters through the app's own
  offline runtime, or lists their ids.
- `node-kit.ts`: what the Node probes against Providers and books share.
- `frame-gaps.py`: hitches in a `simctl io recordVideo` recording.
- `offline-catalog.py`: reads a phone catalogue or takes a local SQLite online backup,
  writes a bounded metadata summary by Document/Voice, and distinguishes all
  sentences saved from Downloaded and awaiting Recheck. Usage and the non-atomic
  phone-copy limitation are in `docs/debug-on-iphone.md`.
- `debug-log.py`: copies the Debug Log off a phone, says what time it covers,
  and collects the phone's system log for that span (below).
- `debug-notes.py`: every Debug Note in a copied Debug Log under its own time,
  with the title and the author's comment (#305); `debug-log-timeline.py
  --around '<its time>'` shows the lines around one.
- `debug-log-timeline.py`: the Debug Log as a timeline, each change with the
  app's state beside it; `phone-hx.cjs`: one harness command to the phone and
  the Debug Log lines that answered it; `probes/`: the `js` probes it sends.
  When to use them is `docs/debug-on-iphone.md`; their flags are in each
  file's header (below, "Ask the app on the phone").
- `alert-input.py`: checked clear/type/readback for one native name-alert field;
  [input-integrity recipe](../library-and-reader/input-integrity.md) gives its
  invocation, artifact contract and separate submit/persistence assertions.
- `device-hub.sh`: what only the Device Hub window can do for a simulated app: Mac key events (`key Cmd+F`), the software keyboard's visibility
  (`keyboard`, `toggle-keyboard`) and the Accessibility inspector's switches (`switch "Reduce Motion"`); the caveats are in its header and
  [pitfalls/mcp.md](../pitfalls/mcp.md), 2026-11-02.
- `ax.py`: the accessibility tree through AXe, and real touches on what it
  lists, the phone's own alert and the rows of a long list included (below).
- `probes/touch-record-arm.js` and `probes/touch-record-read.js`: arm and read a recorder in the
  reader's page for what a touch did there, the events every section document heard (with the
  element hit) and the taps posted to the app. `hx.cjs --code-file` sends them;
  `library-and-reader/recorded-touch.sh` does both around a real XCUITest touch and prints the
  Debug Log since (#336).
- `drawer-edge.py`: where a drawer's top edge is in a screenshot, from its
  grabber, which works in the dark where the drawer's grey is the reader's
  page (#117). `python3 test/manual-test/kit/drawer-edge.py SHOT.png [R G B]`;
  with a colour it also gives the first row in that colour. It cannot tell
  the Drawer Height from `large`: `ax.py UDID tree`'s `Sheet Grabber` value
  (`Half screen`, `Expanded`) usually does — but at 80–90 % the value can read
  `Expanded` while the drawer is still at its custom detent, so past about
  half the screen decide by the edge (62.0 pt is `large`). The header says
  what each offset is.

## Read the accessibility tree, and touch what it lists

```sh
python3 test/manual-test/kit/ax.py UDID tree              # role | label | value | x,y WxH, every element with text
python3 test/manual-test/kit/ax.py UDID find LABEL        # centre x y of the first element with that exact label
python3 test/manual-test/kit/ax.py UDID touch LABEL        # a 0.2 s touch pair on it; prints the point and the time after
python3 test/manual-test/kit/ax.py UDID alert              # the phone's alert (an AXSheet): title, message, buttons; exit 1 if none
python3 test/manual-test/kit/ax.py UDID alert-touch LABEL  # a button of the alert only
python3 test/manual-test/kit/ax.py UDID scroll-touch LABEL # swipe a long list until the row rests on screen, then touch it
python3 test/manual-test/kit/ax.py UDID scroll-to LABEL    # the same, without the touch
```

A tree read has a 20-second deadline and preserves AXe's error in its failure
message. An unavailable tree is not `NO ALERT`. If a first Play is held by
Consent and remote automation fails, use the bounded native XCTest path in
[Consent recovery](../voices-and-providers/consent-recovery.md).

It uses the AXe inside mobilebuildmcp (`AXE` names another; unset, the newest
under `~/.npm/_npx`). A touch is a down/up pair in one call with a 0.2 s delay,
which is what an alert's Allow, a sheet's rows and the player's buttons answer
(`../pitfalls/mcp.md`); it does not start a long press on the reader's WebView,
and a press of 2 s on a `selectable` Text is `axe touch … --delay 2.0` by hand.
A long `ScrollView` lists all its rows in the tree, the off-screen ones with
frames beyond the screen, so one `tree` answers how many rows there are and in
which order. It plays nothing and does not touch the volume. Used by
`settings/acknowledgements-check.py` and
`voices-and-providers/consent-hold.sh`.

## Run an XCTest probe

```sh
bash test/manual-test/kit/run-probe.sh PROBE SIMULATOR_UDID OUTPUT_DIR \
  [--mode MODE] [--bundle BUNDLE_ID] [--expect-player] [-only-testing:METHOD ...]
```

`PROBE` is the class, such as `AlignmentProbe`, whose `AlignmentProbe.swift`
sits in its area's folder. The runner checks the simulator's own volume first,
whether or not the probe plays. A new `OUTPUT_DIR` gets a new project. An
existing one is reused only for the same probe from the same worktree, and
refused otherwise: the project names its Swift file by absolute path. Each run
leaves `result-STAMP.xcresult`, `test-STAMP.log` and `attachments-STAMP/`, and
prints the `Executed … tests` line. Build and test have separate deadlines;
the runner owns the shared slot through cleanup and exports only a completed
result bundle. Budgets, exit codes and recovery rules are in
[ios-verification.md](ios-verification.md).

- `-only-testing` takes `METHOD`, `Class/METHOD` or the full
  `LockScreenProbe/Class/METHOD`. Without it the whole class runs.
- Every other argument goes to xcodebuild unchanged.
- `--mode`, `--bundle` and `--expect-player` are read only by the probes that
  use them: `OfflineProbe`, `ReaderProbe`, `LibraryOpenProbe`, `LockScreenProbe`,
  `TwoFingerProbe` and `SettingsVersionProbe` (`--mode release`: a build without
  Debug Mode, whose version has no `-debug`).

A new probe is one Swift file, `NameProbe.swift` with `final class NameProbe`,
in the folder of the area it tests, and nothing else to register. Write a
script beside it only for what the runner does not do, such as staging, several
runs or reading the screenshots, and let that script call `run-probe.sh`, as
`downloads/two-finger.sh` does.

Measured 2026-09-29 on iPhone 17e (iOS 27.0):

- `two-finger.sh … -only-testing:TwoFingerProbe/testFilesBackTowardStart` built
  and passed in 41 s.
- `NativeReferenceProbe` failed its own `Keyboard has no switches` assertion on
  that runtime's Settings. xcodebuild's status 65 came back, with the
  attachments exported.
- Reusing that directory for another probe, or with a `probe.txt` naming
  another worktree, exited 2 before building.


## Inspect native state without attaching to another session

If the MCP debugger cannot evaluate the needed expression, detach its session
before using the direct LLDB fallback:

```sh
python3 test/manual-test/kit/ios_guard.py run --wait 900 --timeout 90 \
  --record /tmp/THIS-RUN/native-inspection.json -- \
  bash test/manual-test/kit/owned-lldb.sh SIMULATOR_UDID /tmp/inspect.lldb
```

The device must be booted with OpenReader running. The command file must end
with `process detach` and `quit`; keep expressions task-scoped and redact
credentials. The helper resolves the process from that device's `launchctl`,
then requires its executable path to contain the same device's container.
It exits 2 before attaching if the device/PID is missing, ambiguous or belongs
to another simulator. Never substitute a PID from a host-wide process-name
search. Check the LLDB log's target path and final detachment as well.

This establishes target ownership, not read-only expressions or UI acceptance.
Runtime mutations are diagnostic only and must be discarded by relaunching
before acceptance. The host guard tests use fake tools, not a live debugger.

## Read runtime warnings or evaluate a targeted expression

Prerequisites: the current repository's Metro server and one connected OpenReader
Debug target. The script uses Metro's installed `ws` dependency.

```sh
node test/manual-test/kit/cdp.cjs --warnings
node test/manual-test/kit/cdp.cjs --eval /tmp/targeted-expression.js
```

Set `OPENREADER_DEVICE` (e.g. `OPENREADER_DEVICE="iPhone 16"`) when two
simulators share one Metro — two worktree sessions on the same repository,
each with their own device — so the "expected one OpenReader debug target"
check narrows to the named `deviceName` instead of failing on two. With no name, standalone `cdp.cjs` requires one OpenReader connection.

The CDP playback probes resolve the booted simulator's UDID to its unique name.
A supplied `OPENREADER_DEVICE` must match that name. Missing or duplicate
matches block the run. `offline-playback.cjs` passes the resolved name into
each `cdp.cjs` call and reads `OPENREADER_DOCUMENT_ID` to target a Document other than the short
fixture's historical id, for a Library seeded with a differently-built copy
of it (same title and chapters, different manifest digest). `OPENREADER_DEVICE`
is the Metro target's name; the silence check is a different question about the
same device and takes its UDID.

Warning capture includes buffered warnings and errors, without verbose stack
traces or ordinary playback logs. No output means no warnings were received in
that capture, not that all interactions have been tested. Restart the app against
a stable Metro before comparing runs: an old `Disconnected from Metro (1001)`
warning remains in the buffer. Keep Metro running for Debug delivery.

Evaluation prints the expression result and fails on a protocol/JavaScript error.
Use synchronous expressions: Hermes can return a Promise object before its work
finishes. Invoking a React handler through this tool is not a physical touch test.
Inspect only task-related state and avoid expressions that return credentials.
The optional final argument selects a different Metro URL.

### Capturing an async event (a WebSocket's `error`/`close`) across two `--eval` calls

Each `--eval` opens its own CDP connection and evaluates one synchronous
expression, so an event that arrives later — a refused WebSocket upgrade's
`close`, for instance — is not in that call's result. Split it into two calls
against the same running app, since Hermes's globals persist between separate
CDP connections: the first arms a listener that pushes each event into a
`globalThis` array and returns at once; after a pause for the network round
trip, the second reads the array back.

```sh
node test/manual-test/kit/cdp.cjs --eval arm.js http://127.0.0.1:PORT   # registers ws.onerror/onclose, returns 'armed'
sleep 3
node test/manual-test/kit/cdp.cjs --eval read.js http://127.0.0.1:PORT  # JSON.stringify(globalThis.__probe.events)
```

Used this way on 2026-09-22 against `wss://eastasia.tts.speech.microsoft.com/…`
with a wrong key, `new WebSocket(url, undefined, { headers: {…} })` produced
exactly the sequence ADR 0037 inferred from source but had not measured on a
device: a bare `error` event, then `close` with `code: 1006` and
`reason: "Received bad response code from server: 401."`. Restart the app
afterwards (or let the next `app.launch()` in a probe do it) to discard the
armed global.

## Inspect, stop or briefly exercise the reading handler

```sh
node test/manual-test/kit/reading.cjs state
node test/manual-test/kit/reading.cjs pause
node test/manual-test/kit/reading.cjs play-for 5 SIMULATOR_UDID
```

Open a Document first. `play-for` requires an explicitly chosen duration up to
10 seconds and a simulator whose own volume is zero; it names the device so it
can check that, and takes `SIMULATOR_UDID` from the environment instead when the
argument is left out. Five seconds
was used here to establish an active Now Playing session before a paused-card
inspection. The script pauses via both a host cleanup path and an app watchdog.
If either reports an unconfirmed pause, stop in the app and verify its state.
The duration includes synthesis/buffering and does not guarantee that audio
actually started. These handler calls are not touch tests; use `LockScreenProbe`'s `tap`
mode (`lock-screen/README.md`) for that. Run `state` afterwards to verify the final paused state.


## Pull the Debug Log off the phone

A build with Debug Mode (#82, ADR 0054; every Metro build, and a Release build
made with `EXPO_PUBLIC_OPENREADER_DEBUG_MODE=1` as `docs/install-on-iphone.md`
makes it) keeps the Debug Log in its container at `Library/Application
Support/debug-log/`: `debug-log-000001.txt`, `…000002.txt`, …, twenty files of
at most 5 MB (#305), oldest deleted first, one line per event,
`2026-09-29 14:03:12.345 +08:00 [category] message`, and `version.txt`, the
`APP_VERSION` that wrote them. The first launch of a new version empties the
folder (ADR 0082). After the owner reports a fault, roughly when or as a Debug
Note, copy it off and read the lines around that time:

```sh
python3 test/manual-test/kit/debug-log.py IPHONE_UDID OUT_DIR
python3 test/manual-test/kit/debug-log.py IPHONE_UDID OUT_DIR --syslog --pmd3 /tmp/pmd3-venv/bin/pymobiledevice3
```

- It copies the folder with `xcrun devicectl device copy from --domain-type
  appDataContainer --domain-identifier top.xujialiu.openreader --source
  "Library/Application Support/debug-log"` into `OUT_DIR/debug-log/`; if that
  leaves no `debug-log-*.txt`, it lists the folder with `devicectl device info
  files --subdirectory` and copies the files one by one.
- It prints the number of files, lines and megabytes and the first and last
  line's times, local with their offset and in UTC, and writes the same to
  `OUT_DIR/span.txt`.
- `--syslog` then runs `pymobiledevice3 syslog collect OUT_DIR/system.logarchive
  --udid IPHONE_UDID --start-time EPOCH` from the first line's time, and writes
  OpenReader's own lines of the span to `OUT_DIR/system-openreader.txt` with
  `/usr/bin/log show --archive … --predicate 'process == "OpenReader"' --style
  compact`. Every Debug Log line is among them as a default-level line of
  subsystem `top.xujialiu.openreader`, category `debug-log`, beside WebKit's and
  UIKit's. `--pmd3` or `$PMD3` names the executable
  ([pitfalls/physical-iphone.md](../pitfalls/physical-iphone.md) installs it
  into a throwaway venv). The archive runs from that time to now, and the
  phone keeps only about half a day of WebKit's lines, so collect soon.
- Exit 1 means the phone holds no Debug Log: the installed build has no Debug
  Mode, or the app has not run since it was installed.

On the owner's iPhone (iOS 27.0, 0.0.2-beta54) on 2026-09-29 at 20:53 the
whole-folder copy worked: one file, 3,626 lines, 0.6 MB, spanning 11:15 to
20:51; the pitfalls' #82 entry has it working over Wi-Fi too. `--syslog` was not
used that time: a separate `pymobiledevice3 syslog collect --start-time` over
the cable, from 20:25, took 12 s and wrote 325 MB, and `pip install` into a
fresh `/tmp/pmd3-venv` with the commands in
[pitfalls/physical-iphone.md](../pitfalls/physical-iphone.md) succeeded first
time.

What it cannot prove: the listing's JSON shape is `devicectl`'s, read from its
`--help` on Xcode 27.0 and not measured, so the fallback has never run against
a phone. The span and
the summary were checked against Debug Log files written by the test suite's
format. On 2026-09-29 the script also ran against a stand-in `xcrun` and
`pymobiledevice3` that copy two such files: the whole-folder copy, the fallback
through a listing, `--syslog` (`syslog collect … --udid … --start-time` with
the first line's epoch) and exit 1 for an empty folder did what is described
here.

## Ask the app on the phone

```sh
python3 test/manual-test/kit/debug-log-timeline.py OUT_DIR/debug-log --from 'YYYY-MM-DD HH:MM' --to 'YYYY-MM-DD HH:MM'
python3 test/manual-test/kit/debug-notes.py OUT_DIR/debug-log
python3 test/manual-test/kit/debug-log-timeline.py OUT_DIR/debug-log --around '2026-10-20 14:03:12.345 +08:00'
node test/manual-test/kit/phone-hx.cjs IPHONE_UDID '{"do":"navstate"}'
node test/manual-test/kit/phone-hx.cjs IPHONE_UDID '{}' --code-file test/manual-test/kit/probes/renderer-state.js
```

`probes/page-alive.js` asks whether the page is still the one the Reader
opened: when it was created (`performance.timeOrigin`), whether epub.js's
`rendition` and `book` exist, its views, and what each section's CSS
highlights hold (`lit`: the sentence painted and the word). For a blank reader
whose `[renderer]` lines have stopped (#120).

Measured on the owner's iPhone (iOS 27.0.1, `0.0.2-beta73` with Debug Mode)
on 2026-10-01, with the Reader open and the app in the foreground:
`navstate` answered at 02:09:50 and `renderer-state.js` at 02:10:18, both inside
the default 6 s wait, and each run put `{"do":"noop"}` back. The timeline, run
on that day's Debug Log from 01:28 to 01:47, printed the #112 sequence as
`docs/debug-on-iphone.md` step 2 describes it.

What it cannot prove: a command sent while the app runs no JavaScript waits in
`harness.json`, and `phone-hx.cjs` then reports no answer after its wait. That
path has not been run against a phone, and neither has `--restore`.
