# Simulators, installs and the simulator's volume

## Simulators and installs

- **The first fresh `pod install` can download FFmpeg without registering it for the simulator link (#331).** The Debug build failed with `Undefined symbols … _av_channel_layout_compare`, `_swr_init` and other FFmpeg symbols from `libRNAudioAPI.a`; `Pods-OpenReader.debug.xcconfig` had no `libavcodec`, although the downloaded xcframeworks existed under `node_modules/react-native-audio-api/common/cpp/audioapi/external/ffmpeg_ios/`. This is the same first-install ordering recorded for Release in [physical-iphone.md](physical-iphone.md): vendored-framework discovery ran before the download. One more `pod install` with those files present added the frameworks, and the incremental simulator build succeeded. After a fresh dependency install, check the generated xcconfig for `libavcodec` before building; no app-code change or simulator reset is needed.

- **A freshly created iOS 27.0 device keeps the Mac busy for about 25 minutes after its first boot.** 2026-10-31 23:30 to 00:05 (`iPhone 17 bug`, #338): `assetsd`, `nsurlsessiond`, `maild`, `chronod`, `homed`, Spotlight and a dozen more of the device's daemons ran at 25 to 55 % CPU each, with a load average of 85 to 130. `simctl launch` timed out after 30 s and 120 s, `simctl io screenshot` hung, the app sat on a white screen with no Metro connection, and harness commands written then were consumed minutes late. Nothing was wrong with the app: once the load fell below 25, the same launch connected at once. A later reboot of the same device raised the load to 81 for about two minutes. Fix: after creating a device, wait for `sysctl -n vm.loadavg` to fall before installing, staging or timing anything; a hung `simctl` in that window is not an app fault.
- **A reinstall changes the app's data container path, so a path read at the start of a session is stale after any `simctl install`.** 2026-11-01 (#338, `iPhone 17 bug`): swapping a pre-fix and a fixed Debug app by `simctl install DEVICE saved/fixed.app` (a folder with another name than the installed one) moved the data to a new UUID each time (`10F5D7F6…` in `listapps`, then `22673BB4…`, then `AB0A1D92…`), with every file in `Documents` (`library-folders.json`, `library/`) still there and only one OpenReader data container left on disk. Fix: resolve `simctl get_app_container DEVICE top.xujialiu.openreader data` at every use, never keep the path in a script variable across an install, and back `Documents` up with `cp -Rp` before staging fixtures so it can be put back.
- **Several sessions share this Mac's simulators.** Use the one the owner or the task names, and check `xcrun simctl list devices booted` first. Leave alone any simulator another session is booting, driving or reinstalling.
- **Not every device type pairs with every runtime the machine holds.** For #331's 390-point check, `simctl create "iPhone 16e t331w" …iPhone-16e com.apple.CoreSimulator.SimRuntime.iOS-26-5` answered `Invalid runtime: com.apple.CoreSimulator.SimRuntime.iOS-26-5` although `simctl list runtimes` lists exactly that string, while an iPhone 14 (also 390×844) created fine against it (2026-10-27). Create the device type that pairs; iPhone 12–14 cover the 390-point class the layout code names.
- **A named simulator can disappear during a manual run.** On 2026-09-22 an owner cleanup deleted the recorded iPhone 17 while an Azure XCTest was waiting, and the next `xcodebuild` answered `Unable to find a device matching` that destination. Re-run `xcrun simctl list devices available`, choose a remaining matching runtime, boot it, reinstall the current Debug app, set its simulated volume to zero again, and treat the interrupted artifacts as incomplete.
- **A cached Debug app can lack a native module required by the current bundle.** On 2026-09-22 installing an old cached app over the replacement iPhone 17e and loading the current Metro bundle showed `[runtime not ready]: Cannot find native module 'ExpoUI'`. Build the Debug app from the current checkout with the simulator guide's `xcodebuild` command, install that product, then repoint its Metro port before relaunching.
- **Whether a `.app` has a module is not answered by its `Frameworks` or by its main binary.** Looking for `@expo/ui` on 2026-09-23 (#42), `ls OpenReader.app/Frameworks` listed the five Expo frameworks and no `ExpoUI`, and `strings -a OpenReader.app/OpenReader | grep -ci expoui` answered `0` — for a build that has it. Its symbols are in `OpenReader.debug.dylib` beside the binary, 425 of them. Ask that file, or `ios/Podfile.lock`, or compare the build's own time (`stat -f %Sm`) against the commit that added the dependency; the two caches this looked at, `/tmp/openreader-simulator-build` and the newest `DerivedData` product, were both from before 538fa10 13:52 and genuinely too old to reuse.
- **A new output device on the Mac puts booted simulators back to volume 60,
  with nothing booted or launched.** Measured 2026-09-23 at 19:44: the owner's
  AirPods Pro became the Mac's default output, and within a second the
  `audiosettings.plist` of both booted simulators that follow the default output
  read `sim_volume` 60 with the AirPods as `sim_output_device_uid`. One of them
  had been set to 0 half an hour earlier. A third booted device, whose output
  was `BuiltInSpeakerDevice`, was not touched. The owner is then listening on
  the very headphones a test would play into. It happened again: at 20:24:06
  the AirPods were already the default output, and the same two devices were
  reset to 60 in the same second. That was two minutes after a test run had
  ended, and nothing had been launched. Whatever the AirPods do when they
  reconnect, or switch back to the Mac, is enough. So a `set` holds only until
  the next such event. The same evening an ios-tester run played 3.7 s at
  volume 60, because a standalone `check` failed and its script went on to play
  anyway. Fix: `silence.sh check` immediately before every play, as the kit's
  scripts do, with the play chained to it by `&&`. After a failed check, `set`
  it and restart the app, which takes the value when it activates its audio
  session. In `check && terminate; launch`, the launch still runs after a failed
  check.
  It is not only the AirPods. On 2026-09-24 at 00:09:11, two devices were
  rewritten in the same second to `sim_volume` 60 with `sim_output_device_uid`
  `BuiltInSpeakerDevice`: `iPhone 17 bug`, which had read 0 at 00:06:55, and
  the dedicated `iPhone 17 bug_2`, set to 0 at 23:00 the evening before, whose
  app had been terminated and relaunched about twenty times in the half hour
  before and had played nothing. The Mac's default output was then "MacBook
  Pro Speakers". The check in front of the next play caught it. It came back at
  01:52:00, on the same two devices in the same second, during an XCTest run on
  one of them. So do not reason that a `set` holds because the headphones have
  not moved. The check in front of each play is the only guard.
  It can recur inside a single session faster than a multi-step setup takes to
  reach its own play: measured 2026-09-25 verifying #60/ADR 0047
  (`iPhone 17 issue_60`, `sim_output_device_uid` a Bluetooth MAC-style id),
  a `set` followed by a `pause-gap.cjs` run's own shut/settings-patch/open
  sequence (about 2 s) still found `sim_volume` 60 at that script's own
  `check`, twice in a row a few minutes apart. Fix used here: `set` again
  immediately before `check`, with `check` immediately before `onPlay()` and
  nothing else in between — `pause-gap.cjs` now does this itself rather than
  relying on a `set` done once earlier in the session.
  The walkthrough harness's own `play` command does **not** check the volume
  the way `reading.cjs play-for` does: measured 2026-09-29 verifying #86 on a
  device created that hour, a `check` refused (60 again, ~25 minutes after the
  boot's `set`) but a hand-written `hx.cjs '{"do":"play"}'` beside it ran the
  reading anyway, because nothing chained the two. Chain every harness play
  the same way — `silence.sh check UDID && hx.cjs … '{"do":"play"}'` — and on
  a failed check `set` again and relaunch the app (the volume is read when the
  audio session activates) before playing.
  Again 2026-10-20 verifying #307: a `set` before the fresh install's launch read 0, and the
  `check` five minutes later read 60 with nothing booted or played in between; the `&&`-chained
  play refused. Fix as documented: `set`, terminate + relaunch with `-RCT_jsLocation`, redo the
  state the relaunch dropped (here: the Contents row press), and run the `check &&` play again.
- **The simulator volume can reset immediately before a chapter run even when
  the preceding check was zero.** Measured 2026-09-25 at 10:42 on `iPhone 17
  issue63`: the first check before `play` read 60, although the device had
  read 0 during setup. Set it back to zero, check again in the same command
  chain, and do not play until that check succeeds; this run then stayed at
  zero throughout.
- **A manual-test script may not be executable.** On 2026-09-25,
  `library-open.sh` (the wrapper `LibraryOpenProbe` had then) returned shell
  `permission denied` before creating its XCTest project. Invoke scripts here
  with `bash …` or `node …` rather than relying on their mode.
- **A refused XCTest can leave a recording that reads GREEN.** After the
  00:09:11 reset, the next `scroll-theme-reader.sh` (`ScrollThemeReaderProbe`) on `iPhone 17 bug_2`
  refused it (exit 2) and ran no flings, which `white-flash.sh fling` reported
  as `XCTest failed`. `set`, relaunch the app, and run again. The reset recurred the same
  night, 01:06, independently verifying #27 on the same device: three
  `white-flash.sh fling` runs all refused (exit 2) and printed `GREEN: no white
  frame` anyway, because a refused run records nothing and analyses whatever
  static frame that leaves — a silent false GREEN, not a real result. `set` and
  relaunch fixed it, and the same three runs then genuinely flung (67–77 s of
  `Executed` time each, 3,600–3,900 frames). `white-flash.sh` now reads no
  recording whose XCTest failed: it prints `XCTest failed, recording not read`
  for that run and exits 2. Any script that records around a refusable XCTest
  needs the same rule.
- **A newly created device put its own volume back to 60 a couple of minutes
  after its first boot.** Measured 2026-09-23 on a fresh iPhone 17 (iOS 27.0):
  `silence.sh set` right after `bootstatus -b` read back 0, and a few minutes
  later `check` answered 60, with the file's modification time 12:47, about two
  minutes after the set and before anything had played. The first boot's own
  setup rewrote it. Set it again once the new device has settled — a `set`
  followed 20 s later by a `check` that still reads 0 — then relaunch the app,
  and keep the `check` in front of every play. It happened later too:
  on 2026-09-24 a new iPhone 17 booted at 01:56 read 0 at a set about 02:04:00
  and at a `check` 25 s after it, and read 60 at 02:24; its file had been
  rewritten at 02:04:54, as the device's first XCTest run was starting. Nothing
  had played.
- **`xcrun simctl get_app_container` refuses a shut-down device.** Boot it first.
- **Installing a copied Debug `.app` can change its Data container UUID.** On
  2026-09-24, `simctl install` over the booted sync simulator moved OpenReader
  from one `Data/Application/<uuid>` directory to another. `SyncProbe` still
  had the old `CONTAINER` in `/tmp/openreader-sync-params.txt`, so every
  harness write failed with `NSCocoaErrorDomain Code=4` and the test's later
  `settleAt` assertion was only a consequence. Refresh `CONTAINER` with
  `xcrun simctl get_app_container UDID top.xujialiu.openreader data` after
  every install, before launching a probe.
- **Another simulator needs the same Debug app.** `xcrun simctl install DEST "$(xcrun simctl get_app_container SOURCE top.xujialiu.openreader app)"` copies it without a build, to any device family the app supports, iPad included.
- **An iPad behaves differently from an iPhone.** An iPad-sized WKWebView defaults to the desktop content mode, where WebKit ignores `text-size-adjust` (ADR 0030). The reader asks for the mobile mode through `patches/`. Anything that depends on WebKit is worth checking on an iPad simulator too.
- **The app's console is not in the simulator's log.** `log show` has no `console.log` or `HX` lines; they are only in Metro's output. Note the time with `date` when you take a measurement, because it cannot be recovered afterwards.
- **A screenshot photographs whatever is in front, and a harness command does
  not bring the app forward.** After a Safari page run, `leading-strip.sh … app`
  sent its commands to the backgrounded app, where they ran, and photographed
  Safari, whose page still held a strip of its own: a RED for the wrong reason
  (2026-09-22). Fix: `xcrun simctl launch UDID top.xujialiu.openreader` first,
  which brings a running app to the front without restarting it, and check that
  the run's own answer reached Metro before believing its screenshot.
  `leading-strip.sh` does both.
- **Safari's first `simctl openurl` on a device sits on its Start Page for about
  25 s.** A screenshot 6 s after it was the Start Page, then a blank page, and
  the page's own requests reached the server 25 s after the openurl. Poll for
  what the page draws rather than sleeping a fixed time; `leading-strip.sh page`
  does.
- **`npx expo run:ios --port N --no-bundler` is refused**, after its CocoaPods
  step has already run: `CommandError: --port and --no-bundler are mutually
  exclusive arguments` (2026-09-22). Start this tree's Metro yourself
  (`npx expo start --port N < /dev/null`), then run `npx expo run:ios --device
  UDID --port N` without `--no-bundler`: it finds that server ("Waiting on
  http://localhost:N"), builds, installs over the app and opens it.
- **A fresh `expo run:ios` install still fetched its bundle from another
  tree's Metro.** On 2026-09-22, after `run:ios --port 8090` had built with a
  new native dependency, installed and opened the app, `/json/list` on 8090 stayed
  empty while the iPhone 17 was listed on 8087, the main checkout's Metro, which
  was serving JavaScript without that dependency. Installing over an app keeps its container, and the container's
  `RCT_jsLocation` (`localhost:8087`, left by an earlier session) outranks the
  port the build was made for. Fix it as in [metro.md](metro.md):
  terminate, `plutil -replace RCT_jsLocation` on the container plist, shut down
  and boot. `run:ios` also opens `top.xujialiu.openreader://expo-development-client/?url=…`;
  this app has no development client, and that URL did nothing visible.

## Away from the screen: the lock and the background time (#75)

- **A simulated lock passes through `active` once on its way to the
  background, and `download-away.cjs`'s `away (locked)` mark comes after it.**
  Measured 2026-09-28 (#75 verification, `iPhone 17 download`, iOS 27.0) with
  an in-app `AppState` listener (`download-sampler.cjs`), six `lock-device.sh
  lock` calls: `inactive` first, 2.1–3.0 s later `active` for 16–82 ms, then
  `inactive` and `background`. The script's mark came 0.5–1.4 s after
  `background` and 2.7–4.5 s after the first `inactive`. The runtime's
  `AppState` `active` handler therefore runs once in the middle of every
  simulated lock (it clears `expired`, ends the background task, re-queues an
  `interrupted` download and kicks the scheduler), and the background time
  starts at `background`, not at the mark. Fix: time anything after a lock from
  the app's own `background` event (`download-sampler.cjs read`), not from the
  script's mark; a device lock by a person may not pass through `active`.
- **The end of the background time (`expired`) never came in a process whose
  Reading had played, even after it was paused.** Measured 2026-09-28 with a
  listener on the offline module's `expired` event beside the runtime's
  (`download-sampler.cjs`): no `expired` in 140 s locked while a Reading
  played (twice), none in 75 s and 256 s paused while locked (170 s and 341 s
  in the background in all; the download went on for all of it, and the app's
  JavaScript never stopped), and none in a `home` run of 90 s in a process where a Reading
  had played and been paused before the run. In a process relaunched just
  before the run, with nothing played, the same `home` run got `expired` 25.5 s
  after `background` and the download went `interrupted` 0.6 s later. So the
  app's paused Reading keeps it running away from the screen on this
  simulator, whether or not a phone does (#77). Fix, for the baseline (a
  download away from the screen with no Reading): `simctl terminate` and
  `launch` first and play nothing in that process. For what follows an
  expiration while a Reading plays, which cannot happen here: the handler
  probe `EXPIRE_AT` in `download-lock-pause.cjs`, which emits `expired` from
  JavaScript, and say that it did.
- **`/tmp/openreader-lock-device` is built once and shared by every worktree,
  so a probe method added later is not in it.** `lock-device.sh` builds only
  when `/tmp/openreader-lock-device/build/Build/Products` is missing, so after
  `DeviceLockProbe.swift` gained `testLockScreenPlay`/`testLockScreenPause`
  (2026-09-28) the old build would have answered `play` and `pause` with a test
  that does not exist. Delete the directory once after changing the probe; the
  next call rebuilds it (about 30 s).
- **`xcrun simctl get_app_container` can say "No such file or directory" for an
  installed, running app on a booted device.** Seen 2026-09-29 (#88, iPhone 17
  download, iOS 27.0): both `data` and `app` failed with
  `NSPOSIXErrorDomain code=2` while the app was foregrounded and Metro
  connected — a CoreSimulator lookup glitch, not an uninstalled app. Fix: read
  the container straight off disk,
  `~/Library/Developer/CoreSimulator/Devices/<UDID>/data/Containers/Data/Application/<ID>/`,
  and pick the entry by a marker file (`Documents/harness.json` for
  OpenReader). Everything the container path is used for (harness.json,
  catalog.sqlite, Inbox) works from that path.

- **`sim_volume` resets to 60 while other sessions' simulators are booted,
  minutes after every set.** 2026-09-30 (#105, three simulators booted, three
  sessions): `silence.sh set` read back 0, and 40-90 s later the volume was 60
  again — four times in an hour, each coinciding with
  `data/var/run/com.apple.coresimulator.audio.plist` and the device's
  `var/run/simulatoraudio/` being rewritten (once with the whole `var/run`
  recreated at 21:13 while the app stayed up). The app sets no volume (no
  `outputVolume` writer in the repo), so the writer is CoreSimulator's audio
  layer churning for the other sessions' boots. Consequence: a `set` at setup
  time proves nothing by play time. Fix: `set && check && play` in one shell,
  and `check` again inside any tool that plays (the kit's scripts already do).
  Never trust a silence check older than the minute.

## The #106 run's additions (2026-09-30, freshly created iPhone 17, iOS 27.0)

- **A first Debug build from a fresh `expo prebuild` crashed at dyld, before
  any JavaScript.** `Library not loaded: @rpath/React.framework/React`,
  referenced by the app's `ExpoModulesWorklets.framework` — the precompiled
  Expo modules were built against a different React configuration.
  `docs/install-on-simulator.md` names this fix for the JS-time crash variant;
  the dyld variant is the same fix: `cd ios && EXPO_USE_PRECOMPILED_MODULES=0
  pod install`, then rebuild. The rebuilt app launched and connected normally.
- **The first `simctl launch` of a freshly installed app can fail with
  NSPOSIXErrorDomain code=3 ("No such process").** A plain retry launched.
- **Synthetic input silently stopped reaching the app, repeatedly.** axe taps
  (`--tap-style physical`, standalone and in one `batch` session), XCUITest
  element taps and raw `XCUICoordinate` taps all answered "completed" while
  the app registered nothing — no navigation, no sync request in the helper
  server's log, no Debug Log line. It worked for minutes, died mid-run, came
  back after a reboot, and died again; on the retry after the next reboot it
  was fast and reliable (a 1.6 s Play→Back gap), on the run after that the
  same two taps landed 5.7 s apart. Never reason from the tool's success
  line: verify every tap by an app-side fact (a sync request in the delaying
  server's log is the fastest one for a Play press), and re-run the whole
  timed step when a gap comes out too wide instead of trusting the run.
- **An XCUITest tap aimed at the reader's Play landed ~54 pt high, on
  "Choose a Voice"** — the Voice sheet opened mid-run while the log showed
  `Tap "Play" Button` succeeding. `app.buttons["Play"]` resolved a ghost (the
  parked reader's reparented controls; a count query showed 1). Raw
  `XCUICoordinate` taps at the frames `axe describe-ui` reports for the live
  screen are the dependable form; print the matched counts so a ghost shows.
- **The volume reset to 60 every few minutes for an hour**, not only in the
  known first-boot window (`sim_output_device_uid` BuiltInSpeakerDevice, no
  AirPods event). Only `set` immediately before each `check`/play held; two
  runs were refused by the check and simply rescheduled after a `set`.

## A fresh prebuild, and volume resets through an evening (#108–#110, 2026-09-30)

- **A Debug app built from a fresh `expo prebuild` + `pod install` starts, and is gone before it reaches Metro; the fix is two steps, in this order, before the first build.**
  - Symptom (23:07, `iPhone 17 prepare`, iOS 27.0): the first `xcodebuild` finished green after 23.5 minutes (`RCT_METRO_PORT=8101` baked in). `simctl launch` printed a PID, `/json/list` stayed empty for two minutes, no `iOS Bundled` line appeared, and a screenshot showed the Home Screen with OpenReader's icon. `~/Library/Logs/DiagnosticReports/OpenReader-<time>.ips` held `EXC_BAD_ACCESS (SIGBUS)` in `facebook::react::Props::Props()`, called from `expo::ExpoViewProps::ExpoViewProps` and `AppContext.registerNativeViews`.
  - Cause: `pod install` takes precompiled Expo modules by default (`ios/Pods/ExpoModulesCore/ExpoModulesCore.xcframework`), built against another React configuration. That is `docs/install-on-simulator.md`'s "precompiled Expo modules" paragraph.
  - Fix 1: `cd ios && EXPO_USE_PRECOMPILED_MODULES=0 pod install`. The Pods project then lists `ExpoViewProps.cpp` among its Sources. The rebuild then fails to link with `Undefined symbols … facebook::react::Sealable::Sealable()`, which is the same document's "Debug linked the Release React framework": `ios/Pods/React-Core-prebuilt/.last_build_configuration` does not exist and the framework is the Release binary (`nm -gU …/React.framework/React | grep -c Sealable` printed 0).
  - Fix 2: `printf Release > ios/Pods/React-Core-prebuilt/.last_build_configuration`, then from `ios/Pods` run `node ../../node_modules/react-native/scripts/replace-rncore-version.js -c Debug -r 0.86.3 -p "$PWD"` (`-p` must be absolute: it builds the tarball path from it). `nm` then printed 13 and the incremental rebuild took about one minute. The third build launched.
  - So after any fresh prebuild, do both fixes first. The two failures cost one 23.5-minute build and one 4.5-minute one.
- **`simctl launch` answering `did not return a process handle nor launch error … No such process` is dyld, not the app.** The next launch with `--console-pty` printed `dyld: Library not loaded: /usr/lib/libSystem.B.dylib … (no such file, no dyld cache)`, and `~/Library/Logs/DiagnosticReports` had two `OpenReader-<time>.ips` from the failed launches. Fix, as `docs/install-on-simulator.md` says: `simctl shutdown` then `boot` that device (8 s here), set the volume, launch again. Nothing was uninstalled.
- **A first build can take 23 minutes because the machine, not the tree, is slow.** At 22:55 `top -l 1 -n 0` read `Load Avg: 398`, `PhysMem: 15G used … 171M unused`, swap 16 of 17.4 GB, and three `xcodebuild`s (this one, another session's Release build for the phone, another session's probe) and three booted simulators were running. Compile units went 189 → 204 in 12 minutes, then sped up tenfold when the others finished (a full rebuild of 827 units took 4.5 minutes at load 7). Check `top -l 1 -n 0 | grep -E "Load|PhysMem"` before blaming the build, do not restart it, and use `-jobs 6` or less.
- **`sim_volume` was back at 60 five times in 41 minutes, each time between a `set` and the next play, and the chained `check` caught every one.** Checks failed at 23:08 (after the install), 23:31, 23:38, 23:44 and 23:49 on a device that had been `set` to 0 minutes before; after the last one every play was preceded by a `set` and none failed. Two rules held it: `bash silence.sh set UDID` immediately before `silence.sh check UDID` in the same command as the play (`setv; sil && axe touch …`), which is safe once the app's audio session was activated at 0; and the play never issued as a separate tool call beside the check. On 23:38:46 I sent `sil && echo` and an MCP `tap` on Play as two calls in one message: the check exited 2 and the tap ran anyway, because they were independent calls. Nothing was audible (no clip had been synthesized yet, and the alert was waiting), and I terminated the app, `set` the volume and relaunched before going on. When a play has to be an MCP tap, run the check as its own call, read its answer, and only then send the tap.

## A volume reset in a quiet stretch (#109 round 2, 2026-10-01)

- **`sim_volume` went back to 60 about five minutes after a `set`, with nothing played and nothing launched, and a bare `check` in front of a script stopped the run.**
  - Symptom: `silence.sh check UDID && consent-hold.sh …` exited 2 at 02:31:54 with `is at volume 60`, 19 minutes after the `set` of 02:12:38 and the launch that followed. No Play had been pressed in that process.
  - How to date it afterwards: the file's modification time, `stat -f '%Sm' -t %H:%M:%S ~/Library/Developer/CoreSimulator/Devices/UDID/data/var/run/simulatoraudio/audiosettings.plist`, read 02:17:32, the moment of the rewrite. The app's Debug Log carried `[warn] Cannot connect to Expo CLI … localhost:8101` three seconds later (02:17:35), and Metro's LogBox banner came up with it. The two look like one event on the host (its network or its audio route); that is a guess, not something measured.
  - Cause: something on the host rewrites the file; the cases measured above were the Mac's audio route changing, and which event it was this time is not known. The app takes the value when it activates its audio session, so an app that has not played yet picks up a fresh `set`.
  - Fix: `silence.sh set UDID >/dev/null && silence.sh check UDID && <script>`, with the script checking again right before its own Play touch (`consent-hold.sh` does). A bare `check` in front of a script that sets the volume itself only adds a way to stop. I also terminated and relaunched the app after the failed check, which the earlier pitfall asks for; each of the next three Plays (02:32–02:40) and the XCTest run at 02:42 had its own `set` in front and found 0.
- **The simulator's volume went back to 60 between almost every relaunch**, 2026-10-01 (#117 rework, `iPhone 17 drawer-list`), with two other sessions' simulators booted, as the bullet "`sim_volume` resets to 60 while other sessions' simulators are booted" above describes.  Fix: a relaunch script that runs `silence.sh check`, then `set` when the check fails, and launches the app only when the check passes. Met again 2026-10-02 (#117 batches 2–3 verification), the reset now landing between a `set` and the probe runner's own check seconds later, so a single set before an XCTest run was not enough: set, launch the app, check, and loop until the check that immediately precedes the runner passes — the loop answered within one or two tries each time.

## The Dynamic Island is not in the framebuffer (#119, 2026-10-01)

- **`simctl io screenshot` on an iPhone 17 Pro (iOS 27.0) carries no Dynamic Island at all**, so "screenshot the island's compact Now Playing" cannot be done with framebuffer captures.
  - Symptom: with a Reading verifiably playing in the background (`[hx] playing=true app=background`, utterance advancing, a Provider being fetched every ~2.5 s), screenshots of the Home Screen showed only wallpaper between the status bar's time and its signal dots — no active island, and not even the sensor housing. The housing **does** appear in the same capture when the device is locked (a black pill above the clock), so the omission is surface-specific, not a scaling artefact.
  - Control Centre on the same runtime opened with **no tiles at all** — no connectivity grid, no Now Playing widget — after the swipe from the top-right edge through AXe that opens it on other runtimes; two captures 3 s apart agreed. Whether a Control Centre surface can be captured at all on this runtime is therefore also open.
  - Cause: not established. The island's compact content and its housing are drawn by system surfaces that this runtime's framebuffer does not include (except the locked screen's housing); no workaround was found — `recordVideo` captures the same framebuffer.
  - Fix: verify Now Playing artwork on the **Lock Screen card** (`LockScreenProbe`), which the framebuffer does carry, and treat the island as unverifiable on the simulator rather than as an app defect. The card and the island are filled by the one `MPMediaItemPropertyArtwork` key (ADR 0016), so the card's answer is the only one there is to give.

- **`sim_volume` reset to 60 three times in one hour on a freshly created device (#119 run, 2026-10-01)** — the #109-round-2 case above recurs with much shorter gaps: resets ~35 s, ~2 min and ~5 min after a `set` were each caught by the chained `set && check && …` in front of the next play or probe, twice while nothing was playing. The fix is the same, and it is worth the repetition: a bare `check` is not a set; chain a fresh `set` in front of every single play, probe and recording, all run long.
- **`simctl install`, `io screenshot` and `get_app_container` can each take
  minutes on a new device while the Mac is loaded** (2026-10-01 21:45, #120).
  A device created and booted that minute, with three other simulators booted
  and load averages of 150–170, held `simctl install` of a copied Debug `.app`
  for more than five minutes, and a screenshot for about 90 s; both then
  finished (`exit 0`). Nothing was wrong with the app or the device. Run them in
  the background and poll, rather than under a short tool timeout that reads as
  a hang.

## The #129 run (2026-10-04, fresh iPhone 17 Pro Max under another session's Release build)

- **A fresh device's first `bootstatus -b` can outlast a 300 s foreground wait in Data Migration.** `ios-tester-129` (created that minute, iOS 27.0, the Mac also running another session's `xcodebuild`) sat in `Waiting on Data Migration / Running plugin com.apple.tone.migrator` for over five minutes; the blocking wait hit the tool's timeout. The boot itself was healthy and finished on its own. Fix: create the device, start Metro first, then poll `xcrun simctl list devices booted` in short bounded waits instead of one long `bootstatus -b` call.
- **A session's MCP tool surface can expose `snapshot_ui` without `tap`/`touch`**, although its output tells you to tap element refs. The kit's `ax.py` (AXe) covered every touch this run — rows, the Theme menu, alert buttons — and `xcrun simctl launch` brought the app back from Safari. Check which mobilebuildmcp verbs your session actually has before planning element-ref taps; `ax.py UDID touch LABEL` is the fallback.

## A killed `recordVideo` holds the host recorder until a reboot (#118, 2026-10-02)

- **Every later `simctl io recordVideo` answers "Host recording is already in progress" after a recorder process was killed, and only rebooting the simulator clears it.**
  - Symptom: the first recording was stopped with `pkill` (SIGTERM, then `-9`); its output file stayed 0 bytes and every later `recordVideo` on that device — including fresh ones under new names — failed with `Error Domain=NSPOSIXErrorDomain Code=16 "Resource busy" … Host recording is already in progress`, once even 30 s later. `pgrep recordVideo` showed nothing left to kill.
  - Cause: the recording session lives in the simulator's host services, not in the `simctl` client; killing the client without the finaliser leaves the session claimed.
  - Fix: stop recordings with `kill -INT` (the screenshots.md bullet above) and verify the file is non-empty before relying on the capture. If the busy error is already there, reboot the simulator (then re-silence it and expect the first post-boot XCTest run's first tap to open nothing — the #118 well bullet below), or do without video: `frame-gaps.py` needs a recording, and there is no substitute for it.

## `npx expo prebuild` recreates `ios/` unless you pass `--no-clean` (#127, 2026-10-03)

- **Plain `npx expo prebuild --platform ios` on an existing `ios/` deleted and regenerated it.** The run printed `✔ Cleared ios code`, `✔ Created native directory`, `✔ Installed CocoaPods` — the clean flow — although no `--clean` was passed. Recreating is the default: `@expo/cli`'s `prebuild/index.js` sets `clean: !args['--no-clean']`. It still accepts `--clean`, which `docs/release-to-app-store.md` passes, but `--help` no longer lists it and it changes nothing. `--help` lists only `--no-clean`, "Apply changes to the existing native folders instead of recreating them", which is the sync option. Anyone expecting the old default (sync) loses hand edits to the generated project silently. In this repository the recreation is safe by construction — `ios/` is gitignored and wholly generated, and the config plugins fail the prebuild if the template drifts — and the gitignored `ios/.xcode.env.local` survived the clear. The purpose here was real: `ios/` predated #127 and still carried `CFBundleVersion` 4, so only a prebuild put the new build number (`5`, read from `APP_VERSION` by `app.config.ts`) into the app's `Info.plist` and its Debug Log launch line (`native 1.0.0 (5)`).
- On an existing iOS project generated for the same variant, `--no-clean` can reapply the OpenReader plugins (#221). The EPUB declaration, in-place flag, download identifier and formal Run action’s StoreKit reference accept their previous values. A conflicting value stops prebuild and identifies the setting to inspect. Use a fresh project when switching build variants.

- **The fresh-prebuild dyld/link failures above (#106, #108–#110) did not recur on this run**: the regenerated project's first `xcodebuild` Debug build succeeded and launched first try, no `EXPO_USE_PRECOMPILED_MODULES=0 pod install` and no React framework marker fix needed. Both outcomes exist; judge by the build you get, not by the newest bullet.
- **`sim_volume` reads 60 again after an app relaunch, with no boot in between (2026-10-08, #146, fresh iOS 27.0 device).** Twice in one session the check before `run-probe.sh` refused at volume 60 minutes after a verified `silence.sh set` — both times right after an app relaunch (an XCTest probe's `app.launch()`), not after a boot, which is the only trigger the silence rules document. Nothing played; the device was idle. Fix: run `silence.sh set` immediately before every `run-probe.sh` (which already enforces it) and after every relaunch, and never assume a reading holds from earlier in the session on a device whose audio sessions are being re-created.

## The #148 run (2026-10-09, a device created for the session)

- **`sim_volume` read 60 at the start of the run, after the main session's `set` and with nothing played.** `silence.sh check` at 15:33 refused (the file said 0 after the boot, per the brief); a `set` then held for the hour of presses that followed (15:33 to 16:25), every one chained as `silence.sh set && silence.sh check && press`, none refused. The rule above stands: a check from earlier in the day, or from the brief, proves nothing.

## A newly created device's first boot can wedge, and one re-boot refusal is not final (2026-10-13)

- **A fresh `simctl create` + boot whose `bootstatus -b` said Finished answered nothing afterwards.** `simctl io screenshot` hung past 20 s, `simctl launch` hung past 240 s, `simctl spawn … launchctl list` hung too — with two other sessions' simulators booted on the same host. Bounded poll loops around each call kept every command killable; nothing else on the host was touched. `simctl shutdown` of that one device returned cleanly.
- **The first `simctl boot` after the shutdown failed with `Failed to start launchd_sim: could not bind to session, launchd_sim may have crashed or quit responding` (exit 60, NSPOSIXErrorDomain 60); a second boot seconds later succeeded**, and the device was then fully responsive (`screenshot` < 20 s, install/launch normal). So after a wedged first boot: shut the one device down, and if the next boot answers `could not bind to session`, retry the boot once or twice before reaching for anything coarser; no stale `launchd_sim` process for that UDID was visible to `pgrep` between the attempts.

## ADR 0077 verification (2026-10-12)

- **The volume reset to 60 nine times in one hour, with the app never playing.** Between plays — during builds, probe runs and screen work — `check` read 60 again and again (23:12, 23:24, 23:29 post-boot, 23:32, 23:34, 23:35, 23:44, 23:47, 23:53); a `set` immediately before each `check` with the play chained by `&&` was the only thing that held, exactly as the bullets above conclude, and the cadence here (roughly every few minutes, including twice inside one `set`→launch→`check` sequence after a boot) is why nothing else is safe. A refusal costs only the retry; a missed reset plays at 60 into the owner's room.

## Reading-continuity verification (2026-10-13, a device created for the session)

- **A freshly created simulator wedged mid-setup: `simctl install` hung past two minutes, a later `launch` answered `Mach error -308 (ipc/mig) server died`, and the next `simctl launch` found the device `Shutdown`.** The device's own `installd` was the stuck service; `simctl list` and screenshots also hung. Fix (the mcp.md #?-shaped one, confirmed for the launch path): `simctl shutdown` **that one UDID**, boot it again, `silence.sh set` (the boot resets the volume), reinstall — install, launch and every later `simctl` call then answered first try. Bound every `simctl` call while a device is in this state (`timeout` is missing on this Mac; use `perl -e 'alarm N; exec @ARGV' …`); the long `bootstatus -b` wait on a fresh device is the bullet above.
- **Restarting `fake-kokoro.cjs` on its port while an old instance lives starts the new one into `EADDRINUSE` and leaves the OLD server serving silently.** The `$!` printed by the starting shell is the wrapper's PID, not the listening node's; `kill` on it kills nothing, the replacement dies at bind, and the run continues against the old server's clip length and log path (here: default 2.5 s and `/tmp/openreader-issue86/fake-tts.log` instead of the intended 0.3 s and a run-specific log). Fix: find the listener with `lsof -nP -iTCP:PORT -sTCP:LISTEN` and kill **that** PID, then verify `curl` answers AND the intended log file grows before the first play.
## The #229 run's setup: npx from the wrong cwd, and `pod install` without a Gemfile (2026-10-17, iOS 26.5)

- **An `npx expo` invocation run from a directory without the repo's
  package.json does not just fail — it downloads a wrong major of Expo
  first.** `npx expo prebuild --platform ios` launched from a scratch
  directory (a `cd` intended for the build artifacts leaked into the same
  command) fetched `expo@58.0.13` from the registry because the local
  `node_modules/.bin` was not on its resolution path, then failed with
  `ConfigError: The expected package.json path: /private/tmp/…/package.json
  does not exist`. The wrong-version download is the dangerous part: it is
  easy to miss behind the ConfigError and it is not the project's SDK. Fix:
  give every npx/pod invocation an explicit cwd in the same command
  (`cd "$REPO" && npx expo …`), and treat any "installed expo@58"-style npm
  warning as a stop, not noise — the project's SDK here is 57.
- **The generated `ios/` has no Gemfile, so `bundle exec pod install` fails
  with "Could not locate Gemfile or .bundle/ directory".** expo prebuild
  does not vendor one; plain `pod install` in `ios/` is the working form
  (106 dependencies / 105 pods installed for this tree). Reach for
  `bundle exec` only when a Gemfile actually exists at that cwd.

## The #203 run: a fresh iOS 27.0 device wedging four times in one session (2026-10-17)

- **A freshly created iPhone 17 Pro (iOS 27.0) wedged four times in about 90
  minutes while another session's simulator ran a heavy XCTest probe on the
  same machine.** The shapes, in order of appearance: `simctl launch` hanging
  past 120 s; `spawn … launchctl list` and `io screenshot` hanging while the
  device read `Booted`; one boot refusing with "could not bind to session,
  launchd_sim may have crashed or quit responding" (retry the boot after the
  shutdown settles — the first retry still answered `(Booting)` and did not
  stick); the whole UI freezing (a screenshot's status-bar clock minutes
  behind the host's). Repeated shutdown/boot restored responses temporarily,
  but did not establish a cause or complete acceptance. The current remedy is
  [shared admission and one bounded recovery](../kit/ios-verification.md):
  stop after a failed recovery, preserve artifacts and report BLOCKED. Re-silence
  after any permitted boot and treat a stale screenshot as suspect evidence,
  not proof of app state. Concurrent work is an observation, not a proven cause.
- **After a wedge, `simctl io screenshot` can answer quickly with STALE
  FRAMES.** Three consecutive screenshots taken around a navigation each
  showed the previous screen with a frozen status-bar clock (14:17 while the
  host was at 14:21). Compare the screenshot's clock with `date` before
  reading anything off it; the reading pipe (`[hx] playing=` lines in the app's
  Debug Log) was the ground truth that the reader was in fact open.
- **The volume comes back at 60 after an app relaunch that follows a boot, not
  only after boots (#146/#148 again).** `silence.sh check` in the same breath
  as every play remains the only safe pattern; this run caught one such reset
  with `run-probe.sh`'s own pre-flight check refusing to start.

## The beta7 reader-verification run (2026-10-18)

- **Finding a simulator's WebContent by the first `launchd_sim` awk match can
  match a transient process and kill nothing.**
  `ps -axo pid,command | awk '/launchd_sim/ && index($0, u) {print $1; exit}'`
  returned a PID that no longer existed by the time `kill -9` ran ("No such
  process"), and the reader's page went on untouched (same `born` in the
  page-alive probe). Two `launchd_sim` processes can also be alive at once
  (one per booted device), so the first match may belong to the other
  session's device. Fix: match the full bootstrap path
  (`launchd_sim /Users/…/Devices/<UDID>/data/var/run/launchd_bootstrap.plist`),
  pick the WebContent child whose start time agrees with the reader page's
  `born`, and verify the kill by the page being replaced (a new `born`), not
  by the absence of a kill error.
- **Two DeviceHub processes and a headless first one: the AX tree stays empty until a window actually opens** (verifying #305, 2026-10-20, iOS 26.5). A DeviceHub process from an earlier session was running with its window closed; `ax.py tree` returned empty for minutes. Starting the executable a second time (`/Applications/Xcode-27.0.0.app/Contents/Applications/DeviceHub.app/Contents/MacOS/DeviceHub`, the install guide's no-window recipe) opened the window and the tree answered at once. The two processes coexist; the confound is that the sibling session's probe run also ended in the same minute, so treat this as a recovery that worked once, not a proven cause.
- **DeviceHub can remain on `Connecting display…` while the simulator and app are healthy** (#324). First compare the visible viewer with a bounded `ios_ready.py --metro` check and its direct simulator PNG. If those are current/ready while the viewer's own accessibility tree says `Connecting display`, target the display frontend, not the guest or its data. A new window in the same DeviceHub process did not clear this case; restarting only the verified viewer process and reopening DeviceHub did, without rebooting the simulator, restarting OpenReader or stopping Metro. Check the exact PID/windows first, leave other sessions' viewers alone, avoid duplicate DeviceHub instances, and verify the actual new window's pixels plus an app-side navigation afterward. Action return status alone is not recovery proof. The underlying Apple IPC cause is unestablished; preserve the before/after evidence rather than declaring an app freeze.

- **The volume came back at 60 four times in one hour** on a session-created
  iOS 27.0 device, with no boot and no app relaunch between the later ones —
  the #390 pattern, faster. Every reset was caught by `silence.sh check` in
  the same `&&` chain as its play, and one chain's Play was skipped by a
  caught reset and simply re-run after `set`. A zero is only a zero in the
  breath it was set; on this device that breath was short.
- **A 15-minute hole in the Debug Log is the Mac asleep, not the app frozen** (verifying #307, 2026-10-20, session-created `307-contents`, iOS 27.0). After a Contents row at 03:00:56, the app's 5-second `[hx]` status lines stopped at 03:01:07 and came back at 03:16:25. The tester's own `xcrun simctl` call hung for the same 934 s, and it reported "the app JS froze after the row press". `pmset -g log` explains both: `03:01:06 Sleep … 'Maintenance Sleep' … 917 secs` and `03:16:23 DarkWake`, then a cycle of short dark wakes and sleeps every 15 to 18 minutes. `pmset -g` read `sleep 0 (sleep prevented by xcodebuild, …)` throughout, so this was the lid or an explicit sleep, not idle sleep, and `caffeinate` cannot prevent it. Fix: before calling a gap in the app's log a freeze, read `pmset -g log | grep -E 'Sleep|DarkWake'` for the same minutes. A simulator check needs the Mac awake for its whole length.
- **A second copy of a Document's file is the same Document, read or not** (verifying #307). Two byte-identical copies of the Gutenberg Pride and Prejudice added through the harness both answered `added sha256:173688ad…`: the Document Id comes from the bytes (CONTEXT.md, Document Id), so a copy under another name shares the first copy's Reading Position and is no "unread" book. Fix: for a Document with no Reading Position, start from fresh app data (uninstall, or erase a session-created device), not from a renamed copy.

## The #306 verification run (2026-10-20)

- **On a machine with several sessions' simulators booted, `simctl install`
  onto a freshly created device can hang past three minutes, and the kit's
  own `silence.sh` after it with it.** The #306 narrow-screen check created
  an iPhone SE (iOS 26.5) while four devices were booted (two of them other
  sessions'); `simctl install` answered nothing for 180 s twice — the first
  attempt was killed, a shutdown + boot of that one device brought the boot
  back in seconds but the install still hung, and `silence.sh set` hung the
  same way. Nothing was wrong with the app or the .app: the same copy
  installed on the session's already-running iPhone 17 Pro in seconds. The
  device was dropped and the check reported uncovered rather than fighting a
  contended CoreSimulator. If a fresh device must be used while other
  sessions hold booted simulators, budget for this and prefer the device
  that is already up; `ps` itself taking seconds is the tell that the host
  is the problem.
- **A Release artifact built with `CODE_SIGNING_ALLOWED=NO` cannot read the Keychain** (verifying #324, 2026-10-24). Symptom: the first Play on a session-built Release app refuses with note `Credentials could not be read. Unlock the device and continue.` and the Provider screen reads `Extra headers: Credential unavailable` — on an unlocked, freshly booted device, with no key ever typed. Cause: `sendable()` (`src/offline/runtime.ts`) reads the local Provider's gateway headers from the Keychain, and an unsigned simulator app has no keychain entitlement, so `SecureStore` throws and the read reports `refused` — the app honestly distinguishes refusal from absent and stops. Fix: simulator copies whose UI/data phases must reach a Provider (release-copy verification, final delivery) are built with normal signing (ad-hoc is enough); `CODE_SIGNING_ALLOWED=NO` stays on the compile-matrix artifacts, which are never asked to read the Keychain. Ad-hoc re-signing the same `.app` with `codesign -f -s -` is not enough by itself to prove the cause — the working evidence came from rebuilding with signing left on.
- **Re-signing or installing a differently-signed build re-adopts the app's data container** (verifying #324, 2026-10-24). Symptom: after `simctl install` of a re-signed or newly signed copy, `simctl get_app_container … data` returns a NEW UUID and the old container directory no longer exists, while `library.json`, `settings.json`, the offline clips and the harness all migrate intact. Fix: compare retained data by content hashes, never by absolute path; expect the container in the Debug Log's `[launch]` line to change across a role-install series, and re-resolve the container after every install before reading or planting files in it.
- **`simctl io recordVideo` without an explicit output file writes nothing and fails silently under redirection** (verifying #321, iOS 26.5). Symptom: `xcrun simctl io UDID recordVideo --codec=h264 --force >/dev/null 2>&1 &` produced no `.mp4` anywhere; the analysis step found no video after two "successful" plays. Cause: `--force` is an output-file flag (overwrite permission), not a destination; with no path the recorder errors at once, and the redirection ate the message. Fix: always pass the path (`recordVideo --codec=h264 --force /tmp/dir/name.mp4`), `ls` the file before relying on a run, and stop the recorder with SIGINT (`kill -INT`), which it finalises cleanly.

## Measuring the phone's own motion (#341, 2026-11-02, Xcode 27.0, iOS 27.0)

The record is `notes/NOTES_2026-11-02.md`: a `swiftc`-built test app on a session-created `iPhone 17 animation`, recorded and sampled frame by frame.

- **A newly created iOS 27.0 device stays busy for minutes after `bootstatus -b` returns.** Symptom: `bootstatus -b` returned after 40 s, but the Mac's load stayed near 100 for 8 to 10 minutes; `simctl launch` hung past 5 minutes, `get_app_container` and `spawn log show` took minutes, and the first search activation stalled the app 1.2 s with no software keyboard. Cause: the new device's first-boot background work (Health widget extensions among other system services). Fix: after creating a device, wait until its processes are idle (here: their combined CPU under 60% for 30 s) before timing anything, and wrap every `simctl` call in `timeout`.
- **Killing a hung `simctl launch` does not cancel the launch.** The app came up about a minute later, with no recording running. Treat a killed launch as still pending: check `launchctl`/the process list before starting another, and start the recorder before the launch, not after.
- **`simctl io recordVideo --codec h264` delivers a variable frame rate.** Timestamps are on a 1/600 s base, frames are duplicated or missing where nothing changes, and the offset to the app's clock is about ±17 ms. Fix: measure time from frame timestamps, never frame counts, and have the app draw a frame number at the screen edge to decode from each video frame (here 16 bits; it tied video to app frames within 0.06 pt).
- **iOS 27 hides the navigation bar's animations from the app.** `CALayer.animationKeys()` lists the keyboard's springs and the glass animations, not the bar's, the search field's or the list's. Positions converted through Liquid Glass containers can be wrong (a Close button read at about 2× its real x). Fix: sample on-screen geometry every frame, fit a curve to it, and check it against the video.

## The device's two keyboard states, and measuring the app's own motion (#341 verification, 2026-11-02, iOS 27.0, `1.0.4 (30)-beta1-debug`)

The record is `notes/NOTES_2026-11-02.md`, the tester's entry; the tools are [`kit/device-hub.sh`](../kit/device-hub.sh), `library-and-reader/search-motion-episodes.py` and `library-and-reader/search-frame-log.py`.

- **A Mac key event puts the device into the hardware-keyboard state, and a focused field then shows no software keyboard.** Symptoms: eleven of the day's recordings of Library Search had no keyboard in them (the bluish share of the screen's lower part 0.01, against 0.44 to 0.49 with one); the accessibility tree listed the keys (`Button | q | 5,898 39x54`) below the 874-point screen; and `LibrarySearchProbe.testCloseAfterKeyboardDismissal` failed at its `submit.tap()` with `Failed to scroll to visible (by AX action) Button, {{300.7, 1060.0}, {99.0, 54.0}}, identifier: 'Search'`, which reads as an app fault until the screenshot is looked at. Causes seen: an Escape through the Device Hub at 16:00:44 (a Cmd+F at 15:56 before it), `axe type` (the field kept its text and the keyboard went), and the first Reduce Motion switch clicked in the Device Hub's inspector (the second click, switching it off, did not). Fix: with a text field focused, `kit/device-hub.sh DEVICE toggle-keyboard` (Device > Keyboard > Toggle Software Keyboard; the menu item is enabled only while the Device Hub is frontmost, so the script brings it forward for a second and puts the previous app back) and `kit/device-hub.sh DEVICE keyboard UDID` to read the result from a screenshot. The visible state then held across Close and a new Search, and across an app relaunch, until the next key. A toggle with no field focused did nothing visible. Read the state before every keyboard measurement, and keep key-driven checks and keyboard-driven ones in separate phases.
- **A recording's first moving frame is not the UI's first frame, and the app's own frames say which it is.** `simctl io recordVideo` stamps frames with about 17 ms of jitter and drops some; duplicates carry wrong times. `search-motion-episodes.py` drops identical consecutive frames and the closes then fit the configured spring (omega 18.84 median, 18.40 to 19.78, zeta 0.801, 12 fits; configured 18.71 and 0.802), but 13 of 33 recorded opens showed a first moving frame of 15 pt or more, which could be a dropped frame or a jump. The temporary `useFrameCallback` log of [library-search.md](../library-and-reader/library-search.md) settled it: 19 of 39 opens had `lift` 0.30 to 0.41 (18 to 25 pt) within their first two UI frames, frames 16.7 ms apart, three of them exactly 0.374, the 22.4 pt that a 64 ms step of this spring gives (Reanimated caps a frame's time at 64 ms). Never read a first step off a recording alone; and a spring started from a handler that runs while the UI thread is busy starts late by the time of that hold, however the hold is made.
- **The Mac's load decides how well a recording fits.** At a load average of about 19 (Spotlight's `mds_stores` at 60 %) the recorder gave 20 to 23 frames a second and fits had 1 to 1.5 pt rms; at 3 to 6 it gave 25 to 33 and 0.2 to 0.5 once duplicates were dropped. Read `uptime` and `top -l 2 -n 5` before timing anything.
- **The simulator's volume was back at 60 at 17:03 after `set` at 15:54, with no boot** (`audiosettings.plist` rewritten 16:46:43; nothing was played). The rule above again: `silence.sh check` in front of every probe run, `set` and relaunch when it reads 60.
- **The Debug app with Reduce Motion on prints Reanimated's warning at every launch and LogBox shows its toast `Open debugger to view warnings.` over the list's bottom** (`WARN [Reanimated] Reduced motion setting is enabled on this device …`, dev only; every animation of the field passes `ReduceMotion.Never`, and the motion was the same). It covers the Library's last rows in screenshots and recordings; dismiss it or read the state from the tree.

## Reaching the no-keyboard state again (#341 fix, 2026-11-02 18:45 to 19:05, iOS 27.0, Device Hub of Xcode 27.0.0)

The record is `notes/NOTES_2026-11-02.md`, 19:09.

- **Device > Keyboard > Toggle Software Keyboard hides the keyboard only while the field keeps its focus.** Symptom: `device-hub.sh … toggle-keyboard` with Library Search open read `no keyboard 0.013`; Close, then `…` > Search, read `keyboard visible 0.492` three times of three, so a run of 12 opens meant to be keyboard-free had the keyboard in every one. The Keyboard menu holds nothing else. Fix: read `device-hub.sh … keyboard UDID` during each open, not once before a run.
- **The hardware-keyboard state did not come back on demand.** An `axe type "q"` into the field, a Device Hub Escape (which also reached nothing: the field stayed open) and an inspector click (`switch "Reduce Motion"`) each left the next open with `keyboard visible 0.492`. For a frame log without the software keyboard a temporary `showSoftInputOnFocus={false}` on the field gives a focused field and `no keyboard 0.013`; say in the record that it is a stand-in.
- **Metro for the Debug app needs `EXPO_PUBLIC_OPENREADER_VARIANT=debug`.** Started without it, the app's red screen read `openreader-variant:formal: native variant 'debug' does not match the bundle` and every probe failed at `list must exist` ([install-on-simulator.md](../../../docs/install-on-simulator.md) has the command).


### Rebooting after a Device Hub quit, and the no-keyboard state that did not come back (#341 retest, 2026-11-02 19:25 to 20:00)

- **Quitting the Device Hub that owns the runtime shut the simulator down, and the boot that followed cost two minutes and the volume.** Cmd+Q on the Device Hub of Xcode 27.0.0 (SIGTERM first, which it ignored for a minute) ended with `iPhone 17 animation (Shutdown)`: `simctl list devices booted` listed nothing and a screenshot call hung 60 s. `simctl boot` and `bootstatus -b` through `ios_guard.py run` took 5 s, but `top -l 2` then read 0 % idle for about 90 s (diskimagesiod at 90 %, WindowServer at 77 %), 25 to 30 % idle for another 30 s, and 70 to 75 % after that, the rest being other apps; the volume, set to 0 on the boot, read 60 again five minutes later with nothing played (`silence.sh set`, then launch the app again), and four more times between 20:49 and 20:54 (20:49:31, 20:52:08, 20:52:41 and 20:53:09; the plist's modification time dates each, as in the 2026-10-01 bullet above) with the app idle on the Library and nothing of mine running. The unified log names the trigger: `log show --start … --predicate 'process == "coreaudiod" AND eventMessage CONTAINS "Terminating device"'` lists `ContinuityCaptureAudioPlugin` removing a device at 20:49:05, 20:52:08 and 20:52:41, the Mac's audio device list changing (Continuity Capture devices coming and going), and the file was rewritten with 60 within seconds of each. `simctl spawn`, `simctl ui`, `simctl io … screenshot`, a Metro request and a Device Hub menu query, each run after a fresh `set`, left it at 0. Nothing in a session stops this; the rule stands: `set` and `check` right before whatever could play. The installed Debug app, its Library and the Settings (Reduce Motion, appearance) survived. Do not time anything for the first four minutes after a boot, and never quit the Device Hub.
- **The hardware-keyboard state could not be made again, by any of the ways that made it earlier.** In this Device Hub process, with the device's keyboard in its software state: delivered Mac keys (Cmd+F, Escape), `axe type`, a click on the inspector's switch and `Capture Keyboard` on all left the next Library Search with `keyboard visible 0.492`; Device > Keyboard > Toggle Software Keyboard hid the keyboard for the one focus it was clicked in and the next Search showed it again. For a frame log without the software keyboard a temporary `showSoftInputOnFocus={false}` on the field's `TextInput` gives a focused field and `no keyboard 0.013`; say in the record that it is a stand-in, which also drops the keyboard's own hold of the UI thread. The earlier state (opens without a keyboard after the keys the Device Hub delivered at 15:56 and 16:00:44, until a toggle clicked with a field focused brought the keyboard back for every later Search) is the one to look for with delivered keys on a device that has not been toggled; what put this device back in the software state is not known.
- **`device-hub.sh keyboard` dies on this Mac's Python: `ModuleNotFoundError: No module named 'cv2'`** (#345 baseline, 2026-11-06). The pixel-share check cannot run until opencv-python is installed for the interpreter it uses; `toggle-keyboard` still works (it is menu clicking, not pixel reading). Without the check, read the keyboard state from the AX tree instead: visible keyboard keys have frames inside the screen (an iPhone 17's is 874 tall), a hidden keyboard's keys sit below it — and a field with no keyboard keys in the tree at all was never focused (see `typing-environment.md`, 2026-11-06).
- **`ios_ready.py --metro` is BLOCKED by a second booted OpenReader, not by an unhealthy device** (#345 baseline, 2026-11-06): with the same Debug app running on two session simulators against one Metro, the iPad's check ended `[ios-ready] BLOCKED: CDP failed` — `Expected one OpenReader debug target for iPad …; found 0 (connected: iPhone 17 or345)`. The tool's device-name selection sees one connection and it is labelled with the other device. Launch evidence still stands from the app's own Debug Log (`[launch] OpenReader … Metro bundle`), a screenshot, and the install record; do not spend the one recorded recovery on this signature. Single-target CDP scripts (`reading.cjs`, `cdp.cjs`) refuse the same way (`Expected one OpenReader target, found 2`): terminate one instance first if a CDP window is needed.

## Simulator builds, signing and cross-tree JS (#345, 2026-11-06)

- **A simulator app built with `CODE_SIGNING_ALLOWED=NO` cannot read or write the Keychain.** Symptom: the app's own `src/keys/store.ts` read returns `{outcome:'refused'}` with the message "Calling the 'getValueWithKeyAsync' function has failed → Caused by: A required entitlement isn't present." (errSecMissingEntitlement), while an identically-coded default-signed build reads fine. Cause: the flag leaves the bundle linker-signed only (`codesign` shows `flags=…(adhoc,linker-signed)`, `Sealed Resources=none`, `Info.plist=not bound`), and SecItem demands signing-derived entitlements. Fix: build delivery and retention artifacts with default (ad-hoc) signing, exactly like the baseline; keep `CODE_SIGNING_ALLOWED=NO` out of xcodebuild invocations for anything that must keep credentials. The unsigned install otherwise updates cleanly and every file store is retained.
- **Each `simctl install` can move the data container, and the move carries the previous app's Debug Log with it.** A launch-line grep for the new version matched the OLD app's log inside the NEW container and passed while the new app had not started. Fix: require the launch line to name the current container path (`grep -rl "beta6.*Debug Mode on, Metro bundle.*$CID"`) and poll — the JS-side log writer flushes 2 s after its first line, and a cold Metro bundle adds ~15 s before that.
- **A test-action Debug build with an empty generated `RCTMetroPort` attaches to whatever `RCT_jsLocation` the device's cfprefsd still holds, across SDKs.** Symptom: an SDK57 formal Debug-config app (built by `xcodebuild test`, no `RCT_METRO_PORT` passed) showed "React Native version mismatch. JavaScript version: 0.88.1 / Native version: 0.86.3" — it loaded the SDK58 tree's Metro because an earlier SDK58 app had pinned `RCT_jsLocation=localhost:8796` at launches, and neither `simctl spawn defaults write` nor deleting helped in the moment. Fix: run test actions in Release configuration (embedded bundle, no Metro at all) when the app under test is a Release-scope formal build; treat Debug-config test builds as Metro-coupled and pin/verify their port explicitly before asserting anything about which tree served the JS.

## The iPhone Duo's two integrated displays (#346 checkpoint A, 2026-11-06)

- **A fresh iPhone Duo exposes two integrated displays, and a bare `simctl io … screenshot` captures the inner one, which is black in the boot state checkpoint A observed (its pose was not measured there).** Symptom: the default capture came back as a valid, fully black 2007×2853 PNG while the app was demonstrably alive (Debug Log `[hx]` lines ticking, the AX tree answering, `ios_ready --metro` `outcome: ready`). Cause: the Duo device type (`com.apple.CoreSimulator.SimDeviceType.iPhone-Duo`, paired here with the iOS 27.1 runtime; created from Xcode 27.0.0's simctl) exposes LCD (screen ID 1, name `LCD`, device `primary`, 1398×2034, outer) and LCD-1 (screen ID 3, `LCD-1`, `primary-1`, 2007×2853, inner), and `screenshot` without `--display` defaults to the inner. Fix: run `xcrun simctl io UDID enumerate` first, then capture the display that is on (`--display=1` for the outer). The outer capture showed the rendered reader page, the paused Player and the status-bar clock matching host time. A black PNG from one display of this device is a display-state fact, not an app defect, a stale frame, or a wedge; display identity, fold state and pose work belong to the #346 checkpoints that measure them.

## Driving the iPhone Duo's poses, and reading its drawers (#346 checkpoint B, 2026-11-06)

- **The Duo's pose controls exist only in the Xcode 27.1 Device Hub's toolbar, and they are discrete.** `simctl` has no pose/fold/hinge command in Xcode 27.0 or 27.1 (both helps enumerated), and both hubs' Device menus have none. The 27.1 hub's Duo window carries two extra toolbar buttons — closed phone and open book — that drive the two poses (the 27.0 hub's Duo window has no such buttons: check the hub whose runtime owns the device before concluding pose control is missing). Each click needs a foreground click (`--restore-window`); restore the previous frontmost app afterwards, as `kit/device-hub.sh` toggle-keyboard does.
- **The hinge is readable from any process via `UIHingeInteraction`, but only Xcode-27.1-built binaries receive updates.** A `*Probe.swift` that adds a `UIHingeInteraction` to the test runner's own root view answers at once (the handler fires when it joins a hierarchy). Probe values this run: closed pose angle 0°/`closed`, open pose 128°/`partiallyOpen` — "fullyOpen" never reported. The status enum's mapping is in the SDK header `UIHinge.h` (0 unknown, 1 closed, 2 partiallyOpen, 3 fullyOpen); do not infer it from print order.
- **`UIHingeInteraction.Update.hinge` is optional, and `UIDevice` has no `nativeOrientation`.** A probe using either compiles against nothing and, because `project.rb` compiles every `*Probe.swift` into the generated target together, a broken probe file fails the BUILD FOR EVERY probe in the kit until fixed.
- **The Duo's two displays are not both alive in the closed pose, and the system's vertical rail sits outside the app's `UIScreen`.** Measured pairs: closed pose window/UIScreen 386×678 (outer 466 pt minus an 80 pt rail; rail native 1158×2034), open pose 871×669 (inner landscape 951 pt minus the rail; native 2007×2613). `UIDevice.orientation` reads Portrait in both; the DOM's `screen.orientation` reads portrait-primary/0 closed and landscape-secondary/270 open. Treat rail-side black bands and differing `simctl io screenshot --display` sizes as pose facts, and capture both displays explicitly.
- **Closing a Half-screen drawer by drag must stay inside the screen.** Drags whose end-y exceeds the screen height (678 closed / 669 open-landscape) never dismiss the drawer; a centre-column drag from the drawer's mid-height to ~20 pt above the bottom edge closed it reliably on the first try. Drag-up to expand never produced an `Expanded` grabber read in five attempts this run — treat expand-by-drag as unproven here.
- **AXe tree reads on this device alternate between full (≈39–50 lines with the Player's buttons) and partial (11–27 lines without them).** Retry a read until the element the step depends on is present (the Play button marks a usable reader tree), and re-read immediately before coordinate work. Drawer-opening touches are also subject to the first-touch-loss pattern: verify the drawer opened (a Sheet Grabber in the tree) and retry the opening touch once before concluding anything.
- **A harness `settings` patch replaces the whole `appearance` object** (the patch merges one level deep), and `saysettings` answers with the AppSettings object itself — there is no `settings` wrapper key. Reversible appearance previews must send the complete appearance dict read back from `saysettings`, then restore the original dict; check the restore by grepping the new `[hx] settings` line, not the old one.
- **`Device > Enter Resize Mode` (27.1 hub) resizes the simulator's app window for real.** Entering it alone moved a 386×678 window to 466×678 (full outer width, rail region merged) and exiting restored it; the app redisplayed (`[renderer] display finished`) with the reading paused. The kit's `orca computer drag` corner-drag call errored (`invalid_argument`) in the same run, so precise handle drags remain unproven — attribute resize-mode geometry changes to the mode, not to a specific drag, unless the drag's own success is evidenced.
- **Locate the 27.1 hub pose-selector buttons by a PIL bright-cluster scan of the toolbar strip, and click the third pictogram for the 180° pose.** Window-pt centers on this run's 1318×870 hub window: grid 557.5, keyboard 591.5, record 625, rotate 691.5, closed 710.5, open 744, **third 778** (the third is the fully-open pose: hinge 3.14 rad/180°, `UIHingeStatus` 3, window 871×669 — the same window size as the 128° open pose). Coordinates are window-relative but must be re-derived whenever the hub window's size differs; the parent-audited reuse of stale coordinates silently clicks the wrong button.
- **`grep -c X file || echo 0` prints "0" twice under `set -e`** (grep -c already prints `0`, then exits 1, then `echo 0` adds another), and `[[ "$n" -eq 0 ]]` on the two-line value is a syntax error that falls into the wrong branch. Use `n=$(grep -c X "$f" 2>/dev/null) || n=0`.
- **A PIL white-rect calibration for Device Hub screen-coordinate clicks must exclude the hub sidebar.** The sidebar's search field is white and sits inside a naive center-crop, so the computed rect spanned sidebar + device and every mapped click landed off-target — the clicks answered `ok=True` while reaching nothing. Crop the sidebar (its width in px, found once from a capture) before thresholding, and validate the calibration by clicking a known landmark before the real target.
- **The Duo's rail/vertical-bar behavior is gated on the app's compile SDK, proven by an A/B build.** The same unchanged source built with `-sdk iphonesimulator27.0` gets 386×678/871×669 windows with the rail outside and `verticalBarEdge` unspecified; rebuilt with `-sdk iphonesimulator27.1` (separate DerivedData, same device/runtime) it gets the full display widths 466×678/951×669 with the rail inside as an 84 pt trailing safe-area and `verticalBarEdge` 2 (trailing). Division/occlusion regions stayed unpublished in both builds. Never attribute rail layout to the runtime alone without the compile-SDK control, and do not compare a 27.0-built app's geometry against a 27.1-built one as if they were the same app.
- **`xcodebuild -checkFirstLaunchStatus` returning 0 is the read-only first-launch readiness check** for a freshly installed Xcode (69 means first-launch prompts are pending; `-runFirstLaunch` installs packages AND accepts the licence and must not be run for the owner).
- **`xcode-select -p` honors `DEVELOPER_DIR` on this Mac**: with the variable exported it prints the override (27.1) and without it the true global (27.0). An "oscillation" of the global selection observed in one session was entirely these environment-dependent reads; record global selection with `env -u DEVELOPER_DIR xcode-select -p`.
- **`run-probe.sh -only-testing` does not accept comma-separated methods** — `-only-testing:A/test1,B/test2` selects nothing and the run reports `Executed 0 tests`; pass one `-only-testing` flag per method.
- **A failed/blocked probe run's cleanup can terminate the target app** (the runner's failure path), so a following probe finds the app dead or back at the Library; re-run the preparation helper (silence, terminate, relaunch, reopen the fixture) before the next probe, and verify the reader by the Play button in the tree.
- **Drawer close drags need pose-aware coordinates**: the probe's fixed close-drag points for the outer window miss on the 669×951 inner layout (the drawer/grabber sit elsewhere). Prefer querying the Sheet Grabber's frame and dragging relative to it, clamped inside the screen; and dismissing an Expanded drawer takes two stages (down to Half, then down again) — one long drag from the Expanded grabber only collapses it.

## The iOS 27.1 runtime pairs with no ordinary device type (2026-11-07, #346 N2)

- **`simctl create` refuses every ordinary iPhone/iPad type on iOS 27.1 with `SimError code=403 "Incompatible device"`** — iPhone 17, 17 Pro, 17 Pro Max, 17e, 18 Pro, iPhone Air, 16 Pro and both iPad Air (M4) types all failed; only `iPhone Duo` pairs. An "ordinary phone on 27.1" (hinge API present, no hinge hardware) is therefore not creatable on this Mac; the non-hinge fallback of a 27.0+-only scene hook was verified on iOS 27.0 instead (iPhone 17 pairs there), where the hook runs and the 27.1-gated hinge observation is skipped. Plan ordinary-27.1 coverage around this constraint instead of probing pairs: two probe devices (`3171CF86` Duo 27.1, `BE8833B8` iPhone 17 27.0) were created, never booted or installed on, and deleted while establishing it.

## Device Hub resize-mode dimension fields do not commit from AX set-value (2026-11-07, #346 N1)

- **`orca computer set-value` on the W/H text fields (indexes from a fresh `get-app-state`) updates the field text (466→678, 678→466 readable back) but the simulated screen never changes** (`simctl io screenshot` stayed 1398x2034 px; RN Dimensions unchanged), and a focused-field Return did not commit either (2 bounded attempts). The fields are real (the resize-fact correction stands); committing a resize needs a real GUI interaction that AX alone did not deliver. Exit resize mode by AXPress on the `Resize mode` toggle (fresh index) — that worked.
- A newly created iOS 27.x simulator's first boot spends minutes in data migration and system-app startup that `bootstatus -b` reports as still running (`Waiting on Data Migration … locationd migrator`, `Waiting on System App`); a 120-second bound kills the phase mid-boot (#348 verification, 2026-11-07: two iPad Air 11-inch 26.5 phases died at 126.7s and 100.6s). Bound first-boot `bootstatus` at 300s or more, or let the phase fail once and re-check state before deciding the device is wedged. Separately, a long-booted iOS 27.0 device can hang its `simctl ui` calls and AXe automation sessions while `simctl io screenshot` and `simctl shutdown` still work (#348, 2026-11-07): screenshot and shut down cleanly, do not keep probing the hung surfaces.

## The simulator volume reset captured live, twice, with the Device Hub open (2026-11-08, duo-sim-runtime #358)

- **`kit/silence-observe.py` caught two clean 0→60 rewrites inside idle 300 s windows** on a session-owned iPhone Duo (iOS 27.1): last zero 03:57:31.617 → first nonzero 03:57:32.621 (+0800, bracket <1.1 s, 34 s after the set), then after a re-set, 03:59:09.630 → 03:59:10.637 (64 s after). The paused app kept one PID, no boot and no input occurred in either bracket, nothing was played, and every raw sample's plist `outputDeviceUID` stayed `BuiltInSpeakerDevice`; a third reset was caught minutes later by a plain `silence.sh check`. Both captures happened while the Xcode-27.1 Device Hub window showing this device was open on the Mac, and its Appearance pane's Sound slider read 0.6 (= the 60 the file keeps snapping back to). This is a repeatable symptom capture with a ranked-hypotheses gate (hub slider resync, hub device-screen refresh, guest audio-server re-assertion, Mac-side route event), not a causal attribution and not a lasting-silence pass; closing the hub and re-testing is the obvious next experiment and was deliberately not run inside the observation phase.

## #358 causal A/B: the reset survives app termination and Hub-window close; a genuine device-side Sound set stops it (2026-11-08, volume-cause-01)

- **Controlled A/B with `silence-observe.py` (180 s windows, app terminated between each, one variable at a time):** file `set 0` → reset at 77 s with the guest OpenReader terminated (OpenReader process not required for the reset condition); with the Hub's **device window closed** (device still booted) reset at 33 s, and **11 s** after the window was reopened — so device-window visibility is not necessary, while a Hub-**process**-side writer is not excluded by these windows alone. Then a **genuine device-side volume set to 0 through the Hub's own Sound slider** (`orca computer set-value`, scope proven first: window title names the owned simulator, slider 0.6→0 read back, host volume 63/unmuted unchanged before+after, owned plist follows to 0) produced **300/300 zero samples with no reset**. Reading: bare plist writes are re-asserted by the simulator's internal volume state; the official control synchronizes it. This is reset-cessation observation, not audio attenuation, silence or play acceptance; the Hub-process writer and any route/lock trace remain unknown. Note `silence.sh check` refusal/refusal-class handling and that a sampler's exit 3 inside a piped command must be read from `result.json`, not the pipeline's masked `$?`.

## The windowed iPad blinds the tree tools, and its input wedge recurs (#361 final verification, drawer-361-pad-01, 2026-11-08)

- **With an OpenReader window behind the iPadOS 26 desk surface, `axe describe-ui` and `snapshot_ui` see only `DockFolderViewService`** (windowed, and after a windowing round-trip even fullscreen): the app's content is absent from every accessibility dump while the app renders fine in screenshots, answers CDP, and receives real HID touches. `simctl launch` on such a backgrounded app does not key its window; tapping the window's title area does. Fix: drive windowed phases through CDP plus fresh screenshots — RN's `useWindowDimensions` reports the true windowed size (the drawer's opening detent equalled exactly 50% of it at 828/554/710.5 pt), the window's red traffic-light dot anchors position on screen, and `drawer-placement.py`'s screenshot oracle cannot separate the drawer card from the reader's near-white page (it was built for the Library's white page).
- **The same device's input delivery died twice in one session: at 18:19 and again at 19:20 after heavy windowing.** Symptom both times: `axe touch` (points), `axe tap --label --tap-style physical`, mobilebuildmcp's elementRef tap and the HID home button all report success without any effect; `describe-ui` and screenshots keep working; an app relaunch does not restore input. First occurrence: one recorded target-only shutdown/boot restored input within a minute and all real-input verification then passed. Second occurrence: the attempt's one recovery was already spent, so it stands as a BLOCKED checkpoint for further input work — no second reboot. A resize-handle drag started at the wrong offset trips the home-indicator gesture (the app lands on the desk with `DockFolderViewService` in the tree), and a pixel-detected "grabber" that is really the title area DRAGS THE WINDOW when a drawer is not actually open: verify a drawer's existence through CDP before dragging anything.
- **Sheet drags on the windowed fitted sheet need a start about 5 pt above the painted pill and a slower pace** (2.2 s): the same drag centred on the pill at 1.2 s no-ops fullscreen-style. The pill itself is detectable in pixels, but only with the CDP detent as a search floor — title-bar text antialiasing otherwise passes every pill heuristic at exactly the wrong moment.

- **A viewport measurement missed text covered by the Player (#371).** The
  first probe compared the text with the bottom of the WebView. Its screenshot
  showed the completion note covering the same line. Map the final range into
  viewport coordinates and compare it with the card in the same screenshot.
  Read the scroll extent again after the note appears.
- **`ios_ready.py --metro` can miss a connected device when a renamed simulator keeps its pre-rename CDP `deviceName`.** During #478 installation (2026-12-06), `OpenReader3` (`4F054889-…`) was launched from its own UDID, its container plist held `RCT_jsLocation=127.0.0.1:8478`, its app fetched from 8478, and the same Metro listed the device as `OpenReader-416-417` while `xcrun simctl list` said `OpenReader3`. `ios_ready.py --metro` derives `OPENREADER_DEVICE` from `simctl`'s current name, so it answered `Expected one OpenReader debug target for OpenReader3; found 0 (connected: OpenReader-416-417)` even though the app was ready; the same CDP target answered `openreader-ios-ready` when selected by the stale CDP name. Fix: after a rename, correlate the explicit UDID launch, container plist, `simctl` listing, the actual Metro's `/json/list` name and the visible Settings version; use `OPENREADER_DEVICE=<advertised CDP name>` for CDP probes and record the mismatch instead of spending a recovery.
- **XCUITest `doubleTap()` sends two touches but WebKit delivers one click (iOS 27.0, #555).** The page recorder saw
  `touchstart`/`touchend` twice 66 ms apart followed by one `mousedown`/`mouseup`/`click`; the app therefore posts one
  touch-tagged tap, not a pair, and with #555 ON the Reading does not move. Two separate deliberate taps spaced 200 ms
  arrived 619 ms apart and produced two separate clicks, also not a pair. Verified 2026-12-12 on OpenReader2
  (iPhone 17 Pro, iOS 27.0, 1.0.12 (57)-beta10-debug). Judge the pair from the page's posted taps (`openreader:tap`
  with `touch.sequence/time`) and the Debug Log `[reading] seek to utterance N` instead of a native double-click made
  by the test tool.
- **Guard slot contention during long verification sessions (2026-12-12, #555).** Repeated probes hit exit 75
  (`ios-slot BUSY`) from another checkout's lane many times. Use the supported bounded wait instead of retry loops:
  `OPENREADER_IOS_WAIT_SECONDS=900 bash test/manual-test/kit/run-probe.sh …` (the runner takes the slot automatically),
  or `python3 test/manual-test/kit/ios_guard.py run --wait 900 --timeout … -- bash /tmp/phase.sh`. Keep failed-attempt
  logs; they are evidence of contention, not app failures.
- **A failed probe run can leave the Reader closed, so the next reader tap fails with "The app never showed its
  chrome" (2026-12-12, #555).** `run-probe.sh` terminates the target app on failure; `ReaderTouchProbe` then attaches
  to a Library screen where `More actions` never exists. Fix: relaunch with `xcrun simctl launch SIMULATOR_UDID
  top.xujialiu.openreader -RCT_jsLocation 127.0.0.1:8555`, reopen the Document through the harness `open`, then rerun
  the probe. Keep the failed attempt and the relaunch in the same evidence folder.
- **A lookup sheet opened by a long press stays up over the page and eats later taps (2026-12-12, #555).** The sheet's
  own rows (Dictionary/Translate/Play US pronunciation) fill the tree; tapping `Sheet Grabber` only expands it.
  Fix: drag the sheet closed with the bundled axe (`…/mobilebuildmcp/bundled/axe drag --udid UDID --start-x 200
  --start-y 60 --end-x 200 --end-y 700`), then confirm the tree shows the Reader only before continuing taps.
