import { requireNativeModule } from 'expo';

interface PdfFiles {
  multipleLookupWords?(text: string): boolean;
  inspect(uri: string): Promise<string>;
  cover(uri: string): Promise<Uint8Array>;
  extract(uri: string): Promise<string>;
  extractCached(uri: string, id: string): Promise<string>;
  readSdt(uri: string, id: string, stamp: string): Promise<string>;
  readForLayout?(uri: string, id: string, revision: string): Promise<string[]>;
  storePreparedPart?(id: string, stamp: string, revision: string, part: 'layout' | 'narration' | 'selection', json: string): Promise<void>;
  forgetExtraction(id: string): Promise<void>;
  annotate(uri: string, destination: string, marks: string): Promise<void>;
}

export function nativePdf() { return requireNativeModule<PdfFiles>('OpenReaderPdf'); }
