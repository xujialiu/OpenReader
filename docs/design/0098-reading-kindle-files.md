# Reading Kindle files from Files

Someone with a DRM-free MOBI, AZW or AZW3 Document can open it from Files and read or listen to it in OpenReader. Import prepares the reading copy on the device.

The first release targets people who already have one of these files. Someone whose only copy is in KFX format, requires Kindle copy protection, or is accessible only in their Amazon account will still need another way to read it.

## Which Documents can be read

The first release covers reflowable Documents. A reader can enlarge the text of an illustrated novel, open a chapter from its Contents and follow a footnote. The reading copy must preserve the original reading order, Contents, illustrations and footnote links where the source supplies them. When a comic or picture book uses a fixed page layout, import explains that limitation. Extracting its scattered captions could lose the order that gives the page its meaning.

## Keeping and sharing the original

Each import appears once in the Library. OpenReader keeps the Kindle original and prepares an EPUB reading copy on the device. Keeping both costs storage, but lets the reader share the exact original after adding Notes. Share also offers the EPUB, with Saved Highlights and Notes included according to the existing sharing preference.

## Reading and listening across devices

Release acceptance follows a reader through a chapter. They open it from Contents, tap a sentence to start listening, see the highlight follow the speech and save a Highlight with a Note. They download narration, reopen the Document and listen offline. On a second device, they import the same Kindle file, sync and resume at the sentence they saved on the first.

In a short Document, the last chapter can fit on the same screen as the end of the preceding chapter. Seeing the chosen chapter there satisfies the Contents jump. The final page keeps its usual spacing.

Renaming the same Kindle file preserves its Library entry and Reading Position. A reader who separately imports the shared EPUB can read that edition with its own position.

Work is tracked in [issue 479](https://github.com/xujialiu/OpenReader/issues/479). The choice of reading copy is recorded in [ADR 0098](../adr/0098-reading-kindle-files.md).
