import { createContext, useContext } from 'react';
import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';
import { INK } from './controls';
import { DRAWER_LIST } from './drawer-list';
import { TEXT } from './text-styles';

// Measured at the sheet, including when it grows without a window resize.
export const CompactSelection = createContext(false);

type SelectionAction = { action: 'Copy'; copied: boolean } | { action: 'Add note' | 'Edit note' } | { action: 'Delete' | 'Download' | 'Import'; count: number };

export function SelectionButton(props: SelectionAction & { disabled?: boolean; style?: StyleProp<ViewStyle>; onPress(): void }) {
  const compact = useContext(CompactSelection);
  const inactive = !!props.disabled || ('count' in props && props.count === 0);
  let label: string = props.action;
  if (props.action === 'Copy') label = props.copied ? 'Copied' : 'Copy selected';
  if (props.action === 'Import') label = `Import (${props.count})`;
  else if ('count' in props) label = `${props.action} selected (${props.count})`;
  const deleting = props.action === 'Delete';
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: inactive }}
    disabled={inactive} onPress={props.onPress} style={({ pressed }) => [
      styles.button, compact && styles.compact, props.style, deleting && styles.deleteButton, inactive && styles.disabled, pressed && styles.pressed,
    ]}>
    <Text style={[styles.label, deleting && styles.deleteLabel]}>{label}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  button: {
    alignItems: 'center', backgroundColor: INK.text, borderRadius: 24, marginHorizontal: DRAWER_LIST.inset,
    marginTop: 12, paddingVertical: 15,
  },
  compact: { marginTop: 0, minHeight: 44, paddingVertical: 0, justifyContent: 'center' },
  label: { ...TEXT.headline, color: INK.page, textAlign: 'center' },
  deleteButton: { backgroundColor: INK.page },
  deleteLabel: { color: INK.attention },
  disabled: { opacity: 0.35 },
  pressed: { opacity: 0.65 },
});
