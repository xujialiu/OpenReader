declare module 'foliate-js/mobi.js' {
  export interface KindleContents {
    label: string;
    offset: number;
    pos?: [number, number];
    children?: KindleContents[];
  }
  type RecordLoader = (index: number) => Promise<ArrayBuffer>;
  export function getIndexData(index: number, load: RecordLoader): Promise<{
    table: { name: string; tagMap: Record<number, number[]> }[];
  }>;
  export class MOBI {
    constructor(options: { unzlib: (bytes: Uint8Array) => Uint8Array });
    headers: {
      mobi: { version: number; title: ArrayBuffer; language?: string };
      palmdoc: { numTextRecords: number };
      exth?: { fixedLayout?: string; title?: string; creator?: string[]; language?: string[]; coverOffset?: number };
      kf8?: { skel: number; frag: number; fdst: number; numFdst: number };
    };
    open(file: { slice(start: number, end?: number): { arrayBuffer(): Promise<ArrayBuffer> } }, headersOnly: true): Promise<MOBI>;
    loadRecord: RecordLoader;
    loadResource(index: number): Promise<ArrayBuffer | Uint8Array>;
    loadText(index: number): Promise<Uint8Array>;
    decode(bytes: ArrayBuffer | Uint8Array): string;
    getNCX(): Promise<KindleContents[]> | undefined;
  }
}
