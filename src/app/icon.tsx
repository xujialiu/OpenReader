import type { ColorValue } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

// One stroke weight and coordinate system. Transport follows Zotero-TTS's
// single/double chevrons and outlined play/pause, without font-dependent glyphs.
const paths = {
  play: 'M7 4.5 20 12 7 19.5Z',
  pause: 'M6 5h4v14H6z M14 5h4v14h-4z',
  previous: 'm15 6-6 6 6 6',
  next: 'm9 6 6 6-6 6',
  previousParagraph: 'm12 6-6 6 6 6 M19 6l-6 6 6 6',
  nextParagraph: 'm5 6 6 6-6 6 M12 6l6 6-6 6',
  down: 'm6 9 6 6 6-6',
  plus: 'M12 5v14 M5 12h14',
  search: 'M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  close: 'm6 6 12 12 M18 6 6 18',
  folder: 'M3 7V5h7l2 3h9v12H3V7Z',
  minus: 'M5 12h14',
  download: 'M12 3v12 m-5-5 5 5 5-5 M4 16v5h16v-5',
  copy: 'M8 6V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1h-2 M5 8h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z',
  rename: 'M4 9h7.5 M4 15h5.5 M17.5 5.5v13 M15 5.5h5 M15 18.5h5',
  more: '',
  speaker: 'M3 9h4l5-4v14l-5-4H3z M16 8a6 6 0 0 1 0 8 M19 5a10 10 0 0 1 0 14',
  contents: 'M9 6h11 M9 12h11 M9 18h11',
  settings: 'M4 6h8 M16 6h4 M4 12h3 M11 12h9 M4 18h9 M17 18h3 M12 3v6 M7 9v6 M17 15v6',
  book: 'M12 6c-3-2-6-2-9-1v14c3-1 6-1 9 1 3-2 6-2 9-1V5c-3-1-6-1-9 1v14',
  // A large A beside a small a, on one baseline. Drawn rather than set in
  // type: at 24 units the letters keep their proportions to each other at
  // every size, and nothing here can wrap.
  appearance: 'M2 18.2h3.3 M9.1 18.2h3.7 M3.5 18 7.1 5.8h.6l3.7 12.2 M5.1 13.5h4.7 M14.5 11.2q1.2-1.4 3.2-1.4 2.9 0 2.9 2.9v5.4l1 .1 M20.5 13.4c-3.6-.6-6.4.6-6.4 2.7 0 1.4 1.1 2.2 2.5 2.2q2.6 0 3.9-2.4',
  // The shoulder narrows to a broad, obliquely cut nib.
  highlights: 'M7.4 11.9 16.5 2.8q.8-.8 1.6 0l3.2 3.2q.8.8 0 1.6l-9.1 9.1z M7.4 11.9l-.5 2.8-2.6 2.8 4.7 1.5 1.2-1.4 2-.9 M2.5 21.2h9',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 11v6 M14 11v6',
  // An arrow rising out of an open box: the phone's own share mark
  // (`square.and.arrow.up`), redrawn in this set's stroke.
  share: 'M12 3v11 M8 7l4-4 4 4 M9 10H7a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-2',
  // Two chevrons, one up one down: what iOS puts on a row that opens a menu.
  menu: 'm8 10 4-4 4 4 M8 14l4 4 4-4',
  check: 'm5 12 4 4L19 6',
  // The Tap Lock (#325): a padlock, shut, and open with its shackle swung up
  // off the body's right side. The app's own drawing, in this set's stroke.
  lock: 'M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Z M8 11V7a4 4 0 0 1 8 0v4',
  unlock: 'M6 11h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1Z M8 11V7a4 4 0 0 1 7.76-1.37',
  // The Sleep Timer (#326): a crescent moon, the phone's own sign for a
  // sleep timer, redrawn in this set's stroke.
  moon: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z',
  // A beetle seen from above, for the reader's Debug row (#305): head, a
  // body split down its back, three legs a side and two feelers. The app's
  // own drawing, in this set's stroke.
  bug: 'M9.5 9V7.5a2.5 2.5 0 0 1 5 0V9 M8 9h8a1 1 0 0 1 1 1v4a5 5 0 0 1-10 0v-4a1 1 0 0 1 1-1Z M12 12v7 M7 12H3.5 M17 12h3.5 M7.5 16.5 4.5 19 M16.5 16.5l3 2.5 M7.4 9.6 4.5 7 M16.6 9.6 19.5 7 M10.5 5.3 9 3.5 M13.5 5.3 15 3.5',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  eyeOff: 'm3 3 18 18 M10.6 5.1 12 5c6.5 0 10 7 10 7a20 20 0 0 1-3 3.8 M6.2 6.2A22 22 0 0 0 2 12s3.5 7 10 7c1.7 0 3.3-.5 4.6-1.2 M9.9 9.9a3 3 0 0 0 4.2 4.2',
} as const;
export type IconName = keyof typeof paths;
/** `strokeWidth` is in the icon's own 24 units; the speed drawer's minus and plus are drawn heavier (#48). */
export function Icon({ name, color, size = 24, strokeWidth = 1.7 }: { name: IconName; color: ColorValue; size?: number; strokeWidth?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={strokeWidth}
      strokeLinecap="round" strokeLinejoin="round" accessible={false}>
      <Path d={paths[name]} />
      {name === 'contents' ? [6, 12, 18].map((y) => <Circle key={y} cx={4} cy={y} r={1} fill={color} stroke="none" />) : null}
      {/* Three dots with a radius of their own. They used to be zero-length
          segments whose only width was the stroke, which made them 1.7 across
          inside a 22-point icon and the control read as faint rather than as
          three dots. */}
      {name === 'more' ? [5, 12, 19].map((x) => <Circle key={x} cx={x} cy={12} r={1.6} fill={color} stroke="none" />) : null}
    </Svg>
  );
}
