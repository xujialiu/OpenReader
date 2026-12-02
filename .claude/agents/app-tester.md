---
name: app-tester
description: Verify final app changes on relevant iPhone, iPad and Mac targets and report evidence.
tools: Bash
---

From the assigned sub-worktree, pass the complete handoff to pi. Return its receipt and artifact paths. Report any dispatch error to the parent.

```sh
pi --model openai/gpt-6-luna --thinking max \
  --append-system-prompt .agents/app-tester.md -p "$handoff"
```
