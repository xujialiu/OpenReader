---
status: accepted
---

# An OpenRouter recording belongs to a Model and a Voice

[Design 0105](../design/0105-choosing-an-openrouter-voice.md) covers the reader’s choice. The recording identity and handover rules for [#899](https://github.com/xujialiu/OpenReader/issues/899) are agreed. OpenRouter support has yet to be implemented or tested in OpenReader.

## A Voice ID can match across Models

OpenRouter’s public speech catalogue listed 3,204 Voice entries across 47 Models. Nine ElevenLabs Models listed the same `sarah` ID. A lookup by Provider and Voice alone could return a Clip from any of those nine Models, or treat a change of Model as a request for the Voice already playing.

OpenRouter has its own Provider identity and fixed Address, separate from OpenAI Compatible. For OpenRouter, use the full Model ID and the Voice ID as separate parts of the recording identity alongside the Provider. Preserve `:free` in the Model ID. A price label can change without changing the identity.

Apply that identity to Clips prepared for Reading, requests in flight, Offline Narration and Download progress. Keep [Speech Text](0028-a-clip-is-named-by-what-was-spoken.md) as the text that identifies a Clip. The exception for existing free Fish Audio recordings in [ADR 0078](0078-the-fish-model-is-chosen-in-settings.md) stays specific to that Provider.

## Configuring a Model leaves the active Voice in place

This supersedes the earlier decision to start an OpenRouter handover from Settings. The standalone Fish Audio Model handover in [ADR 0078](0078-the-fish-model-is-chosen-in-settings.md) still applies to that Provider alone.

Keep the configured OpenRouter Model separate from the Model and Voice in use. Settings persists the configured Model, including while disabled. It has no Language or Voice selection. Enabling OpenRouter or editing its configuration cannot start synthesis, replace an active Reading or pause Downloads. In particular, changing the configured Model must leave the active recording identity unchanged while OpenRouter itself is reading.

The Voice drawer starts OpenRouter on the configured Model. A Model chosen there remains a draft until the reader explicitly selects a Voice, even when its ID matches the active Voice. Dismissal discards only the draft. During a Reading, prepare the new audio under the proposed Model and Voice while the original Reading continues. A failed handover leaves both the active pair and the configured Model as they were.

## Switch by the complete recording identity

Download → Switch voice is the other explicit selection path. List the Document’s saved OpenRouter recordings across Models, with both names on each entry. Use the full recording identity to distinguish entries, mark the current one and apply a selection. The existing Provider and Voice comparison in `voiceChoices` would collapse the same Voice on different Models. The filter for the current standalone Fish Audio Model would hide saved OpenRouter recordings if applied here.

Resolve a saved choice from the local recording, even offline or with the Provider disabled, as in [ADR 0089](0089-one-voice-for-every-document.md). It requires no live catalogue or source membership. Switch voice in Manage remains local to that view.

On either successful switch, apply the Model and Voice together and make the selected Model the configured one too. If the active OpenRouter Model changes, pause unfinished OpenRouter Downloads for the previous Model across Documents. Each Download keeps its original Model and Voice, so even a reply that arrives after the switch belongs to the original recording. Switching back never resumes that work automatically.

## Separate public catalogues from key validation

The public OpenRouter catalogue answered without a key. Enable and Test connection validate only the OpenRouter key. Neither requests synthesis or requires a chosen Model or a nonempty Voice list. A failure to load the catalogue can be retried independently.

Nine of the 56 Models reported `voice.type` as `unknown` at both Model and endpoint level, including all seven Fish Audio Models. Fish Audio’s public author listing reported 691 entries and an individual lookup returned Sarah with language `en`. These lookups establish that the metadata is public. They do not establish which Voices OpenRouter can synthesize.

Fetch public metadata without an API key. For Fish Audio Models on OpenRouter, keep the Official voices and Manual voices switches and the manual Voice IDs under the Provider and exact Model ID. Sharing those settings by Model family would couple free and paid variants. Sharing them by Voice source would also change the standalone Fish Audio Provider.

## Which Fish Audio rules carry over

The standalone Provider already permits Model discovery and setup while disabled. Its Settings page calls `useFishModels` even without a key. The Voice drawer offers only Enabled Providers. Keep this distinction for OpenRouter, with no initial Model selection.

Start each OpenRouter Fish Audio Model with only Official voices on. Turning all sources off retains the manual IDs and yields an empty list without a source request. Standalone Fish Audio includes Default only through Your voices. OpenRouter offers neither. An intentionally empty list is separate from a failed catalogue request.

Standalone Fish Audio checks the key with `GET /model?self=true&page_size=1` even with all sources off. After successful authentication, `testProviderConnection` still requires a nonempty list. With all sources off, both Enable and Test connection fail with “No voices returned. Check the configuration and try again.” Keep this existing check for standalone Fish Audio. Applying it to OpenRouter would make a valid key fail because the configured Model had no selected sources.

For both Providers, allow source switches and manual entries to change while enabled. Keep the API key locked. Source edits immediately change the selectable catalogue. They leave enablement, the selected Voice, the active Reading and Downloads intact, even when all sources are off. The current standalone lock and the required change to playback identity are detailed in [ADR 0026](0026-a-coherent-reading-interface.md#follow-up-provider-control-review).

## Keep the Word Timing that came with the Clip

All 56 Models listed PCM. Of the 28 that advertised word timestamps, 20 also listed Voices. Request Word Timing where supported for both Reading and Downloads. Use only the timing returned for that Clip and preserve it with downloaded audio. Without it, fall back to the Utterance as in [ADR 0005](0005-word-level-highlighting-is-required.md). A catalogue entry alone cannot supply timing for a Clip.
