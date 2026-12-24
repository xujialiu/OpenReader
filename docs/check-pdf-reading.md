# Check PDF text, reading order and latency

The shipped PDFKit reader follows [ADR 0103](adr/0103-reading-pdfs.md). For the planned SDT reader, use [ADR 0104](adr/0104-zotero-structured-document-text-for-pdf-reading.md) for speech membership, order, first Play, position recovery and original-page interaction. The earlier [comparison](https://github.com/xujialiu/OpenReader/issues/636) supplies a control and difficult examples.

## Verify the SDT reader

Import the original PDF alone on an offline device with an empty SDT cache. Compare the locally produced structure and resulting Reading with the expected passages. Check Download against the same sequence. Reopen the document to exercise the cache. On the tagged textbook check the sentence spanning the figure and table. On the untagged article verify that the whole table page, including its separate title, contributes no Utterances or Download text. Check original selection of the title and a pre-upgrade Note on a selectable cell.

Test what happens when a model's text differs from the PDFKit string. Include a ligature expanded to two letters, a word divided at a line break and the same sentence printed twice. Require an unambiguous match to the original passage before using it for a tap, Following or resume. A region label cannot supply missing characters. Exclude pure scans from processing and from scoring. For mixed PDFs, retain the original page numbers and skip pages without text. Record how many were skipped.

Include the cases where the approaches disagree. Inspect the first sentence after a full-width illustration, a bottom affiliation block, and summary prose in a coloured box. Verify that the first column finishes before the second, the footnote remains selectable outside the Reading and the summary is still spoken. Also check a change from two columns to three near the foot of a page. See the [300-document audit](https://github.com/xujialiu/OpenReader/issues/636#issuecomment-7869964919).

Verify the pinned worker, model assets and published notices against [ADR 0104](adr/0104-zotero-structured-document-text-for-pdf-reading.md#distribution-and-integration-status) and Settings → Acknowledgements. Verify quality on unseen documents and measure first Play inside OpenReader. Keep the [earlier phone measurements](https://github.com/xujialiu/OpenReader/issues/636#issuecomment-7869964606) as comparison data.

### Reproduce the desktop reference

From the repository root on macOS, compare a PDF with the SDT already generated for the same attachment. The command reads the locally installed Zotero worker and model assets. It generates the new pack from the PDF before reading the reference, reports the worker time, and compares the processor, schema, source metadata, page catalog and content. A mismatch exits nonzero without printing the private text. Set `ZOTERO_APP` for a nonstandard application path.

```sh
node scripts/check-pdf-sdt.cjs "/path/to/attachment.pdf" "/path/to/.zotero-sdt-cache"
```

This checks agreement with that Zotero installation. Independently inspect speech exclusions on the printed page and measure the first usable Reading on iPhone.

## Start with the printed page

1. Run `npm test -- pdf` in the checkout with its installed dependencies. The native spacing test needs macOS. Keep private originals outside the repository and local evidence in the worktree's ignored `.tmp/`.
2. Mark the intended sequence on the original page before examining model outputs. Include an unequal sidebar, a change of column count, a caption across columns and a sentence interrupted by a floating table. Mark text that remains selectable but is silent. Verify the skip path with an empty page in a mixed Document.
3. Compare the native page string and physical line ranges with a second extraction and the visible page. Inspect fused words, repeated letters, ligatures, hyphenation, citations, units and dates. Normalized comparison can locate discrepancies. Only original offsets can verify a tap or highlight.
4. Build the layout, segment the Reading and prepare the Download. Check each retained range against its page, then check that a tap maps back to that part of the Block. A generated separator has no original range. Check both sides of a cross-page Utterance and each page's Download membership. A shared Utterance can appear in two selections and still play only once.
5. Compare the text selected across the same lines with the original. Verify that table rows remain together and a footnote can be selected without moving the Reading. Check inline headings and silent destinations in Contents. Apply [the verification rule](../MEMORY/app-change.md#when-to-use-ios-simulator) and use the [app workflow](agents/app-workflow.md) for checks that require the running app. Record whether a check used a physical gesture, loaded text, a mapped range or actual synthesis.

## Compare layout methods

Keep a private manifest of unique files, page indices, crop boxes and rotations. Choose the same pages for all methods before inference. Keep separate counts for distinct files, distinct rendered pages, pages with extracted text and pages eligible for each test. A model that sees a region on an image still needs a text source to read it.

| Question | Check | What can still be wrong |
| --- | --- | --- |
| Did the method cover the prose? | Count the centres of independently extracted alphanumeric tokens inside manually marked prose bands that also fall in predicted prose or heading regions. | A single oversized region can cover every word and mix two columns. |
| Does one column finish before the next? | Require the last matched rank of each column to precede the first matched rank of the next. Check coverage alongside order. | Correct ranks can still omit a paragraph or split a sentence. |
| Was the table located? | Match each data grid to a separate prediction. Divide the area of intersection by the area of the union and state the cutoff. Inspect all extra detections. | A table count alone cannot expose a box that also covers prose. |
| Will unwanted material enter speech? | Check labelled footnote, running matter, table and reference regions against retained ranges and the final Utterances. | A region type alone does not determine what a particular reader speaks. |

Review disagreements on the printed page. Keep ambiguous panels and charts separate from ordinary tables. Record which checks were refined after seeing the output. Re-run fixes against the original case and the comparison set. Use unseen examples to estimate generalization.

## Compare device costs

Control the device, operating system, runtime, input size, precision, threads and power state. Preserve a record of model identity and any compatibility edits. Confirm model calls and fallback counts. Use a diagnostic compute plan to check device assignment separately from the timed runs.

Report session initialization, first result, steady-state median and P95, whole-document elapsed time, cache bytes and highest sampled process memory. Keep paired page indices when comparing methods. A text-based path includes extraction, grouping, classification and document-wide cleanup. A visual path includes rendering, tensor preparation, detection, order decoding and mapping to source text. Identify the last measured stage and any omitted work. Report [Opening Time](adr/0099-opening-time.md) only after the intended page is stable and interactive.

When a whole document is batched, measure extraction and per-page model calls separately. Record shared postprocessing and packing at document level. Keep a cold process, a warm in-process repeat and a new process with a persistent model cache distinct. Retain the unrounded timings locally.
