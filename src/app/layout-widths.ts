/** #319/#344, ADR 0085. Controls and lists stay comfortably narrow; smaller
 * windows use their available width. The reading viewport itself is uncapped. */
export const LAYOUT_WIDTH = {
  library: 800,
  settings: 680,
  player: 600,
  drawer: 580,
} as const;

/** Room for the Reader's existing two-line title on the original short edge. */
export const LANDSCAPE_TITLE_WIDTH = 54;

/** Only the camera end of an ordinary landscape iPhone interrupts the page. */
export function documentSidePadding(insets: { left: number; right: number }, titleEdge: 'left' | 'right' | null) {
  if (titleEdge === 'left') return { paddingLeft: insets.left + LANDSCAPE_TITLE_WIDTH, paddingRight: 0 };
  if (titleEdge === 'right') return { paddingLeft: 0, paddingRight: insets.right + LANDSCAPE_TITLE_WIDTH };
  return { paddingLeft: insets.left, paddingRight: insets.right };
}
