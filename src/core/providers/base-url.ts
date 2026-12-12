/**
 * Accept a base URL the way people write it — with or without a trailing
 * slash, with or without the `/v1` the OpenAI SDK expects in `base_url` —
 * and return the prefix that endpoint paths such as `/v1/audio/speech` are
 * appended to. Without this, `http://localhost:8880/v1` turns into
 * `http://localhost:8880/v1/v1/audio/speech`.
 */
export function normalizeBaseURL(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1$/i, '')
    .replace(/\/+$/, '');
}

/** Normalize only the path. Keep the raw query on requests, out of diagnostic labels, and leave fragments off the wire. */
export function providerAddress(url: string) {
  const address = url.trim().split('#', 1)[0];
  const index = address.indexOf('?');
  const base = normalizeBaseURL(index < 0 ? address : address.slice(0, index));
  const query = index < 0 ? '' : address.slice(index);
  return { base, endpoint: (path: string) => base + path + query };
}
