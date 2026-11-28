import { useState } from 'react';
import { StyleSheet, Text, View, type LayoutRectangle } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { HIGHLIGHT_PALETTE, NOTE_FOLD, type SavedHighlight } from '../core/document/saved-highlight';
import { INK } from './controls';
import { useDrawerColours } from './drawer';
import { TEXT } from './text-styles';

/** Fold the coloured text itself, including when its last line is shorter than the row. */
export function HighlightExcerpt({ mark }: { mark: Pick<SavedHighlight, 'text' | 'colour' | 'note'> }) {
  const { page } = useDrawerColours();
  const [line, setLine] = useState<LayoutRectangle>();
  const colour = HIGHLIGHT_PALETTE[mark.colour];
  const words = <Text style={{ backgroundColor: colour + '66' }}>{mark.text}</Text>;
  if (!mark.note) return <Text style={styles.words}>{words}</Text>;

  const size = line ? Math.min(NOTE_FOLD.maxSize, line.height * NOTE_FOLD.lineHeightFraction, line.width) : 0;
  return <View style={styles.wrap}>
    <Text style={styles.words} onTextLayout={({ nativeEvent }) => setLine(nativeEvent.lines.findLast(l => l.width > 0 && l.height > 0))}>
      {words}
    </Text>
    {line && size > 0 ? <Svg width={size} height={size} viewBox="0 0 1 1" pointerEvents="none" accessible={false}
      style={{ position: 'absolute', left: line.x + line.width - size, top: line.y }}>
      <Path d="M0 0H1V1Z" fill={page} />
      <Path d="M0 0V1H1Z" fill={colour} />
    </Svg> : null}
  </View>;
}

const styles = StyleSheet.create({
  wrap: { flexShrink: 1 },
  words: { ...TEXT.body, color: INK.text, flexShrink: 1 },
});
