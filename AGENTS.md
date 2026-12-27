# Expo HAS CHANGED

Read the exact versioned docs at https://docs.expo.dev/versions/v58.0.0/ before writing any code.

# Communicating with the owner

In all replies, questions and options, keep proper names, domain terms and UI labels in their original language and spelling (for example, `Voice sources`). Translate them only when the owner asks.

Act on clear instructions without asking for confirmation. Put each remaining owner decision — a choice in a grilling round, a batch's acceptance, a finding that changes the plan — to them as a question they answer by choosing, through the harness's question tool (`AskUserQuestion` in Claude Code), with the recommended option first. The reasoning goes in the reply above the question. A custom answer is the decision it states, and it often differs from every option offered.

# Command execution

Use the harness’s private shell for repository and cleanup commands. Typing, pasting, or changing settings in the owner’s open IDE or terminal requires an explicit request to operate that window. A worker whose private shell fails returns its error, completed actions and remaining work to the parent.

# Sub-worktrees

The owner manages the Orca worktrees; you manage the sub-worktrees of the one you run in. A sub-worktree is a worktree you create for another agent, or for a second branch of your own work:

- **Where**: only `./.worktrees/<name>` of the worktree you run in, on branch `<your-branch>--<name>` cut from your branch's HEAD (`git worktree add -b <your-branch>--<name> .worktrees/<name>`). An agent you delegate to works in the sub-worktree you give it as its `cwd` (MEMORY/delegation.md).
- **Announce**: in your next reply, one line: its path, its branch, who works in it.
- **Set up**: each checkout has its own `node_modules`. Run `npm ci` for project work. An explicitly delegated shell-only cleanup needs only system tools.
- **Accept**: merge its branch into yours, never into `main`. Then remove it (`git worktree remove`, delete its branch) and say so. An unmerged one stays.
- **Before your own worktree is done**: `./.worktrees/` is empty, or each one left is listed with why. Deleting your worktree deletes them.

On 2026-09-29 an unannounced agent worktree was cleaned up mid-run, and its branch with it.

# Read before you act

Each file under `MEMORY/` holds the rules for one kind of work. Read it in full when its trigger applies, before the first step it governs.

- **Issues** — [MEMORY/github-workflow.md](MEMORY/github-workflow.md): a feature, bug fix or substantial change starts with an issue; small, clear chores go straight ahead. Read before starting such work, before starting or resuming any issue work (research and verification included), before creating, labelling, commenting on or closing an issue, and before merging a pull request someone else opened or copying code in from Zotero-OpenReader.
- **Interface** — [MEMORY/interface.md](MEMORY/interface.md): before adding or changing any text, screen, control or drawer the owner sees.
- **Documentation** — [MEMORY/documentation.md](MEMORY/documentation.md): before saving evidence, writing to `docs/design/`, `docs/adr/`, a guide in `docs/`, `notes/`, `CONTEXT.md` or `README.md`, or when a term or decision changes.
- **Delegation** — [MEMORY/delegation.md](MEMORY/delegation.md): before handing work to another agent, waiting on one, or running work in parallel.
- **App changes, Version and tests** — Read [MEMORY/app-change.md](MEMORY/app-change.md) before changing the Version (including `版本+…`) or choosing checks for a feature, fix or test. Use iOS Simulator only when acceptance requires it or the owner requests it. Changes to app behavior, dependencies or tracked native configuration still advance the Beta.
- **App workflow** — Read [docs/agents/app-workflow.md](docs/agents/app-workflow.md) before dispatching `app-installer` or `app-tester` for the required checks or delivery.
- **Device testing** — [MEMORY/device-testing.md](MEMORY/device-testing.md): before running or writing a simulator, device or manual test, or playing any audio.
- **Finish worktree** — [MEMORY/finish-worktree.md](MEMORY/finish-worktree.md): when the owner says `finish worktree`; verify, merge to `main`, push, close the resolved issues and release this session's resources.
- **Commits** — [MEMORY/commits.md](MEMORY/commits.md): before writing any commit message.
- **Cleanup** — [MEMORY/cleanup.md](MEMORY/cleanup.md): when work is complete or release is requested: the parent releases resources directly; the guide defines the exceptions for delegation.
- **Mac installation** — [MEMORY/mac-install.md](MEMORY/mac-install.md): before building for, installing on, replacing or diagnosing the owner's local Mac copy.
- **iPhone** — For “安装到我的手机” or an ordinary installation on the owner's iPhone, run `scripts/install-on-iphone` from the current checkout. Its output reports the build, Debug Log copy, install and launch. Read [docs/install-on-iphone.md](docs/install-on-iphone.md) for first-time setup, a failed step, signing or provisioning changes, or a manual standalone Release build. In anything committed, write the phone's UDID as `IPHONE_UDID`.
- **Demo App** — [docs/install-demo-on-iphone.md](docs/install-demo-on-iphone.md): before installing, rebuilding or removing a Demo App, or when App Review asks for a screen recording.
- **Phone faults** — [docs/debug-on-iphone.md](docs/debug-on-iphone.md): when the owner reports a fault seen on the iPhone, before the first command against the phone.
- **Simulator** — [docs/install-on-simulator.md](docs/install-on-simulator.md): before installing or updating the simulator app, or fixing a Metro connection or simulator build.
- **Release** — Read [docs/release-to-app-store.md](docs/release-to-app-store.md) for `发布版本+…` or other release identity changes, and before building for, uploading to or submitting on App Store Connect, or tagging a release.

## Agent skills

### Issue tracker

GitHub Issues on `xujialiu/OpenReader`, through `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage labels, each named after its role. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one root `CONTEXT.md` plus `docs/adr/`. See `docs/agents/domain.md`.
