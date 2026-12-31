import { DOMParser, type Element } from '@xmldom/xmldom';
import { withTimeout } from '../timeout';

/**
 * **Copied from the Zotero-TTS plugin's `src/core/webdav.ts`** (ADR 0013's
 * rule: the shared layers come across as a copy, not a package), with its test
 * `test/core/sync/webdav.test.ts` brought along. This app also revalidates GETs
 * through Expo fetch and bounds body consumption with the request (#166, #168).
 * `btoa` and `TextEncoder`, which it rests on, are
 * both present on this Hermes (notes/NOTES_2026-09-19.md, 12:21).
 *
 * The plugin's own words follow.
 *
 * A WebDAV client just large enough to keep a few files in one folder: the
 * settings backups — one per machine since #41 — and the shared reading
 * positions (#40). Plain fetch with Basic authentication, which every
 * WebDAV host the plugin is likely to meet (Nextcloud, Synology, Jianguoyun,
 * Koofr, Apache or nginx with a password file) accepts over HTTPS; a server
 * that insists on Digest is not supported. Every request is bounded by a
 * timeout, including any response body the caller needs. Cancellation is
 * best-effort: even a native body that ignores abort must reject on time.
 */

export type WebDAVConfig = { url: string; username: string; password: string };

export type WebDAVErrorKind =
  /** The settings are unusable — no URL, or not an http(s) one */
  | 'config'
  /** 401, or a refused read/check (403) */
  | 'auth'
  /** The folder (check) or the file (download) is not there */
  | 'not-found'
  /** The request could not be made, or got no reply in time */
  | 'network'
  /** Any other status */
  | 'http';

export class WebDAVError extends Error {
  constructor(
    public readonly kind: WebDAVErrorKind,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'WebDAVError';
  }
}

export const WEBDAV_TIMEOUT_MS = 15_000;

/** The folder URL with exactly one trailing slash; rejects anything that is not http(s). */
export function normalizeWebDAVURL(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) throw new WebDAVError('config', 'Set the WebDAV URL first.');
  if (!/^https?:\/\//i.test(trimmed)) throw new WebDAVError('config', 'The WebDAV URL must start with http:// or https://.');
  try { new URL(trimmed); }
  catch { throw new WebDAVError('config', 'The WebDAV URL could not be read.'); }
  return resourceAddress(trimmed, '');
}

/** Keep the supplied authority and query spelling intact when appending a file. */
function resourceAddress(folder: string, name: string): string {
  const [resource] = folder.split('#', 1);
  const query = resource.indexOf('?');
  const path = query < 0 ? resource : resource.slice(0, query);
  return path.replace(/\/+$/, '') + '/' + encodeURIComponent(name) + (query < 0 ? '' : resource.slice(query));
}

/** `Basic` credentials: base64 of the UTF-8 bytes of `user:password` (RFC 7617). */
export function basicAuthHeader(username: string, password: string): string {
  const bytes = new TextEncoder().encode(`${username}:${password}`);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return `Basic ${btoa(binary)}`;
}

export interface WebDAVFile {
  /** The file's name inside the folder, percent-decoding undone. */
  name: string;
  /** The server's getlastmodified for it, verbatim (RFC 1123), or null. */
  lastModified: string | null;
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeXML(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-z]+);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    return XML_ENTITIES[body] ?? whole;
  });
}

/** One tag's text inside a block, whatever namespace prefix the server chose. */
function tagText(block: string, local: string): string | null {
  const m = block.match(new RegExp(`<(?:[\\w.-]+:)?${local}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${local}>`, 'i'));
  return m ? m[1].trim() : null;
}

/**
 * The files of a PROPFIND Depth 1 multistatus, parsed without a DOM — the
 * sandbox has DOMParser but the tests' Node does not, and multistatus is
 * machine-written XML: one <response> per entry, href and getlastmodified
 * as flat text. Namespace prefixes are not assumed (Nextcloud writes d:,
 * Apache D: with lp1: on the props, others none). Collections — the
 * folder's own entry included — are skipped by their trailing slash or a
 * <collection/> resourcetype.
 */
export function parseMultistatus(xml: string): WebDAVFile[] {
  const out: WebDAVFile[] = [];
  for (const [, block] of xml.matchAll(/<(?:[\w.-]+:)?response[\s>]([\s\S]*?)<\/(?:[\w.-]+:)?response>/gi)) {
    const href = tagText(block, 'href');
    if (!href) continue;
    const path = decodeXML(href);
    if (path.endsWith('/') || /<(?:[\w.-]+:)?collection[\s/>]/i.test(block)) continue;
    const segment = path.slice(path.lastIndexOf('/') + 1);
    let name = segment;
    try {
      name = decodeURIComponent(segment);
    } catch {
      // A server that does not percent-encode leaves the segment as is
    }
    if (!name) continue;
    out.push({ name, lastModified: tagText(block, 'getlastmodified') });
  }
  return out;
}

export function collectionPath(url: URL): string {
  return url.pathname.replace(/\/+$/, '').replace(/%[0-9a-f]{2}/gi, escape => escape.toUpperCase());
}

// RFC 3986 §6.2.2.2. Normalize only the comparison with the DAV href.
// collectionPath itself is also part of previously stored migration keys.
function comparablePath(url: URL): string {
  return collectionPath(url).replace(/%[0-9A-F]{2}/g, escape => {
    const character = String.fromCharCode(parseInt(escape.slice(1), 16));
    return /[A-Za-z0-9._~-]/.test(character) ? character : escape;
  });
}

// DAV aliases may change the parent path. A different final name cannot
// establish absence or justify creating a folder, whatever its media type.
function redirectedToAnotherName(response: Response, target: string): boolean {
  if (!response.redirected) return false;
  const filename = (url: string) => comparablePath(new URL(url)).split('/').pop();
  return !response.url || filename(response.url) !== filename(target);
}

function jsonObject(text: string): boolean {
  try {
    const value = JSON.parse(text.replace(/^\uFEFF/, ''));
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  } catch { return false; }
}

function answersAsCollection(xml: string, url: string): boolean {
  const children = (element: Element, name: string) => Array.from(element.children)
    .filter(child => child.namespaceURI === 'DAV:' && child.localName === name);
  try {
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return false;
    const root = new DOMParser({ onError: () => { throw new Error('Invalid XML'); } })
      .parseFromString(xml, 'application/xml').documentElement;
    if (!root || root.namespaceURI !== 'DAV:' || root.localName !== 'multistatus') return false;
    const folder = new URL(url);
    return children(root, 'response').some(response => {
      const href = children(response, 'href')[0]?.textContent?.trim();
      if (!href) return false;
      const target = new URL(href, folder);
      if (target.origin !== folder.origin || comparablePath(target) !== comparablePath(folder)) return false;
      return children(response, 'propstat').some(stat =>
        /^HTTP\/\S+\s+2\d\d\b/i.test(children(stat, 'status')[0]?.textContent?.trim() ?? '') &&
        children(stat, 'prop').some(prop => children(prop, 'resourcetype').some(type => children(type, 'collection').length > 0)));
    });
  } catch {
    return false;
  }
}

/** What list() asks the server for; allprop replies still parse, this just keeps them small. */
const PROPFIND_BODY = '<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><getlastmodified/><resourcetype/></prop></propfind>';

export interface WebDAVClient {
  /** The folder the files live in, normalized. */
  readonly url: string;
  /** Proves the URL and the credentials: the folder answers a PROPFIND. */
  check(): Promise<void>;
  /** Notify the caller before each extra request for folder creation, retry or upload verification. */
  upload(name: string, text: string, beforeFollowUp?: () => void): Promise<void>;
  /** At a different final name, verify the expected file before accepting the response. */
  download(name: string, acceptRedirect?: (text: string) => boolean): Promise<string>;
  /** The folder's files with their last-modified dates; `not-found` when the folder itself is missing. */
  list(): Promise<WebDAVFile[]>;
}

export function createWebDAVClient(cfg: WebDAVConfig, deps: { fetch: typeof fetch; timeoutMs?: number; signal?: AbortSignal }): WebDAVClient {
  const url = normalizeWebDAVURL(cfg.url);
  const timeoutMs = deps.timeoutMs ?? WEBDAV_TIMEOUT_MS;
  const auth: Record<string, string> = cfg.username ? { Authorization: basicAuthHeader(cfg.username, cfg.password) } : {};

  async function request<T>(
    method: string,
    target: string,
    consume: (response: Response) => T | Promise<T>,
    init: { headers?: Record<string, string>; body?: string } = {},
  ): Promise<T> {
    // A PUT can be followed by MKCOL and another PUT. A server may still
    // answer a cancelled request, so also guard the start of every next one.
    if (deps.signal?.aborted) throw new WebDAVError('config', 'Sync stopped.');
    const controller = new AbortController();
    const cancel = () => controller.abort();
    deps.signal?.addEventListener('abort', cancel);
    try {
      return await withTimeout(
        (async () => {
          const response = await deps.fetch(target, {
            method, headers: { ...auth, ...init.headers }, body: init.body,
            cache: 'no-store', signal: controller.signal,
          });
          if (response.status === 403 && (method === 'PUT' || method === 'MKCOL')) {
            const action = method === 'PUT' ? 'write to the Sync Folder' : 'create the Sync Folder';
            throw new WebDAVError('http', `The server did not allow this account to ${action} (HTTP 403).`, 403);
          }
          if (response.status === 401 || response.status === 403) {
            throw new WebDAVError('auth', `The server rejected the username or password (HTTP ${response.status}).`, response.status);
          }
          // A missing response or MKCOL result for another resource
          // cannot authorize creation, a retry or an empty merge (#1141).
          const missing = response.status === 404 || (method === 'PUT' && response.status === 409);
          if ((missing || method === 'MKCOL') && redirectedToAnotherName(response, target)) {
            throw failed(method, response);
          }
          // fetch can resolve before the body is complete. Keep the same
          // deadline through consumption, not a fresh timeout for the body.
          return consume(response);
        })(),
        timeoutMs,
        () => new WebDAVError('network', `No reply from ${url} within ${Math.round(timeoutMs / 1000)} s.`),
        () => controller.abort(),
      );
    } catch (e) {
      if (e instanceof WebDAVError) throw e;
      throw new WebDAVError('network', `Cannot reach ${url}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      deps.signal?.removeEventListener('abort', cancel);
      // Also release bodies the caller does not need (PUT/check/error status).
      controller.abort();
    }
  }

  const failed = (what: string, response: Response) => new WebDAVError('http', `${what} failed: HTTP ${response.status}.`, response.status);

  const client: WebDAVClient = {
    url,

    async check() {
      await request('PROPFIND', url, async response => {
        if (response.status === 404) {
          throw new WebDAVError('not-found', `The folder ${url} does not exist. It is created on the first upload.`, 404);
        }
        if (!response.ok) throw failed('PROPFIND', response);
        if (!answersAsCollection(await response.text(), response.url || url)) {
          throw new WebDAVError('http', 'The address did not return a WebDAV folder.', response.status);
        }
      }, { headers: { Depth: '0', 'Content-Type': 'application/xml' }, body: PROPFIND_BODY });
    },

    async upload(name, text, beforeFollowUp) {
      const target = resourceAddress(url, name);
      let verify = false;
      const put = () => request('PUT', target, async response => {
        if (response.status === 200 && redirectedToAnotherName(response, target)) {
          const type = response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
          if (type === 'text/html' || type === 'application/xhtml+xml') {
            throw new WebDAVError('http', 'The upload was redirected to a web page.', response.status);
          }
          // An empty 200 at another name may be an unrelated page. A DAV
          // alias can echo the submitted JSON or let us verify it by GET.
          verify = (await response.text()) !== text || !jsonObject(text);
        }
        return response;
      }, { headers: { 'Content-Type': 'application/json' }, body: text });
      let response = await put();
      // RFC 4918 answers 409 to a PUT whose parent collection is missing;
      // some servers say 404. Make the folder and write once more. A 405
      // from MKCOL means the folder exists after all.
      if (response.status === 404 || response.status === 409) {
        beforeFollowUp?.();
        const made = await request('MKCOL', url, (response) => response);
        if (!made.ok && made.status !== 405) throw failed(`Creating the folder ${url}`, made);
        beforeFollowUp?.();
        response = await put();
      }
      // A pending operation (202) cannot retire the legacy filename.
      if (![200, 201, 204].includes(response.status)) throw failed('Upload', response);
      if (verify) {
        beforeFollowUp?.();
        if (await client.download(name) !== text) {
          throw new WebDAVError('http', 'The server did not confirm the uploaded file.', response.status);
        }
      }
    },

    async download(name, acceptRedirect = jsonObject) {
      const target = resourceAddress(url, name);
      // Expo fetch drops RequestInit.cache before the native URLSession request.
      // Revalidate even a fresh cached copy: another device may have just uploaded.
      return request('GET', target, async (response) => {
        if (response.status === 404) throw new WebDAVError('not-found', `No backup on the server yet (${target} not found).`, 404);
        // Only a complete representation may enter the malformed-file repair path.
        if (response.status !== 200) throw failed('Download', response);
        // A proxy may have changed a partial response's status to 200.
        // A byte range must cover the whole file before we can replace it.
        const range = response.headers?.get('Content-Range');
        if (range) {
          const full = /^bytes\s+0+-(\d+)\/(\d+)$/i.exec(range.trim());
          if (!full || !Number.isSafeInteger(Number(full[2])) || Number(full[1]) + 1 !== Number(full[2])) {
            throw new WebDAVError('http', 'The server did not return a complete file.', response.status);
          }
        }
        const text = await response.text();
        if (redirectedToAnotherName(response, target) && !acceptRedirect(text)) {
          throw new WebDAVError('http', 'The server did not return the requested file.', response.status);
        }
        return text;
      }, { headers: { 'Cache-Control': 'no-cache' } });
    },

    async list() {
      return request('PROPFIND', url, async (response) => {
        if (response.status === 404) {
          throw new WebDAVError('not-found', `The folder ${url} does not exist. It is created on the first upload.`, 404);
        }
        if (!response.ok) throw failed('PROPFIND', response);
        return parseMultistatus(await response.text());
      }, { headers: { Depth: '1', 'Content-Type': 'application/xml' }, body: PROPFIND_BODY });
    },
  };
  return client;
}
