import { BottomSheet, Group, Host, RNHostView } from '@expo/ui/swift-ui';
import { interactiveDismissDisabled, presentationBackground, presentationDetents, presentationDragIndicator } from '@expo/ui/swift-ui/modifiers';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, type TextInputInstance, useWindowDimensions, View } from 'react-native';
import { revealNoteCaret } from '../../modules/open-reader-window';
import { HIGHLIGHT_PALETTE, type SavedHighlight } from '../core/document/saved-highlight';
import { INK } from './controls';
import { DRAWER, useDrawerColours } from './drawer';
import { Icon } from './icon';
import { TEXT } from './text-styles';

export function NoteEditor({ mark, onSave, onDismiss }: {
  mark: SavedHighlight; onSave(text: string, createdAt: number): boolean; onDismiss(): void;
}) {
  const { scheme } = useDrawerColours();
  const [presented, setPresented] = useState(true);
  // The anchor lives inside the lookup sheet. Keep the writing visible until
  // the native dismissal finishes, including the last word committed by an IME.
  return <Host style={styles.anchor} colorScheme={scheme}>
    <BottomSheet isPresented={presented} onIsPresentedChange={setPresented} onDismiss={onDismiss}>
      <Group modifiers={[presentationDetents(['large']), presentationDragIndicator('hidden'),
        interactiveDismissDisabled(true), presentationBackground(scheme === 'dark' ? '#161618' : '#ffffff')]}>
        <RNHostView><NoteForm mark={mark} onSave={(text, createdAt) => {
          if (onSave(text, createdAt)) setPresented(false);
        }} /></RNHostView>
      </Group>
    </BottomSheet>
  </Host>;
}

const EXCERPT_LINES = 3;

function NoteForm({ mark, onSave }: { mark: SavedHighlight; onSave(text: string, createdAt: number): void }) {
  const { scheme } = useDrawerColours();
  const { fontScale } = useWindowDimensions();
  const [height, setHeight] = useState(0);
  // The sheet's usable height changes with the keyboard as well as rotation.
  // Budget a Body line at its 22-point default pitch (text-styles.ts).
  const line = Math.ceil(22 * fontScale);
  const heading = DRAWER.header.top + Math.max(line, DRAWER.button.size);
  const passage = styles.quote.marginTop + 2 * styles.quote.paddingVertical + EXCERPT_LINES * line;
  const draft = styles.input.paddingTop + line + styles.input.paddingBottom;
  const short = height > 0 && height < heading + passage + styles.input.marginTop + draft;
  const [createdAt] = useState(() => mark.noteCreatedAt ?? Date.now());
  const text = useRef(mark.note ?? '');
  const field = useRef<TextInputInstance>(null);
  const fieldSize = useRef<{ width: number; height: number } | null>(null);
  const browsingDraft = useRef(false);
  const selection = useRef<{ start: number; end: number } | null>(null);
  const finishing = useRef(false);
  const time = new Date(createdAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const done = () => {
    if (field.current?.isFocused()) {
      // End composition before saving so the last word entered with an IME is included.
      finishing.current = true;
      field.current.blur();
    } else {
      onSave(text.current, createdAt);
    }
  };
  return <View style={[styles.editor, short && styles.short]} onLayout={event => setHeight(event.nativeEvent.layout.height)}>
    <ScrollView style={short ? styles.column : styles.context} keyboardShouldPersistTaps="handled">
      <View style={[styles.header, !short && styles.roomForDone]}>
        <Text accessibilityRole="header" style={styles.title}>Note <Text style={styles.time}>{time}</Text></Text>
      </View>
      <View style={[styles.quote, short && styles.shortQuote, { borderLeftColor: HIGHLIGHT_PALETTE[mark.colour] + '88' }]}>
        <Text style={styles.excerpt} numberOfLines={EXCERPT_LINES}>{mark.text}</Text>
      </View>
    </ScrollView>
    <Pressable accessibilityRole="button" accessibilityLabel="Done" onPress={done}
      style={({ pressed }) => [styles.done, { backgroundColor: scheme === 'dark' ? '#fff' : '#171719', opacity: pressed ? 0.65 : 1 }]}>
      <Icon name="check" size={30} color={scheme === 'dark' ? '#111' : '#fff'} strokeWidth={2.1} />
    </Pressable>
    <TextInput ref={field} accessibilityLabel="Note text" placeholder="Add a note..." placeholderTextColor={INK.searchPrompt}
      defaultValue={mark.note ?? ''} multiline autoFocus keyboardAppearance={scheme}
      style={[styles.input, short ? styles.shortInput : { minHeight: draft }]}
      onLayout={({ nativeEvent: { layout } }) => {
        const previous = fieldSize.current;
        fieldSize.current = layout;
        if (previous && (previous.width !== layout.width || previous.height !== layout.height)
            && !browsingDraft.current && field.current?.isFocused()) {
          revealNoteCaret(field.current);
        }
      }}
      onScroll={({ nativeEvent }) => {
        // RN sets this to false for a user's drag or deceleration. Later
        // programmatic scrolling during reflow must not take over that scroll.
        if (nativeEvent.responderIgnoreScroll === false) browsingDraft.current = true;
      }}
      onFocus={() => { browsingDraft.current = false; }}
      onSelectionChange={({ nativeEvent }) => {
        const next = nativeEvent.selection;
        if (next.start !== selection.current?.start || next.end !== selection.current?.end) browsingDraft.current = false;
        selection.current = next;
      }}
      onChangeText={(value) => { text.current = value; browsingDraft.current = false; }}
      onEndEditing={({ nativeEvent }) => {
        text.current = nativeEvent.text;
        if (finishing.current) {
          finishing.current = false;
          onSave(nativeEvent.text, createdAt);
        }
      }} />
  </View>;
}

const styles = StyleSheet.create({
  anchor: { position: 'absolute', bottom: 0, right: 0, width: 1, height: 1 },
  editor: { flex: 1, paddingHorizontal: DRAWER.button.side, paddingTop: DRAWER.header.top },
  short: { flexDirection: 'row', paddingRight: DRAWER.button.side + DRAWER.button.size + 12 },
  column: { flex: 1 },
  context: { flexGrow: 0, flexShrink: 1 },
  header: { minHeight: DRAWER.button.size, justifyContent: 'center' },
  roomForDone: { marginRight: DRAWER.button.size + 12 },
  title: { ...TEXT.headline, color: INK.text, flexShrink: 1, marginLeft: 10 },
  time: { color: INK.quiet },
  done: {
    position: 'absolute', top: DRAWER.header.top, right: DRAWER.button.side,
    width: DRAWER.button.size, height: DRAWER.button.size, borderRadius: DRAWER.button.size / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  quote: { marginTop: 30, borderLeftWidth: 4, paddingLeft: 10, paddingVertical: 4 },
  shortQuote: { marginTop: 8 },
  excerpt: { ...TEXT.body, fontFamily: 'Georgia', color: INK.quiet },
  input: { ...TEXT.body, flex: 1, textAlignVertical: 'top', color: INK.text, marginTop: 10, paddingHorizontal: 14, paddingTop: 2, paddingBottom: 16 },
  shortInput: { marginTop: 0, paddingBottom: 2 },
});
