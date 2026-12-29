/**
 * **General**: what is true of the whole app (ADR 0019).
 *
 * Two things are. The **theme** (ADR 0022) — light, dark, or whatever the phone
 * is doing — which belongs here rather than in the Appearance sheet because
 * those are two different questions: Appearance is how the text on the page is
 * set — the owner's size and alignment, and a font that starts on the book's
 * own — while the theme is what the whole app looks like in the room the owner
 * is sitting in, and it reaches the Library and these Settings screens as much
 * as it reaches the page.
 *
 * And whether an Utterance's brackets are spoken with it (ADR 0028, and #25
 * for wherever they stand), which is app-wide for the same reason: it is true
 * of every Voice and every Document, so it is not a property of the book being
 * read. So are the two pauses (#60, ADR 0047), which the desktop plugin also
 * keeps as one pair for every voice, and the **Line Position** (#71, ADR 0050):
 * how far down the page the line being spoken is held is a matter of the
 * owner's eyes, the same in every book.
 *
 * What is still not here is the text size. That is in Appearance, over the book,
 * because it is judged by looking at the book while it changes.
 *
 * What it is not is the reading speed. That is app-wide and it is already a
 * control in the player, where the effect of changing it can be heard as it is
 * changed — moving it here would mean leaving the book to adjust the voice
 * reading it.
 *
 * The **Drawer Height** (#117, ADR 0066) is the second row of the theme's
 * card: like the theme, it is how the app around the page looks, the same for
 * every drawer and every book.
 *
 * ## Why the theme's card has no header
 *
 * Its first row is called `Theme`, and a header saying `Theme` over it said the
 * same word twice (#48). It was never going to say `Appearance`: CONTEXT.md
 * gives that word to how a *document's* text is set, and a header using it for
 * the app's own light and dark would put two meanings on one term in the one
 * file whose job is to stop exactly that.
 */

import { useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import { isIOSAppOnMac } from '../../modules/open-reader-window';
import { DEFAULT_BRACKET_PAIRS, validateBracketPairs } from '../core/speech-text';
import { Footnote, SettingsGroup, SettingsPage, SwitchRow, TextRow, useAccent, ValueRow, type Choice } from './controls';
import { useShell } from './routes';
import { TEXT } from './text-styles';
import { DRAWER_HEIGHTS, LINE_POSITIONS, PARAGRAPH_PAUSES_MS, SCROLLING_LABELS, SCROLLINGS, SENTENCE_PAUSES_MS, THEME_LABELS, THEME_SETTINGS, type Scrolling, type ThemeSetting } from './settings';

/**
 * The Theme menu (#33), in `THEME_SETTINGS`' order, each with the system's own
 * symbol: the half-filled circle is what iOS itself draws for "whatever the
 * device is doing".
 */
const THEME_CHOICES: readonly Choice<ThemeSetting>[] = THEME_SETTINGS.map((value) => ({
  value,
  label: THEME_LABELS[value],
  icon: ({ light: 'sun.max', dark: 'moon', system: 'circle.lefthalf.filled' } as const)[value],
}));

/** A pause menu: the number and its unit, as the desktop plugin shows it, and no symbol (`Choice`). */
const pauseChoices = (offered: readonly number[]): readonly Choice<number>[] =>
  offered.map((value) => ({ value, label: `${value} ms` }));
const SENTENCE_PAUSE_CHOICES = pauseChoices(SENTENCE_PAUSES_MS);
const PARAGRAPH_PAUSE_CHOICES = pauseChoices(PARAGRAPH_PAUSES_MS);

/** The Scrolling menu (#71): the two ways, by name and with no symbol, like the pauses. */
const SCROLLING_CHOICES: readonly Choice<Scrolling>[] = SCROLLINGS.map((value) => ({ value, label: SCROLLING_LABELS[value] }));

/** The Line Position menu (#71): the percentage alone, as the row's value shows it. */
const LINE_POSITION_CHOICES: readonly Choice<number>[] = LINE_POSITIONS.map((value) => ({ value, label: `${value}%` }));

/** The Drawer Height menu (#117): the percentage alone, as Line position's are. */
const DRAWER_HEIGHT_CHOICES: readonly Choice<number>[] = DRAWER_HEIGHTS.map((value) => ({ value, label: `${value}%` }));

/**
 * What a refused list of bracket pairs is called, in the owner's words.
 *
 * `validateBracketPairs` reports which entry is wrong and why; this turns that
 * into the sentence, and names the entry, because "invalid" without saying
 * which one leaves the owner to re-read their own typing looking for it.
 */
function bracketProblem(value: string): string | null {
  const checked = validateBracketPairs(value);
  if (checked.ok) return null;
  if (checked.reason === 'empty') return 'Enter at least one pair, separated by spaces.';
  if (checked.reason === 'duplicate') return `“${checked.entry}” is entered twice. Each pair goes in once.`;
  return `“${checked.entry}” is not a pair. Each one is two different punctuation marks, like <> or 【】.`;
}

export function GeneralScreen() {
  const { settings, setSettings } = useShell();
  const accent = useAccent();
  const [triedToEnable, setTriedToEnable] = useState(false);
  const problem = triedToEnable && !settings.stripBrackets ? bracketProblem(settings.bracketPairs) : null;

  /**
   * Switching it **on** is what checks the list, which is the whole of the
   * interlock: the field is frozen while it is on, so the only way to a new list
   * is off, edit, on — and that last step is the one place a check can happen
   * once rather than on every keystroke. A refusal leaves the setting off with
   * the owner's typing still in the field, because replacing it would discard an
   * edit in the middle of being made.
   */
  const strip = (on: boolean) => {
    setTriedToEnable(on);
    // The last text event and the switch can arrive before the next render (#958).
    setSettings((was) => on && bracketProblem(was.bracketPairs) ? was : { ...was, stripBrackets: on });
  };

  return (
    <SettingsPage>
      <SettingsGroup>
        <ValueRow label="Theme" choices={THEME_CHOICES} chosen={settings.theme}
          onChoose={(theme) => setSettings((was) => ({ ...was, theme }))} />
        <ValueRow label="Drawer height" choices={DRAWER_HEIGHT_CHOICES} chosen={settings.drawerHeight}
          onChoose={(drawerHeight) => setSettings((was) => ({ ...was, drawerHeight }))} />
      </SettingsGroup>

      <SettingsGroup title="EPUB and PDF sharing">
        <SwitchRow label="Include highlights and notes" value={settings.shareHighlights}
          onChange={(shareHighlights) => setSettings((was) => ({ ...was, shareHighlights }))} />
      </SettingsGroup>

      <SettingsGroup title="Reading position">
        {!isIOSAppOnMac && <SwitchRow label="Double-tap to choose a sentence" value={settings.doubleTapToChooseSentence}
          onChange={(doubleTapToChooseSentence) => setSettings((was) => ({ ...was, doubleTapToChooseSentence }))} />}
        <SwitchRow label="Save position while paused" value={settings.savePositionWhilePaused}
          note="Applies to sentence taps and the sentence and paragraph buttons."
          onChange={(savePositionWhilePaused) => setSettings((was) => ({ ...was, savePositionWhilePaused }))} />
      </SettingsGroup>

      {/* The pauses have a card of their own, above the brackets' and under the
          header both share, because the sentence under the brackets' card is
          not true of them: a pause is added as the reading plays, so a
          downloaded chapter takes a new one at once (#60). */}
      <SettingsGroup title="Reading aloud">
        <ValueRow label="Pause between sentences" choices={SENTENCE_PAUSE_CHOICES} chosen={settings.pauses.sentenceMs}
          onChoose={(sentenceMs) => setSettings((was) => ({ ...was, pauses: { ...was.pauses, sentenceMs } }))} />
        <ValueRow label="Pause between paragraphs" choices={PARAGRAPH_PAUSE_CHOICES} chosen={settings.pauses.paragraphMs}
          onChoose={(paragraphMs) => setSettings((was) => ({ ...was, pauses: { ...was.pauses, paragraphMs } }))} />
        <SwitchRow label="Pause when selecting text" value={settings.lookup.pauseReading}
          onChange={(pauseReading) => setSettings((was) => ({ ...was, lookup: { ...was.lookup, pauseReading } }))} />
      </SettingsGroup>

      {/* How the page follows the reading (#71) has a card of its own, under the
          pauses and the same header: the page moves only while the reading is
          heard, so it belongs to reading aloud, but it is about where the eye is
          and not about the sound, and the brackets' sentence below is not true of
          it. No header of its own and no footnote: the rows' names and their
          values are the whole of it. How the page moves comes first, and where
          it holds the line second. */}
      <SettingsGroup>
        <ValueRow label="Scrolling" choices={SCROLLING_CHOICES} chosen={settings.following.scrolling}
          onChoose={(scrolling) => setSettings((was) => ({ ...was, following: { ...was.following, scrolling } }))} />
        <ValueRow label="Line position" choices={LINE_POSITION_CHOICES} chosen={settings.following.linePosition}
          onChoose={(linePosition) => setSettings((was) => ({ ...was, following: { ...was.following, linePosition } }))} />
      </SettingsGroup>

      {/* A refused list is said under the card, in place rather than in a box
          that interrupts: a mistyped bracket is a small mistake and does not
          deserve a bigger interruption than the mistake itself. The way out is
          offered next to it, because an owner who cannot see what is wrong with
          their list needs somewhere to go. The sentence about downloaded
          chapters stays under the card whatever the switch says: nothing else on
          any screen shows it (design 0041). It says what a change does (#135):
          a downloaded sentence whose Speech Text it alters stops counting as
          saved and is read online until its chapter is downloaded again, and
          switching back makes its saved audio count again (ADR 0028). */}
      <SettingsGroup
        footer={<>
          {problem ? <Footnote attention>{problem}</Footnote> : null}
          {problem ? <Pressable accessibilityRole="button" onPress={() => {
            setTriedToEnable(false);
            setSettings((was) => ({ ...was, bracketPairs: DEFAULT_BRACKET_PAIRS, stripBrackets: true }));
          }}><Text style={[styles.link, { color: accent.reading }]}>Use {DEFAULT_BRACKET_PAIRS} instead</Text></Pressable> : null}
          <Footnote>Downloaded sentences this changes are read online until their chapters are downloaded again; switching back plays their saved audio again.</Footnote>
        </>}
      >
        <SwitchRow label="Remove enclosing brackets when reading" value={settings.stripBrackets} onChange={strip}
          note={settings.stripBrackets ? 'Turn off to edit.' : undefined} />
        {/* Set in the interface font rather than the document's: these are
            characters being listed, not text being read. */}
        <TextRow
          label="Bracket pairs"
          value={settings.bracketPairs}
          editable={!settings.stripBrackets}
          onChangeText={(bracketPairs) => {
            setTriedToEnable(false);
            setSettings((was) => was.stripBrackets ? was : { ...was, bracketPairs });
          }}
          placeholder={DEFAULT_BRACKET_PAIRS}
        />
      </SettingsGroup>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  link: { ...TEXT.footnote, paddingVertical: 6 },
});
