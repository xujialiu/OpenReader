# Looking up words and translating text

## What has been chosen

The owner wants to understand unfamiliar words and passages without leaving the document. Long-press lookup and translation have a switch, initially on. The app remembers the owner's choice.

The owner has chosen Youdao for Chinese–English and English–Chinese word lookup and Free Dictionary API for English definitions. Text translation defaults to Youdao, with Google as another option requiring no credentials and Microsoft Translator as an optional service the owner configures.

The owner chooses the lookup language direction in settings, initially English–English. Language direction is a saved setting rather than a choice repeated with every result. Text translation detects the source and uses a fixed target language chosen by the owner: Simplified Chinese or English in the first version, initially English. Selecting Chinese text must not silently change the target to English. Selecting English text when the target is English likewise leaves the target and the choice of translation unchanged: it still asks the selected Translation Service, rather than switching to Chinese or to dictionary meanings. A translation is not promised to rewrite or explain an English selection merely because English is its target; English definitions belong to Word Lookup.

Importing dictionaries is excluded from the first version. Lookup uses online services, so there is no local-dictionary miss or local-to-online fallback to configure. This postpones the owner's original import request and means lookup will need a connection.

## Selecting text and seeing the result

With the feature enabled, a long press selects a word and opens its result immediately, without a second menu action. It does not change the reading position. The owner can drag the selection to include part of a sentence, a whole sentence or several sentences; translation is requested after the drag ends, not repeatedly while the selection is moving.

Opening a word lookup again uses the owner's Preferred Lookup Mode: the last explicit choice of dictionary meanings or translation in the result drawer. Before any explicit choice, a word opens dictionary meanings. Both choices are remembered on the current device across documents and app restarts. Only explicitly switching from Dictionary to Translation or back changes this preference. Tapping an already-selected segment changes nothing, even if that mode was selected automatically; to make that automatically shown mode the preference, the owner switches away and back. This keeps the control behaving like the phone's own segmented control rather than adding a different meaning to a tap on its selected item. This preference is a choice of the kind of result, separate from the saved language direction. Always reopening dictionary meanings was turned down because it would make an owner who prefers translation choose it again for every word.

Selecting multiple words defaults to translation for that selection only and never changes the Preferred Lookup Mode. Shrinking it back to one word restores the Preferred Lookup Mode. Long-pressing another word is a new selection even while the result drawer remains open; it uses the Preferred Lookup Mode, rather than being mistaken for an expansion of the previous selection. Remembering an automatic switch was turned down because expanding one passage is not a request to change future word lookups; leaving that temporary translation in place after shrinking or selecting a new word would make an unrelated word inherit it.

The automatic choice follows the selected text's word boundaries, not whether the owner has dragged the selection or changed any characters. Surrounding punctuation, a contraction such as “don't”, and a hyphenated word such as “well-known” still count as one word; “give up” counts as multiple words. A Chinese word such as “学习” does not become multiple words merely because it contains more than one character. Adjusting the selection within one word does not itself call for translation.

An explicit mode choice takes precedence for the current selection while its text stays the same. The owner can switch “give up” to Dictionary and keep its dictionary result while lifting their finger, waiting for the result or retrying. Changing the selected text applies the single-word or multiword rule again: expanding it to “give up hope” chooses Translation without overwriting the Preferred Lookup Mode. Immediately switching back after an explicit choice was turned down because it would prevent the owner from looking up a phrase as a dictionary entry.

Results appear in a drawer rising from the bottom of the screen, initially leaving part of the document visible. The owner can expand it for longer definitions or translations. Word lookup and text translation share that surface. A small floating bubble beside the word was turned down in favor of space for longer results.

The Player or its Reading Button stays available until the lookup Drawer appears. If no Drawer appears, selecting the word again gives it a fresh chance to open. While the Drawer is on screen, changing the selection updates the same Drawer. Closing it gives back the same controls immediately. Hiding the Player as soon as a word was selected could leave the page without either set of controls.

_Revised in [decision 0066](0066-every-drawer-rises-to-the-drawer-height.md): the result drawer is the phone's own, like every other drawer, and rests at the owner's Drawer Height or nearly full rather than at its own two heights._

The drawer follows the phone's own look wherever possible and uses the app's existing light and dark colors. It earns its space with definitions and translations, rather than explanatory captions or repeated notices. This is the same native-first rule as the rest of the app, not a separate visual style for translation.

Dictionary results show the word, phonetics, part of speech, meanings and examples where the service supplies them. A pronunciation playback control is retained when pronunciation audio is available. Translation results show the translated text. Results retain their source, copying and the necessary switching controls. Favorites and lookup history are excluded from the first version.

## Settings

**Settings → Dictionary & Translation** contains Long-press lookup, the lookup direction, translation target and translation service. Microsoft credential fields appear only when Microsoft is selected. These choices and the Preferred Lookup Mode are remembered on the current device and apply to every Document.

**Settings → General → Reading aloud** holds **Pause when selecting text** just below **Pause between paragraphs**. A reader can highlight a passage and write a Note with Long-press lookup turned off. Keeping this switch under Dictionary & Translation made it easy to miss that it also controls speech in those cases.

The initial values apply only when there is no saved choice for the setting. Existing switch states, lookup directions and translation targets are kept, rather than replacing choices the owner has already made when the app is updated.

## Speech during lookup

**Pause when selecting text** starts on. Moving the switch keeps the reader’s saved choice on this device. It applies to Dictionary, Translate and Highlight, including [a Saved Highlight or Note opened from the page](0093-saving-passages-in-a-document.md#writing-a-note).

Under [issue #590](https://github.com/xujialiu/OpenReader/issues/590), the Player stays open or collapsed as the reader left it. With the switch on, opening a selection pauses a playing Reading. Closing the lookup Drawer resumes it. Looking up a word before Play or during an existing pause leaves the page silent. Requiring Play after each lookup would make a listener with the Player collapsed bring back the controls just to hear the rest of the sentence.

A press of Play counts even while the reader waits for sync or the first sound. With the switch on, a lookup during that wait holds the request until the Drawer closes. A reply that arrives in the meantime must leave the page silent. The reader should only have to ask for Play once.

The Reading resumes once, when the reader finishes with the selection. Looking up another word, dragging a handle, switching tabs, retrying a request, listening to a Pronunciation or [writing a Note](0093-saving-passages-in-a-document.md#writing-a-note) keeps the same pause. Declining to send a selection closes the lookup, just like dismissing it by hand.

During that pause the reader can swipe through the text above the Drawer at its opening height, even with the Player collapsed. They can select a second word several paragraphs away. When speech resumes, the page returns to the interrupted Reading and follows it. If the Reading was already paused, the page stays at the passage the reader browsed to. The selected words never choose where speech begins.

The pause still saves and syncs the Reading Position. [The newest place wins while paused](0031-your-place-follows-you-to-the-desktop-and-back.md). If the phone pauses in chapter five and receives a newer Reading Position in chapter six during lookup, closing the Drawer resumes in chapter six.

With the switch off, speech continues. The page holds the selected text in view while the result is open. On close, a page that was Following returns to the current spoken line. A reader who was Browsing stays at the passage in view.

A later Play or Pause takes precedence, including a command from headphones or the Lock Screen. Leaving the Reader, switching to another app, losing the audio output or a system audio interruption cancels any automatic restart owed by the lookup. Closing a Note after coming back cannot unexpectedly start the Reading through the phone speaker.

Playing a pronunciation temporarily pauses document speech if it is running at that moment, even when the automatic lookup-pause option is off. When the pronunciation finishes, that interrupted speech resumes. Speech that was already paused before the pronunciation remains paused: this includes speech paused by opening lookup. This temporary interruption is distinct from pausing to read a definition.

Tapping pronunciation again restarts it; closing the result or selecting another word stops it. British and American pronunciations have separate controls when supplied. Only dictionary-supplied audio is played; the app does not ask a speech provider to generate missing pronunciation.

## When a service fails

A failed request shows the failure and a retry action in the result drawer. The app does not automatically try a different service. For text translation, the owner can explicitly switch to Microsoft after configuring it. Automatic fallback was turned down because one action would otherwise send text to additional services, potentially consuming a paid allowance without a deliberate choice.

## Why these services

The default services let the owner begin without signing up for another account. English definitions have a separate source because explaining an English word in English is different from translating it into another language. Microsoft offers an alternative for an owner willing to set up an account and credentials.

Requiring credentials before the first lookup would add setup to a small reading action. Offering many services immediately would add choices before the owner knows whether the basic interaction feels right. The selected services keep those initial choices small.

## What it costs

Online lookup needs a connection and sends the selected text to the chosen service. Youdao's free access depends on how its website behaves, so changes there can interrupt lookup or translation. A service being offered does not guarantee it is currently reachable, and a failure never silently sends the selection elsewhere.

## Design confirmation

The owner confirmed the complete refined behavior and authorized implementation, including correcting a new word being mistaken for an expansion while the result drawer remains open. The service shortlist is not a claim that current live availability has been verified.
