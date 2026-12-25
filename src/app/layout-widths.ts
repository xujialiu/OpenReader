/** #319/#344, ADR 0085. Controls and lists stay comfortably narrow; smaller
 * windows use their available width. The reading viewport itself is uncapped. */
export const LAYOUT_WIDTH = {
  library: 800,
  settings: 680,
  player: 600,
  drawer: 580,
} as const;

/** Only the camera end of an ordinary landscape iPhone interrupts the page. */
export function documentSidePadding(insets: { left: number; right: number }, cameraEdge: 'left' | 'right' | null) {
  if (cameraEdge === 'left') return { paddingLeft: insets.left, paddingRight: 0 };
  if (cameraEdge === 'right') return { paddingLeft: 0, paddingRight: insets.right };
  return { paddingLeft: insets.left, paddingRight: insets.right };
}
