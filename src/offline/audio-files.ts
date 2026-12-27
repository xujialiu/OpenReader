import type { File } from "expo-file-system";
import { deleteAsync } from "expo-file-system/legacy";
import { gunzipSync } from "fflate";
import type { SynthesisResult } from "../core/providers/types";
import type { AudioAddress, StoredAudio } from "./catalog";
import type { AudioFiles } from "./repository";
import { saveClip } from "./storage";
import {
  documentDirectory as doc,
  metadataFile as metadata,
  audioExtension as extension,
  payloadFile as payload,
  audioFile,
} from "./audio-paths";

/** SDK 58 can return false or zero on a permission failure. On a possible
 * miss, info() checks read permission and reports a refused size lookup.
 * Do not scan a Voice directory or drop a saved Clip on that failure. */
function complete(file: File, size: number): boolean {
  if (file.exists && file.size === size) return true;
  const info = file.info();
  return info.exists && info.size === size;
}

/** A sidecar that does not parse is audio that was not saved; it must not take the store down with it. */
const json = async <T>(file: File): Promise<T | null> => {
  if (!file.exists && !file.info().exists) return null;
  // An I/O failure is not proof of a malformed sidecar. Retry once, then
  // leave the write recoverable instead of discarding paid audio (#505).
  const text = await file.text().catch(() => file.text());
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
};

async function lookup(address: AudioAddress): Promise<StoredAudio | null> {
  const record = await json<Partial<StoredAudio>>(metadata(address));
  if (
    !record ||
    !["alac", "gzip-pcm", "encoded"].includes(record.format ?? "") ||
    !Number.isSafeInteger(record.size) ||
    record.size! <= 0
  )
    return null;
  const format = record.format!;
  const file = payload(address, format);
  if (!complete(file, record.size!)) return null;
  return {
    ...address,
    path: `${address.key}.${extension(format)}`,
    format,
    size: record.size!,
    sampleRate: record.sampleRate,
    mediaType: record.mediaType,
    timestamps: record.timestamps,
  };
}
async function remove(address: AudioAddress) {
  // Delete only names derived from the indexed address, never a sidecar-supplied path.
  for (const suffix of [
    "json",
    "m4a",
    "audio",
    "pending.m4a",
    "pending.audio",
    "pending.pcm",
    "json.pending",
  ]) {
    const file = audioFile(address, suffix);
    // A denied read must leave the deletion pending for recovery (#612).
    if (file.exists || file.info().exists) file.delete();
  }
}

export const audioFiles: AudioFiles = {
  lookup,
  async present(audio) {
    const file = payload(audio, audio.format);
    return complete(file, audio.size);
  },
  async read(audio): Promise<SynthesisResult | null> {
    const file = payload(audio, audio.format);
    if (!complete(file, audio.size)) return null;
    const bytes = await file.bytes();
    if (audio.format === "gzip-pcm")
      return {
        audio: "pcm",
        samples: new Uint8Array(gunzipSync(bytes)),
        sampleRate: audio.sampleRate!,
        timestamps: audio.timestamps,
      };
    return {
      audio: "encoded",
      bytes,
      mediaType: audio.format === "alac" ? "audio/mp4" : audio.mediaType!,
      timestamps: audio.timestamps,
    };
  },
  write: saveClip,
  remove,
  async cleanTemporary(address) {
    for (const suffix of [
      "pending.m4a",
      "pending.audio",
      "pending.pcm",
      "json.pending",
    ]) {
      const file = audioFile(address, suffix);
      if (file.exists) file.delete();
    }
  },
  async removeDocumentFiles(document) {
    // SDK 58 Directory.delete() holds JS for the entire recursive removal.
    // Keep the Document queue until native cleanup finishes, even on recovery.
    await deleteAsync(doc(document).uri, { idempotent: true });
  },
};
