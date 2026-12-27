# Verifying app changes and tests

An app change affects app behavior, dependencies or tracked native
configuration. Preparing a release identity for already accepted app
source follows [the release workflow](../docs/release-to-app-store.md).
Version/Build Number changes, dropping the Beta and selecting an existing
release role do not by themselves trigger another Beta, installer/tester
handoff or simulator delivery.

## Changing the Version

Change the Version (`x.y.z`) only when the owner specifies a target or an
increment. Apply a clear increment directly without asking for the number
again. Increase the named component. A patch increment (`+0.0.1`) changes
only the patch. A minor increment resets the patch to zero (`版本+0.1.0`
takes `1.2.4` to `1.3.0`). A major increment resets both minor and patch
to zero.

- **`版本+…`** changes only the source Version. Keep the Build Number and
  Beta. Do not upload or submit. If the owner requests the change after
  [finish worktree](finish-worktree.md), finish that workflow first, then
  commit the Version separately on `main` and push `main`.
- **`发布版本+…`** follows the [release workflow](../docs/release-to-app-store.md),
  including upload and App Store submission.

In either workflow, update the Version in `src/build/app-version.ts`
(`APP_VERSION`) and run `npm version <x.y.z> --no-git-tag-version` to keep
`package.json` and `package-lock.json` in sync.

## When to use iOS Simulator

For each feature, fix or test, the parent identifies the acceptance criteria,
sets the [Beta](#every-app-change-carries-a-beta-version) for an app change and
runs the relevant local checks first. Honor explicit requests for simulator
testing or delivery. Otherwise, use iOS Simulator only for a required
observation that still needs the iOS runtime and that the simulator can
provide. Decide before selecting a device or dispatching an app agent.

- **Local checks suffice.** For example, a unit test can verify PDF text
  extraction or a state transition. A regression test can reproduce the
  fault before the fix and pass afterwards. When local checks cover the
  whole request, skip `app-installer`, `app-tester`, simulator setup, Metro
  and simulator delivery.
- **Runtime evidence is missing.** Name the observation, such as an actual
  gesture, WebView layout, native integration or background playback. Keep
  the [new UI screenshot requirement](interface.md#reviewing-new-ui). Run
  only the missing checks on the relevant targets. A test-only change can
  need iOS Simulator to exercise an XCTest probe. Mac-only or physical-device
  checks do not trigger a simulator run.

Report what ran, why iOS Simulator was used or skipped and any coverage
limits. A failed acceptance check stays FAIL until corrected and verified.
If a required check cannot run, report BLOCKED with the specific obstacle.
Passing local checks cannot establish unobserved runtime behavior.

## Every app change carries a beta version

Settings shows the version derived from `APP_VERSION` in `src/build/app-version.ts`, so
the owner can identify the running copy. The accepted rule is
[ADR 0086](../docs/adr/0086-three-copies-for-three-recipients.md), replacing
ADR 0083's pairs. The three-copy implementation has local native/UI
acceptance; every actual upload still follows the release guide's explicit
authorization, identity, routing and artifact gates.

`APP_VERSION` is `x.y.z (n)-betaN`: the Version, formal base Build Number and
Beta of CONTEXT.md. An Upload Set derives formal `n`, free test `n + 1`, and
Debug `n + 2`. Settings adds no role suffix for formal, `-free` for free test,
and `-debug` for Debug. There is no odd/even constraint. Advance the Beta
once per app change, including those verified locally. Rechecking the same
change or editing only tests or documentation leaves the Beta unchanged.

- **The first change after a complete Upload Set** raises the formal base by
  three and starts Beta 1. After base 13's copies 13/14/15, the next base is
  16: `1.0.2 (16)-beta1`, shown in Debug as `1.0.2 (18)-beta1-debug`.
- **Each later change** takes the next Beta at the same base.
- **An Upload Set** drops the Beta and uses three consecutive numbers from
  one commit. A partial failure does not authorize a new base, role change or
  submission; stop and ask the owner. Planned identities are in ADR 0086.
  [versions.md](../docs/versions.md) contains only a table of confirmed
  uploads: keep its empty template until an upload is confirmed, and never
  add planned or failed-attempt rows. The upload procedure and mandatory
  per-copy owner receipt are in
  [release-to-app-store.md](../docs/release-to-app-store.md).

Write it exactly like that: no `v`, and a space before the bracket. A tag is
an exception: one complete set uses its highest number without a space, such
as `1.0.2(15)`, and its message identifies all three copies. Earlier tags stay
unchanged. Every record naming a build uses the same version form, including
notes, test records, commit subjects and issue comments. Records written
before #127 stay as written. Configuration and tests must derive the native
numbers and Settings lines from the same formal base and selected role.

Worktrees that start from the same base can pick the same Beta. Before naming
one, read `src/build/app-version.ts` on `main` and in each worktree (`git worktree list`)
and take the next after the highest with the same Build Number. A Beta spent
on a branch that was never merged stays spent: Build 7's beta2 to beta9 went to
the Downloads manager turned down in #137, and beta9 is on the owner's phone, so
`main`'s next change in Build 7 is `1.0.0 (7)-beta10`. The number
narrows down which build is running. Seeing the change itself in the running app
is what proves it is the latest.

## Delegate the required runtime checks

For checks in the running app, follow the [app workflow](../docs/agents/app-workflow.md).
Freeze the authoritative tree including uncommitted changes. Hand off the
required targets and checks, and specify whether simulator delivery is due.
Dispatch `app-tester` for those checks. If the simulator needs an installation
or update, dispatch `app-installer` first and pass its receipt to `app-tester`.
Follow the [waiting rule](delegation.md) and keep the app code stable. After
a fix, resume missing or invalidated checks.

Accept a tester's verdict only after checking it against its raw logs:
- Check every XCTest run's `test.log` line `Executed … with N failures`, the retried runs included, and the raw lines behind each timing.
- A failure the tester puts down to the test's own gesture or timing stays open until a deterministic check shows where it comes from, such as the app's state read through the harness, or repeated runs with the gesture varied. On #71, two failures called flaky were app bugs.

## When to leave the latest app running

Deliver the latest app when an app change needs iOS Simulator or the owner
explicitly requests delivery. Otherwise, including for a test-only run,
skip any extra install, reload or launch just for inspection.

For required delivery, verify the running app contains the final working-tree
changes and exercise the changed interaction. Reuse the verified app from
testing when it is current. Leave it open with playback stopped and the
correct Metro running when needed. Resolve a stale build or disconnected
Metro through `app-installer`. If delivery remains blocked, report BLOCKED
and what is missing. Under [finish worktree](finish-worktree.md), verify
required delivery before publication and release resources afterwards.
