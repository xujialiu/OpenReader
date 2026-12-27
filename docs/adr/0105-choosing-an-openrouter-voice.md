---
status: accepted
---

# An OpenRouter recording belongs to a Model and a Voice

[OpenRouter](https://github.com/xujialiu/OpenReader/issues/899) is a separate Provider in OpenReader. It has a fixed Address at `https://openrouter.ai`, its own Keychain entry and its own [Consent](0064-consent-is-one-gate-in-front-of-every-send.md) key, `provider:openrouter`. An OpenAI Compatible server can remain configured independently. [Design 0105](../design/0105-choosing-an-openrouter-voice.md) covers the reader’s choice.

## A Voice ID can match across Models

OpenRouter’s public speech catalogue listed 3,204 Voice entries across 47 Models. Nine ElevenLabs Models listed the same `sarah` ID. A lookup by Provider and Voice alone could return a Clip from any of those nine Models, or treat a change of Model as a request for the Voice already playing.

`openRouterVoiceId` encodes the exact pair as `JSON.stringify([model, voice])`. The Model ID retains any `:free` suffix. JSON keeps the two strings unambiguous even when they contain delimiters. An empty second string means to omit the `voice` parameter on a route that supports Default voice. A published Voice named `default` has its own distinct ID. Names and price labels can change without changing the pair.

The same encoded string travels through `VoiceInfo.id`, `AppSettings.voice` and `OfflineVoice.voice` into the existing SQLite column `voices.voice_id`. This required no schema migration. The separate `voices.model` column and the exception for existing free recordings remain specific to standalone Fish Audio ([ADR 0078](0078-the-fish-model-is-chosen-in-settings.md)).

`narrationIdentity` combines the Provider and this encoded ID. The offline catalogue hashes that identity for its Voice key. Requests in flight, prepared Clips and Download progress therefore distinguish the same Voice across Models. [Speech Text](0028-a-clip-is-named-by-what-was-spoken.md) still identifies the text of the Clip.

## Configuring a Model leaves the active Voice in place

This supersedes the earlier decision to start an OpenRouter handover from Settings. The standalone Fish Audio Model handover in [ADR 0078](0078-the-fish-model-is-chosen-in-settings.md) still applies to that Provider alone.

`AppSettings.openrouter.model` records the Model to show next in the Voice drawer. Settings can change it even while OpenRouter is disabled. Language and Voice selection stay in the drawer. `openrouter.activeModel` records the last Model applied by an explicit OpenRouter Voice choice, even while another Provider reads. Both Model fields start empty. Neither catalogue order nor a missing Model triggers a replacement.

The drawer lists Voices for a local draft Model. Even when two Models offer the same Voice, switching requires an explicit Voice choice. Dismissing the drawer without choosing discards the draft. Choosing a Voice while paused applies the pair without requesting speech. During a Reading, `useReading` prepares the proposed pair while the original Voice continues. Only a successful handover publishes the new choice. Failure leaves the active pair and configured Model unchanged.

A Reading started from saved audio while OpenRouter was disabled keeps its local playback engine through key edits and Enable. The next Play uses the new connection settings. This prevents setup from starting speech requests in the middle of Offline Narration.

## Switch by the complete recording identity

Download → Switch voice lists the Document’s saved OpenRouter recordings across Models. `voiceChoices` compares Provider and encoded ID, so two recordings of Sarah remain separate. Each entry shows the Voice name and exact Model ID from the local recording. Only standalone Fish Audio filters this menu by the selected Model.

A saved choice works offline or with the Provider disabled, as in [ADR 0089](0089-one-voice-for-every-document.md). It requires no live catalogue or source membership. Switch voice in Manage remains local to that view.

Both `selectVoice` and `selectSavedVoice` decode the chosen pair and set `model` and `activeModel` together with the Voice. New OpenRouter Downloads require enablement and a match between the recording’s Model and `activeModel`. Editing the configured Model leaves that check unchanged.

When `activeModel` changes, `configureDownloads` pauses unfinished OpenRouter Downloads for the previous Model across Documents. It invalidates outstanding Consent waits and blocks unsent requests and retries for that Model. A reply to an already submitted request still belongs to its original recording. Returning to the previous Model requires an explicit resume.

## Separate public catalogues from key validation

The public OpenRouter catalogue answered without a key, so a successful lookup cannot establish that a key works. Enable and Test connection send the OpenRouter key to `GET /api/v1/key` and require a successful response with a nonblank string in `data.label`. The check works without a Model or Voice list and requests no synthesis. Only Enable changes eligibility.

`loadOpenRouterModels` fetches speech metadata from `GET /api/v1/audio/speech/models` and prices from `GET /api/v1/models?output_modalities=speech` without credentials. A pricing failure leaves the speech catalogue usable. The menu puts free Models first and omits unknown prices. Model and Voice discovery have independent retries. The Voice list, loading state and errors are scoped to the exact Model and Voice sources, so a late answer cannot populate a different draft.

The adapter checks Voice, audio format and Word Timing support together on each endpoint. It excludes Seed Audio 1.0, Seed Audio 1.5 and Qwen-Audio-3.1-TTS Next, including their variants, because they take instructions in the text to be read.

When a Clip needs synthesis, the adapter resolves the route from the encoded pair even after relaunch. If the pair has no route, synthesis fails without substituting another Model. Before the first `POST /api/v1/audio/speech`, the app asks for Consent. The question explains that OpenRouter forwards the text to the service running the selected Model.

Nine of the 56 Models reported `voice.type` as `unknown` at both Model and endpoint level, including all seven Fish Audio Models. Fish Audio’s public author listing reported 691 entries and an individual lookup returned Sarah with language `en`. These lookups establish that the metadata is public. They do not establish which Voices OpenRouter can synthesize.

`listPublicFishVoices` looks up the public author list and manual reference IDs at Fish Audio without either Provider’s credentials. `openrouter.sources[model]` keeps the switches and manual entries separate for each exact Model ID. Sharing by Model family would couple free and paid variants. Sharing with the standalone Fish Audio Provider would change its list too.

## Which Fish Audio rules carry over

Both Providers allow Model discovery and setup while disabled. The Voice drawer offers only Enabled Providers.

Each OpenRouter Fish Audio Model starts with only Official voices on. Turning both Official voices and Manual voices off retains the manual IDs and yields an empty list without a source request. The drawer explains how to restore a source. Standalone Fish Audio includes Default only through Your voices. Fish Audio Models on OpenRouter offer neither.

Standalone Fish Audio checks the key with `GET /model?self=true&page_size=1` even with all sources off. After successful authentication, `testProviderConnection` still requires a nonempty list. With all sources off, both Enable and Test connection fail with “No voices returned. Check the configuration and try again.” Applying this check to OpenRouter would reject a valid key because the configured Model had no selected sources.

Both Providers keep the API key locked while enabled and allow source switches and manual entries to change. [ADR 0026](0026-a-coherent-reading-interface.md#follow-up-provider-control-review) explains how those edits update the selectable catalogue without interrupting Reading or Downloads.

## Keep the Word Timing that came with the Clip

All 56 Models listed PCM. Of the 28 that advertised word timestamps, 20 also listed Voices. The adapter prefers a compatible endpoint with Word Timing and requests `timestamp_granularities: ['word']` for Reading and Downloads on that route. It aligns usable returned words to Speech Text and preserves their timing with downloaded audio. When a reply contains audio alone or no usable Word Timing, the app plays that Clip with Utterance highlighting ([ADR 0005](0005-word-level-highlighting-is-required.md)). It never submits a second speech request just to obtain timing.
