import { useRef, useState, useSyncExternalStore } from 'react';
import { INK } from './controls';
import { Drawer, DrawerList, DrawerRow, DrawerRowText } from './drawer';
import { Icon } from './icon';
import { currentChoice, subscribeToChoices } from './markdown-choice';
import { SelectionButton } from './selection-button';

export function MarkdownSelection() {
  const choice = useSyncExternalStore(subscribeToChoices, currentChoice);
  return choice ? <Selection key={choice.id} {...choice} /> : null;
}

function Selection({ paths, finish }: { paths: readonly string[]; finish(paths: string[]): void }) {
  const [visible, show] = useState(true);
  const [chosen, select] = useState<Set<string>>(new Set());
  const answer = useRef<string[]>([]);
  const all = chosen.size === paths.length;
  const toggle = (path: string) => select(previous => {
    const updated = new Set(previous);
    if (updated.has(path)) updated.delete(path);
    else updated.add(path);
    return updated;
  });
  return <Drawer visible={visible} title="Markdown" selectionFooter
    leadingAction={{ label: all ? 'Deselect all' : 'Select all', onPress: () => select(new Set(all ? [] : paths)) }}
    action={{ label: 'Cancel', onPress: () => show(false) }}
    onClose={() => show(false)} onDismiss={() => finish(answer.current)}>
    <DrawerList data={paths} keyExtractor={item => item} extraData={chosen} renderItem={({ item }) => {
      const checked = chosen.has(item);
      return <DrawerRow accessibilityRole="checkbox" accessibilityState={{ checked }} accessibilityLabel={item}
        accessory={checked ? <Icon name="check" size={20} color={INK.text} /> : undefined} onPress={() => toggle(item)}>
        <DrawerRowText emphasized={checked}>{item}</DrawerRowText>
      </DrawerRow>;
    }} />
    <SelectionButton action="Import" count={chosen.size} onPress={() => {
      answer.current = paths.filter(path => chosen.has(path));
      show(false);
    }} />
  </Drawer>;
}
