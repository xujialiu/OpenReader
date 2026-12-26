import type { ReactTestInstance } from 'react-test-renderer';

/**
 * Replay horizontal layout on the mounted host tree before React's inset
 * event. Only SafeAreaView receives the native edges during this pass.
 * The column is centered and capped. Native timing is checked separately.
 */
export function columnFrame(content: ReactTestInstance, width: number, left: number, right: number) {
  let x = 0;
  let cap = Infinity;
  for (let host: ReactTestInstance | null = content; host; host = host.parent) {
    if (typeof host.type !== 'string') continue;
    const style = Object.assign({}, ...[host.props.style].flat(Infinity));
    const edges = String(host.type) === 'SafeAreaView' ? host.props.edges : [];
    const start = (style.paddingLeft ?? 0) + (style.marginLeft ?? 0) + (edges.includes('left') ? left : 0);
    const end = (style.paddingRight ?? 0) + (style.marginRight ?? 0) + (edges.includes('right') ? right : 0);
    x += start;
    width -= start + end;
    cap = Math.min(cap, style.maxWidth ?? Infinity);
  }
  const column = Math.min(width, cap);
  return { x: x + (width - column) / 2, width: column };
}
