import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const checkout = fileURLToPath(new URL('../../', import.meta.url)).replaceAll('\\', '/');

// Each embedded map has its own sourceRoot. Resolve it before flattening so
// the purchase verifier and Acknowledgements see the same module paths.
function modulePath(root, source) {
  if (typeof root !== 'string' || typeof source !== 'string' || !source.trim()) {
    throw new Error('Expected a local source-map path');
  }
  const name = root ? `${root}/${source}` : source;
  const local = name.startsWith('file:') ? fileURLToPath(name) : name;
  const path = posix.normalize(local.replaceAll('\\', '/'));
  if (path === '..' || path.startsWith('../') || local.includes('://')) {
    throw new Error('Expected a source-map path inside the project');
  }
  return path.startsWith(checkout) ? path.slice(checkout.length) : path;
}

/** All module paths in Metro's flat or indexed v3 source map. Never silently
 * omit a section: both licence notices and release-role isolation rely on it. */
export function bundleSources(map) {
  if (!map || map.version !== 3) throw new Error('Expected a version 3 bundle source map');
  if (Array.isArray(map.sources) && !('sections' in map)) {
    return map.sources.map((source) => modulePath(map.sourceRoot ?? '', source));
  }
  if (Array.isArray(map.sections) && !('sources' in map)) {
    return map.sections.flatMap((section) => {
      if (!section?.map || section.url) throw new Error('Expected an embedded source map in every bundle section');
      return bundleSources(section.map);
    });
  }
  throw new Error('Expected bundle sources or indexed source-map sections');
}
