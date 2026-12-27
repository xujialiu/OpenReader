---
status: accepted
---

# An OpenRouter recording belongs to a Model and a Voice

[Design 0105](../design/0105-choosing-an-openrouter-voice.md) covers the reader’s choice. The recording identity and handover rules for [#899](https://github.com/xujialiu/OpenReader/issues/899) are agreed. OpenRouter support has yet to be implemented or tested in OpenReader.

## A Voice ID can match across Models

OpenRouter’s public speech catalogue listed 3,204 Voice entries across 47 Models. Nine ElevenLabs Models listed the same `sarah` ID. A lookup by Provider and Voice alone could return a Clip from any of those nine Models, or treat a change of Model as a request for the Voice already playing.

OpenRouter has its own Provider identity and fixed Address, separate from OpenAI Compatible. For OpenRouter, use the full Model ID and the Voice ID as separate parts of the recording identity alongside the Provider. Preserve `:free` in the Model ID. A price label can change without changing the identity.

Apply that identity to Clips prepared for Reading, requests in flight, Offline Narration and Download progress. Keep [Speech Text](0028-a-clip-is-named-by-what-was-spoken.md) as the text that identifies a Clip. The exception for existing free Fish Audio recordings in [ADR 0078](0078-the-fish-model-is-chosen-in-settings.md) stays specific to that Provider.

## Apply Model and Voice together

In Settings and the Voice drawer, a Model change stays provisional until the reader chooses a Voice, even when the same Voice ID appears on both Models. Dismissing the draft leaves the active choice intact. During a Reading, prepare the new audio under the proposed Model and Voice while the original Reading continues. Apply both together only on a successful handover. A failed attempt leaves the prior choice and its Downloads alone.

When a different OpenRouter Model takes effect, pause unfinished OpenRouter Downloads for the previous Model across Documents. Each Download keeps its original Model and Voice, so even a reply that arrives after the switch belongs to the original recording. Resuming requires an explicit action.

## Separate public catalogues from key validation

The public OpenRouter catalogue answered without a key. Enable and Test connection validate only the OpenRouter key. Neither requests synthesis. A failure to load the catalogue can be retried independently.

Nine of the 56 Models reported `voice.type` as `unknown` at both Model and endpoint level, including all seven Fish Audio Models. Fish Audio’s public author listing reported 691 entries and an individual lookup returned Sarah with language `en`. These lookups establish that the metadata is public. They do not establish which Voices OpenRouter can synthesize.

Fetch public metadata without an API key. For Fish Audio Models on OpenRouter, keep the Official voices and Manual voices switches and the manual Voice IDs under the Provider and exact Model ID. Sharing those settings by Model family would couple free and paid variants. Sharing them by Voice source would also change the standalone Fish Audio Provider.

## Keep the Word Timing that came with the Clip

All 56 Models listed PCM. Of the 28 that advertised word timestamps, 20 also listed Voices. Request Word Timing where supported for both Reading and Downloads. Use only the timing returned for that Clip and preserve it with downloaded audio. Without it, fall back to the Utterance as in [ADR 0005](0005-word-level-highlighting-is-required.md). A catalogue entry alone cannot supply timing for a Clip.
