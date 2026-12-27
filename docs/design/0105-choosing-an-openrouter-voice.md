# Choosing an OpenRouter Voice

[OpenRouter](https://github.com/xujialiu/OpenReader/issues/899) gets its own Provider with a fixed Address. A reader can keep an OpenAI Compatible server set up while using OpenRouter for Reading and Downloads.

Enable and Test connection check only the OpenRouter key. Neither asks for speech. If the list of Models or Voices fails to load, the reader can retry that list without testing the key again or turning OpenRouter off and on.

## Which Models appear

The menu follows OpenRouter’s changing speech catalogue using the same selection rules as Zotero-OpenReader. Seed Audio 1.0, Seed Audio 1.5 and Qwen-Audio-3.1-TTS Next stay out. A list of Voices alone does not tell a reader whether a Model will read a passage as written. OpenReader favours [faithful reading](../PHILOSOPHY.md#rules) over the widest possible choice.

Free Models come first. The menu labels each Model “free” or “paid” when OpenReader knows which applies. If the price is unknown, only the name appears. A free variant keeps its `:free` suffix so readers can tell it apart from the paid Model. There are no pricing links.

No Model is preselected. A change in the order of the catalogue should never decide what the reader pays for.

## One Model at a time

Settings and the Voice drawer share the same OpenRouter Model on this device. In either place, the reader chooses a Model, then a Language, then a Voice. In the drawer, Model comes immediately after Provider. Keeping Model in Settings alone would mean leaving the page to compare two readings.

There is no “All models” choice. In Zotero-OpenReader that choice lets a reader browse Voices across Models and remember a different one for each Document. OpenReader uses [one Voice across Documents](0089-one-voice-for-every-document.md). Several ElevenLabs Models offer Sarah. Seeing one Model’s Voices at a time makes it clear which Sarah the reader is choosing.

## Fish Audio Voices on OpenRouter

Under Voice sources, each Fish Audio Model on OpenRouter offers just two switches, Official voices and Manual voices. There is no Your voices switch and no Default voice entry.

Each Model remembers its own switches and the Voice IDs the reader enters by hand. Adding a Voice to a free Model leaves its paid counterpart and the separate Fish Audio Provider untouched. Readers who want matching lists have to keep them in step themselves.

## When the sound changes

Choosing another Model leaves the current Reading and Downloads alone. Even if Sarah appears under both Models, the reader must choose her again. That extra tap prevents a change of sound or cost while the reader is still comparing choices. Closing Settings or the Voice drawer without choosing a Voice discards the draft.

During a Reading, the original Voice reads on until the new Model and Voice are ready to take over together. If that fails, the original choice stays in effect and the Reading continues.

## What happens to recordings

Reading and Downloads distinguish recordings by both Model and Voice. The same words in Sarah’s Voice on two Models count as two recordings, even when one Model is the free variant of the other. A chapter can be Downloaded for one and still need a Download for the other. Keeping both takes more space, but switching back lets the reader hear the saved recording without paying for it again.

When a different OpenRouter Model takes effect, unfinished Downloads for the previous Model pause across all Documents and Voices. Downloads from other Providers carry on. Returning to the old Model leaves the work paused until the reader resumes it. Comparing Models cannot restart a Download that may cost money.

## Following the words

When a Model supplies Word Timing, Reading uses it to follow the spoken word and Downloads keep it for Offline Narration. When a Clip has no Word Timing, the highlight covers the whole Utterance. OpenReader never guesses when a word starts, since that could put the mark ahead of the Voice or leave it behind.
