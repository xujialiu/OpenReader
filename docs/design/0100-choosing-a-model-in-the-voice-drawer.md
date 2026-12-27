# Choosing a Model in the Voice drawer

[Issue 587](https://github.com/xujialiu/OpenReader/issues/587) revises the
Settings-only choice in [decision 0078](0078-the-fish-model-is-chosen-in-settings.md)
and the rows in [decision 0081](0081-the-voice-is-chosen-like-the-provider-and-the-language.md).

## One choice in two places

In the Voice drawer, the standalone Fish Audio Provider has a Model menu
directly below Provider, before Language and Voice.
[OpenRouter](0105-choosing-an-openrouter-voice.md) puts Model in the same
place but always waits for the reader to choose a Voice.
Cloudflare still names the Model alongside the Voice, and OpenAI Compatible
still takes a typed Model in Settings. [Decision 0101](0101-retiring-official-openai.md) retires the separate OpenAI entry.

Settings and the drawer share one Fish Audio Model on this device.
A reader can keep the same Voice and try a different Model without leaving
the page. On opening another Document, the reader hears that choice there
too. Keeping a separate Model for each Document would mean repeating a
change in every Document, the same problem that led to
[one Voice for every Document](0089-one-voice-for-every-document.md).

## Fish Audio stays enabled

In Settings, the Model remains editable while Fish Audio is enabled.
Turning the Provider off to change the sound would interrupt the Reading.
The API key stays locked. Sentences at once remains editable.

[Issue 899](https://github.com/xujialiu/OpenReader/issues/899) also lifts the
editing lock on Voice sources and the manual Voice list. The change is agreed
and awaits implementation. It adds no controls. Official voices, Your voices
and Manual voices still serve all the standalone Provider’s Models together.
Only Official voices starts on. Default still belongs to Your voices.

Editing the list immediately changes which Voices the reader can choose.
Removing a Voice from the list leaves it selected if it was in use. A Reading
continues and Downloads keep their Voice and progress. A reader can tidy the
list without turning Fish Audio off in the middle of a Document.

Turning all three sources off keeps the manual entries but leaves the list
empty. Even Default disappears. This edit does not turn Fish Audio off.
As before, Enable and Test connection on standalone Fish Audio require a
list with at least one Voice. A reader can set up the Model, sources and
manual entries while Fish Audio is disabled.

## Browsing another Provider

While another Provider is reading, a Model picked in the Fish Audio part
of the Voice drawer is provisional. It takes effect with the Fish Voice
the reader chooses. Closing the drawer without picking a Voice discards
the provisional Model. Looking around leaves the current Reading and all
Downloads alone.

## Changing the standalone Fish Audio Model while listening

Whether the reader chooses a Fish Audio Model in Settings or in the Voice
drawer, the current Model reads on until the new one can take over in the
same Voice. If preparation fails, the original choice stays in place and
the app says why. Stopping at every change would make the reader find
Play again just to hear the difference.

The menu uses the same free and paid labels as Settings. A Model with
unknown pricing shows its name alone. Choosing a Model during a Reading
allows preparation to begin immediately, which may spend Fish Audio credit
before the change is heard. A second confirmation would interrupt each
comparison.

While paused, selecting a Model saves the choice without starting speech.

## Existing Downloads

Once a different Model takes effect, all unfinished Fish Audio Downloads
pause across Documents and Voices. The recordings stay on the device.
Choosing the previous Model restores access to its recordings. Continuing
an unfinished Download takes a separate action, so comparing Models never
restarts work that may cost money. Other Providers' Downloads carry on.
