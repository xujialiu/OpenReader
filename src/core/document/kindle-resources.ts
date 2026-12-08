import { strFromU8, strToU8 } from 'fflate';
import type { MOBI } from 'foliate-js/mobi.js';
import type { KindleSections } from './kindle-sections';
import type { ReadingResource } from './reading-copy';

const resourceUri = /kindle:(embed|flow):([0-9a-v]+)(?:\?mime=([\w.+-]+\/[\w.+-]+))?/gi;
const extensions: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg',
  'text/css': 'css', 'font/otf': 'otf', 'font/ttf': 'ttf', 'font/woff': 'woff', 'font/woff2': 'woff2',
  'application/vnd.ms-opentype': 'otf', 'audio/mpeg': 'mp3', 'video/mp4': 'mp4',
};
function mediaType(data: Uint8Array) {
  const lead = strFromU8(data.subarray(0, 160), true);
  if (data[0] === 0xff && data[1] === 0xd8) return 'image/jpeg';
  if (lead.startsWith('\x89PNG')) return 'image/png';
  if (lead.startsWith('GIF8')) return 'image/gif';
  if (lead.slice(8, 12) === 'WEBP') return 'image/webp';
  if (/<svg\b/i.test(lead)) return 'image/svg+xml';
  if (lead.startsWith('OTTO')) return 'font/otf';
  if (lead.startsWith('\0\x01\0\0')) return 'font/ttf';
  throw new Error('This Kindle book contains an unrecognized embedded resource.');
}

export class KindleResources {
  private held = new Map<string, ReadingResource>();
  constructor(private book: MOBI, private sections: KindleSections) {}
  get all() { return Array.from(this.held.values()); }

  async save(kind: string, index: number, declared?: string) {
    const key = `${kind}-${index}`;
    const existing = this.held.get(key);
    if (existing) return existing;
    const data = kind === 'flow' ? this.sections.flow(index) : new Uint8Array(await this.book.loadResource(index - 1));
    const type = declared === 'image/jpg' ? 'image/jpeg' : declared || mediaType(data);
    const resource: ReadingResource = { href: `${key}.${extensions[type] ?? 'bin'}`, bytes: data, type };
    this.held.set(key, resource);
    if (type === 'text/css' || type === 'image/svg+xml') resource.bytes = strToU8(await this.replace(this.book.decode(data)));
    return resource;
  }

  async replace(text: string) {
    const parts: string[] = [];
    let cursor = 0;
    for (const match of text.matchAll(resourceUri)) {
      const item = await this.save(match[1].toLowerCase(), parseInt(match[2], 32), match[3]?.toLowerCase());
      parts.push(text.slice(cursor, match.index), item.href);
      cursor = match.index + match[0].length;
    }
    return parts.length ? parts.join('') + text.slice(cursor) : text;
  }
}
