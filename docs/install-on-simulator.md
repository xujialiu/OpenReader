# Update OpenReader on the iOS Simulator

Use this guide when [verification or delivery](../MEMORY/app-change.md#when-to-use-ios-simulator)
requires installing or updating the working-tree app, including uncommitted
changes. The parent assigns installation to `app-installer` under the
[app workflow](agents/app-workflow.md), then hands its source/install receipt
to `app-tester` for functional verification. The installer uses the explicitly
handed-off authoritative source tree, which may differ from its own workspace.
Heavy build/simulator phases use the [shared guard](../test/manual-test/kit/ios-verification.md);
start persistent Metro separately and record it in the session resource ledger.
For physical-device signing, provisioning profiles, and developer trust, see
the [iPhone installation guide](install-on-iphone.md).
The simulator does not need those physical-device steps and cannot install a
build produced for `iphoneos`.

## Confirm the target and run mode

Run the following from the repository root:

```bash
pwd
xcode-select -p
xcrun simctl list devices available
xcrun simctl list devices booted
lsof -nP -iTCP:8081 -sTCP:LISTEN
```

Follow the [simulator selection rule](../MEMORY/device-testing.md#choose-the-simulator)
before creating or booting a device. Use the named target or reuse a suitable
idle simulator from the inventory, preferring an already-booted one. Pass its
explicit `SIMULATOR_UDID` throughout installation and verification.
If the target is not already running:

```bash
xcrun simctl boot SIMULATOR_UDID
xcrun simctl bootstatus SIMULATOR_UDID -b
```

This project has custom native modules, so use the OpenReader app rather than
Expo Go. Select `EXPO_PUBLIC_OPENREADER_VARIANT=debug` on every native and
Metro command for the usual diagnostic app. Formal/free testing selects that
role explicitly instead; changing role requires a fresh prebuild and native
build. The startup guard rejects a stale native shell with another role. An installed Debug app whose native dependencies still match can load
the latest JavaScript from Metro directly. Changes to native modules, plugins,
dependencies, or native configuration require a new build and installation.
A Release build contains its JavaScript bundle, so restarting Metro does not
update it.

## Routine update on a known Debug simulator

Use this path when the simulator is booted, its previous installation receipt identifies a compatible native Debug shell, and the change affects only JavaScript or bundled assets. Compare the source change with that receipt first. A change to a Pod, native dependency, build role or native configuration goes through the native installation section below.

Run from the authoritative checkout, including its pending edits. Use the Metro port and the attempt directory in the handoff. With a previous receipt, reuse its native provenance and record the new source HEAD and diff fingerprint once.

```bash
python3 test/manual-test/kit/ios_guard.py run --wait 90 --timeout 210 \
  --record "$ATTEMPT/reload-$(date +%Y%m%d-%H%M%S).json" -- \
  bash test/manual-test/kit/reload-debug-simulator.sh "$SIMULATOR_UDID" "$METRO_PORT" "$ATTEMPT"
```

The command checks which checkout owns the port, the installed role and build number, and the Beta in the bundle Metro serves. It then silences the simulator, launches it against that port, waits for its debugger target and checks app readiness. Each run records its identity, bundle hash and launch receipt under the attempt directory. Readiness and the recovery allowance are shared across runs.

A Metro started with `CI=1` can serve the previous graph after the source changes. If the bundle check reports an older Beta, refresh the verified Metro using its original launch method. For a session-owned launchd job, check its label, PID, working directory and role, then use `launchctl kickstart -k "gui/$(id -u)/$METRO_JOB"`. For a session-owned terminal Metro, restart it from the authoritative checkout with the same port and Debug role. A port belonging to another checkout needs a separate Metro on a free port.

Confirm the exact Settings version on screen and return the receipt with the app open for the requested preview. The tester handles the feature interactions. When the owner asks the parent to install directly, the parent uses this same path and carries the attempt forward.

## The Trial and the Unlock in a simulator build

Free and Debug roles have no purchase module, controller or Purchase row
(#324). The removed `store` harness controls cannot simulate purchases there.
Use the formal role and the current
[purchase recipe](../test/manual-test/purchase/README.md) for StoreKit testing;
Xcode Debug/Release optimization does not change the selected role.

## First installation or native changes: build a Debug simulator app

Read the [Expo SDK 58 documentation](https://docs.expo.dev/versions/v58.0.0/)
required by `AGENTS.md`. SDK 58 generates the single-scene lifecycle;
do not restore the retired custom scene plugin.
Install the repository dependencies. Run the following only when the native
directory does not exist or the relevant configuration needs to be regenerated:

```bash
EXPO_PUBLIC_OPENREADER_VARIANT=debug npx expo prebuild --platform ios
```

The usual build and launch entry point is:

```bash
EXPO_PUBLIC_OPENREADER_VARIANT=debug npx expo run:ios --device SIMULATOR_UDID --port 8081
```

You can also build, install, and launch separately to identify which step fails:

```bash
EXPO_PUBLIC_OPENREADER_VARIANT=debug xcodebuild \
  -workspace ios/OpenReader.xcworkspace \
  -scheme OpenReader \
  -configuration Debug \
  -sdk iphonesimulator \
  -destination 'id=SIMULATOR_UDID' \
  -derivedDataPath /tmp/openreader-simulator-build \
  ENABLE_USER_SCRIPT_SANDBOXING=NO \
  -quiet build > /tmp/openreader-simulator-build.log 2>&1
```

Wait for the command to exit with code 0 before installing. The existence of the
product directory does not prove that this build succeeded.

Keep simulator ad-hoc signing enabled. Do not add `CODE_SIGNING_ALLOWED=NO`
to a delivery build: a linker-signed app can launch while every Keychain read
fails with `errSecMissingEntitlement`. If signing needs to be explicit, use
`CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO`
for the simulator, then inspect the resulting signature. Rebuild and overlay
the signed app; do not delete credentials or the data container to fix this.

```bash
xcrun simctl install SIMULATOR_UDID \
  /tmp/openreader-simulator-build/Build/Products/Debug-iphonesimulator/OpenReader.app
xcrun simctl launch SIMULATOR_UDID top.xujialiu.openreader
```

Keep the existing app data by installing over the app. Do not uninstall the app
or erase the simulator as part of a routine update.
Then complete the Metro connection checks above and the requested interaction
checks below.

A build or launch that fails is in Troubleshooting below.

## Final delivery verification

The installer establishes build, installation, launch, source and version
identity; `app-tester` owns the interaction assertions below. A required
reinstallation returns through the parent to the installer before testing
resumes, retaining the same attempt and recovery budget.

1. Open the page affected by the change and verify the visible result of the final code.
2. Operate the changed control and check its result. When needed, save a simulator screenshot:

   ```bash
   xcrun simctl io SIMULATOR_UDID screenshot /tmp/openreader-simulator-final.png
   ```

3. Report build, installation, launch, and interaction verification separately. Calling a control handler is not equivalent to testing a physical touch.
4. Stop playback. For [required delivery](../MEMORY/app-change.md#when-to-leave-the-latest-app-running), leave the latest app open on a convenient page for inspection with the correct Metro running for Debug.

Purely visual checks do not require playback. When audio is needed, turn that
simulator's own volume all the way down first — never the Mac's:

```bash
bash test/manual-test/kit/silence.sh set SIMULATOR_UDID
```

The device must already be booted, and a boot resets it to 60, so set it after
the boot and before launching the app; an app that is already playing keeps the
volume it started with. Then derive the playback duration from the fact the test
needs to establish and stop playback immediately after that fact is established.
Read credentials from `~/.secrets/openreader/` only as needed; do not put
them in screenshots, logs, or documentation.

### No usable simulator window

First check the simulator entry point provided by the local Xcode installation.
On this machine, Xcode 27 provides
`Xcode-27.0.0.app/Contents/Applications/DeviceHub.app`; do not repeatedly try
the nonexistent `Developer/Applications/Simulator.app`.
Starting the device, installing the app, and launching it can still be done with
`simctl`; an unavailable window does not mean those steps are impossible.

Screenshots and the actual runtime state can help locate a problem, but a
screenshot alone does not prove that an interaction succeeded.
If the automation window is still unavailable, continue checking the window,
permissions, and session state. If a debug handler is used to verify an
interaction, state its coverage, remove temporary debug code, and confirm again
that the final working-tree code is loaded.
Any real external blocker must be reported explicitly; incomplete simulator
delivery must not be reported as complete.

If DeviceHub is running but opening its bundle gives no window, start the
executable inside the bundle directly; the window and the simulator's
accessibility tree then appear:

```bash
/Applications/Xcode-27.0.0.app/Contents/Applications/DeviceHub.app/Contents/MacOS/DeviceHub \
  > /tmp/openreader-devicehub.log 2>&1
```

In that window, accessibility actions can work while coordinate input still
reports the window unfocused. Report a successful accessibility action as that,
not as a passed coordinate touch.

## Troubleshooting

More simulator failures, by tool, are in
[`test/manual-test/pitfalls/simulators.md`](../test/manual-test/pitfalls/simulators.md).

| Symptom | What to do |
| --- | --- |
| The app shows `ConfigError: The expected package.json path … does not exist`, and `/json/list` is empty | Inspect the listener PID/cwd and the missing path. If the listener belongs to another checkout, restart that owned Metro from this repository. If the listener already belongs to this repository but the error names an old root, relaunch the same installed Debug app with `xcrun simctl launch --terminate-running-process SIMULATOR_UDID top.xujialiu.openreader -RCT_jsLocation 127.0.0.1:PORT`, then rerun `ios_ready.py --metro` in the same attempt directory. Do not restart the correct Metro or reinstall the app. |
| The Debug link fails on missing `facebook::react::Sealable` and `ShadowNode::getDebugName` | The installed React framework is the Release one: with `React-Core-prebuilt/.last_build_configuration` missing, `replace-rncore-version.js` takes an unmarked framework for Debug and skips the replacement. Check the framework's symbols with `nm`, set the generated marker to Release, then run the installed replacement script for Debug, which extracts the cached Debug archive. |
| A Debug build links but crashes before JavaScript in `expo::ExpoViewProps` / `facebook::react::Props::Props` | Precompiled Expo modules built against another React configuration. Rebuild them from source with `cd ios && EXPO_USE_PRECOMPILED_MODULES=0 pod install`, then the Debug build above. |
| Launch fails in dyld naming `/usr/lib/libSystem.B.dylib` and `no dyld cache` | Shut the simulator down and boot it again. The app and the simulator's data can stay. |
| On the lock screen, Play is in the accessibility tree and works, but its icon is invisible in screenshots | A display problem of the iOS 27.0 simulator: the owner's phone shows the lock screen normally. Compare with a physical device first, and keep the app's media controls. The lock-screen screenshot, real-click and system-resource scripts in [`test/manual-test/README.md`](../test/manual-test/README.md) tell these apart; "XCTest passed" does not mean the icon is visible. |
