/**
 * Accept a base URL the way people write it — with or without a trailing
 * slash, with or without the `/v1` the OpenAI SDK expects in `base_url` —
 * and return the prefix that endpoint paths such as `/v1/audio/speech` are
 * appended to. Without this, `http://localhost:8880/v1` turns into
 * `http://localhost:8880/v1/v1/audio/speech`.
 */
export function normalizeBaseURL(url: string): string {
  const base = url.trim();
  // Only a path can carry the SDK suffix. A local host can itself be named v1.
  const authority = /^[a-z][a-z0-9+.-]*:\/\/[^/]+/i.exec(base)?.[0] ?? '';
  return authority + base.slice(authority.length)
    .replace(/\/+$/, '')
    .replace(/\/v1$/i, '')
    .replace(/\/+$/, '');
}

/** Only requests need the user information and raw query. Fragments never go on the wire. */
export function providerAddress(url: string) {
  const address = url.trim().split('#', 1)[0];
  const index = address.indexOf('?');
  const prefix = normalizeBaseURL(index < 0 ? address : address.slice(0, index));
  // As in originOf, user information ends at the last @ before the path (#315, #786).
  const base = prefix.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/]*@/i, '$1');
  const query = index < 0 ? '' : address.slice(index);
  return { base, endpoint: (path: string) => prefix + path + query };
}
