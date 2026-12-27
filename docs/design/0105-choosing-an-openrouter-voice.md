# Choosing an OpenRouter Voice

[OpenRouter](https://github.com/xujialiu/OpenReader/issues/899) is a separate Provider with a fixed Address. A reader can keep an OpenAI Compatible server set up while using OpenRouter for Reading and Downloads.

## Settings prepares the choices

Settings → Providers → OpenRouter has Enabled, Test connection, the API key, Model, Voice sources for Fish Audio Models and Downloads. Language and Voice belong in the Voice drawer of a Document.

As with [Fish Audio](0100-choosing-a-model-in-the-voice-drawer.md), the reader can browse Models and set up Voice sources and manual entries while OpenRouter is disabled. Settings keeps those edits when the reader leaves. Test connection leaves Enabled as it was. Only enabling OpenRouter makes it available in the Voice drawer. The API key stays locked while enabled.

Enable and Test connection check only the OpenRouter key. Neither needs a Model or a list of Voices, and neither asks for speech. If the list of Models or Voices fails to load, the reader can retry that list without testing the key again or turning OpenRouter off and on.

The Model set in Settings determines which Model’s Voices appear first the next time the reader opens Voice for OpenRouter. Enabling OpenRouter or changing its setup never changes the sound, starts speech or pauses a Download. A reader listening to Sarah on one OpenRouter Model can set up another Model without interrupting her. If the reader enables OpenRouter while listening to saved audio, the new connection takes effect on the next Play.

## Which Models appear

The menu follows OpenRouter’s changing speech catalogue using the same selection rules as Zotero-OpenReader. Seed Audio 1.0, Seed Audio 1.5 and Qwen-Audio-3.1-TTS Next stay out. A list of Voices alone does not tell a reader whether a Model will read a passage as written. OpenReader favours [faithful reading](../PHILOSOPHY.md#rules) over the widest possible choice.

Free Models come first. The menu labels each Model “free” or “paid” when OpenReader knows which applies. If the price is unknown, only the name appears. A free variant keeps its `:free` suffix so readers can tell it apart from the paid Model. There are no pricing links.

On first use, no Model is preselected. A change in the order of the catalogue should never decide what the reader pays for.

## One Model at a time

In a Document, the reader opens Voice and chooses Provider, Model, Language and Voice in that order. The reader can try another Model without leaving the page.

There is no “All models” choice. In Zotero-OpenReader that choice lets a reader browse Voices across Models and remember a different one for each Document. OpenReader uses [one Voice across Documents](0089-one-voice-for-every-document.md). Several ElevenLabs Models offer Sarah. Seeing one Model’s Voices at a time makes it clear which Sarah the reader is choosing.

## Fish Audio Voices on OpenRouter

Under Voice sources, each Fish Audio Model on OpenRouter offers just two switches, Official voices and Manual voices. Only Official voices starts on. There is no Your voices switch and no Default voice entry.

Each Model remembers its own switches and the Voice IDs the reader enters by hand. Adding a Voice to a free Model leaves its paid counterpart and the separate Fish Audio Provider untouched. Readers who want matching lists have to keep them in step themselves.

As on the standalone Fish Audio Provider, the reader can edit Voice sources and manual entries while enabled. The list of available Voices changes immediately. Even removing the Voice in use from that list leaves the selected Voice, the Reading and Downloads alone.

Turning both switches off keeps the manual entries and leaves that Model with no Voices to choose. The reader can turn a source back on or browse a different Model. An empty list does not prevent OpenRouter from accepting a valid key.

## When the sound changes

In the Voice drawer, even if Sarah appears under both Models, the reader must choose her again. That extra tap prevents a change of sound or cost while the reader is still comparing choices. Closing the drawer without choosing a Voice discards only the drawer’s draft. The Model set in Settings stays as it was.

During a Reading, the original Voice reads on until the new Model and Voice are ready to take over together. If that fails, the original choice stays in effect and the Reading continues. A successful switch makes the new pair the choice for every Document on this device and updates Model in Settings.

## What happens to recordings

Reading and Downloads distinguish recordings by both Model and Voice. The same words in Sarah’s Voice on two Models count as two recordings, even when one Model is the free variant of the other. A chapter can be Downloaded for one and still need a Download for the other. Keeping both takes more space, but switching back lets the reader hear the saved recording without paying for it again.

Download → Switch voice lists this Document’s saved recordings across all OpenRouter Models. Each entry names both Model and Voice. Choosing one explicitly switches both and updates Model in Settings, even offline. The reader can find a saved Sarah without remembering which Model made the recording or loading the catalogue again. As before, [Switch voice in Manage](0089-one-voice-for-every-document.md#the-download-page) changes only which recording the reader manages.

When a different OpenRouter Model takes effect, unfinished Downloads for the previous Model pause across all Documents and Voices. Downloads from other Providers carry on. Returning to the old Model leaves the work paused until the reader resumes it. Comparing Models cannot restart a Download that may cost money.

## Following the words

When a Model supplies Word Timing, Reading uses it to follow the spoken word and Downloads keep it for Offline Narration. When a Clip has no Word Timing, the highlight covers the whole Utterance. OpenReader never guesses when a word starts, since that could put the mark ahead of the Voice or leave it behind.
