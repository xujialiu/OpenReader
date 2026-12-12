---
status: accepted
---

# Read-aloud is bought once after a Trial, through our own StoreKit module

_The product half is [design 0075](../design/0075-read-aloud-is-bought-once-after-a-trial.md).
Issue #148; the author's decisions of 2026-10-09 are its plan comment. The terms
are CONTEXT.md's **Trial** and **Unlock**. Every Apple page below was read on
2026-10-09: the App Store Review Guidelines "Last Updated: June 8, 2026", and the
Developer Program License Agreement (DPLA) "last updated August 18, 2026". Code
places in the sections before "As built" are at `7b039fd`, as they were read
before the build; "As built" says what the code is now._

## Scope amendment: three release copies (#324)

[ADR 0086](0086-three-copies-for-three-recipients.md) keeps this Trial,
Unlock and purchase-source model in the formal App Store copy, but replaces
the same-purchasing-binary policy for testers and the author. The free test
and Debug copies must exclude purchase capability, including the native
module and the Debug purchase controls. The old one-binary environment
argument and debug-store behavior below record the earlier choice, not an
exception to the new policy. Actual module exclusion and three-copy
verification are still pending; the formal copy's buyer protection remains.

## The products

There are two Non-Consumables in App Store Connect, created on 2026-10-09
(notes 2026-10-09 14:20):

| Reference name | Product ID | Apple ID | Price |
| --- | --- | --- | --- |
| 30-day Trial | `top.xujialiu.openreader.trial` | 6820864102 | US$0.00 |
| Unlock | `top.xujialiu.openreader.unlock` | 6820865303 | US$4.99 |

The trial's identifier names no length, so a change of length keeps the
product; only its display name, "30-day Trial", follows the length.

- **"30-day Trial"**, at price 0. Guideline 3.1.1: "Non-subscription apps may
  offer a free time-based trial period before presenting a full unlock option by
  setting up a Non-Consumable IAP item at Price Tier 0 that follows the naming
  convention: “XX-day Trial.” Prior to the start of the trial, your app must
  clearly identify its duration, the content or services that will no longer be
  accessible when the trial ends, and any downstream charges the user would need
  to pay for full functionality."
  - The current help page, "Set a price for an In-App Purchase", does not show a
    free price point. An Apple DTS reply of April 2026 called the free and paid
    pair "the current approach", and that thread's app went live with one in May
    2026 (https://developer.apple.com/forums/thread/823270). On 2026-10-09 the
    Price menu offered `$0.00` as its first entry, and the trial was saved at it.
- **The Unlock**, at US$4.99 with the United States as the base storefront.
  US$4.99 is a valid point: steps are $0.10 up to $9.99. From the help page
  (https://developer.apple.com/help/app-store-connect/manage-in-app-purchases/set-a-price-for-an-in-app-purchase),
  Apple generates "prices across the other 174 storefronts and 43 currencies"
  and "will never change the price in your base country or region". Also: "If
  you select your own prices, Apple won't adjust your pricing on those
  storefronts in the future."
- **Family Sharing is off on both.** "Keep in mind that once you turn on Family
  Sharing for an In-App Purchases in App Store Connect, you can't turn it off"
  (https://developer.apple.com/help/app-store-connect/configure-in-app-purchase-settings/turn-on-family-sharing-for-in-app-purchases).

### Why a zero-price product, not the download date

`AppTransaction.originalPurchaseDate`: "In the sandbox testing environment, the
original purchase date is always 2013-08-01 12 AM PDT, which is 1375340400000
milliseconds in UNIX epoch time." A Trial counted from the download date would
have ended in 2013 for every TestFlight tester and for App Review. It would also
start before the app could disclose the terms that 3.1.1 requires "prior to the
start of the trial".

The DTS reply in thread 823270 makes the same point: "purchase event is not
when a user has opened or started to use your app or service. For that reason a
free non-consumable enables the users to know the terms and start the clock
when they are ready."

### The Trial's arithmetic

The Trial ends 30 days after the trial transaction's `purchaseDate`, compared
with the device clock. An App Store Commerce Engineer in January 2023
(https://developer.apple.com/forums/thread/722874): the app "will use the
transaction purchaseDate to reliably start/end their trial experience. With a
non-consumable the transaction will be consistent across all their devices with
that Apple ID - from new devices, re-installs, etc."

The same answer orders the states, and the module keeps this order:

1. the Unlock is owned;
2. the Trial is running;
3. the Trial has ended;
4. the Trial was never started, so it is offered.

A device clock wound back lengthens the Trial. That is not defended against
(decision of 2026-10-09). The free routes below make it pointless, and checking
the time over the network would mean a third party.

## The gate

### Speech: `play()`

`play()` at `src/app/use-reading.ts:1354` is the only path that builds an
engine (`build` at 1306). Every way of starting speech ends there:

- the Player's Play (`src/app/player.tsx:286` → `src/app/reading-view.tsx:742`);
- Now Playing's `play` and `togglePlayPause`
  (`modules/open-reader-now-playing/ios/OpenReaderNowPlayingModule.swift:202–230`
  → `src/now-playing/index.ts:182–188` → `reading-view.tsx:544–552`), which
  covers the Lock Screen, Control Centre, AirPods and car head units;
- the resume after a Pronunciation (`src/app/use-lookup.ts:31`,
  `src/translation/pronunciation.ts:30/41`).

The Reading Button never plays. There is no CarPlay, Siri or App Intents path.

**Saved clips are covered by the same gate, and by nothing nearer the
Provider.** Downloaded audio has no player of its own. It plays only through a
Reading's engine, via `savedClip` (`src/offline/runtime.ts:491–495`).

A gate beside `consent.ensure` in `synthesize()` (runtime.ts:510) would block
new synthesis but not downloaded audio. Three paths return a clip before that
check:

- saved clips, at 491–495;
- the runtime's memory cache, at 500–501;
- the engine's own clip cache (`src/playback/clips.ts:216–220`), which never
  reaches the runtime at all.

So the gate is `play()`.

**The purchase alert comes before Consent.** `play()` calls `consent.again()`
at 1362. There is no point asking a Provider's Consent for speech that cannot
play.

**A Reading that is playing at expiry keeps its engine** (decision of
2026-10-09). Once an engine exists, `pump()` (`src/playback/engine.ts:305`)
calls `fetchWindow` (`src/playback/read-ahead.ts:78`) whatever the playing
state. So after the Trial ends, a paused Reading's skip, word tap, Contents row,
`extend` (engine.ts:712) or Voice switch may still fetch up to three sentences
ahead. Nothing plays them until the next `play()`, which meets the gate. This
is accepted.

### Downloads: four places

- `startDownload` (runtime.ts:992; Consent at 1006–1007);
- `toggleTask` (1056), behind Resume all and Retry failed;
- `toggleChapter` (1068), behind a chapter's ring;
- the scheduler's `allowed()` hook (599–602).

**The hook is the one that cannot be left out.** `startDownloads()` (869) restarts
unfinished tasks with no tap:

- at launch (`src/app/shell.tsx:124`);
- on returning to the foreground (933–944);
- when the network comes back (894–904);
- when a Reading plays in the background (`src/app/reading-host.tsx:138–142` →
  `setReadingPlays` at 974).

A gate only at `startDownload` would let all four through. `allowed()`
answering no is also what pauses a running Download when the Trial ends. Where
exactly it stops, between sentences or between chapters, is left to the
implementation.

### A test that pins it

The gate gets a structural test of its own, in the manner of
`test/app/consent-paths.test.ts`, naming every entry above.

## StoreKit 2 through our own Swift Expo module

`modules/open-reader-store/` is a fifth local Swift Expo module, beside
`open-reader-now-playing`, `open-reader-offline`, `open-reader-palette` and
`open-reader-debug-log` (56 to 622 lines each). Its surface:

- `Product.products(for:)`;
- `product.purchase()`, verified, then `transaction.finish()`;
- iterating `Transaction.currentEntitlements`;
- a `Task` over `Transaction.updates` started in `OnCreate` and cancelled in
  `OnDestroy`. It sends events for revocations too, so a refunded Unlock locks
  again.
- `AppStore.sync()`, only from Restore Purchase. Apple's documentation for
  `sync()` says: "Call this function only in response to an explicit user
  action", and "Don't automatically restore purchases, especially when your app
  launches."
- `AppTransaction.shared`.

The deployment target is 17.2, so nothing needs an `#available` guard
(`AppTransaction` is iOS 16.0). expo-modules-core 57.0.18 ships
`ConcurrentFunctionDefinition`, so `AsyncFunction` takes an `async throws`
closure. The estimate is 200 to 300 lines of Swift and about 80 of TypeScript.
That is a judgement, not a measurement.

**A kept Unlocked flag backs up the entitlement read.** Apple Forums thread
823454 (April to August 2026, FB22556883, unresolved) reports that for a few
production users `currentEntitlements` and `Transaction.all` both return empty
for valid non-consumables, and `AppStore.sync()` does not help. The workaround
discussed there is a local "unlocked" flag kept after the purchase, plus a
Restore button. The flag is set on a verified Unlock transaction and cleared on
its revocation. The source-isolation amendment below limits this fallback to
a matching verified source; the flag alone is not authority across installs.

### Not expo-iap

expo-iap is the library Expo's guide names beside RevenueCat. It sends nothing
anywhere by default, and it covers every call above. It lost on what comes with
it:

- **Size**: openiap-apple is about 10,400 lines of Swift and the expo-iap JS
  build about 4,500. Most of that is Android, Amazon (Vega/Fire OS), Meta
  Horizon and Onside, none of which this app uses.
- **Churn**: `latest` 5.8.3 came out on 2026-10-07 and 6.0.0-rc.0 on
  2026-10-08. Major versions: 3.0.0 on 2025-09-12, 4.0.0 on 2026-04-10, 5.0.0
  on 2026-07-30. That is one about every three months.
- **CocoaPods**: its config plugin edits the Podfile, adding
  `source 'https://cdn.cocoapods.org/'`. The `openiap` pod comes from CocoaPods
  trunk, which becomes read-only on **2026-12-02**.
- **Refunds**: its `Transaction.updates` listener skips revoked transactions
  ("Skipping revoked transaction") and sends JS no event.
- **One bad entry fails the read**: `checkVerified` throws on any unverified
  transaction, so one unverified entry fails the whole `getAvailablePurchases`
  call.
- **Debug noise**: debug builds print a one-time console message asking for a
  GitHub star.

### Not react-native-iap, not RevenueCat

- **react-native-iap** 16.7.3 has the same native core and runs on Nitro
  Modules. Its README marks "Expo Dev Client ❌" and says "Use `expo-iap` for
  Expo projects".
- **RevenueCat** (react-native-purchases 10.12.2) needs a RevenueCat account,
  an API key and our In-App Purchase Key (.p8) uploaded to them. Their privacy
  page says "RevenueCat collects purchase history from users". It is free up to
  $2,500 a month in revenue, then 1%. It is a third-party backend, which
  [ADR 0002](0002-bring-your-own-api-keys-no-backend.md) rules out.

There is no first-party module. `expo-in-app-purchases` was removed on
2023-11-02 (expo/expo #24993). `expo-application`'s
`getAppleStoreEnvironmentAsync()` (PR #51209, merged 2026-10-08) is not in SDK
57.

## Environments: one binary, locked everywhere

| Where the app runs | `environment` | Source |
|---|---|---|
| App Store | `.production` | StoreKit receipts documentation |
| TestFlight | `.sandbox` | "Apps that you download from TestFlight always run in the sandbox environment." |
| App Review | `.sandbox` | Receipts documentation: "…when testing your app in the sandbox and while your app is in review"; DTS, May 2026: "Apple reviews In-App Purchases in the sandbox" |
| Xcode, with a `.storekit` file | `.xcode` | `AppStore.Environment` |
| Xcode, development-signed, without one | `.sandbox` | "Development-signed apps you build and run from Xcode" |

No API tells App Review from TestFlight. `AppTransaction.storeType` (iOS 27) has
only `consumer`, `education` and `enterprise`.

So nothing unlocks by environment. A rule of "free unless `.production`" would
unlock the reviewer too, and the purchase would not be "visible to the reviewer
and functional" (Guideline 2.1(b)). Two Apple Forums reports, both with no
replies, show what happens:

- **Thread 803988**: a reviewer saw a screen meant only for TestFlight, and the
  app was rejected for "items related to beta testing".
- **Thread 823953**: an app that auto-unlocked for the reviewer was rejected
  under 2.1(a).

TestFlight needs no exception, because its purchases are free:

- testflight.apple.com: "In-app purchases are free only during beta testing,
  and any in-app purchases made during testing will not carry over to App
  Store versions."
- DPLA 7.4: digital purchases in a TestFlight build "must be for no charge to
  the end user and must be for beta testing purposes only".

The TestFlight build is therefore byte for byte what App Review sees.

## What the binary and the store page never say

DPLA 7.4 allows external TestFlight testing "solely for their testing and
evaluation of such pre-release versions". It goes on: "You may not use
TestFlight for purposes that are not related to improving the quality,
performance, or usability of pre-release versions of Your Application (e.g.,
continuous distribution of demo versions of Your Application in an attempt to
circumvent the App Store … are prohibited uses)." Under 6.5, "Apple reserves
the right to require You to cease distribution of Your Application through
TestFlight, and/or to any particular Beta Tester, at any time in its sole
discretion."

Guideline 2.2: "Demos, betas, and trial versions of your app don't belong on the
App Store – use TestFlight instead."

Guideline 2.3.1(a): "Don't include any hidden, dormant, or undocumented features
in your app; your app's functionality should be clear to end users and App
Review. All new features, functionality, and product changes must be described
with specificity in the Notes for Review section of App Store Connect (generic
descriptions will be rejected) and accessible for review." Under 2.3.1(b),
"Egregious or repeated behavior is grounds for removal from the Apple Developer
Program."

So the binary and the App Store metadata never name the TestFlight beta or
building from source as a way to get read-aloud free:

- **An expired-trial alert that named them** would either be seen by App
  Review, with an App Store app pointing away from its own purchase, or never
  be seen, since no reviewer waits 30 days. The second is the hidden-feature
  case.
- **The App Store description says the app is open source and where its source
  is.** Nothing forbids that. Maccy's listing reads "Open source. The source
  code is available on GitHub under the MIT license. This version is being sold
  on the App Store to support the development."
- **The README names both free routes and how to turn the lock off.** The
  author decided this on 2026-10-09. The README is one tap from the binary
  (ADR 0017, the #129 section), so this is a known tension with the line that
  ADR draws. Its risk falls on the TestFlight program (6.5), not on the app.
  If the README links the public TestFlight invitation, that address goes on
  `PAGES_MAY_NAME` in `test/app/no-outgoing-links.test.ts`.

The Notes for Review of the version that ships this describe the Trial and the
Unlock (2.3.1(a)).

## The build switch: locked unless turned off

The lock is on in every build unless an `EXPO_PUBLIC_` value turns it off at
build time. It is read as `DEBUG_MODE` is (`src/debug/mode.ts`,
[ADR 0054](0054-debug-mode-is-fixed-when-the-app-is-built.md)): inlined into
the bundle as a constant, with `metro.config.js`'s `publicEnvironment` closing
the Metro cache trap that ADR measured. The variable is
`EXPO_PUBLIC_OPENREADER_UNLOCKED`, and `1` turns the lock off. It was named on
2026-10-09, before it was built, because the README names it.

With the switch off, there is no gate, no alert, no Settings row and no StoreKit
call.

It defaults to locked so that an official build cannot ship unlocked because a
flag was forgotten (decision of 2026-10-09).

The cost falls on someone building from source. Their bundle ID has no
products in App Store Connect, so a build that leaves the lock on finds nothing
to sell. The README tells them to turn it off. The Demo App
(`top.xujialiu.openreader.demo`) is in the same position: it has no products.
So it is built with the switch, and reads aloud with no alert in a recording
for App Review (owner's decision, 2026-10-09; `docs/install-demo-on-iphone.md`).
A recording of the purchase itself would come from the owner's own app with a
Sandbox Apple Account.

**When no product loads, speech stays locked** (decision of 2026-10-09). The
entitlement state is read from StoreKit's own cache, offline included; only the
products and their prices need the App Store. So when the gate would show an
alert but no product loads, the alert reads "Purchases Unavailable / The App
Store can't be reached right now." with one OK, and nothing plays. It names no
free route. The same alert covers the App Store copy offline or during an
outage. Letting speech through instead would let anyone whose Trial had ended
play saved Offline Narration in Airplane Mode. It would also make the
locked-by-default switch pointless for builds from source.

## Testing locally

- **The `.storekit` file lives outside `ios/`.** `ios/` is regenerated
  (`.gitignore:40`). A config plugin writes `<StoreKitConfigurationFileReference>`
  into the generated scheme's `<LaunchAction>`. Apple: "By default, StoreKit
  Testing in Xcode is disabled."
- **It applies only when Xcode launches the app.** RevenueCat: "Any command
  line tools that use the `xcodebuild` command to start running an app … won't
  use the StoreKit Configuration File specified in your scheme." expo/expo
  #39912 says the same of `expo run:ios`, which launches through `simctl`.
  `app-installer`, which also launches through `simctl`, therefore sees no local
  StoreKit configuration. Sandbox purchases are tested on the iPhone with a
  Sandbox Apple Account.
- **The Simulator may not complete a local purchase.** Apple Forums thread
  820991 (March 2026, no replies) reports that on the iOS 26.4 Simulator a
  local StoreKit `purchase()` returns `.userCancelled` at once, even in Apple's
  sample app. iOS 27 has not been checked.

## No one installed before the Unlock (decided 2026-10-09)

The first version on the App Store already sells the Unlock (author's decision,
2026-10-09). 1.0.0 (6), submitted on 2026-10-05 as a free app with manual
release, is left to finish review for its verdict on the bring-your-own-key
model. It is not released. When the build with the Unlock is ready, 1.0.0 (6)
is withdrawn ("Cancel this release" or Developer Reject), and the new build is
submitted under the same Version, 1.0.0, together with both In-App Purchases.
Forum reports say that withdrawing an approved version has occasionally left
the record stuck until App Store Connect Support reset it.

So no one ever installs from the store before the Unlock, and nothing checks
when the app was first installed. TestFlight testers pay nothing in any case.
Had a free version been released first, the check would have had these
constraints, kept here in case that changes:

- **The value is the build number.** `AppTransaction.originalAppVersion` "contains
  the original value of the CFBundleShortVersionString for apps running in
  macOS, and the original value of the CFBundleVersion for apps running on all
  other platforms. In the sandbox testing environment, the originalAppVersion
  value is always `1.0`." On iOS that is the build number in brackets in
  `APP_VERSION`, by way of `app.config.ts`.
- **It runs only when `AppTransaction.environment` is `.production`.** App
  Review also got "1.0" in thread 823953. That app's sandbox check went by the
  receipt's file name, which was `receipt` in review rather than
  `sandboxReceipt`, so it unlocked the reviewer and was rejected.
- **Compare as integers.** Apple's sample compares the strings with `<`, and
  "10" < "8" as text.
- **`AppTransaction.shared` can fail.** It "throws an error if the
  AppTransaction isn't available or if the user isn't authenticated with the
  App Store. Getting an AppTransaction may require network connectivity." It
  needs a defined fallback.
- **It cannot be tested end to end before release.** Every non-production
  environment returns "1.0".

## As built (2026-10-09)

Built on `xujialiu/in_app_purchase--iap` from `2c85a5b`, before any device
test. Where it differs from the plan above, this section is the code.

### The module

The first module was 130 lines and its binding 34. Its current surface offers
`products`, `purchase` (a verified transaction with `purchased`, or `pending`
or `cancelled`), `snapshot`, `sync`, `environment` and a `transaction` event.
An unverified purchase is a rejection. `snapshot` replaces the separate
`entitlements` and `revoked` reads; its source contract is below. `revoked` asks `Transaction.latest(for:)` for each
product and reports the ones whose latest verified transaction carries a
`revocationDate`, so a refund made while the app was closed is seen at the next
launch, not only by `Transaction.updates`. `purchase` uses
`purchase(confirmIn:)` with the foreground scene from iOS 18.2, and
`purchase()` below that.

**`Transaction` must be spelled `StoreKit.Transaction`.** The first simulator
compile failed: "'Transaction' is ambiguous for type lookup in this context",
with candidates `StoreKit.Transaction` and `SwiftUI.Transaction`.
ExpoModulesCore brings SwiftUI into the module (notes 2026-10-09 15:10).
`AsyncFunction` with `async throws` closures compiled under the pod's
`swift_version = '5.9'`.

### The TypeScript

- `src/purchase/`, platform-free:
  - `mode.ts`: `PURCHASE_LOCK`;
  - `products.ts`;
  - `access.ts`: the states and the arithmetic;
  - `record.ts`: merging the Unlock and the Trial's date within one source;
  - `cache.ts`: the versioned, source-bound fallback records;
  - `store.ts`: the port;
  - `storekit.ts`: the module behind the port;
  - `fake-store.ts`;
  - `purchases.ts`: the controller.
- `src/app/purchase.ts`: the one controller and the words.
- `src/app/purchase-alert.ts`: the alert.
- `src/app/purchase-setup.ts`: which store and record, configured by the shell
  before `startDownloads`.
- `src/app/purchase-screen.tsx`, `src/app/use-purchases.ts`: Settings.

**The products are waited for 15 s.** After that, or when the App Store has
neither product under this bundle ID, they count as out of reach until a later
press asks again. A purchase that rejects also shows "Purchases Unavailable".

**The fallback records** are kept in `Library/Application Support/purchase.json`,
which the Files app never shows. StoreKit's verified current ownership and
purchase dates win. An omitted product is kept only within a matching verified
source; a revocation clears that source's product. The format and unavailable
case are defined below.

### Purchase records are bound to verified sources (#162)

The unversioned `{ unlocked, trialStartedAt }` cache names no source, so by
itself it is no evidence of a production purchase. Every build up to 1.0.0 (7)
wrote it, and 1.0.0 (7) was also the first App Store copy, so it is the only
record a buyer of that copy has (#316). It counts once, and only its Unlock:
when a verified `production` source has no version-2 record of its own,
`purchaseCacheStore` offers it `{ unlocked: true, trialStartedAt: null }`. The
read lays StoreKit's answer over it, a reported revocation clears it, and the
save that follows replaces the file. Its Trial date never counts, so a Trial
run in a test copy cannot end the store copy's. Under `sandbox`, `xcode` or no
verified source it authorizes nothing, and the app rebuilds it from StoreKit.
Neither way removes Documents, settings, credentials, Reading Positions or
Offline Narration, and Apple-side purchases are not revoked.

This replaced the first rule, made when TestFlight had only internal testers
and the store copy had not shipped, that no unscoped cache counts at all. That
rule would have left a buyer of 1.0.0 (7) with no fallback in the next version
against an empty read (FB22556883). The owner accepted the cost: an unscoped
Unlock bought in a TestFlight copy and carried into the App Store copy by
installing over it unlocks that copy (#162, case 1). The TestFlight Beta had
no purchases, so that is at most the owner's own phone.

`purchase.json` now holds `version: 2` and `records`, each a versioned envelope
with a `source` and the two purchase facts. A source is StoreKit's environment
(`production`, `sandbox`, `xcode`) and a nonempty `appTransactionID`. The native
module takes them only from verified app or purchase transactions, never from
`DEBUG_MODE`, a receipt filename, a bundle flag, or a diagnostic string. Each
source keeps its own record: switching to testing and back must not erase the
production fallback. Sandbox and production Trial dates are independent.

The native snapshot reads current verified entitlements and latest verified
revocations for the two products. Live entitlements supply the source when
available; otherwise a verified `AppTransaction.shared` can identify an empty
read. A change between the app-source checks, multiple live sources, or an app
and live entitlement from different environments is rejected rather than
merged. Refunds are filtered to the selected source. A live verified purchase
returns its signed date and source with the result, so granting it does not
rely on a second entitlement read or the device clock.

Apple documents [`appTransactionID`](https://developer.apple.com/documentation/storekit/apptransaction/apptransactionid)
as unique to the Apple Account that downloaded the app, stable across devices,
redownloads, refunds and storefront changes, and available without an IAP.
The installed SDK back-deploys it before iOS 18.4; an empty sentinel is not a
usable identity. This is an app-download identity, not an API for inspecting
the account currently signed in for purchases. Tests changing this identifier
prove cache isolation, not that signing into another purchasing account on a
phone changes it. That part of #162 remains a native-verification limit.

[`AppTransaction.shared`](https://developer.apple.com/documentation/storekit/apptransaction/shared)
can throw when unavailable or unauthenticated and may need a network. A
missing source is not production and is not equal to another missing source.
A live verified entitlement can authorize the current run without a reusable
identity, but is not cached. With no such entitlement, a kept record of unknown
applicability stays on disk and authorizes nothing: `Access.unavailable` is not
an expired Trial or a reset Trial. Play retries verification; Restore can
re-establish it. Settings names the unavailable state and offers Restore rather
than asking the person to buy again. A fresh installation with no reusable
record may still ask for its first Trial; only a verified purchase can let
that press speak.

Verification is bounded to 15 seconds. The controller starts without trusting
a cache, checks again on returning to the foreground, and ignores reads older
than a newer read, verified purchase, refund, or controller disposal. New Play
and Download-resume intents use `canStartSpeech` and wait for an in-progress
check; `allowsSpeech` lets already-authorized work continue during that check.
A Reading already playing is not stopped by a verification failure. An unknown
result never erases the cached record. Same-source empty reads still retain
verified ownership, preserving the FB22556883 protection.

A failed local purchase-file read is retried during verification. While the backup remains unreadable, a verified live entitlement can sustain speech for the session. An empty store reply leaves verification unavailable. The controller keeps explicit purchases and refunds by verified source and product until it can read the backup and reconcile the other records (#459, #548). The native atomic JSON writer preserves the last complete record on a failed save. The next verification retries that save even if the entitlement is unchanged (#543, #549).

A transaction received before source verification contributes only after the source matches. If verification fails, times out or cannot identify the source, the controller keeps the last pending transaction per product and source in memory. An empty response without a source leaves access unavailable while those transactions are pending. The next verified snapshot discards unmatched events and takes precedence for products it reports (#546).

During a same-source snapshot each newer transaction updates its own product. An Unlock refund still allows the pending check to supply a valid Trial. A verified Trial can remain active if the older check fails, while Restore still lacks an answer about an Unlock (#460, #535, #545).

A Settings Unlock press waits for verification even when the product price has already loaded (#461). Before starting a transaction, the controller checks that the offer in the alert still applies. An Unlock confirmed while the Trial alert is open can satisfy the original press without a new purchase (#542).

`test/app/purchase-source.test.ts` runs the actual startup, adapter, controller
and cache across fresh JS runtimes with native StoreKit and files doubled.
`test/purchase/source.test.ts` covers timeouts, unavailable/recovery, live
unscoped proofs, refunds and stale replies. Neither is evidence of an App
Store-over-TestFlight installation or a real purchasing-account switch.

### The gate

- **`play()` in `use-reading.ts` is the press.** Its old body is now
  `start()`, which builds the engine and asks Consent. `play()` calls `start()`
  at once when `purchases.allowsSpeech()` is true. Otherwise it asks
  `purchases.askForSpeech()`, and calls `start()` only on a yes.
- **What calls `start()` without asking**: the cover-page walk and the wait for
  a place, which both follow a press already let through, and `carryOn`. The
  automatic resume after a Pronunciation calls `reading.carryOn()`, not
  `reading.play()` (`use-lookup.ts`). So a Reading that the end of the Trial
  found playing is not stopped by a word looked up.
- **The Player, Now Playing's remote commands and the harness** all call
  `reading.play()`.
- **Nothing is asked away from the screen** (`AppState.currentState !==
  'active'`). A Lock Screen Play while locked plays nothing and leaves no alert
  behind.
- **Downloads.** `startDownload` asks before Consent. `toggleTask` and a
  resuming `toggleChapter` ask first, and redo the toggle on a yes.
  `allowed()` reads `purchases.allowsSpeech()`. The scheduler checks `allowed()`
  before each chapter and inside a chapter before each sentence, so a download
  the end of the Trial catches stops at the next sentence. How it is left
  then is in "Downloads while locked are paused" below: beta11 left it
  `interrupted` and requeued it when an Unlock arrived, and beta12 does
  neither.
- **Pinned** in `test/app/purchase-paths.test.ts`, with
  `test/offline/runtime-purchase.test.ts` behind it.

### Downloads while locked are paused (beta12)

The ios-tester run on 1.0.0 (7)-beta11 found the drawer reading
`Interrupted · continues when available` over a download the lock held back,
and, after a background and return, `Queued` with Pause all while nothing ran.
The Debug Log also had `[download] continued task submitted showing
"Downloading 1 book" … : not run` for a download that could not run
(`test/manual-test/purchase/README.md`, "Measured on beta11"). The owner
decided on 2026-10-09:

- **Paused, as Pause all pauses.** While read-aloud is locked, every download
  that would go on, in `queued`, `preparing`, `downloading`, `waiting` or
  `interrupted`, is paused with `pausing.pauseAll`. The drawer shows the
  existing Paused state with Resume all. Resume all, or a ring, asks first,
  raising the ended alert, and buying from it resumes.
- **When.** `pauseForLock()` in `runtime.ts` runs:
  - in the scheduler's `changed()`, for a download it stopped mid-chapter;
  - at the start of every `kick()`: a return to the app, the network back, a
    Reading in the background, an enqueue;
  - at launch, after `await purchases.ready()`;
  - on every change the controller reports;
  - from a timer set for the end of the Trial (`armTrialEnd`, from
    `purchases.trialLeft()`, at most `2 ** 31 - 1` ms), so a download waiting
    for the network is paused at the moment the Trial ends, not at the next
    kick. Away from the screen that timer may not run; the next kick or launch
    catches up.
- **Only once what is owned has been read** (`purchases.settled()`). In a build
  with Debug Mode the controller's record starts empty, so for a few
  milliseconds after launch the app does not yet know it is unlocked. Pausing
  then would pause every download of an owner who owns the Unlock.
  `runtime-purchase-launch.test.ts` reads what is owned 20 ms late and checks
  that the download goes on.
- **No continued task while locked.** `continueAway()` returns while
  `purchases.allowsSpeech()` is false, so neither a continued-processing task
  nor its Live Activity is submitted. At launch it runs after
  `purchases.ready()`, so an owner with the Unlock still gets one for a
  download left going on.
- **An Unlock that arrives by itself resumes nothing.** A purchase on another
  device, or a parent's approval, leaves every paused download paused, whoever
  paused it. Downloads the lock paused are told apart from the person's own by
  nothing: they are paused the same way. The person resumes them with Resume
  all or a ring, which asks nothing once the Unlock is owned. That was the
  simplest rule to state: a paused download goes on only when someone resumes
  it.

### The Lock Screen after a refused press (beta13)

The system turns Now Playing's centre button to Pause the moment Play is
tapped, before the app answers. On beta11 a refused Play changed nothing the
app shows, so nothing was written, and the button stayed on Pause over a
paused app. `LockScreenProbe` read "Pause" 85 s later, with `playing=false`.

On beta12, `restateNowPlaying()` wrote the same paused reading again. The
button still read Pause 36 s and 42 s later, and `mediaremoted` logged no
`PlaybackState changed` in that minute. A write that leaves the system's model
Paused does not turn the button back; only a change of state does.

On beta13 (`2533e80`), `restateNowPlaying()` writes the last shown reading as
playing, then 400 ms later as paused. The paused write is skipped if a real Play
has shown the reading playing in between. `play()` calls it on every refusal,
and the show effect keeps that reading in `last`. Measured on the simulator in
three refusals (notes and `test/manual-test/purchase/README.md`):

- `mediaremoted` logged `PlaybackState changed from Paused to Playing`, then
  `from Playing to Paused`, 392 to 408 ms apart. For example, 17:51:49.109 and
  17:51:49.501.
- `LockScreenProbe` read `Play` 42 s and 51 s later.
- Nothing played: no `play at utterance`, and no request reached the Provider.
- A control with the Unlock owned played from the Lock Screen, and the button
  followed the real state.

A later regression (#163) was a second press joining the unanswered question
from the foreground: it never reached the check that refuses to ask away from
the screen, so its refusal and the state restatement waited for the alert.
`askForSpeech()` now checks each locked caller before joining that shared
question. Foreground callers still share one question; a remote caller with
valid access is still allowed. `test/app/purchase-remote-play.test.ts` runs the
real Reading and Now Playing hooks against an unanswered alert and a doubled
native module: the no-alert control and the unanswered-alert case both send
playing, then paused after 400 ms. This is not a measurement of the native
Lock Screen's drawing.

The kit's `play` test asserts that the button stays on Pause, so it now fails
on a refused press. `lock-device.sh … play-refused` is the action for this case.
No Swift change was needed. The hook loads the native module with `require`,
which `vi.mock` does not reach, so the behaviour is pinned structurally in
`purchase-paths.test.ts`, not run.

### StoreKit's sandbox on a phone (beta13, 2026-10-10)

The owner's iPhone (iOS 27.0.1) ran a development-signed Release with Debug
Mode, switched to StoreKit through the harness, with a Sandbox Apple Account
(notes 2026-10-10 12:23):

- Both products loaded 0.98 s after the switch.
- `AppTransaction.shared` threw, so the Debug Log reads `StoreKit environment:
  unavailable`, as it does on a simulator.
- A cancelled sign-in during Restore rejects with `UnexpectedException:
  Request Canceled`, and the app shows nothing.
- The Trial's purchase date, as StoreKit gives it, is a whole second, 2.9 s
  earlier than the app's own clock at the purchase: `04:22:48.000Z` against
  `04:22:50.872Z`. It replaced the app's value 11 ms after the purchase
  returned.
- Apple's sheet showed $0.00 for the Trial, marked Sandbox. A real Play went on
  1 ms after the Trial was bought, and the Unlock was bought from Settings.

### Restore with nothing to restore (beta12)

When `AppStore.sync()` finishes and the Unlock is still not owned, the phone's
alert says "No Purchase Found" / "There's no purchase to restore for this Apple
Account." with OK. This applies whether Restore was pressed in the ended alert
or on the Purchase page, and during the Trial too. Ask to Buy pending stays
silent. It is `PurchaseAsker.nothingToRestore`, called from `restoring()` in
`purchases.ts`.

### Restore distinguishes cancellation from failure (#164)

The native `sync()` returns `restored` after `AppStore.sync()` completes, or
`cancelled` for `StoreKitError.userCancelled` or `SKError.paymentCancelled`.
Other errors still reject. The distinction is made in Swift, before Expo
reduces a thrown error to its localized description; matching English error
text in JavaScript was rejected because it would change with the phone's
language and with StoreKit's wrapping.

Only explicit cancellation stays silent. A failed restore shows the existing
Purchases Unavailable alert, from Settings and from the ended-Trial alert
alike; it does not change what is owned or say No Purchase Found. A completed
restore still refreshes what is owned before deciding whether there is nothing
to restore. `test/app/purchase-restore.test.ts` exercises those outcomes through
the real adapter, controller and alert with the native module doubled. The
Swift classification and native UI still require device verification.

### The Purchase row (beta12)

The owner chose the row's wording and look on 2026-10-09:

- The label is **Purchase**, drawn in the reading accent as Privacy Policy's
  action is, through `NavigationRow`'s new `tint`. The value stays in the quiet
  ink: `N days left`, `1 day left` or `Trial ended`, and nothing before the
  Trial. The chevron stays.
- The row opens a page titled Purchase (`purchase-screen.tsx`, route
  `Purchase`). Unlocked, it is a plain `DetailRow` reading `Unlocked` that
  opens nothing.
- It is still the last row of the first card.
- `READ_ALOUD`/`readAloudValue` became `PURCHASE`/`purchaseValue`.

The initial verification displays “Checking purchases…”. The Purchase page offers its purchase actions once verification settles. While the Trial is active, Settings schedules its next redraw for the next displayed day or expiry. A foreground ownership refresh also updates the displayed time (#461, #466).

### Builds with Debug Mode ask a pretend App Store

Every existing manual test and XCTest probe presses Play on a Debug build. If
a Debug build asked StoreKit, each would meet an alert, or "Purchases
Unavailable" in a simulator with no StoreKit configuration. So a build with
Debug Mode asks `fake-store.ts` instead. It starts as if the Unlock were owned,
and the walkthrough harness's `{"do":"store",…}` command can put it into any
state or swap in StoreKit (`test/manual-test/purchase/README.md`). Its choice is
kept in `Library/Application Support/purchase-debug.json`. Its controller keeps
its fallback record in memory, so the real record is never touched.

The owner's phone build has Debug Mode, so it too starts unlocked. A build
without Debug Mode always asks StoreKit. `DEBUG_MODE` never reaches an upload
(the release guide checks it), so no build that leaves the Mac can reach the
pretend App Store.

### Tests run as a build without the lock

`vitest.config.mts` sets `EXPO_PUBLIC_OPENREADER_UNLOCKED=1`, so the Reading
and download tests speak as before. The lock is tested in two ways:
`createPurchases` gets `lockOn: true` directly (`test/purchase/`), or a
controller is configured into the app's one (`runtime-purchase.test.ts`).

### The switch in the bundle

In the plain bundle beside the app, the one the release guide greps for
`DEBUG_MODE`, `export:embed --dev false --minify false` printed:

- `var PURCHASE_LOCK = true;` with the variable unset;
- `var PURCHASE_LOCK = false;` with `EXPO_PUBLIC_OPENREADER_UNLOCKED=1`.

`var DEBUG_MODE = false;` both times (notes 2026-10-09 15:22). The release
guide now checks for `true`.

### The scheme

The plugin wrote `identifier = "../../storekit/OpenReader.storekit"` into
`ios/OpenReader.xcodeproj/xcshareddata/xcschemes/OpenReader.xcscheme`, the last
child of `<LaunchAction>`. That path is relative to the `.xcodeproj` package,
as in `Automattic/simplenote-ios` and `echo-loop/Echo-Loop`.
`damus-io/damus`'s `../../Purple.storekit` does not fit that reading.
rules_xcodeproj relativizes against `xcshareddata/xcschemes`. **That Xcode
resolves it has not been seen**: nobody has yet launched from Xcode and bought
from the file.

## Related

- ADR 0002 and ADR 0017 each gain a section dated 2026-10-09 pointing here.
- Issue #149: contributor terms. The App Store copy is safe under AGPL-3.0
  only while every commit is the author's. As of 2026-10-09, `git log` shows
  one author for all 619 commits.
  [ADR 0076](0076-a-contribution-is-licensed-once-more-to-the-author.md) holds
  the terms an outside contribution is accepted on.
