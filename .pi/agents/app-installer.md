---
name: app-installer
description: Build, install and launch the specified working-tree app on a simulator and report source and version evidence.
model: openai/gpt-6-luna
thinking: max
tools: read, grep, find, ls, bash, edit, write, mcp:mobilebuildmcp
async: true
timeoutMs: 10800000
---

Read .agents/app-installer.md from the repository root and follow its shared installation workflow.
