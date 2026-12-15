---
status: accepted
---

# Retire the official OpenAI adapter and preserve both recording identities

[Design 0101](../design/0101-retiring-official-openai.md) sets the priority for a single OpenAI Compatible configuration. [OpenAI's speech guide](https://developers.openai.com/api/docs/guides/text-to-speech) identifies the retiring Models and the change of workflow. OpenReader retains the existing speech route and does not implement conversational generation.

## Credentials and launch

The shell resolves old preferences before mounting the Provider list, Reading or Downloads. Only a version 1 enabled list grants enablement. A disabled Address, Model, API key or Extra headers counts as an existing configuration. The official API key stays in its original Keychain entry until the app has written and verified the replacement or a higher-priority configuration supersedes it. Removing the local entry leaves the service account untouched.

For a transfer, the atomic settings record carries the destination Address and a pending copy or clear step. No secret enters that record. The app removes the displaced gateway headers, replaces or clears the compatible key, verifies both entries and writes a cleanup checkpoint before removing the old key. A refusal leaves the operation recoverable. The normal settings reader cannot publish a pending record. Consent for the old Provider and any prior approval for the target origin cannot authorize the first migrated request.

## Recordings and interrupted work

The original Provider and Voice continue to identify every Clip. When the migrated Address is active, the compatible client uses the official catalogue. A displaced server's saved Voice can still be selected separately. Changing Address releases the association and retains access to the earlier audio. No SQLite keys, payloads or sidecars move. Existing recordings cannot reliably be attributed to a particular OpenAI Model.

A missing Clip in an inactive catalogue stops Reading before credential lookup or synthesis. Pending work in that catalogue stays paused. A migrated Download without fresh Consent also stays paused on launch. A fresh selection or explicit resume can request missing audio from the winning service under the ordinary Consent gate.
