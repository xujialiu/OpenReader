# Merges, seeding and past verification runs

## Verifying #186/#178/#179 on beta18 (2026-10-17)

- **A harness `settings` patch replaces nested objects wholesale.**
  `{"do":"settings","patch":{"sync":{"enabled":true}}}` wiped `sync.url` and
  `sync.username` (the run then failed `Cannot read property 'trim' of
  undefined`), because `setSettings` spreads the patch at the top level only.
  Always patch the whole nested object (`url`, `username` and `enabled`
  together).
- **`debugLog` lines never reach the Metro console.** The Debug Log writes
  `os_log` plus its own files — `Library/Application Support/debug-log/` in the
  app container — while only harness `hlog` lines appear as `LOG  HX …` in
  Metro. Reading sync outcomes from the Metro log alone shows nothing; read
  the newest `debug-log-*.txt` from the container instead.
- **The switch-on sync moment is a free forced-run trigger.** Patching
  `sync.enabled` false→true through the harness flushes `switch-on` forced,
  which bypasses the 60 s retry window a failed run just set — no Sync screen
  typing and no switch tap needed to drive the transport against a local stub.
- **A backgrounded `silence.sh set && nohup … &` list can launch nothing at
  all.** The whole `&&` list backgrounds; if that subshell dies before `nohup`
  starts, the log file is never created and a poller waits on it forever. Run
  the silence check in the foreground, then `nohup` the run as its own
  command.
- **The grep for Metro's bundling line must match its actual text.** Metro
  prints `iOS Bundled 39468ms index.ts (1731 modules)` — waiting on
  `grep Bundling` spins a full timeout window after the bundle was ready.
- **run-probe.sh's generated project scheme is always `LockScreenProbe`,
  whatever PROBE was passed.** The probe class is chosen by the compiled
  sources and `probe.txt` (`SyncSetupProbe from <worktree>`), not the scheme
  name. `-scheme LockScreenProbe` in the xcodebuild line is not a wrong-probe
  signal; killing the run over it loses a legitimate 16-minute build.
- **A harness command replays once at every relaunch**, so a refused save
  re-fires: the `settings` patch that hit an immutable `settings.json`
  replayed at the next launch, raised the save-failure alert again, and that
  stale alert then sat over the later successful save's screenshots. Neutralize
  `harness.json` with a harmless command (`shelf`) before terminating the app.
- **AXe's remote automation session flapped for ~10 minutes** (`Timed out
  creating the simulator remote automation session` on every CLI call and
  finally the MCP server's snapshot too) while another mobilebuildmcp session
  ran elsewhere on the machine, then recovered on its own. Treated as a
  symptom only: the harness (file-based, no AX) kept all state setup moving,
  and `xcrun simctl openurl` handovers and screenshots never needed it.

## Verifying #136: Select from an entry's own actions (2026-10-07)

- `mobilebuildmcp build_sim` hit the known 60 s MCP transport timeout again
  (see **#125 Release verification tooling** in `../README.md`) while its `xcodebuild` ran
  on; the process exited on its own after about 245 s with the Debug products
  written. Same handling as #125: never start a competing build, poll for that
  exact `xcodebuild` to exit, then check `Build/Products`.
- A simulator that lists no app can still come back with old data. `simctl
  listapps` on a previously used test device showed no OpenReader, yet `simctl
  install` re-adopted the device's week-old data container: the Library came
  back already seeded, and a leftover `harness.json` replayed its last `settings`
  patch at first launch (`HX settings patched {"theme":"light"}` in the Metro
  log). The replay was benign here, but a leftover `add` would have imported a
  book mid-run. Before trusting a "fresh" device, read
  `simctl get_app_container UDID top.xujialiu.openreader data/Documents` and
  `harness.json` first, or erase the device.

## Verifying #134: Contents' Downloaded check (2026-10-05)

- **A chapter deleted in Manage and downloaded again in the same process came
  back at once, without a request.** Delete hid the chapter and Contents lost
  its check, but `Download selected` on it then finished instantly: the fake
  speech server's log gained no `text=` line, and the database and Contents
  showed the chapter Downloaded again. The runtime's in-memory clip cache
  still held its sentences, and a download fetches through it, so nothing
  was sent. That is the app saving a request, not a fault in the check, but
  it makes such a run worthless as evidence of a live download. Fix: after a
  deletion, terminate and relaunch the app before downloading again, and
  confirm in the provider's log that the sentences were asked for.
- **After a cold relaunch, an exact-label touch on `The Second Chapter, being
  read` found no element.** While the plan loads, the Download drawer can mark
  another chapter as the one being read, so the `, being read` suffix moves.
  Fix: read the tree again after a relaunch and touch the label as it is now.

## Verifying #115: Play in the middle of the transport row (2026-10-01)

- **On a fresh install the collapse arrow seems dead, and so does every way
  of pressing it.** A fresh Library has no Provider enabled, so the player
  carries `No provider is enabled. Enable one in Settings to listen.`, and a
  note keeps the player open (ADR 0048; `collapsed && notes.length === 0`).
  The tester tried `ax.py touch`, `mobilebuildmcp_tap`, a raw `axe tap` and
  the harness's `collapse`, and put the misses down to eaten taps; all of
  them had landed. Fix: clear the note first, by enabling a Provider (below),
  then collapse. The same rule caught `line-follow.cjs` (#71, further down).
- **`{"do":"settings","patch":{"local":{"baseURL":…}}}` drops the local
  engine, and Play then does nothing that reaches the fake server.** The
  harness's patch is the shallow merge described under #71 batches 3 and 4
  below: naming only `local.baseURL` replaces the whole `local` object, so
  `engine` became `undefined`, the Voice sheet said `Unknown local engine:
  undefined`, the `voice` command left the Voice empty, and three real Play
  touches opened the sheet instead of asking `fake-kokoro.cjs` for a clip
  (its log held only `GET /v1/models`). Fix: send the whole object,
  `{"local":{"engine":"kokoro","baseURL":"http://127.0.0.1:8791"}}`, then
  `{"do":"voice","provider":"local","voice":"af_bella"}` and
  `{"enabledProviders":["local"]}`; `say` then logs `voice=af_bella` and
  `ready=true`, and the first Play asks the consent question (#109).
- **Restarting `fake-kokoro.cjs` with the PID its launch printed left the old
  server running.** `FAKE_PID=$!` from a `nohup … &` in a `bash -c` named the
  wrapper (88831), not the `node` holding port 8791 (88834); the kill missed,
  the new server could not bind, and the 1.5 s `OPENREADER_FAKE_TTS_DELAY_MS`
  it was started for never applied. Fix: stop whatever listens there,
  `kill $(lsof -t -iTCP:8791 -sTCP:LISTEN)`, and read the same `lsof` back
  before starting the next one.

## Verifying #113: the renderer log and the probe channel (2026-10-01)

- **`{"do":"ask","provider":…}` puts no note on the player, even when the ask
  fails.** Verifying that a `js` probe leaves the player's note unchanged
  needs a note first; `breakfetch` + `ask` logged `[provider] … failed` and
  `[hx] fetch refused` but the status line stayed `note=null` — the voices
  ask reports on the Voices sheet, not through the reading's `status.note`.
  The reliable recipe is the play refusal: patch
  `{"do":"settings","patch":{"enabledProviders":[]}}`, send `play` (readiness
  refuses before any audio and sets the note, e.g. "No provider is enabled.
  Enable one in Settings to listen."), `pause`, then patch
  `enabledProviders` back. The note stays while paused and the probe does not
  touch it.
- **`download-chapter.cjs` can finish without printing a `preparing`/
  `prepared` line, because an earlier run already prepared the chapter.**
  After an aborted run, a rerun of the same chapter id shows only
  `[download] continued task submitted … 1 of 1 chapter` and goes straight to
  `state=done` — the preparation lines (`[download] preparing …` /
  `prepared … in NNN ms`) belong to the earlier run. To watch the preparation
  itself, download a chapter id that has not been prepared in this
  install's Debug Log yet.
- **The LogBox banner is not dismissible through `mobilebuildmcp`'s snapshot**
  — see pitfalls/screenshots.md.

## Merging main's #67 and #68 into #71 (2026-09-26)

- **Metro kept "Unable to resolve react-native-teleport" after the merge, even
  once `npm install` had added it.** The merge brought #68's new dependency; the
  running Metro (started before) rebuilt on the file changes, failed to resolve
  it, and did not pick up the package when it appeared in `node_modules`. Fix:
  after a merge that changes `package.json`, run `npm install`, then stop and
  restart this tree's Metro on the same port (`npx expo start --port PORT <
  /dev/null`) and relaunch the app. The native side needed nothing here: the
  installed Debug app already held teleport's `PortalHostView` and
  `PortalRegistry` (checked with `strings` on the app binary); check that before
  rebuilding.
- **`line-follow.cjs`'s collapse did not collapse, so no `bar` message reached
  its recorder.** Its own `ask` answers stay on the player as a note while
  paused, a note keeps the player open, and since #67 it keeps the bar too, so
  the collapse and expand before Play changed nothing and sent nothing. The
  target then missed #67's 54 px of room, and every line read `rest 27.8`
  against a line that was 0.8 px from the program's own target. Fix, in the
  probe: the target is `bar room + (h - bar room - open player) * share`, and the
  bar room is read from the `openreader-bar` rule in the top document when no
  `bar` message was heard. `DURING=collapse` still collapses, because Play clears
  the note first.

## Verifying #71 batch 2

- **A stray `var` inside a comma-separated declaration list is a `SyntaxError`,
  silently — until the code path that holds it runs.** `line-follow.cjs`'s
  `--tap` code read `var h = m.container.clientHeight, var share = R.share
  === null ? 0.5 : R.share, under = …`, added when `--tap`'s target grew the
  same `share`/`open` arithmetic the batch 2 `analyse` code already had. Every
  other run (plain, `--skips`, `--whole`, the new `arm`/`analyse`) never
  evaluates the `tap` string, so this shipped and passed review unnoticed;
  only `--tap` itself would have hit `new Function(...)` throwing `Unexpected
  token 'var'`. Confirmed with `node -e` against the extracted line before
  fixing it. Fix: one `var`, comma-separated declarations, `hit` included in
  the same list rather than a bare `hit = null;` after a stray semicolon.
- **`/tmp/openreader-*` is shared by every worktree on the machine, not just
  this one, and an existing `ManualTests.xcodeproj` there is reused as-is.**
  `player-touch.sh` (like `kit/run-probe.sh`) only regenerates the project
  when `ManualTests.xcodeproj` does not already exist at the given path, so it
  can reuse one across runs for faster incremental builds. `/tmp/openreader-player-touch-02`
  already held a project from a same-named directory an unrelated `ui`
  worktree's session had used earlier that day; the build failed with `Build
  input file cannot be found:
  '/Users/xujialiu/orca/workspaces/openreader/ui/test/manual-test/ios/PlayerTouchProbe.swift'`
  — a different worktree's absolute path, baked into that project by
  `Xcodeproj::Project.new(...).new_target(...).add_file_references([project.main_group.new_file(File.expand_path(source, __dir__))])`
  at the time it was generated. Give every generated project a path that
  includes the worktree's own name (`/tmp/openreader-player-touch-feat-scroll-01`,
  not `-02`) rather than trusting a short numeric suffix to be free.
  `kit/run-probe.sh` records the probe and the tree in `probe.txt` and refuses
  a directory generated for another of either; the scripts with their own
  build step do not.
- **A `section` command sent while playing can take much longer than a few
  seconds to turn into an actual seek, if the target section has not rendered
  yet.** `goToSection` (`use-reading.ts`) calls `bridge.goToSection` at once
  (the page starts moving) but only seeks once that section has reported its
  Blocks; until then the seek sits in `pendingSectionRef`. Jumping from
  section 9 to section 20 (11 sections, several screens each) this way: a
  `say` 3 s after `play` then `section:20` still read back `section=9`
  (unresolved); the same check about 15 s later read `section=20
  utterance=296`. Getting a fresh reading position for a new run needs a wait
  proportional to how far the jump is and how long the intervening sections
  are, not a fixed few seconds — poll `say` until `section` changes rather
  than assuming a short sleep was enough.

## Seeding a real book's place through the harness (#68)

Building `reading-held-book.sh`, which uses the harness's `open`/`say`/`seek`
to position "Shadow Slave — Chapters 1–250" without hundreds of real taps
(README, "Real books"):

- **`date +%s%3N` on macOS prints the seconds followed by a literal `N`**, not
  milliseconds — `%N` is a GNU `date` extension this BSD `date` does not have.
  A harness command built from it, `{"seq":1790354339N,"do":"say"}`, fails
  `JSON.parse` with `Unexpected character: N` and every later `harness.json`
  write with that same broken `seq` template repeats the same throw
  (`HX harness threw: SyntaxError…`) until a plain incrementing counter
  replaces it.
- **Two `harness.json` writes inside the app's own 250ms poll window drop the
  first one.** The poller only reads the file when it ticks, and a `seek`
  immediately followed by a `say` (no delay) can overwrite the file before the
  app ever reads the `seek` — the `say`'s answer then reports the *pre-seek*
  state, silently. Sleep at least 0.5s between a state-changing command and
  the next `send`.
- **A fresh mount of a long book briefly answers `known=0`.** Right after
  `{"do":"open"}`, the harness `say` can report `known=0, section=null` for a
  few seconds while the first sections are still laying out — a real value,
  not a dropped command — so poll for `known > 0` rather than trusting one
  snapshot a few seconds after `open`.
- **A real book's Utterance index (`known`, from `say`) is session-relative,
  not book-absolute.** A fresh mount's initial render window sits around
  wherever the saved place resolves to, not always from the book's true
  start, so the same absolute number (`utterance: 619`, say) lands in a
  different chapter after a different resume anchor — confirmed by seeding
  the same number twice, once landing near "Chapter 3" and once, after the
  saved place had moved, near "Chapter 19". Always compute the seek target
  from *this* session's own fresh `known`, never a number left over from an
  earlier run.
- **`field() { echo "$1" | grep -oE … }` with no `|| true`, under `set -e -o
  pipefail`, silently kills the whole script with no message** the moment the
  pattern is absent (a blank status line from a `say_status` timeout, in
  particular) — `pipefail` makes the unmatched `grep`'s exit status the
  pipeline's own, and with nothing to catch it, `set -e` exits immediately.
  The failure looks like the script simply stopped after its first line of
  output. Every pipeline ending in a `grep` that can legitimately find
  nothing needs its own `|| true` (or an equivalent fallback), not just the
  call site's.
- **Leaving a real book's reader while paused, right after a harness `seek`,
  did not reliably persist the seeked place** to the Library's saved
  position — `shut` (the same `goBack` the back arrow calls) sometimes left
  the entry's stamped anchor exactly as it was before the `seek`, even
  several seconds later. Root cause not isolated. Workaround: do not leave
  and reopen to seed a position; seek the already-open, live reader and hand
  it straight to the real-touch suite paused there — the probe's first touch
  is Play, never a tap that assumes the seeded place was saved.
- **`silence.sh check … && echo ok` on its own line, followed by unrelated
  commands on later lines, does not gate those later commands** — only `echo
  ok` is conditional on the check. A `bash silence.sh check … && echo ok`
  whose check actually failed (volume had drifted to 60, most likely an
  output-device change per the rule above) still let a `send '"do":"play"'`
  a few lines later run and play audibly for a few seconds (2026-09-26,
  verifying #68's provider-change check). The `&&` has to chain every command
  that plays anything, in the same statement, not just the first one after
  the check.
- **`sim_volume` going back to 60 with no boot correlates with the app being
  terminated and relaunched.** Seen again 2026-09-26, twice in one session,
  independently verifying #67: `check` failed right after a plain `simctl
  terminate`/`launch` cycle between test runs, with no other simulator or app
  activity in between either time. Consistent with, and narrowing, the
  2026-09-22 note above ("only the app had been terminated and relaunched in
  between, several times") — still not root-caused, but `check` (chained to
  the play, on one line) right after
  any relaunch, not only after a boot, is confirmed necessary again.

## Independent verification of the collapsed player and its edge swipe (#67)

Beyond the implementer's own `reading-button.sh` run: `ReadingButtonProbe`'s
`testEdgeSwipeReliabilityMeasurement`, `testReadingButtonDuringBufferingAndWaveform`,
`testCollapseRestoreAcrossUtteranceChange` and `testContentsRowLandsBelowBar`,
plus harness sequences for the failure-note and dark-theme checks.

- **`ReadingButtonProbe.openPaused`'s own "Expected the bar shown" can fail
  for a reason that has nothing to do with the test method it is reported
  against.** A `-only-testing:testContentsRowLandsBelowBar` run that itself
  left the fixture's Contents sheet open (its first version tapped an
  `unreachable` row, below) meant the *next* `-only-testing` invocation's
  first `openPaused` inherited that open sheet; its own back-button recovery
  loop could not close it, and it failed at its own `barShown` assertion.
  XCTest reports the failure against the calling test's name but the source
  line is the helper's own (`openPaused`, not the caller) — read the line
  number, not just the test name, before concluding the *caller's* logic is
  what broke. Fix here matches "The harness's `open` pushes the Reader over
  whatever the stack holds" above: relaunch the app (a clean `.activate()`
  onto a stuck sheet does not clear it) before the next run, every time a run
  might have left the screen somewhere unexpected.
- **The fixture's own Contents rows are all `unreachable`.** `A Short Test of
  Reading Aloud`'s `nav.xhtml` (`short-test-fixture.ts`) does not match
  `contentsOf`'s own comparison against the spine hrefs the document message
  reports — `contents-sheet.tsx` shows its dedicated note, "None of these
  rows names a file in this book… so the list can be read but not followed",
  and a tap on a row does nothing (measured: the sheet stayed open on the row
  tapped, 2026-09-26). Pre-existing, unrelated to #67. Use a real book (Shadow
  Slave — Chapters 1–250, or another `~/Works/epub_books` part) for anything
  that taps a Contents row to navigate; the fixture is fine for everything
  that only opens the sheet and reads it.
- **A long, tight loop of taps needs the LogBox-banner guard on every tap, not
  only ones "near the bottom of the screen."** `testEdgeSwipeReliabilityMeasurement`
  (40 trials, several minutes, repeatedly pressing Play/Collapse/the Reading
  Button/"Return to the reading") lost the rest of a run to `Failed to tap
  "Return to the reading" Button: No matches found`, immediately after an
  `.exists` check on that same element had just returned true — a stale
  reference from a navigation transition still in flight, not the banner
  this time, but the fix is the same shape: clear the banner and tolerate one
  stale element with a short settle-and-retry before tapping
  (`ReadingButtonProbe.safeTap`), rather than a bare `.tap()`, anywhere a
  probe taps the same handful of controls dozens of times in a row.
- **Comparing ink against a baseline taken before the page has settled reports
  "the text moved" for a move the test caused, not the app.** Measured
  2026-09-26: skipping forward from wherever the fixture was left (not the
  first sentence, deliberately, to give the voice's own centring something to
  scroll) and capturing ink 0.6 s after Play, then again right after
  Collapse, read `rows-differing=394 of 580` and the first line 14 points
  higher — Play's own centring (ADR 0011) was still settling into the new
  Utterance when the "before" sample was taken, and the difference measured
  was that settling, not the collapse. Replacing the fixed 0.6 s wait with
  `settledInk` (already in `ReadingButtonProbe`, built for exactly this) before
  the instant-of-collapse comparison read `rows-differing=0 of 580` both ways.
  Any before/after ink comparison taken less than a few seconds after a Play,
  a skip, or a seek needs `settledInk`, not a fixed sleep, for the "before".
- **A duplicate note in the player, and a React "two children with the same
  key" warning to go with it, is reachable by disabling the only enabled
  Provider while the reading is actively trying to speak.** Not an XCTest or
  simulator pitfall — an application observation, kept here because it was
  found via the harness technique "Disabling the active Provider while a
  Reading is held (#68)" above, extended to an actively-playing reading
  rather than one parked in the Library: `status.note` and the separate
  `sayWhatIsMissing`/`readinessSentence` check both independently produced
  the sentence "Fish Audio is disabled. Choose an enabled provider.", and
  `player.tsx` keys its notes list on the note's own text
  (`key={note.said}`), so the identical string twice is both a visible
  doubled line and a React key collision. Reported to the implementing agent
  separately from this verification's PASS/FAIL; #67's own chrome/bar
  behaviour (bringing both back for the note) was correct throughout.

## Verifying #71 batches 3 and 4 (2026-09-26)

- **`line-follow.cjs`'s own `arm` calibration silently dropped `Scrolling`
  back to `undefined`, and General then showed the row with no value at
  all.** Symptom: `Scrolling` (General) rendered as a bare label with nothing
  after it — no "By line", no "Continuous" — while `Line position` on the
  row below it still read "50%" correctly. `FollowingProbe`'s own
  `testScrollingMenuRealTouches` then failed two different ways in a row:
  first `XCTAssertEqual` comparing `[]` (no menu item read as selected)
  against `[""]` (the row's own label, sliced past "Scrolling, ", was
  empty), then (after the row's label came back once the settings were
  fixed) a second, unrelated timing failure. Cause: `arm`'s calibration sent
  `{"do":"settings","patch":{"following":{"linePosition":POSITION}}}` — and
  the harness's `settings` command is `setSettings(was => ({...was,
  ...patch}))`, a **shallow** merge (`shell.tsx`). A patch naming only
  `following.linePosition` replaces the **whole** `following` object, so
  `scrolling` silently becomes `undefined`; `ChoiceMenu`'s own accessibility
  label is built as `` `${label}, ${current}` `` with `current = choices.find(c
  => c.value === chosen)?.label ?? ''`, so an unmatched `chosen` renders (and
  reads back) as `"Scrolling, "` — a real, if empty, value, which is why the
  row still matched `label BEGINSWITH 'Scrolling,'` and the failure looked
  like a menu problem rather than a clobbered setting. This is the same
  shallow-merge hazard the app's own bridge code was written to avoid
  (`setLinePosition`/`setScrolling` "each send the pair, so the program never
  holds half of an old choice" — ADR 0050 batch 4) — the *test harness's*
  settings patch needed the identical fix. `line-follow.cjs` now takes a
  `SCROLLING` env var (default `'line'`) and always sends `{scrolling,
  linePosition}` together; any script or ad hoc `hx.cjs` call that patches
  `following` for any reason must send both fields, never one alone. A
  patched setting has no code-level guard against this — reading
  `saysettings` after any such patch and checking `following` has both keys
  is the only way to catch a repeat.
- **A `press(forDuration:thenDragTo:)` with no `withVelocity`/
  `thenHoldForDuration` intermittently read as a tap-to-seek instead of a
  drag, on this Mac, under this session's load (many `xcodebuild` processes
  across two-plus hours).** Symptom: a drag meant to move the page ~70 px
  instead jumped it ~600 px to a specific sentence, with the Following mark
  staying `A` (not turning to `M`) — exactly what a real tap on that sentence
  does (design 0050: a tap "moves the reading and brings the page with it"),
  not what a drag does. The **same** gesture code, run minutes earlier in the
  same session, had correctly produced a small drag and `M`. `GlideTouchProbe`'s
  own already-proven shape — `press(forDuration: 0.05, thenDragTo:,
  withVelocity: XCUIGestureVelocity(250), thenHoldForDuration: 0.1)` — did
  not reproduce this once it was adopted everywhere in `FollowingProbe.swift`
  in its place. Prefer that exact shape (or `FlingProbe`'s own, for a fast
  fling) over a bare `press(forDuration:thenDragTo:)`; treat a page that
  moved much further than the drag's own on-screen travel, with the
  Following mark not changing, as a sign the gesture read as a tap.
- **One enormous, very fast `press(forDuration:thenDragTo:)` (0.85 → 0.15,
  3500 pt/s) also read as a tap, not a fling.** `FlingProbe.testFlicks`'s own
  proven shape is different in every dimension: a *shorter* travel (0.70 →
  0.30), a *shorter* press (0.01 s, not 0.03), and it is repeated three to
  ten times with a small gap rather than issued once. Reusing that exact
  shape (`fastFling`, `FollowingProbe.swift`) reliably moved the page hundreds
  of points past the visible screen; the single-mega-drag version measured
  above did not reliably do so. Prefer several `FlingProbe`-shaped flicks
  over one large, fast `press(forDuration:thenDragTo:)` whenever a real
  fling — not a controlled drag — is what a step needs.
- **A playing drag after collapse/reopen can enter M and recover to A before the XCTest taps Return.** Measured 2026-09-27 with a raw WebView capture: the final drag delivered 42 `touchmove` events and moved `scrollTop` 2192→2357 while `overflowY=scroll`; the test printed `FOLLOWING drag reached M`, then the raw stream recorded a new `speak … recover` 870 ms after `touchend`, and the following Return tap found no M button. A paused three-drag repeat passed with `A=false M=true`. This is the design's visible-sentence recovery timing, not a swallowed drag; a playing probe must inspect the raw A/M/recover timeline before asserting that M remains. Raw capture: `/private/tmp/openreader-collapse-raw-capture3/collapse-playing-raw.json`.
- **A named Metro log can be stale even while the server is healthy.** During the 2026-09-27 trace, `/private/tmp/openreader-main-beta39-metro.log` had stopped on the prior day while port 8086 served the current bundle; `lsof -a -p PID -d 1,2` showed the live stdout/stderr at the session scratchpad's `metro-8086.log`. Read the descriptor target from the current Metro PID before concluding that a trace or `HX` command was not received.
- **A Metro log that stops changing can mean the reader unmounted, not that
  Metro stopped relaying console output.** `say`/`play`/`pause`/`collapse`/
  `seek`/`section`/`skip`/`js` are only registered by `useHarnessCommands`
  inside `reading-view.tsx`, which exists only while a reader is on screen;
  `shelf`/`settings`/`saysettings`/`open`/`navstate`/`back` live in
  `shell.tsx` and always answer. Symptom: after a run that ended by leaving
  the reader (here, apparently a spontaneous JS reload — Metro logged `iOS
  Bundled Nms index.ts (1 module)` with no source edited — dropped the app
  back to the Library), repeated `{"do":"say"}`/`{"do":"pause"}` sends
  produced no new `HX` lines at all, and the tail looked exactly like the
  already-documented "Metro stopped receiving the app's console lines"
  pitfall. It was not that: `{"do":"shelf"}` (a `shell.tsx` handler) answered
  immediately, proving Metro was relaying fine. A screenshot showed the
  Library, not the reader. Before suspecting Metro itself, send a
  shell-level command (`shelf` costs nothing) or take a screenshot; only
  treat it as the earlier, real Metro-relay pitfall once a shell-level
  command also gets no answer.
- **A spontaneous JS reload (`iOS Bundled Nms index.ts (1 module)` in
  Metro's log, no source file touched) can happen mid-session with no
  action that obviously caused it**, dropping the app back to the Library
  (ending any held reading the way a real relaunch would) and resetting the
  simulator's volume to 60 (the existing "sim_volume can go back to 60…"
  pitfall's list of triggers — "only the app had been terminated and
  relaunched" — should be read to include this). Measured 2026-09-26 across
  a long `FollowingProbe` session: at least three such reloads, roughly one
  per 15-20 minutes of mixed `xcodebuild`/harness activity, cause not
  isolated. `silence.sh check` before every play catches the volume half;
  a shell-level harness command or a screenshot catches the navigation half
  — check both after any gap of more than a couple of minutes between steps,
  not only after an explicit `terminate`/`launch`.
- **`PlayerTouchProbe.testCollapseAndReopenDuringPlaybackRealTouch`'s own doc
  comment ("a real Pause is what reopens the player… so reopening here also
  pauses") is stale against this merge.** It predates `reading-button.tsx`
  becoming its own component, shared with the Library's held-reading button
  (#67/#68), whose doc comment is explicit and current: "never plays or
  pauses… stopping from collapsed now takes two presses instead of one."
  Measured here: tapping the collapsed pill while playing shows the expanded
  player still playing (`Pause` exists, not `Play`); a *second*, separate
  tap on the now-visible `Pause` is what actually stops it. A test (or a
  reading of this file) that assumes reopening pauses will misread "still
  playing" as a failure. Not re-run to confirm whether the older probe
  itself still passes today — its own query, `app.buttons["Pause"]" while
  collapsed`, looks for a label the collapsed control no longer carries
  (`"Show the player"`, fixed, `player.tsx`), so it likely no longer finds
  what it expects either; flagged here rather than fixed, since batches 3/4
  verification is this session's scope, not batch 2's probe.
- **The Library's held-reading button and the in-Reader `M` mark share the
  exact accessibility label `"Return to the reading"`.** `library-screen.tsx`
  gives its `ReadingButton` that label; `player.tsx`'s `FollowingMark` gives
  its own `M` `Pressable` the same string, independently. Harmless in
  practice — the two screens are never shown together, and every method here
  that queries `app.buttons["Return to the reading"]` first knows which
  screen it is on — but a query written without that context could match the
  wrong one if a future bug ever showed both at once. Confirm which screen
  is frontmost (`inReader`/`inLibrary`) before relying on this label.
- **`xcodebuild … test -collect-test-diagnostics never` (used here to avoid
  the documented ten-minutes-on-failure hang) also drops a test's own
  `print()` output from `test.log`.** Every `print("FOLLOWING …")` line
  `FollowingProbe.swift`'s methods write is invisible in the wrapper's log
  with this flag set, even on a pass; only the XCTAttachment screenshots and
  the pass/fail line survive. Screenshots plus the `arm`/`analyse` frame log
  carried the evidence instead here; a script that needs a test's own stdout
  captured should weigh that against the hang risk case by case rather than
  assuming `-collect-test-diagnostics never` is free.
- **A Continuous drift's own step timing needs a different "glide" detector
  than a discrete line change's does.** `line-follow.cjs`'s existing
  `analyse` groups frames into episodes ended by three still frames, which
  almost never happens mid-sentence under Continuous (the drift itself is
  the "still frame" that never quite arrives), so it would read a whole
  sentence's worth of 1 px steps as one giant "episode". `continuous-follow.cjs`
  (new) first tried closing a "run" on any gap over 320 ms of full stillness,
  and still merged several sentences together into one false "glide" (70 px
  over 3408 ms, rate 0.02 px/ms — nothing like a real ~250 ms/20 px glide's
  ~0.09-0.12 px/ms) because ordinary inter-word rests measured here (183-718 ms)
  can be shorter than that gap. What actually tells a glide apart from the
  drift is **consecutive frame index**, not a time gap: a glide moves on every
  drawn frame for its whole span (`[2,3,2,2,2,2,1,2,1,1,1,1]`-shaped, as
  By line's own glides are), while the drift steps once roughly every 100 ms
  (median, measured) with several untouched frames in between. Grouping by
  a minimum run of consecutive moving frames (8+) instead reliably separated
  the two: three real glides at 1.0×, 217-234 ms each, rate 0.115-0.12 px/ms;
  two at 2.0×, 205-302 ms, rate ~0.093 px/ms — both clusters close to the
  ~250 ms figure design 0050 gives for either scrolling mode, and clearly
  apart from the drift's own much slower rate.
- **Reaching the automatic recovery rule's second half — "drag so the
  reading's line is on screen but off the line position" — by reversing the
  same fling that sent it far away does not reliably land there, because the
  reading is a moving target the whole time it is away.** A controlled,
  low-velocity drag (`press(forDuration:thenDragTo:withVelocity:250,
  thenHoldForDuration:0.1)`) repeated three times with only a 0.3 s gap
  between repeats twice registered as no drag at all — the page stayed
  exactly on the reading throughout (still `A`) despite three real touches —
  where the same shape once, or `FlingProbe`'s own repeated-flick shape, has
  been reliable elsewhere in this session; the cause was not isolated
  further, only worked around (space repeats further apart, or use
  `fastFling`). A single `fastFling` flick (`times: 1`) also did not
  register at all, matching `FlingProbe`'s own documented reason for using
  ten repeats rather than one. And a fling's own momentum is not reversible
  by construction: flinging away and then flinging back by the same shape
  measured here landed 3 chapters short of the reading's own current chapter
  (`Chapter 2023` shown against `Chapter 2026` marked current in Contents),
  because roughly a minute of real playback (the far wait, the reverse
  fling, the settle) had let the reading move on meanwhile. **Contents' own
  current-chapter row is a live, always-correct oracle for where the reading
  now is** (it marks `status.section`, not wherever the page is browsing),
  and choosing it while still Browsing is itself just Browsing somewhere
  else (#52) — not one of design 0050's three explicit "ways back" — so it
  reliably closes the gap without ending the test of the automatic path.
  Landing on the reading's own current chapter this way was measured to read
  as `A` within under a second every time it was tried (2026-09-26,
  `far2-04-after-recover-wait.png`), too fast to confirm whether that is
  because the tap lands within the same visible-page check the next cue
  would have made anyway, or because the "already on the page" Contents case
  (ADR 0048) does something more direct — worth isolating further if the
  exact mechanism ever matters, but the observable fact both explanations
  share (no further tap, no Play press, and the page still returns) is the
  one design 0050 actually asks for.

- **The first synthesized drag of an XCTest run is often not a scroll, and a
  drag the page did take was M only by a pixel.** Symptom: `FollowingProbe`
  failed "A real drag did not turn A into M" 5 times in 7 in
  `testReopenAndShotAThenM`, and now and then elsewhere. Two causes, found
  with a touch tracer in the reader (notes, 2026-09-26 16:05–16:25). (1)
  XCTest: in three runs out of four the run's first
  `press(forDuration:thenDragTo:)` reached the page as one `touchmove` and no
  scroll at all; no later drag did. A page that did not move is rightly not
  Browsing. (2) The app: `dragged()` measured the finger in the section
  document's own coordinates, which scroll with the finger, so a 175 pt drag
  read as 8 to 11 px against `DRAG_PX` 10 (#71's fix round: it now measures on
  the screen). Fix in the probe: `dragToBrowsing(app, from, to)` makes a drag
  again, up to three times, only when the screenshot after it is identical to
  the one before; a drag that changed the screen and left A still fails. While
  playing, the moving highlight changes the screen regardless, so a swallowed
  drag there still fails the test: open the book with a tap first, which the
  bespoke methods do.

## Verifying #75: a download beside a Reading (2026-09-28)

- **Every chapter boundary reached while locked stops a locked measurement in
  this branch.** The next chapter's text is prepared only when the download
  reaches it, that preparation does not finish away from the screen, and the
  task goes `preparing` and then `blocked` after 60 s (#76). With this book's
  chapters of 56–95 texts at five at once, the first `playlock` run reached the
  boundary 27.6 s after `background`, inside the 25–40 s the background time
  was expected to last, so it could not show a download going on past it. It
  happened in `home` too, not only locked: the boundary 45 s after leaving
  stayed `preparing` for the remaining 46 s. Fix: prepare the chapters after
  the first in the foreground beforehand with `download-prepare.cjs` (their
  text only, no clip), and enqueue a fresh first chapter followed by them;
  say in the report that it was done.
- **A longest stay on one Utterance "while playing" of 78.6 s was a pause, not
  a stall.** The first version of the sampler's summary took every sample
  that read `playing` and joined the last Utterance before a pause with the
  first after the Reading played again. `download-sampler.cjs read` breaks a
  stay at any sample that is not playing.
- **A drawer probe failed on the test's own scroll.** `testReadDrawer` failed
  with `No ring reads Pause download` (0 on screen, 72 `Resume download`), after
  a CDP `scrollToIndex` had thrown (Pitfalls, cdp.md) and left the list at
  chapters 53–57, far from the chapters being written; its screenshot showed
  `Downloading…` there. The same method passed after `SCROLL_TO` had put the
  row in view (4 `Pause download`). Check where a scroll landed before trusting
  what a probe found on screen.

## Verifying #74: the long-press fix on a fresh simulator (2026-09-29)

- **`TranslationProbe.testLongPressWhenEnabledAndReaderOpen` cannot follow a
  method that leaves the lookup drawer open — including itself.** Its only
  precondition waits 10 s for the player footer's `Choose a Voice`, and an open
  drawer replaces the player footer in the accessibility tree (the drawer holds
  `Close lookup`, `Lookup panel height` and the pronunciation buttons from y≈500
  down), so the run failed at once with `XCTAssertTrue failed` before any gesture.
  The failure attachment's UI hierarchy named the reader's own navigation bar and
  the open drawer, which is what separates it from an app fault: no long press was
  made. Fix: run `testCloseCurrentLookupDrawer` first — it ends with the drawer
  closed and the reader open — or any method that closes the drawer, before it.
- **The simulator's own log classifies long presses the way the phone's
  `long-press-watch.py` does**, with no diagnostic build at all: every long press
  on a word logs `[WebKit:DragAndDrop] Drag session requested` about 0.65 s after
  touch-down (a working press then logs `Drag session failed (missing staged drag
  source)` — on the simulator this is normal, not a failure) followed within tens
  of ms by `[WebKit:TextInteraction] … selectTextWithGranularity:atPoint:`. So:
  `xcrun simctl spawn UDID log show --style compact --start '…' --predicate 'process
  == "OpenReader" AND (eventMessage CONTAINS "Drag session requested" OR eventMessage
  CONTAINS "selectTextWithGranularity:atPoint")'` gives one press per `Drag session
  requested` line and whether a selection began. A press with lookup disabled also
  starts the WebKit selection (the app keeps `user-select: text` for its own
  highlight painting); only the drawer is gated.
- **The post-boot volume reset recurred on a brand-new iPhone 18 Pro (iOS 27.0),
  twice.** `silence.sh set` right after `bootstatus -b` read 0; `run-probe.sh`'s own
  check refused with 60 about ten minutes later, and again 20 minutes after that.
  Nothing had played and no output device changed that the Mac reported. The kit's
  existing rule — `set` again, then let the next `run-probe.sh` check gate the run —
  is what worked; no new fix needed.

## Verifying #88/#89: the drawer's marked chapter beside a Reading (2026-09-30)

- **The marked row is the row of the spine section the Reading is in, and a
  section index is not a chapter number.** My Vampire System — Chapters 1–250
  has two front-matter spine items (253 sections for 250 chapters), so a paused
  `hx.cjs '{"do":"say"}'` reading `section=173` with the position on Chapter
  172's tail sentences ("He didn't want to upset this little family…") marked —
  in the Download drawer opened from the Library while playing and in Contents
  alike — "Chapter 172: Bad Timing", and one utterance later, on Chapter 173's
  first sentence (section 174), both marked "Chapter 173: My Puppet". When the
  brief says "Chapter 173 on the page", read the HX `utterance=`/`section=`
  line before naming the row the drawer should mark.
- **The 10 s window fits the Library → `…` → Download chain, but budget the
  screenshots.** `play-for 10` schedules the in-app pause 10 s after `onPlay`
  (which itself lands about 1.5 s after the spawn); Back, the row's `…`,
  Download and two `simctl io screenshot` calls took about 7 s. Each
  screenshot costs 1.5–2 s — order the steps so the screenshot you must have
  inside the window comes first, and rebuild the timeline afterwards from the
  files' mtimes against `play.log`'s.
- **A screenshot taken 1.5 s after Back still showed the reader.** The
  navigation had not reached the frame `simctl io` captured (the Library was
  only proven by the next taps landing). Take the post-navigation screenshot at
  least 2 s after the tap.
- **Reopening the reader reverted a paused tap-cue to the previous stop.** The
  tap-cue moved the position to "It wasn't too hot…" (the Library row's Last
  read quoted it), but after closing and reopening the reader the paused status
  read `utterance=321` — "He didn't want to upset this little family…", the
  sentence the reading had last stopped on — and playback resumed there. The
  cue did not survive the close/reopen. Reported as a reader finding, not a
  drawer one: the drawer followed the live Reading either way, and the follow-up
  run (paused on Chapter 173's heading) marked "Chapter 173: My Puppet".
- **The Reading Button's playing state is provable from stills by byte-compare.**
  Crops of the button region from two paused screenshots taken ten minutes apart
  were byte-identical, while crops from two screenshots 1.5 s apart during
  playback differed from them and from each other — the waveform animates while
  playing and is static while paused.
- **`cdp.cjs --warnings` caps at 8000 ms**, printing `Warning capture must be
  between 0 and 8000 ms` and exiting after only replaying the buffer — a 30000 ms
  window never listens. Cover a longer interaction with back-to-back 8 s windows,
  one drawer cycle each; each window also replays the warnings buffered before it.
- **No LogBox warnings or errors from the drawer, from either entry point.**
  Three 8 s windows over the whole sequence — Library `…` → Download → close;
  row → reader `…` → Download open from the reader; reader drawer close → Back —
  each printed only CDP's own replay notice `Only limited number of console
  messages can be cached. N messages were discarded at the beginning.` (888,
  897, 906 as ordinary console logs accumulated; the notice is the debugger's,
  not the app's). No `GO_BACK` warning: every `hx.cjs` call had carried the
  harness file's `seq` forward, so no stale command was pending.
- **A reader reopen at a chapter boundary painted blank first.** With the
  position on Chapter 173's first sentence (right after its heading), reopening
  the reader showed nav bar and player over a fully blank page (`rendered=173`
  while `at=174` — the boundary gap); the text painted by itself about 7 s
  later, band on the stored sentence. Transient, self-recovered; earlier reopens
  with the position mid-chapter painted immediately.
- **The held Reading was gone after reader → its Download drawer → Back, and
  only then.** Byte-comparing the Library's bottom-right corner: the Reading
  Button (paused waveform) survived a Library drawer open+close at 00:29 and two
  earlier reader → Back returns (00:12 paused, 00:26 playing), but it was absent
  from 00:35:33 on, after the cycle row → reader → `…` → Download → close drawer
  → Back with the Reading paused. `reading.cjs state` on the Library then fails
  with `Reading handler evaluation failed` (no mounted Player), which is itself
  the sign the held Reading is gone, not that playback runs. The stored Reading
  Position stayed intact (the row's Last read still quoted it). Whether a paused
  Reading adopted by the reader should survive that particular path is the
  implementing agent's call; items 5 and 6 above were both established before
  it, and the leaving condition (Library, stopped) holds.

## A leftover `harness.json` replays its last command at every app relaunch (#95, 2026-09-30)

- **Symptom:** testing the share button's missing-file note, the kept `library/sha256-*.epub` was moved out and `ls` confirmed the directory empty; one probe relaunch later the file was back (its original birth time — an APFS clone), the share sheet rose, and the "missing file" assertion failed.
- **Cause:** the walkthrough harness polls `Documents/harness.json` from `seenRef = -1` at every launch, so whatever command is still in the file runs again. This tree's file still held `{"seq":1,"do":"add","file":"…"}`; the Debug Log shows `[hx] added sha256:…` one second after each `[launch]` line (02:28:37, 02:29:43, 02:31:22, 02:33:36), and `library.add` re-copies the file from `Documents/Inbox` (`add` uses `move: false`, so the Inbox copy survives as a permanent re-adding source). The relaunch had silently undone the fixture change.
- **Fix:** before any test that removes or changes container files across a relaunch, overwrite `harness.json` with a harmless high-seq command, e.g. `printf '{"seq":9999,"do":"shelf"}' > "$CONT/Documents/harness.json"`. Check the Debug Log's `[hx]` lines when a fixture refuses to stay as you left it.

## Verifying #105: a place kept while playing, taken when the reading stops (2026-09-30)

Simulator `iPhone 17 issue105b` (AF2B8F6C-7B2E-40B2-BE63-03AD93F2331E,
iOS 27.0, created for this run), Debug build from this worktree at the fix
commit `cab15f3` (APP_VERSION 0.0.2-beta70), JS from this tree's Metro on
port 8100, narration through the owner's Kokoro gateway (voice af_bella,
headers typed by `ProviderHeaders105Probe`), sync pointed at the local stub
`stub-105.py` on 127.0.0.1:8899, fixture `issue105-fixture.ts`
(`Issue 105 Fixture`, `sha256:d96e1571…`): chapter one holds the long phone
sentence A (Utterance 1, ~26 s spoken at 1.50×), `Phone old continuation.`
(2), `Desktop new sentence.` (3 = B), `Desktop new continuation.` (4).

**Main scenario, real touches (Scenario105Probe, 22:24).** Phone resumed at A
paused; Library = A (Stamp 1790776852047, iPhone-ioldisho); the stub served
B with a newer Stamp (device `desktop-105`) and held Play's GET 4 s. Play at
22:24:27.9 → `play at utterance 1` at 22:24:30.0 (the two-second bound); the
released download adopted B at 22:24:32.1 ("1 places taken, nothing
uploaded") — kept by the playing Reading. Pause at 22:24:36.3, while A was
still being spoken: `pause at utterance 1`, and the kept place was taken —
`[hx]` reads `utterance=3`, the highlight band sits on "Desktop new
sentence." in the screenshot while paused, the Library file holds the
desktop Stamp (1790778234917, desktop-105), and no PUT happened at all
("nothing uploaded" twice). Play again → `play at utterance 3` (the reading
starts at B, "0 places taken, nothing uploaded"), played through B's
continuation and paused; the pause uploaded the phone's then-sentence
("A short second chapter the scenario never renders.", device
iPhone-ioldisho) — a later sentence, never A's continuation.

**Control, real touches (22:56 and 23:46).** Same setup; speech passed into
the sentence after A before stopping: the adoption was kept mid-play
("1 places taken" at +4 s), the reading played on — no seek to B anywhere in
the log — and the phone's own next sentence was written above the desktop's
place ("Phone old continuation.", Stamp 1790783206549, iPhone-ioldisho, at
23:46:46). The next sync moment uploaded exactly that item (PUT #78/#79:
`exact='Phone old continuation.' device=iPhone-ioldisho`), and B appears in
no upload. In both control attempts the reading reached the document's end
before the probe's Pause tap (end 22:56:48, tap 22:56:56; end 23:46:53, tap
23:46:58). So the stop was the engine's own at the end of the book, and the
cursor stayed on Utterance 6, not B's 3. The control's upload was captured
as the written place's next-moment upload rather than the pause poke; the
kept-place-let-go behaviour is the run's own.

**Every XCTest run, as its `test.log` says it** (checked by the implementing
agent against the Debug Log):

| run | method | result | where it came from |
| --- | --- | --- | --- |
| 21:08 | ProviderHeaders105Probe | 1 failure | the probe's own predicate; the gateway answered 200 |
| 21:23 | SavePassword105Probe | skipped | no alert up |
| 21:26 | SavePassword105Probe | 0 failures | |
| 22:09 | testPlayPauseWithHeldDownload | 1 failure | no `Play` in the tree; no handler call |
| 22:23 | testPlayPauseWithHeldDownload | 0 failures | the main scenario |
| 22:26 | testPlayFromAdoptedPlaceThenPause | 0 failures | the second half |
| 22:29, 22:40 | testPlayFromAdoptedPlaceThenPause | 2 failures each | Play hit point `{-1, -1}`; no `play` in the Debug Log |
| 22:54 | testPlayPauseWithHeldDownload | 2 failures | Pause after the end of the book |
| 23:02, 23:15, 23:29 | testPlayPauseWithHeldDownload | 2, 3, 3 failures | Play hit point `{-1, -1}`; no `play` in the Debug Log |
| 23:46 | testPlayPauseWithHeldDownload | 2 failures | Pause after the end of the book |

**Not established here:** the pause from the lock screen / Now Playing (item
3 of the plan) — the engine-self-stop path was exercised repeatedly (every
overshoot) and behaved as the pause does each time, but no lock-screen press
was made. What the run cannot prove: nothing about real devices, drift, or
the desktop plugin's writer.

## Verifying #112: a section crossed away from the screen (2026-10-01)

- **`background-crossing.sh` read a stale status line and voided its own run.**
  - Symptom (ios-tester, 03:33): `VOID: not in section 51 with only 52 rendered ahead`, with the place now in section 1.
  - Cause: the app had been relaunched at 03:29 and sat on the Library. The script took `known` from the last `[hx] playing=` line in the file, written before the relaunch. Its first `seek` went to a Reader that was not mounted and was dropped, so the next one landed on a sentence in section 1.
  - Fix, in the script since: it opens the book first, and refuses a status line older than that.
- **`browse-probe.cjs` read RED on a correct browse.**
  - Symptom (ios-tester, 03:50–03:58, on both *My Vampire System* and the recipe's own *Cultivation Online*): the probe's `page top` was the section before the one browsed to, while the screenshot showed the chosen chapter's heading at the top.
  - Cause: the probe took the page's top at the container's edge. Since #67 the bar's room, the container's `::before` (54 px on an iPhone 17), sits above it, and `landBelowBar` lands a displayed section below that room. The previous section's iframe therefore covers the container's edge.
  - Fix: the probe measures at the edge plus the `::before` height. Re-run at 04:03 on *Cultivation Online*, section 3: `page top=3`, GREEN.
- **A tester run covering many recipes hit the subagent's 30-minute limit.** It ended in the middle of a chapter download (`download-chapter.cjs`, `Command aborted`), before its report, and wrote none of its pitfalls. Every recipe it had finished was recoverable from its transcript. Give a long verification a longer timeout, or split it into runs of a few recipes each.
- **`reading.cjs` answered `fetch failed`** against a Metro on 8112. Its default is `127.0.0.1:8081`, like `cdp.cjs` (pitfalls/cdp.md); pass `OPENREADER_METRO=http://127.0.0.1:PORT`.

## The #119 run (2026-10-01)

- **The harness's `settings` patch sets the app's voice, but a Reading reads the Document's — and a `play` with the latter empty is refused in silence.**
  - Symptom: `{"do":"settings","patch":{"provider":"local","enabledProviders":["local"],"local":{…},"voice":"af_bella"}}` persisted (`settings.json` and `{"do":"saysettings"}` both confirm it), yet the reader's `{"do":"say"}` printed `voiceInUse=null provider=local voice= rate=1.5` with the voice empty, and `{"do":"play"}` produced exactly one Debug Log line — `[reading] play at utterance none, local ` (the voice after `local` is empty) — with `playing` staying false and no note.
  - Cause: the reader is handed `settingsForDocument(settings, documentVoice)` (ADR 0010), and a Library entry with `voice: null` overrides the app's voice with an empty one. `use-reading.ts`'s `build()` then returns a null engine on `!ready.ready` (`missing: ['a Voice']`), and `play()`'s early `setStatus(playing: true)` is followed by the null-engine branch setting it straight back — one `play at utterance none` line and nothing else. The UI's own Play button would have opened the Voice sheet instead (`!settings.voice.trim()` → `setVoicesOpen(true)`), which is why a manual tap never meets this.
  - Fix: after opening the Reader, bind the voice for the Document: `node test/manual-test/kit/hx.cjs UDID '{"do":"voice","provider":"local","voice":"af_bella"}'` (reading-view's harness `voice` → `chooseVoice` → `library.voiced`). The recipe that has always carried both commands (e.g. `../voices-and-providers/consent.md`, `../place-and-following/background-crossing.md`) is right; this note is what the missing second command looks like from the log. Cost here: two silent `play`s before the `[reading] play` line's empty voice was read closely.
  - Gone since #327 (ADR 0089): a Library entry holds no Voice, the reader is handed the app's settings, and the `settings` patch's `voice` is the one every Document is read in.

## Library Search probe controls (#332)

- **An on-screen frame is not necessarily a touchable row.** A result at y=72 sat behind the search header ending at y=176. `element.tap()` logged `Scroll element to visible` before opening the Reader, so the before screenshot no longer represented the captured position. Keep one row identity as the position anchor, choose a fully visible target below the header and above the keyboard/footer, and tap its measured app-relative coordinate. That control restored the same anchor at y=72 before and after on the unchanged native image; do not widen tolerances or compare different top-row identities to excuse drift.
- **A reused XCTest output can enumerate zero tests even after a successful build.** The runner correctly rejects `Executed 0 tests` with exit 69. Preserve the failed artifacts, force rebuilding only this probe's products (or create a fresh probe project tied to the same worktree), and require a real executed-test summary. The precise stale-product cause is unconfirmed. Do not rebuild the app, reset simulator data, spend another recovery, or treat the zero-test run as a pass.

## Download drawer two-finger probes (#334)

- **A row in the AX tree is not a row on the screen.** Symptom: a downward pair started over the drawer's header and chose nothing, with zero callbacks in the app. Cause: the chapter list is virtualized and rows clipped out of its viewport stay in the tree with frames above or below it (`Part 1` at y 454 with the list at y 553.9); a `minY > 320` filter keeps them. Fix: take the list's own scroll view frame (`drawerViewport` in `TwoFingerProbe.swift`), use only rows fully inside it and assert the path's points lie on them before the gesture.
- **An `XCUIElement` found by `boxes.element(boundBy:)` is looked up again at every use.** Symptom: a row read after a gesture was another row. Fix: copy label, frame and `isEnabled` into a value (`DrawerRow`) and touch by point.
- **XCTest's `swipeUp()` on the drawer's list expands the sheet.** Symptom: the viewport changed from `{{8, 553.9}, {386, 204.2}}` to `{{0, 183.7}, {402, 578}}` mid-test, so the remount compared another geometry. Fix: do not use it between steps of a comparison; scroll with a synthesized drag and say so when the drag does nothing.
- **At first presentation a one-finger drag across the drawer's list left the rows where they were, and it was not a lost gesture.** Symptom: 6 of 6 fresh launches, Debug and Release, a synthesized upward drag (0.3 s to 1.0 s) changed neither the rows nor the viewport, while after Back and Download the same drag scrolled, and `swipeUp()` scrolled. Cause: the sheet is at its medium detent with the list at its top, and iOS gives such a drag to the sheet to expand it; a slow drag only bounces it. Fix: expand first with a longer, faster drag (to y 250 in 0.35 s), assert the viewport grew (`{{8, 553.9}, {386, 204.2}}` to `{{0, 183.7}, {402, 578}}`), then scroll and assert the rows changed (`testDrawerScrollKeepsChosen`). The detent stays expanded after Back and Download.
- **A two-finger sweep ending within about 30 pt of its start row's edge lost the start row (#335).** Symptom: 0 to 1 chose only row 1 and 0 to 2 and back to 0 chose none, while 0 to 2 chose 3; the end point alone decided it (10 pt below row 0's bottom edge chose 1, 40 pt chose 2). Cause: the start row's `Pressable` kept the touch and its press retention fired `onPress` at the lift. Fix: `SweepController.guard` in the app, which drops a row's press when a sweep began since a finger last came down on a row; for a probe, vary only the end point by 10 to 40 pt around a row edge before calling a short sweep a gesture failure. The Library did not show it even with the guard made a pass-through (`LibraryTwoFingerProbe.testShortSweepKeepsStartRow`): there the row's press does not fire after a sweep, so a Library pass says nothing about the drawer.
- **`-collect-test-diagnostics never` keeps the probe's `print` lines in `test.log` here.** The README's older warning says it drops them; on this Xcode 27.0 the `VIEWPORT` and `DRAWER` lines were all there, and a failed run exited at once. Without it, a failed run sat more than five minutes in `simctl diagnose`; stopping its `ios_guard.py` with TERM ended it (`cancelled`, 143) with the `Executed … with N failures` line already in `test.log`.
- **After a failed probe the runner terminates the app, and the next `run-probe.sh` refuses at volume 60 after a plain relaunch.** `simctl terminate` then says `found nothing to terminate`. A passed run is no protection: a `silence.sh check` before a terminate-and-launch of the Release app read 0, and `run-probe.sh` then refused at 60 (exit 2, nothing ran). Fix: `simctl launch … -RCT_jsLocation localhost:PORT` (no argument for Release), wait, then `silence.sh set` immediately before `run-probe.sh`, never a check before the launch.
- **`swiftc -typecheck` of a probe needs the platform's `usr/lib`.** Without `-I "$P/Developer/usr/lib"` XCTest's `XCTAssert…` macros are "not found in scope"; with `P=$(xcrun --sdk iphonesimulator --show-sdk-platform-path)`, `-F "$P/Developer/Library/Frameworks" -I "$P/Developer/usr/lib"` checks the file in seconds, before a probe build.
- **A worktree with no `ios/` builds from nothing:** `EXPO_PUBLIC_OPENREADER_VARIANT=debug npx expo prebuild --platform ios` (1.4 min), then the guarded `xcodebuild` of `docs/install-on-simulator.md` with `RCT_METRO_PORT` set to the worktree's Metro (14 min Debug, 5 min Release at a load of 70); the first launch needed neither the precompiled-modules nor the React framework marker fix.
- **The `first` phase of `testDrawerValidGestures` and `testDrawerScrollKeepsChosen` is a first presentation only after a fresh launch.** Symptom: on one Release run its first phase began at `Terminology, being read` while the others began at `Part 1` (334-29 against 334-25, recorded as "varies"). Cause: a passed run leaves the app activated on the drawer, and `openDrawer()` then goes Back from Download and Download, which is a remount, and a remount opens the list at the chapter being read. Measured on one Debug build, 2026-10-31: from a leftover drawer `ROWS first` began `Terminology, being read`, and after `simctl terminate`, `silence.sh set` and `launch -RCT_jsLocation localhost:PORT` it began `Part 1`. Fix: relaunch before each such run.
- **A fold arrow is not in the AX tree, folding moves the rows, and the rows inside the viewport are not all the rows (`testDrawerFoldArrows`, 2026-10-31).** Symptom: the second arrow tap toggled `Chapter 2.1` (chosen 0 to 1), and then, aimed at the right row, the unfold read as `unfolded=false` while the volume was open. Cause: the arrow is a Pressable inside the row's own accessible `checkbox` Pressable, so it is touched by point (`row.maxX - 66`, x 328 in a 386 pt row at x 8); after `Volume Three` folded, its row went from y 558 to y 708 because the list moved up; and `shownRows` lists only rows fully inside the viewport, while the reopened chapters sit below it, rendered but clipped (`Chapter 3.1@758.1` with the viewport ending at 758.1). Fix: find the volume's row again after each fold, and read fold state from `snapshotRows`, every row in the tree. The drawer opens at the chapter being read, so the volume on screen is not necessarily the first.
- **A separate XCTest `tap` lands about 0.1 s after it is made, on top of any sleep, so "a tap straight after a sweep" is timed inside one event record.** In the log of `testDrawerTapsAfterShortSweeps` the `Tap` activity started at t = 16.00 s and its `Synthesize event` at 16.10 s. Fix: a third `XCPointerEventPath` in the sweep's `XCSynthesizedEventRecord`, down 0.12 s after the sweep's lift (`testDrawerTapWithin120msOfSweep`).
- **A relaunch reopens the Folder browsed last (design 0069), so a probe that has tapped a Folder starts its next launch inside it.** Symptom: `UNVERIFIED: need the Folder TapCheck and two Documents at the root in normal mode, have []`, with the Folder's own page (`No documents or folders yet`, heading `TapCheck`, a `Back` button) on screen. Fix: tap the toolbar's `Back` after the launch, before reading the rows (`testPlainTapsOpenAfterSweeps`).

## Verifying #338: a flick that coasts to the top (2026-11-01)

Recipe and results: [library-and-reader/library-search.md](../library-and-reader/library-search.md). `iPhone 17 bug` (iOS 27.0), `1.0.4 (27)-beta2-debug`, a fixed and a pre-fix Debug app swapped on one device, one Metro.

- **A first screenshot with the field already showing made all eight runs `INVALID` with identical numbers.** Symptom: `left_top=True ended_top=False` for every run, the after-versus-top difference 13.87 in each. Cause: `top.png` was taken 20 s after a Settings round trip pressed with a touch pair, which leaves the field up at the top, so no run could "end at the top". Fix: relaunch before the loop; `field-visible.py` now exits 2 with "TOP.png itself shows the field".
- **XCTest drops a path whose moves are closer than about 25 ms, and a pull in the same record took the flick's coast with it.** Symptom: a 300 pt flick in 0.1 s as eight steps moved nothing; with four steps it moved. A flick and a pull in one `XCSynthesizedEventRecord` left the list where the flick's own 660 pt put it, with no coast, while a flick with a tap in the record coasted to the top. Fix: play the flick alone, then the catching finger as a second record (`flickThen` in `LibraryFlickProbe.swift`), which lands 0.22 to 0.25 s after the lift on this machine (`[flick] gap` lines). XCTest flicks are also weaker than AXe's: 300 pt in 0.1 s bounced the list 33 pt, 450 pt in 0.05 s 170 pt, 200 pt in one 25 ms step 194 pt, against 370 to 450 pt for the AXe flick of `flick-to-top.sh`.
- **A failed XCTest run holds the shared slot in `simctl diagnose` for minutes, and the next run waits behind it with its recorder never writing.** Symptom: `[ios-slot] BUSY`, the `Executed … with N failures` line already in `test.log` but no exit, then a `screen.mp4` that does not exist (one `simctl io recordVideo` per device; the first wrapper's recorder was still running). Fix: `-collect-test-diagnostics never` after any run that may fail; to end a stuck one, TERM the inner `ios_guard.py` around `xcodebuild` (`rc=143`, results kept), and check that the video file exists before reading it.
- **A recording's clock is not the log's.** The first frame is 1.3 to 2.3 s after the recorder's start and the file only holds frames where the screen changed, so a `[flick]` mark cannot be turned into a video time. Fix: find the gesture as a burst of frames after a quiet gap (`simctl` videos are variable-rate: a flick and its coast are one burst of about 1 s) and read the rest from the burst, never from the wall clock.
- **The Library actions sheet rises about 0.8 s after its button is pressed, its rising ends a coast, and a 0.04 s press does not select its rows.** Symptom: a Search tap 0.5 s and 0.9 s after the button landed on the page behind the sheet, and the list froze mid-list when the sheet came up. Fix: wait about 1.3 s after the button, press the row for 0.2 s (`tapPath(…, hold: 0.2)`), and take the position the list froze at as the anchor for a restore check.
- **A Settings round trip can leave a dev LogBox toast over y 787 to 834, which eats a drag that starts there.** Symptom: `dragAway` after Back moved nothing. Cause: `Sending onAnimatedValueUpdate with no listeners registered` raises the toast. Fix: start drags at y 760.
- **A downward drag at the top is a pull, so a "go to the top" helper that flicks again commits search.** Symptom: after `goTop` the field, Close and keyboard were up and later assertions failed on every iteration. Fix: lift the finger 30 % short of the top (`goTop` in the probe) and never flick a list that already rests there.
- **`testPartialPullStaysOnPage` attaches without launching, so it fails when the test before it left search open** (`testClearAndCancelRestoreOrdinaryPosition` ends with the field revealed). Run it alone or after a launch.
- **A row template matches its neighbours 84 pt away.** All Folder rows share their icon, so `bounce.py` cuts the whole first row, digits included (0.999 against 0.97 for the row next to it), and counts only matches of at least 0.985.

### Round 2 of #338: the final build (2026-11-01, 04:04 to 04:40)

Same device, `1.0.4 (27)-beta2-debug` again, so Settings cannot tell the builds apart.

- **Settings showed the same line for the first fix and the final build.** Cause: `app-version.ts` read `(25)-beta2` for both, so the line did not advance between them. Fix: read the build from what it contains, `strings -a OpenReader.debug.dylib | grep -c _openReaderCoastCaught` (an instance variable's name is in the binary: 1 on the final build, 0 on the other two), compare the installed dylib's SHA-256 with the derived-data product, and check the source with `git hash-object` on each `node_modules/react-native-screens` file against the `index old..new` lines of `patches/react-native-screens+4.26.2.patch`.
- **Each relaunch is a burst of 10 "field" frames in a recording.** Symptom: scoring every frame of a probe's `screen.mp4` with `field-visible.py`'s own test found 33 field frames in a run that never showed the field, in bursts 18 to 31 s apart. Cause: the app's launch animation is a white (dark theme: black) card, a uniform band over the whole 100 to 187 pt strip, 261 rows against the field's 130. Fix: `field-visible.py --scan` counts a frame only when the app's own bar is on it (the Settings button and the title both have contrast); the launch card has neither.
- **A test that reads the state after a gesture passes a field that is up for 0.15 s.** Symptom: `testCatchTheBounceThenDragUp` and `…FlickUp` passed 8 of 8 (field, Close and keyboard away at the end and 2 s later) while the recording showed the field in 11 to 13 frames of four of the catches. Cause: an accessibility read takes 50 to 200 ms and the field is gone by then. Fix: record the run (`library-and-reader/record-probe.sh`) and scan the video; a gesture that must never show something needs its recording scored, not only its end state.
- **`bounce.py` measures against the page with the field hidden, so a revealed field adds its 54 pt.** Symptom: the same XCTest flick bounced 243 pt on the pre-fix build and 194 pt on the fixed ones, which looked like a damped bounce. Cause: the pre-fix field pushes the first row down by up to 54 pt while the list moves 194 pt; and right after a jump the "54 pt" read is the first row at rest under the expanded bar (182 pt), not an overshoot. Fix: compare builds with the repeatable XCTest flick and read the 50 pt as the field, never as the bounce.
- **`bounce.py --series` times start at the first matched frame, not at the video's start.** Symptom: a flash found by `--scan` (video time) at 26.43 s was looked up in a series that began 0.4 s into the video and read the wrong frames. Fix: add the first matched frame's video time (the recording's first frame when the app was already on the Library), or take both from the same script.
- **An AXe flick bounced 131 to 301 pt today against 369 to 482 pt in round 1, and 275 to 490 pt on one pre-fix build.** Cause: AXe's flick is five to eight touch events whose timing varies ([mcp.md](mcp.md)); the velocity UIKit reads from them varies by up to 1.8 times between runs. Fix: never compare two builds by AXe flick amplitudes from different sessions; compare with the XCTest flick, or run both builds in one session.
- **`ax.py tree` read 9 to 11 s after a relaunch listed the Folder rows but not the bar's `Settings`, `Library` and `Library actions`.** Symptom: twice (04:31 and 04:38) the first lines of the tree went straight from the `Application` to `Flick Folder 01`; a read 3 s later had all three. The screenshot already showed the bar. Fix: wait for `Library actions` in the tree (or sleep a few more seconds) before treating a missing bar element as a defect.
- **`bounce.py` on a whole probe's recording takes minutes, and a command past the tool's 120 s limit is moved to the background and keeps running.** Symptom: a loop over six recordings was moved to the background, and killing its shell left the Python child scoring frames while the next probe was timed. Fix: one recording per command, `--from`/`--to` for a long one, and after killing a background loop look for its `python3` children (`ps -eo pid,ppid,etime,command | grep bounce.py`).

### Round 3 of #338: F1's fix (2026-11-01, 04:57 to 05:30)

Same device, `1.0.4 (27)-beta2-debug` once more. Recipe and results: [library-search.md](../library-and-reader/library-search.md).

- **A drag of 200 pt or a flick of 250 pt cannot show that a caught bounce left its top.** Symptom: with round 2's gestures the "left its top" control failed on the fixed build, which looked like the list sticking. Cause: a list caught about 190 pt past its top is rubber-banded and has to be unwound first. Measured on the fixed build: after `…ShortDragUp` Folder 01 stood at 128 and 102 (waits 0 and 0.15 s) and after `…ShortFlickUp` at 128, with no field and no step in the recording, where a 600 pt drag took the list to -69, -314 and -446. Fix: leave the top with 600 pt drags and 450 pt flicks, keep the short ones as methods without the control.
- **Neither a state-reading probe nor `field-visible.py --scan` sees the list jump.** Symptom: `testCatchTheBounceThenFullPull` and `…ShortPull` passed 9 of 9 while the first row went from 192, 122, 54 or 36 pt past the top to the top in one frame (15 to 33 ms between two frames; 189, 85 and 28 pt at the release of a short pull). Cause: the probes read the end state, and the scan counts field rows, not the list. Fix: `library-and-reader/frame-track.py` writes the first row's offset for every frame (`--catches`, `--series`): a step of more than 60 pt in the first frames after a hold, or a drop to 0 after a hold, is a snap. A spring-back moves at 9 to 11 times the distance left per second (29 pt in the first frame from 189 pt), so only a larger step is one.
- **`--scan` of a probe that opens search on purpose is not 0, and it read the Settings page as a field.** Symptom: the recording of the six regression tests scored 15 bursts, 4 of them (45 and 9 frames, 45 and 8 frames; most rows 211, 163, 210 and 163) at the two Settings round trips. Cause: the Settings page's Back button and title sit where the Library's Settings button and title do, so the app-bar test passes, and its gray grouped background fills the band (the field is 130 rows). A pull's commit is also a burst (7 to 9 frames of up to 68 rows, the field growing before the active field's Close breaks the uniform test), a pull with a preview 38 frames of 130, and a search left open for seconds is one long burst. Fix: `--scan` ignores frames of more than 150 rows (11 bursts left, each placed in the probe's log: 3 commits, 3 menu-Search or results states, 5 Settings-test pulls and searches); judge a probe that opens search by where its bursts are, not by their number.
- **`cv2.VideoCapture.set(CAP_PROP_POS_MSEC)` landed on other frames of the recording.** Symptom: a contact sheet cut at the times of the series showed the list still 190 pt down at 19.55 s where the series had it at rest from 19.425 s. Cause: seeking in the variable-rate H.264 file is not frame-accurate. Fix: read the file sequentially and keep the frames whose own `CAP_PROP_POS_MSEC` is wanted (`frame-track.py` does, and so did the contact sheets of this round).
- **A change to one `if` is in no `strings` output, and the Settings line did not move.** Symptom: `strings -a OpenReader.debug.dylib | grep -c _openReaderCoastCaught` read 1 before and after the round 3 change, and `app-version.ts` was still `(25)-beta2`. Fix: compare the installed dylib's SHA-256 with the derived-data product's, the product's link time with `RNSScreen.mm`'s and the object's, and `git hash-object` of the sixteen files with the patch's `index` lines, then read the method itself: `xcrun otool -arch arm64 -tV OpenReader.debug.dylib` printed `-[RNSScreen scrollViewWillBeginDragging:]` with `ldrb` of the ivar, `tbnz` past `bl _objc_msgSend$openReaderRebindLibraryScrollView`, which is the new condition.
- **`record-probe.sh` writes `OUTPUT_DIR/screen.mp4` with `--force`, so the next run in a reused directory overwrites it, and a foreground command that runs past 180 s is moved to the background with its remaining lines still running.** Symptom: five recordings were wanted from one cached probe build; the second `mv` of a moved command failed with "No such file" because the first copy had already run. Fix: move `screen.mp4` and `recorder-started-at.txt` to a name of the run in the same command line, and use `OPENREADER_PROBE_TEST_SECONDS` for runs of several tests (the default 180 s ends a 383 s run).

## Verifying #151 (2026-10-10, `1.0.0 (8)-beta1`, iPhone 16 Pro sim on iOS 27.0)

- **The Library actions header button is disabled while the folder store has a `problem`, so the drawer's problem-disabled rows cannot be reached through it.** With `library-folders.json` corrupted, the Library shows the problem text and every synthetic touch on `Library actions` (three, of two different forms) answered success and did nothing — the button's `disabled={… || !!problem}` was the whole answer, found only in the code. Before charging a dead header button to the input-eating pitfall (mcp.md), read the state the button is rendered with; and plan the "disabled rows in the Library drawer" check around `busy` being a moment long.
- **A resume inherits a rearranged library.** The run's first half was cut by a time limit mid-verification; the second half's planned selection conflict needed folders the first half's successful moves had already relocated. Re-derive the tree from `ax.py tree` before scripting a conflict or a move, and where a recipe names folders, prefer making the conflict's pair fresh (two folders with the same name in different parents) over assuming yesterday's layout.
- The volume was back at 60 after the run's several `simctl launch`es with no boot (the #146 report, simulators.md), so `silence.sh set` was needed again before any play would have been allowed; nothing played.

## Verifying #212 (2026-10-17, `1.0.0 (8)-beta21`, iPhone 17 Pro sim on iOS 26.5, Gutenberg Pride and Prejudice)

- **Utterance indices are not stable across an app relaunch, so a chapter boundary found by index does not survive one.** Same book, same saved place, three launches: `known=` read 3946, then 2463, then 3368, and the utterance that had been XXX's first (1504 in one list) sat elsewhere after the next. The harness `seek` itself is exact — the `place` line's `mark=…:"…"` names the chapter it landed in — but any script that caches indices across a relaunch seeks to the wrong sentence. Re-probe boundaries with `say` after every relaunch; the block arithmetic (`settled=`) stayed stable where the indices did not.
- **The harness `section` command grows `rendered` but not the Utterance list**: on a 254-spine web novel, `section 120` moved the page (rendered=119/254) while `known` only followed the reading's own vicinity (433). To place a deep reading, loop seek-to-`known-1`; each seek moves the reading to the end of the list, the page follows and renders ahead, and the list grows (there, section 2 → 137 in ~18 iterations). Utterances are segmented around the reading, not around the browsed page.
- **The volume reset to 60 three times in ~45 minutes with no boot** (the simulators.md rule again): each was caught by `silence.sh check` chained before the play, and the refused plays cost nothing. One relaunch-and-recheck cycle per reset; the plays only ever ran behind a zero read.

## Verifying #339: the app's own search field, selection of results and its keys (2026-11-01)

`iPhone 17 bug` (iOS 27.0), `1.0.4 (27)-beta3-debug`, the first native build of the new `open-reader-library-keys` module and the cut-down react-native-screens patch (the build, its record and the tooling are in [library-search.md](../library-and-reader/library-search.md)). Phase 1 failed, so phases 2 to 5 were not run.

- **A bar touch scrolls the list to its top, so `…` > Search loses the position it is meant to restore.** Symptom: `testCancelRestoresNonzeroBrowse` failed twice with `464.0 vs 72.0` (the first row after Close at the list's top, `Scroll Diag 09 of 12` where it stood at 72 before); the XCTest-attached recording of the failed run showed the list jump from its scrolled position to its top in the very frame the Library actions sheet began to rise (16.565 s, the sheet's first frame 16.578 s). Real AXe touches did the same on a fresh launch, from offsets of 49, 358, 369 and 392 pt, six of six, so it is not the probe. A 0.2 s touch pair on the bar's empty area (270, 84) or on the title (201, 84) did it too, and a Settings round trip left the list at its top; a bar item UIKit draws itself (`Select all`, `Cancel`), a row's actions drawer and the Move drawer left it alone. Cause: inferred, not caught: the Library actions and Settings buttons are React Native views inside the bar, so a press on them is also a touch on the bar, which iOS answers by scrolling to the top; conditional breakpoints on `-[UIScrollView setContentOffset:]` and `setContentOffset:animated:` (offset y 0, current y above 1) never fired. The #338 notes already had it (`menu Search from a scrolled list returns to the top on Close`, `testCancelRestoresNonzeroBrowse` failing on both builds). Fix for a test: read the list's offset right after the `…` press, as `restore-trial.sh` does, before blaming the restore; an app fix has to take the position before the press lands.
- **A restore that targets the last 34 pt of the list comes back at 358, whatever the target.** Symptom: scrolled behind the open sheet to offsets 369 and 392, Close put the list at 358 both times (11 and 34 pt short), while 352 came back as 352. Cause: inferred: React Native's `scrollTo` clamps to content minus viewport plus its explicit inset, and a finger can go the home indicator's 34 pt further. Fix: none needed for a probe except a target below the clamp.
- **A device from the previous round holds that round's Library.** Symptom: 16 Flick Folders and `Scroll Diag … of 14` on the device, so `Scroll Diag 1` finds eight documents and `Select all` would read `8 selected` where `testSelectResultsAcrossFoldersAndMove` expects 3. Fix: empty the root through the app (`Select all`, `Delete selected`, the alert), then `stage-search-fixtures.sh`; `cp -Rp` the `Documents` folder once staged.
- **`run-probe.sh` terminates the app after a failed test, and a manual follow-up then drives the Home Screen.** Symptom: `ax.py tree` printed nothing and `axe describe-ui` listed Maps, Calendar and Photos; swipes meant for the list did nothing; one read of a row's y was blank for six commands. Fix: `simctl launch` before any manual step after a failed run, and check the tree's first row names the app before trusting a blank.
- **An LLDB session that never stops cannot be ended cleanly, and ending it killed the app into a host zombie.** Symptom: `owned-lldb.sh` with two conditional breakpoints and `continue` sat at `(lldb) continue` for 60 s after the gesture; `kill -INT` on `lldb --batch` did nothing; `kill -TERM` on the guard (`cancelled`, 143, no leftover lldb or debugserver) left the app as `Z` (defunct, PPID 1), the simulator still listing its job, and the next `simctl terminate` hung for over a minute. `launchctl remove` of the job changed nothing; `simctl launch` started a new process (new PID) without a reboot. Fix: attach only with a breakpoint certain to fire (or none, for a one-shot read ending in `process detach`), and keep the session short; a conditional breakpoint that does not fire is no evidence the call does not happen.
- **`ffmpeg -ss N -i VIDEO -vf fps=2` labelled frames seconds away from their own timestamps in a variable-rate recording.** Symptom: a contact sheet from `-ss 10` showed the drawer open behind a list that a second sheet, read from the start, had at the bottom. Fix: read sequentially with `cv2` and take each frame's `CAP_PROP_POS_MSEC` (what `field-scan.py` does); a failed test's own attachment, `Screen Recording … .mp4`, begins with the tail of the test before it.
- **The Close's xmark does not match its settled template for the first 0.15 to 0.6 s of an opening, with the field already up.** Symptom: `field-scan.py` found "magnifier only" frames (xmark score 0.09) just before each of three segments; the frames themselves (22.77 s and on) show field and Close together. Cause: the glass is still settling. Fix: read a magnifier-only cluster next to a segment as the same field.

### Round 2 of #339: `1.0.4 (25)-beta4` (2026-11-01, 15:49 to 17:15)

Same device, the e318a75 native build with the beta4 bundle (Settings read `1.0.4 (27)-beta4-debug`, the Debug Log's launch line `OpenReader 1.0.4 (27)-beta4`). Recipe: [library-search.md](../library-and-reader/library-search.md).

- **Every drawer opened from a field that has the cursor opens under the keyboard, and its first press only puts the keyboard away.** Symptom: `testFolderGlobalSearchAndLiveMove` found `Move to…` and pressed it, and the drawer stayed on its menu page; an AXe touch pair on it did the same twice. Cause (app): the half sheet's rows from y 560 are under the keyboard (top y 590, `Download`, `Select` and `Delete` not hittable; `Move to…` half covered), and the drawer's React Native `ScrollView` has the default `keyboardShouldPersistTaps` "never", so the first touch on a row above the keyboard (`Rename`, y 535) only puts the keyboard away. The Library actions drawer the same: `Import file` shows, `Select` does not. Fix for a probe: the keyboard's own Search key first (`putKeyboardAway`); the finding is the red `testActionsDrawersAreReachableWithTheKeyboardUp`. Nothing in the host tests can see it.
- **XCTest's `typeText` dropped characters in 2 of about 35 queries.** `typeText("A Short")` left "AShort" (no result, "No documents found", and a selection of nothing that looked like an app fault), `typeText("Scroll Diag")` left "SDiag". Fix: read the field back and type again once after a clear (`typeChecked`); the field's own value is the check.
- **XCTest's `swipeUp` on the results list starts under the keyboard.** Symptom: "The swipe must move the results list" failed with the first row at 190 before and after, in a flow that otherwise passed (query kept, no keyboard after the Reader). Cause: the list's frame is 758 pt tall from y 116 and `swipeUp` starts at 80 % of it, y 722, where the keyboard (top 590) is. Fix: drag from 30 pt above the keyboard (the same run then moved the results from 190 to 72).
- **XCTest's alert frames lag the alert's slide, so a Save pressed right after typing hits the dimmed page.** Symptom: Rename's `Save` pressed (a tap, then a 0.2 s press) closed nothing and saved nothing, five runs; `Documents/display-names.json` never appeared; the alert was dismissed seconds later by the next step. Measured: right after `typeText` Save read `{{205, 482}, {140, 48}}`, two seconds later `{{205, 335}, {140, 48}}`, and the AX tree had its centre at (275, 359), where an AXe touch pair saved the exact name (`display-names.json` held "A Short Test of Reading Aloud"). Two equal reads 0.7 s apart were both the early frame. Fix: wait three seconds, or submit with the Return key (the alert saved on `typeText("\n")`).
- **A rename is in `display-names.json`, so a restored `library.json` brings the old name back only if that file goes too.** Symptom: after a "restore" the root held "A Short Test of Reading Aloud" where `Scroll Diag 12 of 12` had been, and the namesake test started from the wrong Library. Fix: delete the file when restoring a Library that had no renames.
- **In a selection the rows are checkboxes.** `app.buttons["name, Library"]` finds no row once Select is on (`GenericElement … checkbox` in the tree), so "a refused move must move nothing" failed on a correct app. Fix: `app.descendants(matching: .any)` by label.
- **XCTest's `typeKey` reaches no `UIKeyCommand`, AXe's keyboard stopped, and `orca computer` reached the app.** `typeKey("f", .command)` and Escape: four probes failed or passed vacuously (`testModalBlocksCmdF` asserts that nothing happens). AXe `type` and `key` delivered nothing from about 16:08 to the end of the run (the field kept its placeholder with the cursor in it; touches still worked), after typing fine at 16:05. `orca computer hotkey --app pid:DEVICE_HUB_PID --window-id ID --key Cmd+F` opened search at once (`path: synthetic`, `delivery: background`), and the whole key trial of `keys-trial.sh` followed. `orca computer type-text` typed "a" for "Diag 1", and during an IME composition the two keys added "ㄇ" to it: the IME took them, and search stayed open.
- **`xcrun simctl ui UDID content_size …` while the empty Library is up leaves its text clipped.** Symptom: "Library is empty" and the provider note drawn as slivers of their top 15 pt, the AX frames still `24,152 147x24`, after 8 s and after a Settings round trip; a launch at the same size is right (`354x171`, `354x222`), and populated rows re-lay out at once (84 to 300 pt and back). App finding, low severity, not shown to be new. Set the text size before the launch when measuring a layout.
- **The file picker leaves the bar reachable.** With `Import file` open, `axe describe-ui` listed `Adding…` (`enabled: false`, frame 346,66 36x36) and Settings enabled; the picker's own `X` (310,100) returned the item to `Library actions`, enabled.
- **A hybrid run: XCTest stages and waits, another tool acts.** `testStageSelectedResultsAndWait` returns when search is closed from outside (`waitForNonExistence`), `testStageRenameAlertTypedAndWait` after a fixed wait, and the driver runs the probe in the background of ONE foreground command and polls the tree for the staged state; a failed probe terminates the app.

### Round 3 of #339: `1.0.4 (25)-beta5` (2026-11-01, 17:24 to 17:50)

- **A probe's workaround for an app fault has to be switched off when the fix lands, or the flows no longer test it.** `putKeyboardAway` (the keyboard's Search key before every drawer) made every beta4 flow pass a drawer that the app had not yet moved above the keyboard; with the step in place a fixed app and an unfixed one look the same to those flows. It is opt-in now (`TEST_RUNNER_OPENREADER_PUT_KEYBOARD_AWAY=1`), and the red test is the one that decides.
- **`typeText` dropped characters again, and the same query in the same test twice, but only on the first typing after the field opens.** `typeText("Scroll Diag 1")` left "Sl Dia" (the cross-Folder probe failed with three "must be at the root" and a missing action button, which reads as an app fault until the field's value is read in the failure's hierarchy), `typeText("Diag 12")` left "D2", and `typeText("A Short")` left "AShort" a second time in `testSameNameRefusesWholeMove` (`[diag] typeText('A Short') left 'AShort'; clearing and typing again`). Five drops in about 55 first typings, each keeping the first character and losing a run after it. `testTypingSpeedDropRate` (run `175050-56551`, one test, 0 failures) then typed into an OPEN field fifteen bursts of `typeText("Scroll Diag 12")` and fifteen queries one character per `typeText` call: 0 and 0 dropped, so a fast burst is not what loses them; the keyboard's appearance with the field is the candidate, not settled. Every query typed into the field goes through `typeChecked`, which reads the field back and types again after a clear.
- **"The keyboard is gone" is the keys' absence from the tree and a screenshot, taken after the drawer is up.** `Button | q` is listed only while the keyboard is on screen (no ghost rows on this device, no hardware keyboard connected); the same step's screenshot shows the sheet whole. `drawers-over-focused-search.sh` prints both.
- **The simulator's volume was back at 60 at 17:46:56 with nothing played, and `run-probe.sh` refused before any test ran** (exit 2, `is at volume 60; run 'bash test/manual-test/kit/silence.sh set …', then launch the app again`; the `audiosettings.plist`'s mtime dated it; the check before the 17:44 runs had read 0). The rule of [simulators.md](simulators.md) again: `silence.sh set`, relaunch the app, `check`, then the run (the second try started 17:49:19). The failed run's `test.log` is the previous run's: read `rc` and the runner's own line, not the newest log.

### Verifying #341 and #342 (`1.0.4 (30)-beta1-debug`, 2026-11-02, 16:00 to 18:30)

The record is `notes/NOTES_2026-11-02.md`, the tester's entry; the recipe is the last section of [library-search.md](../library-and-reader/library-search.md).

- **Run a probe class in groups by what its methods need, never as a whole.** XCTest runs a class's methods alphabetically, so `testStageFolderAndMoveFixture` would come after the tests that need its Folder, and the two delete methods consume `Scroll Diag 01 of 12`. Used here: the folder staging; the 16 methods that need only the root; the 7 that need `Search Folder`; each delete method alone with `Scroll Diag 01 of 12` added again after it (`make-list-books.py OUT "Scroll Diag" 12`, one file into `Documents/Inbox`, one harness `add`, then a no-op); the four key methods; the stagings last. `OPENREADER_PROBE_TEST_SECONDS` must cover the group (560 for 16 methods, 367 s measured) and a foreground command is moved to the background after 180 s: wait for the log's `Executed N tests` line, not for the command.
- **`testCloseAfterKeyboardDismissal` failed with the device in its hardware-keyboard state and passed with the keyboard on screen** (`Failed to scroll to visible (by AX action) Button, {{300.7, 1060.0}, {99.0, 54.0}}, identifier: 'Search'`: the keyboard's Search key is in the tree below the 874-point screen) ([simulators.md](simulators.md), 2026-11-02). Look at the screenshot before filing it; run the keyboard's methods in the keyboard's state.
- **XCTest's `typeKey` tests fail in three of four, and the fourth passes vacuously**: `testHardwareCmdFAndEscape` (`CmdF must reveal the search`), `testSelectionBlocksCmdF` (`Escape must end the selection`), `testEscapeEndsSelectionThenSearch` (three assertions) and `testModalBlocksCmdF` (passes: Cmd+F reached nothing either way). `Executed 4 tests, with 6 failures`. The same keys through the Device Hub passed every claim (Cmd+F opens, Escape closes, Escape ends a selection of results first, Cmd+F does nothing during a selection or on the Reader), which is what separates the app from the transport ([mcp.md](mcp.md), 2026-11-02).
- **A fixture method that is the second of a run failed at the alert's `Create`** (`testCreateTapCheckFolderFixture` after `testCreateScratchFolderFixture`: `no matches found for Elements matching predicate '"Create" IN identifiers'`, with the name read back as `TapCheck`); alone it passed. Run each fixture step by itself.
- **`testDrawerScrollKeepsChosen` took 396 s of its 420 s budget on `Shadow Slave 1-250`** (the log is thousands of `Find the "Chapter N: …" Other` lines after the sheet is expanded): give it `OPENREADER_PROBE_TEST_SECONDS=600`.
- **The `LibrarySearchProbe` Close checks print 1 pt of shortfall that their tolerances hide** (`bottom-restore: … @744.0 -> @745.0`, `nonzero-browse: … @72.0 -> restored @73.0`; tolerances 4 and 12 pt). With the list at its very bottom Close came back 1 pt short 8 of 8 times by the tree; mid-list, positioned by `axe drag`, exactly 8 of 8, and 1 pt in the probe's own case, after XCTest's fast swipe (unexplained: far from the maximum, so not the closing overshoot's clamp). Compare the printed numbers, not the verdicts. Explained the same day (#341 fix, notes 19:09): the probe's single fast swipe carries the 13-row list to its very bottom too, so both were the closing overshoot's clamp of the offset, fixed by `0631ff8`; both print exact numbers since.

### Retesting #341's fixes (`1.0.4 (30)-beta2-debug`, 2026-11-02, 19:12 to 21:00)

The record is `notes/NOTES_2026-11-02.md`, the tester's second entry; the tools are in `library-and-reader/search-frame-log.py` (`--opens`, `--reversals`).

- **A spring held to one frame per frame is checked against two bounds, not against a jump list.** A first logged `lift` over 0.0411 or a second over 0.1388 is above a spring from rest (one and two 60 Hz frames of it). The first value can be tiny (0.0005: the animation began a millisecond before the frame) and the second then reaches 0.05 and still sits far under its bound, so read each value against its own. Fits go on the held spring's own clock (each frame advances by `min(gap, 1/60 s)`), not on wall time: on wall time the recorded opens fit at omega 16 to 19 with 0.2 to 1.2 pt rms, on the clock 18.73 with 0.011 pt for the smooth ones.
- **A hold shows as a stall inside the motion where the jump used to be.** One open after a relaunch with Reduce Motion on had 457 ms before its first frame and a 259 ms gap inside the opening (Close at 591 ms of wall time, 350 ms of motion; the recording's first moving frame read 15.7 pt); of the other 46 opens of the retest one had a 99 ms gap inside (the same run) and the rest 58 ms or less. Count the gap list, not only the first values.
- **A gap in a logged motion can be idle time.** `gaps over 25 ms` of a group that holds an opening and the close after it lists the 300 to 400 ms between them. A reversal's hold is the time from the turning frame to the next logged frame (`--reversals`).
- **`testDrawerFoldArrows` pins the app to `OPENREADER_METRO_PORT` (default 8082)**: without `TEST_RUNNER_OPENREADER_METRO_PORT=8093` the relaunch loaded no bundle and the method answered `UNVERIFIED` that the Library had no `Nested Volumes Fold Check`.

### Verifying #344's controls (`1.0.4 (30)-beta5-debug`, 2026-11-06)

The record is the ios-tester's checkpoint; the probe is `settings/MarginsHoldProbe.swift` and the recipe section is [settings/margins.md](../settings/margins.md).

- **A `press(forDuration: 0.25, thenDragTo:)` cancel took 1.64 s end to end and crossed the 400 ms hold threshold.** The dragged touch stayed within the button's press-retention long enough for the hold's first repeats to fire, so the "cancel changes nothing" assertion failed with the value 10 → 12 — the app repeating a held press as specified, not a flaky failure. A sub-threshold cancel needs the drag's motion measured (a shorter path, or a stop that provably leaves the button before 400 ms); until then the cancel claim is unverified, not failed-then-passed.
- **A concurrent AXe touch cannot be credited from its exit code.** The watcher's `axe touch` at the Close button's freshly read coordinates returned with an empty log and the drawer never closed while XCUITest held the first touch, so `close-stops-repetition` stays unproven; record the close command's completion evidence (its own output, or the drawer's tree) before claiming anything. The earlier harness `appearsheet off` attempt did stop the write series but hit the 25 % endpoint in the same window — a cutoff confounded by the ladder's end is not evidence.
- **`XCUIElement.press(forDuration:thenDragTo:)` takes an element and `XCUICoordinate`'s overload is also spelled `thenDragTo:`** (not `thenDragToCoordinate:`); the wrong label fails at compile time and cost two probe runs. Element queries as drag targets also fail when the label matches two AX elements (the drawer lists row labels twice); drag between coordinates instead.
- **Second-precision ISO marks cannot establish a 400/200/75 ms cadence.** `ISO8601DateFormatter()` needs `.withFractionalSeconds`; the poller's own millisecond timestamps carry the gaps. And a settings poller that only writes rows on change produces an empty CSV when the probe's build fails — an empty poller file means nothing happened, not that the poller broke.
- **XCTAssert failures do not stop the method**: after `test04`'s failed close assertion its cleanup `walkTo` still ran and restored 1 %, which is why the device ended in the delivered state despite two failed methods. Read the whole method, not only the verdict line, before reasoning from a test's leftovers.
- **Vision OCR misreads row labels at accessibility sizes** (`Marains`, `Hiahliaht` at `accessibility-medium`+), so a visible-text sweep FAIL there is not a layout failure; read the screenshot. Visually verified through `accessibility-extra-large`: the Margins number, `%` and buttons fit. At `accessibility-extra-extra-large` and beyond the stepper number clips vertically inside the fixed 32 pt capsule — Font Size's number clips identically, so it is the drawer stepper's own design limit, not a #344 suffix defect.

- The stock offline-playback probe disables Fish and expects word timing. For a converted TXT or Markdown Document read by an OpenAI Compatible fixture, a probe failure can occur before Play or at the timing assertion. Select the actual imported Document Id, verify the selected Voice and completed chapters, cold-launch, reject application fetches during playback, and inspect both queue progress and the fixture's request log. Check word Following separately with a captioned fixture. See the Field Notes measurements in the December 6 engineering log.
