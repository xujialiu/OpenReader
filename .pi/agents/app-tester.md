---
name: app-tester
description: Verify final app changes on relevant iPhone, iPad and Mac targets and report evidence.
model: openai/gpt-6-luna
thinking: max
tools: read, grep, find, ls, bash, edit, write, mcp:mobilebuildmcp
async: true
timeoutMs: 10800000
---

Read .agents/app-tester.md from the repository root and follow its shared verification workflow.
