# Choosing a Model in the Voice drawer

[Issue 587](https://github.com/xujialiu/OpenReader/issues/587) revises the
Settings-only choice in [decision 0078](0078-the-fish-model-is-chosen-in-settings.md)
and the rows in [decision 0081](0081-the-voice-is-chosen-like-the-provider-and-the-language.md).

## One choice in two places

In the Voice drawer, Fish Audio has a Model menu directly below Provider,
before Language and Voice. Every other Provider keeps its existing rows.
Cloudflare still names the Model alongside the Voice, and OpenAI Compatible
still takes a typed Model in Settings. The separate OpenAI service is
unchanged here and tracked in
[issue 588](https://github.com/xujialiu/OpenReader/issues/588).

Settings and the drawer share one Fish Audio Model on this device.
A reader can keep the same Voice and try a different Model without leaving
the page. On opening another Document, the reader hears that choice there
too. Keeping a separate Model for each Document would mean repeating a
change in every Document, the same problem that led to
[one Voice for every Document](0089-one-voice-for-every-document.md).

## Fish Audio stays enabled

In Settings, the Model remains editable while Fish Audio is enabled.
Turning the Provider off to change the sound would interrupt the Reading.
The API key, Voice sources and manual Voice list stay locked. Changing
the list during a Reading would force the reader to decide what happens
to a Voice already in use or being downloaded. Keeping the existing rule
avoids that interruption. Sentences at once remains editable.

## Browsing another Provider

While another Provider is reading, a Model picked in the Fish Audio part
of the Voice drawer is provisional. It takes effect with the Fish Voice
the reader chooses. Closing the drawer without picking a Voice discards
the provisional Model. Looking around leaves the current Reading and all
Downloads alone.

## Changing the sound while listening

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
