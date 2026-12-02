# Release session resources

The parent releases routine resources directly in its private shell. Use the current checkout and installed system tools. A routine release needs no worker, child checkout, dependency install, app build or simulator test.

Keep the resource ledger as work happens. For each process record its PID, port, cwd and launch method, including the exact launchd label and plist for a session-owned job. Record which devices and generated directories the session created, which it reused, and where review evidence lives. A worktree can go away while its Metro keeps running. On 2026-09-28 this Mac held 18 Metros using about 9.5 GB, many from deleted worktrees.

## Authorization

An explicit release request or `finish worktree` authorizes cleanup. For the latter, follow the [finish ordering](finish-worktree.md). Otherwise, once the tasks are verified and committed, offer release (recommended) or retention for inspection through the question tool. An empty ledger needs no cleanup decision. Preserve verification results in test records or issue comments and keep the raw evidence needed for review.

## Direct release

1. Read the ledger once. Batch the read-only checks for current consumers, listener identity, PID and cwd, launchd ownership, generated paths, and merged sub-worktrees. A reused PID, a familiar port or an ignored directory alone cannot establish ownership. Keep ambiguous or actively shared items and record the reason.
2. Stop the owned consumers first. For a KeepAlive Metro, boot out its exact session-owned launchd job and remove its session-created plist after unloading. For standalone Metro and helpers, stop their identified process trees, including owned npm and esbuild processes. Check Metros in deleted or trashed worktrees against process cwd and launchd registration. Release confirmed session orphans. Preserve other sessions' processes and shared `openreader-metro-*` services.
3. Remove the recorded disposable build and scratch directories once their consumers have stopped. Include a generated `ios/` only when this session created it. Preserve retained evidence and unmerged work. Use the [device workflow](device-testing.md) and shared guard to shut down and delete a session-created simulator. Reused simulators, app data, shared runtimes, security settings and the admission lock stay in place.
4. Verify the named jobs, listeners and disposable paths are gone. A resource already absent counts as released after checking its identity or recorded path. Resume a partial release from what remains. Remove accepted child worktrees and their merged branches once their own processes and user shells have left them. Report what was released and what remains. If the branch is in `main` and `.worktrees/` is empty, the owner can retire the Orca worktree after preserving any evidence still needed inside it.

## When a worker is needed

Delegate only if the owner explicitly requests a cleanup agent or an identified resource requires a capability held by a worker alone, such as its private process handle. For that handle, resume the worker that owns it and ask it to release just that resource. Use [resource-cleaner](../.agents/resource-cleaner.md) for an explicitly delegated release with the required private access. The parent completes all other items directly.

Hand off the authorization, exact resource identities, retained evidence paths, completed actions and the outstanding check. The worker uses its private command tool and returns the result. If the tool fails, it returns the failure and the last verified state immediately. The parent takes over from that checkpoint. Keep the worker’s active workspace until it returns, then apply the same worktree checks.
