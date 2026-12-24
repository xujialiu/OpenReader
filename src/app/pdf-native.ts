import { requireNativeModule } from 'expo';

interface PdfFiles {
  inspect(uri: string): Promise<string>;
  cover(uri: string): Promise<Uint8Array>;
  extract(uri: string): Promise<string>;
  extractCached(uri: string, id: string): Promise<string>;
  forgetExtraction(id: string): Promise<void>;
  annotate(uri: string, destination: string, marks: string): Promise<void>;
}

export function nativePdf() { return requireNativeModule<PdfFiles>('OpenReaderPdf'); }
