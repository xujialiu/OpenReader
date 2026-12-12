---
status: accepted
---

# Prepare a complete local package in a native batch

For [Opening Time](../design/0099-opening-time.md), iOS runs extraction and package checks in batches on a native utility queue. The local OPF, per-Document read-access root and separate reader pages of [ADR 0011](0011-epub-renders-in-a-webview-via-epubjs.md) remain. The unpacked package now lives in persistent storage.

## Preparation and retention

`importDocument` awaits `library.add`, then starts `openDocument` on the kept EPUB without awaiting it or navigating. This also applies to an external handoff. The add sync still runs. A duplicate only navigates after explicit selection. Conversion of a non-EPUB source into a reading copy still precedes registration. A failure during later preparation leaves registration intact. An immediate tap and the offline indexer join the same per-Document promise. If iOS suspends the app, preparation can pause. If the process ends, the next request discards incomplete staging and retries.

The agreed retention policy is to keep a completed package for the lifetime of its Library entry on this device. On first use the app moves an existing directory from `Library/Caches` to `Library/Application Support/openreader-publications` when the destination is absent, then checks it. The parent directory is excluded from backup. See Apple's [storage guidance](https://developer.apple.com/videos/play/tech-talks/204/?time=153) and [backup guidance](https://developer.apple.com/documentation/foundation/optimizing-your-app-s-data-for-icloud-backup). The archive remains the recovery source. Document and Folder deletion both queue cleanup of the old and new directories behind any in-flight preparation.

## Why start before the page mounts

On an iPhone 16 Pro, two opens of the same text Document at section 44 reached the renderer's display event in 3,613 and 528 ms. Of the 3,085 ms difference, 3,072 ms preceded package readiness. All 257 extracted files had modification times within the slower open. A second text Document at section 199 took 1,295 and 383 ms, with 873 ms of the difference before package readiness. The original Library archives predated both pairs. The cause of the cache loss is unknown. These intervals omit the tap and the final visible, interactive frame.

`ReadingHost` starts sync without awaiting it. Its `opened` log ends at `openDocument`, before `ReadingView` mounts. In the measured version, `src/app/epub-publication.ts` streamed every member through synchronous file operations, JavaScript inflation and CRC-32, then checked the staged files before renaming the directory. A complete cache still required a ZIP directory walk and a separate existence and size check for each file. An interrupted open and the next open can share one preparation.

On an M4 Mac the existing Node disk adapter and a standalone native zlib batch took median times of 61.74 versus 22.64 ms and 54.55 versus 19.60 ms for full preparation of two comparable text volumes. The 263,054,111-byte illustrated control took 5,358.80 versus 563.76 ms. The batch changed decompression, file operations and scheduling together. Those ratios do not predict iPhone Opening Time.

## Native boundary

The shared ZIP directory parser validates names and passes at most 256 entries per call, flushing earlier when name bytes reach 64 KiB. The serial `EpubPackage` queue in OpenReaderOffline checks local headers, streams stored or raw DEFLATE members through 64 KiB buffers and checks output sizes and CRC-32. Only entry metadata crosses the bridge. JavaScript retains container and OPF resolution, staging and publication. The portable extraction path remains available without the native method.

Exclusive file creation rejects collisions. A verified staging directory becomes visible by rename. Batching the file type and size checks on reuse catches missing or truncated resources even when a completion marker would still exist.

Keep [page isolation](0077-nothing-from-a-document-runs-as-script-in-the-readers-page.md) and separate reader assets. A whole-archive string would reintroduce the Hermes size limit. Deferring unrelated resources changes when damage is detected and how links, pictures and the Download reader obtain resources. Revisit deferred extraction after the phone comparison.

## Isolate the next experiment

The installed template starts an untargeted display. After it resolves, the wrapper applies `initialLocation`. In the section 44 comparison the page reported opening sections 0 and 1, cleared them, then displayed 44. Test supplying the saved Locator to the initial display and omitting the second request when that display succeeds. Keep the original first page when there is no position. Preserve [Text Anchor verification and ambiguity handling](0008-positions-are-cfis-verified-by-text.md), safe quoting, fallback for invalid locations, position updates from sync, resize handling and [page recovery](0067-the-readers-page-is-opened-again-when-its-process-ends.md). The extra display is observed. Its isolated elapsed cost remains unknown.

## Decide from phone measurements

Measure native preparation before testing direct opening separately. Separate fresh imports, repeat opens with missing or incomplete cache and repeat opens with a complete cache. Separate a cold app launch from an already running app. Returning to a held Reading bypasses ordinary package preparation.

Time import from file handoff through registration, including identification, conversion and duplicate lookup. Record background preparation and reuse separately. Time manual opening from the tap through outstanding preparation, reader asset writes, initial display, target verification and stable visible placement. Check the target stays in the viewport and a real swipe moves the page when more content follows. A toolbar, readiness callback or display log alone cannot pass. Keep failed and abandoned attempts separate from successful durations. Report paired results and slow outliers before choosing a time budget.

Include a first-page cover, a deep saved sentence, a repeated quotation, a broken Locator, a missing image, a failed write and a concurrent Download. Compare visible placement, next-page access, Offline Narration preparation and unchanged saved data. A speedup that loses the intended sentence or leaves the next page inaccessible fails the [product criteria](../design/0099-opening-time.md).
