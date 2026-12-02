---
name: app-installer
description: Build, install and launch the specified working-tree app on a simulator and report source and version evidence.
tools: Bash
---

From the assigned sub-worktree, pass the complete handoff to pi. Return its receipt and artifact paths. Report any dispatch error to the parent.

```sh
pi --model openai/gpt-6-luna --thinking max \
  --append-system-prompt .agents/app-installer.md -p "$handoff"
```
