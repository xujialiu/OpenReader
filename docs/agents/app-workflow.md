# App verification, installation and resource cleanup

First apply [the verification rule](../../MEMORY/app-change.md#when-to-use-ios-simulator).
Use this workflow only for the installation, runtime checks or delivery
that remain. Locally verified work needs no app agent or simulator receipt.
Release identity-only work on accepted source follows
[the release workflow](../release-to-app-store.md), reusing functional
acceptance rather than dispatching installer/tester roles or creating a
simulator delivery solely for publication.

The parent dispatches required roles serially and performs routine cleanup.
Each delegated role has one shared workflow
under `.agents/`; the definitions under `.codex/agents/`, `.claude/agents/` and
`.pi/agents/` select the harness's model and effort and point to that workflow.
Start with those settings. For a GLM quota error, follow the [subagent model fallback](../../.agents/README.md#glm-quota-fallback). Report other model availability failures.

| Role | Responsibility | Completion evidence |
| --- | --- | --- |
| [app-installer](../../.agents/app-installer.md) | Prepare, build, install and launch OpenReader on the specified simulator | Source identity, build/install/launch results, visible version and runtime connection |
| [app-tester](../../.agents/app-tester.md) | Verify the changed behavior on the relevant iPhone, iPad and Mac targets | PASS, FAIL or BLOCKED, with raw assertions and coverage limits |
| [resource-cleaner](../../.agents/resource-cleaner.md) | Handle an exceptional delegated release under [the cleanup criteria](../../MEMORY/cleanup.md#when-a-worker-is-needed) | Resources removed or retained, ownership evidence and blockers |

When the owner asks for direct installation, the parent takes over the installer role. Stop any active installer worker and continue from its attempt, ledger and receipts. The same verification and delivery requirements apply.

The parent owns source changes, acceptance of results, issue/commit/publication
actions and dispatch of the next role. Workers return requests to the parent
rather than dispatching one another.

## Hand off the authoritative source

A worker's assigned sub-worktree is its workspace, following
[delegation.md](../../MEMORY/delegation.md). Its HEAD alone does not identify
the app: a new sub-worktree omits the parent's uncommitted changes.

Before installation or testing, the parent hands off:

- The absolute authoritative source path, HEAD, relevant diff and fingerprints
  of uncommitted changes, including relevant untracked source files. Keep
  credentials out of these records.
- The issue/specification, changed interactions, completed checks, remaining
  risks, required observations and targets, and whether
  [simulator delivery](../../MEMORY/app-change.md#when-to-leave-the-latest-app-running) is required.
- For simulator work, the target UDID selected under the [simulator reuse rule](../../MEMORY/device-testing.md#choose-the-simulator),
  its existing or newly created status, app variant, Debug/Release configuration
  and Metro endpoint when used. Include the installation receipt for the tester.
- The attempt directory, completed evidence, spent recovery count and session
  resource ledger from [cleanup.md](../../MEMORY/cleanup.md).

The parent freezes that source through installation and verification. Workers
target it explicitly, including uncommitted changes, rather than substituting
their own checkout. Build/setup output is recorded in the resource ledger;
application edits remain the parent's responsibility. A changed source identity
requires a new installation decision and rechecking any invalidated evidence.
Test-script changes made in a worker's branch return to the parent for
integration before verification claims depend on them.

## Install when needed, then verify

For simulator verification, reuse an installation if its receipt and runtime
match the frozen app source and requested variant. Otherwise dispatch
`app-installer` first. Pass the matching receipt to `app-tester`. Checks on
other platforms go directly to `app-tester` with the applicable receipts.
Installer PASS establishes installation and launch. Tester PASS covers only
the behavior actually exercised.

Simulator OpenReader builds, installation, reinstallation and source-changing
bundle reloads belong to `app-installer`. A tester needing one returns BLOCKED
with the requested configuration, completed checks and checkpoint. The parent
dispatches the installer and then resumes the missing or invalidated checks.
Compiling/installing an XCTest runner belongs to testing; a test wrapper that
also rebuilds or replaces OpenReader needs the installer handoff first.

Every heavy simulator/build/XCTest phase follows
[the shared guard](../../test/manual-test/kit/ios-verification.md). End and
release the current admitted phase before another role starts; a sibling
cannot inherit admission by copying its token. Carry the same attempt directory
and spent recovery count across handoffs. Changing roles grants no extra
recovery. Persistent Metro/fixture processes start outside the guard and stay
in the ledger.

The tester records the target selection and omissions. Return any missing
coverage to the parent for a decision. Physical-device checks require an explicit
request. Mac coverage retains [Mac installation rules](../../MEMORY/mac-install.md):
testing does not itself authorize replacing the owner's copy or its data.
Installation outside a simulator returns to the parent under the applicable
device guide; it is outside `app-installer`'s scope.

The parent checks raw test results and fixes failures before accepting them.
If required delivery is incomplete, for example after a variant switch,
the parent sends the final frozen source back to `app-installer`, then resumes
checks invalidated by that restoration. Report required delivery separately
from test acceptance. Skip restoration solely for inspection when no delivery
is due.

## Release after acceptance and authorization

The parent applies the authorization and [direct release procedure](../../MEMORY/cleanup.md) using the installation and testing ledger. Keep the installer and tester receipts and any raw evidence still needed for review. For `finish worktree`, release follows publication and issue closure. The cleanup guide defines the cases that need a worker and the handoff for each.
