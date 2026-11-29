import { BottomSheet, Group, Host, RNHostView } from '@expo/ui/swift-ui';
import { interactiveDismissDisabled, presentationBackground, presentationDetents, presentationDragIndicator } from '@expo/ui/swift-ui/modifiers';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, type TextInputInstance, View } from 'react-native';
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

function NoteForm({ mark, onSave }: { mark: SavedHighlight; onSave(text: string, createdAt: number): void }) {
  const { scheme } = useDrawerColours();
  const [createdAt] = useState(() => mark.noteCreatedAt ?? Date.now());
  const text = useRef(mark.note ?? '');
  const field = useRef<TextInputInstance>(null);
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
  return <View style={styles.editor}>
    <View style={styles.header}>
      <Text accessibilityRole="header" style={styles.title}>Note <Text style={styles.time}>{time}</Text></Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Done" onPress={done}
        style={({ pressed }) => [styles.done, { backgroundColor: scheme === 'dark' ? '#fff' : '#171719', opacity: pressed ? 0.65 : 1 }]}>
        <Icon name="check" size={30} color={scheme === 'dark' ? '#111' : '#fff'} strokeWidth={2.1} />
      </Pressable>
    </View>
    <View style={[styles.quote, { borderLeftColor: HIGHLIGHT_PALETTE[mark.colour] + '88' }]}>
      <Text style={styles.excerpt} numberOfLines={3}>{mark.text}</Text>
    </View>
    <TextInput ref={field} accessibilityLabel="Note text" placeholder="Add a note..." placeholderTextColor={INK.searchPrompt}
      defaultValue={mark.note ?? ''} multiline autoFocus keyboardAppearance={scheme} style={styles.input}
      onChangeText={(value) => { text.current = value; }} onEndEditing={({ nativeEvent }) => {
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
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  title: { ...TEXT.headline, color: INK.text, flexShrink: 1, marginLeft: 10 },
  time: { color: INK.quiet },
  done: { width: DRAWER.button.size, height: DRAWER.button.size, borderRadius: DRAWER.button.size / 2, alignItems: 'center', justifyContent: 'center' },
  quote: { marginTop: 30, borderLeftWidth: 4, paddingLeft: 10, paddingVertical: 4 },
  excerpt: { ...TEXT.body, fontFamily: 'Georgia', color: INK.quiet },
  input: { ...TEXT.body, flex: 1, textAlignVertical: 'top', color: INK.text, marginTop: 10, paddingHorizontal: 14, paddingTop: 2, paddingBottom: 16 },
});
