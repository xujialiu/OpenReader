import * as Clipboard from 'expo-clipboard';
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Host, Picker, Text as SwiftText } from '@expo/ui/swift-ui';
import { pickerStyle, tag } from '@expo/ui/swift-ui/modifiers';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { SavedHighlight } from '../core/document/saved-highlight';
import type { LookupMode, TranslationService } from '../translation/settings';
import { INK, useAccent } from './controls';
import { DRAWER, Drawer, DrawerMenuRow } from './drawer';
import { Icon } from './icon';
import { NoteEditor } from './note-editor';
import { CompactSelection, SelectionButton } from './selection-button';
import { TRANSLATION_SERVICES } from './translation-screen';
import type { LookupHandle } from './use-lookup';
import { TEXT, TEXT_EMPHASIZED } from './text-styles';

/** The kinds of result, in the order the header's segments show them. */
type LookupTab = LookupMode | 'highlight';
const LOOKUP_MODES: readonly { mode: LookupTab; label: string }[] = [
  { mode: 'dictionary', label: 'Dictionary' },
  { mode: 'translation', label: 'Translate' },
  { mode: 'highlight', label: 'Highlight' },
];

export interface HighlightTab {
  onHighlight(): void;
  highlightContent: React.ReactNode;
  noteTarget?: SavedHighlight;
  writingTarget?: SavedHighlight;
  onSaveNote(id: number, text: string, createdAt: number): boolean;
}

/**
 * The result of a Word Lookup or a Text Translation, on the shared drawer
 * since #117 (ADR 0066, revising ADR 0051's own 0.46 / 0.88 view and its pan
 * handler).
 *
 * Nonmodal at the Drawer Height: the page above is neither dimmed nor locked
 * (`presentationBackgroundInteraction`), so the selection's handles in the
 * document stay reachable and a drag of them looks the new selection up. A
 * swipe down closes the drawer, and with it the lookup (`lookup.close`); the
 * down-arrow that did that is gone. Its turn among the drawers is the
 * `Drawer`'s, so a selection made while another drawer is up closes that one
 * first.
 *
 * Its header is the system's segmented control, Dictionary | Translate | Highlight,
 * centred where a title goes (the owner's Q51), in place of the switch the
 * app drew under a title. "Lookup" is what VoiceOver calls the control.
 */
export function LookupDrawer({ lookup, service, onService, onHighlight, highlightContent, noteTarget, writingTarget, onSaveNote, onScreenChange }: HighlightTab & {
  lookup: LookupHandle; service: TranslationService; onService(service: TranslationService): void;
  onScreenChange?(shown: boolean): void;
}) {
  const { selection, setWritingNote: setWriting } = lookup;
  const writing = writingTarget ?? lookup.writingNote;
  // An unconfirmed request can have isPresented=true with no sheet. Give the
  // next gesture a fresh native anchor. Once shown, keep the same sheet through
  // handle adjustments, new words, results, and its entire dismissal (#578).
  const [sheet, setSheet] = useState({ key: 0, selection, appeared: false, shown: false });
  if (selection !== sheet.selection) {
    const previous = sheet.selection;
    const retry = !sheet.shown && !writing && previous && selection &&
      (previous.session !== selection.session || (selection.selecting && !previous.selecting));
    setSheet(retry ? { key: sheet.key + 1, selection, appeared: false, shown: false }
      : { ...sheet, selection, shown: sheet.shown && !!selection });
  }
  const shown = sheet.shown && !!selection && !(selection.directNote && noteTarget);
  useLayoutEffect(() => { onScreenChange?.(shown); }, [onScreenChange, shown]);
  const tab = lookup.highlightOnly || selection?.highlight ? 'highlight' : selection?.mode ?? 'dictionary';
  const title = lookup.highlightOnly ? 'Highlight' : 'Lookup';
  const close = () => lookup.close();
  if (selection?.directNote && noteTarget) return <NoteEditor key={noteTarget.id} mark={noteTarget}
    onSave={(text, createdAt) => onSaveNote(noteTarget.id, text, createdAt)} onDismiss={close} />;
  if (!selection && !writing && !sheet.appeared) return null;
  return <LookupSheet key={sheet.key} visible={!!selection || !!writing} title={title} onClose={close}
    onScreenChange={up => setSheet(was => ({ ...was, appeared: was.appeared || up, shown: up }))}
    onGone={() => setSheet(was => ({ ...was, key: was.key + 1, appeared: false, shown: false }))}
    heading={lookup.highlightOnly ? undefined : <LookupModes mode={tab} onMode={(next) => next === 'highlight' ? onHighlight() : lookup.mode(next)} />}>
    {tab === 'highlight' ? highlightContent : selection ? <LookupResult lookup={lookup} service={service} onService={onService} /> : null}
    {selection ? <CopySelection key={JSON.stringify([selection.session, selection.location?.cfi ?? selection.text])}
      text={selection.text} disabled={!!selection.highlight?.expandingTo} showNote={tab === 'highlight'} noteTarget={noteTarget}
      onNote={() => { if (noteTarget) setWriting(noteTarget); }} /> : null}
    {writing ? <NoteEditor key={writing.id} mark={writing} onSave={(text, createdAt) => {
      const saved = onSaveNote(writing.id, text, createdAt);
      if (saved && !lookup.writingNote?.note) close();
      return saved;
    }}
      onDismiss={() => setWriting(null)} /> : null}
  </LookupSheet>;
}

/** Native events belong to one anchor. In particular, a late or repeated
 * dismissal must never close a lookup waiting behind this one (#213). */
function LookupSheet({ visible, onClose, onGone, onScreenChange, ...content }: {
  visible: boolean; title: string; heading?: ReactNode; children: ReactNode;
  onClose(): void; onGone(): void; onScreenChange(shown: boolean): void;
}) {
  const phase = useRef<'open' | 'closing' | 'gone'>('open');
  useLayoutEffect(() => {
    phase.current = 'open';
    return () => { phase.current = 'gone'; };
  }, []);
  useLayoutEffect(() => {
    if (!visible) phase.current = 'closing';
  }, [visible]);
  const close = () => {
    if (phase.current !== 'open') return;
    phase.current = 'closing';
    onClose();
  };
  return <Drawer {...content} selectionFooter visible={visible}
    onScreenChange={shown => { if (phase.current === 'open') onScreenChange(shown); }}
    onClose={close}
    onDismiss={() => {
      if (phase.current === 'gone') return;
      close();
      phase.current = 'gone';
      onGone();
    }} />;
}

function CopySelection({ text, disabled, showNote, noteTarget, onNote }: {
  text: string; disabled: boolean; showNote: boolean; noteTarget?: SavedHighlight; onNote(): void;
}) {
  const [feedback, setFeedback] = useState<'copied' | 'error' | null>(null);
  useEffect(() => {
    if (feedback !== 'copied') return;
    const timer = setTimeout(() => setFeedback(null), 1500);
    return () => clearTimeout(timer);
  }, [feedback]);
  const copy = async () => {
    try { setFeedback(await Clipboard.setStringAsync(text) ? 'copied' : 'error'); }
    catch { setFeedback('error'); }
  };
  return <>
    {feedback === 'error' ? <Text style={styles.error}>Could not copy. Try again.</Text> : null}
    {showNote ? <View style={styles.actions}>
      <View style={styles.column}><SelectionButton action="Copy" copied={feedback === 'copied'} disabled={disabled} onPress={copy} style={styles.paired} /></View>
      <View style={styles.column}><SelectionButton action={noteTarget?.note ? 'Edit note' : 'Add note'} disabled={!noteTarget} onPress={onNote} style={styles.paired} /></View>
    </View> : <SelectionButton action="Copy" copied={feedback === 'copied'} disabled={disabled} onPress={copy} />}
  </>;
}

/** The phone's own segmented control, as wide as the header leaves it. */
function LookupModes({ mode, onMode }: { mode: LookupTab; onMode(mode: LookupTab): void }) {
  return (
    <Host matchContents={{ vertical: true }} style={styles.modes}>
      <Picker label="Lookup" selection={mode} onSelectionChange={(next) => onMode(next as LookupTab)}
        modifiers={[pickerStyle('segmented')]}>
        {LOOKUP_MODES.map((one) => <SwiftText key={one.mode} modifiers={[tag(one.mode)]}>{one.label}</SwiftText>)}
      </Picker>
    </Host>
  );
}

function LookupResult({ lookup, service, onService }: {
  lookup: LookupHandle; service: TranslationService; onService(service: TranslationService): void;
}) {
  const accent = useAccent();
  const action = [styles.action, { color: accent.reading }];
  const [copyState, setCopyState] = useState<{
    result: NonNullable<LookupHandle['result']>; feedback?: 'copied' | 'error';
  } | null>(null);
  if (copyState && copyState.result !== lookup.result) setCopyState(null);
  const compact = useContext(CompactSelection);
  const selection = lookup.selection;
  if (!selection) return null;
  const copy = async () => {
    if (!lookup.result) return;
    const attempt = { result: lookup.result };
    setCopyState(attempt);
    let copied = false;
    try { copied = await Clipboard.setStringAsync(attempt.result.text); }
    catch { /* A rejected write and an unsuccessful write both offer another attempt. */ }
    // A late completion belongs only to this result and this press (#835).
    setCopyState(current => current === attempt ? { ...attempt, feedback: copied ? 'copied' : 'error' } : current);
  };
  const menu = selection.mode === 'translation' ? <DrawerMenuRow label="Service" choices={TRANSLATION_SERVICES} chosen={service}
    onChoose={(next) => {
      if (next === service) return;
      lookup.cancelRequest();
      setCopyState(null);
      onService(next);
    }} /> : null;
  return <View testID="lookup-drawer" style={styles.drawer}>
    {!compact && menu}
    <ScrollView style={styles.scroll} keyboardShouldPersistTaps="handled">
      {compact && menu}
      <View style={styles.body}>
        <Text style={styles.word} numberOfLines={selection.mode === 'dictionary' ? 3 : 2}>{selection.text}</Text>
        {lookup.result?.phonetic ? <Text style={styles.phonetic}>{lookup.result.phonetic}</Text> : null}
        {lookup.result?.pronunciations.length ? <View style={styles.audioRow}>
          {lookup.result.pronunciations.map((audio) => <Pressable key={audio.url} accessibilityRole="button" accessibilityLabel={`Play ${audio.label} pronunciation`}
            onPress={() => lookup.pronounce(audio.url)} style={styles.audio}>
            <Icon name="play" color={accent.reading} size={18} /><Text style={action}>{audio.label}</Text>
          </Pressable>)}
          {lookup.pronouncing ? <ActivityIndicator color={accent.reading} size="small" accessibilityLabel="Playing pronunciation" /> : null}
        </View> : null}
        {lookup.loading || selection.selecting ? <ActivityIndicator style={styles.loading} color={accent.reading} accessibilityLabel="Looking up selection" /> : null}
        {lookup.error ? <View><Text style={styles.error}>{lookup.error}</Text><Pressable accessibilityRole="button" onPress={lookup.retry} style={styles.retry}><Text style={action}>Retry</Text></Pressable></View> : null}
        {lookup.result ? <>
          <Text selectable style={styles.definition}>{lookup.result.text}</Text>
          <View style={styles.footer}><Text style={styles.source}>{lookup.result.source}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Copy result" onPress={() => { void copy(); }} style={styles.copy}>
              <Text style={action}>{copyState?.feedback === 'copied' ? 'Copied' : 'Copy result'}</Text>
            </Pressable>
          </View>
        </> : null}
        {lookup.audioError ? <Text style={styles.error}>{lookup.audioError}</Text> : null}
        {copyState?.feedback === 'error' ? <Text style={styles.error}>Could not copy. Try again.</Text> : null}
      </View>
    </ScrollView>
  </View>;
}
const styles = StyleSheet.create({
  actions: { flexDirection: 'row', gap: 10, marginHorizontal: DRAWER.row.inset },
  column: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  paired: { flexGrow: 1, marginHorizontal: 0, justifyContent: 'center' },
  drawer: { flex: 1 },
  modes: { alignSelf: 'stretch' },
  scroll: { flex: 1 },
  // Set in as far as a row's words, so the result lines up with the Service row above it.
  body: { paddingLeft: DRAWER.row.textInset, paddingRight: DRAWER.row.inset, paddingTop: 8, paddingBottom: 16, gap: 12 },
  // Until it follows Appearance (#98).
  word: { ...TEXT_EMPHASIZED.title2, color: INK.text },
  definition: { ...TEXT.body, color: INK.text },
  phonetic: { ...TEXT.subhead, color: INK.quiet }, source: { ...TEXT.footnote, color: INK.quiet },
  action: { ...TEXT.body },
  error: { ...TEXT.subhead, color: INK.attention },
  audioRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 20 }, audio: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  footer: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' },
  retry: { alignSelf: 'flex-start', paddingVertical: 12 }, copy: { padding: 12 }, loading: { paddingVertical: 18 },
});
