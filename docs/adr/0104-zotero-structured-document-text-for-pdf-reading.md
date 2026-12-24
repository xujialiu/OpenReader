---
status: accepted
---

# Use Zotero Structured Document Text for PDF Reading Order

For the planned PDF reader, Zotero Structured Document Text (SDT) is authoritative for element types, passage order and continuation across pages. Reading and Download consume the same resulting PDF Reading Order. The original-page and selection contract is in [ADR 0103](0103-reading-pdfs.md).

In a tagged textbook, SDT linked a body paragraph across a figure and a table to its continuation on the following page. In an untagged journal article, SDT separated a rotated table title from the main grid and classified two of its data rows together as an auxiliary paragraph. These examples expose separate decisions about structure and what the listener hears. See the [layout evaluation](https://github.com/xujialiu/OpenReader/issues/636).

## Table titles in Reading and Download

Skip a table title whether SDT supplies it as a separate caption or includes it in the table block (#745). Its original PDFKit range remains selectable. PDF plan revision 14 rebuilds earlier speech layouts and prompts Download coverage to be rechecked under the shared policy. Skip column headings, data rows and attached table notes. Keep ordinary references to the table in prose. Reading and Download apply this policy to the same sequence.

The two examples serve as acceptance cases. On physical pages 28–29 of the textbook, the sentence continues past Table 1-1, including its embedded title. On physical page 3 of the journal article, the separate title stays selectable and the entire table page has zero speakable Utterances. The grid, the two data rows classified together as an auxiliary paragraph, and the attached notes stay silent. An independent paragraph beside a table remains eligible for Reading. The association of rows and notes with the table must be verified independently of their SDT type.

## Figures in Reading and Download

Skip the labels inside a figure and its caption, including a caption represented as a separate SDT block. Keep figure references in ordinary prose. Keep verified caption associations with their figures or tables for resuming from a newly silent position.

On physical pages 28–29 of the textbook, Reading must follow the SDT continuation across Figure 1-2 and Table 1-1. The figure’s five panel letters and separate caption stay outside both Reading and Download. Verify that the sentence starting before the figure and ending below the table forms one Utterance, and that the earlier sentence referring to both objects remains in Reading.

SDT can represent a vector chart as an auxiliary paragraph containing the panel labels and repeated axis scales. When internal panel captions lie inside that paragraph and the figure title and closing caption bound it on the same page, exclude the paragraph from Reading and Download. Revision 15 rebuilds prepared layouts and narration. At the verified original start of a formerly spoken chart, its SDT quotation and context can confirm an old Reading Position even when PDFKit lists the labels in another order. On Play, continue at the next target in logical Reading order (#746).

A two-column figure legend may have one or two auxiliary paragraphs on the left and an abbreviation caption on the right. PDF revision 16 also excludes those left paragraphs when the figure title, image bounds, aligned column tops and caption depth establish the association across a gap of more than 12 and at most 15 PDF points (#747). The usual adjacency limit remains 12 points. The original ranges support selection and a verified former legend position resumes at the following logical Reading target.

## Local preparation on iPhone

In the first release of the SDT reader, the PDF itself is sufficient input. Importing a supported text-layer PDF from Files must work on an offline iPhone. OpenReader generates SDT on that device, caches it for the same document and reuses it on reopening. Acceptance starts with a PDF that has never been opened in Zotero and an empty SDT cache. Check the first Reading against the reference, then reopen offline and verify reuse. This requirement covers document preparation. Audio availability continues to follow the selected Provider and existing Downloads.

## First Play on a cache miss

The original pages are browsable during preparation. Prioritize the current Reading Position or the page chosen through Browsing. Enable Play as soon as the complete starting Utterance, its continuation across columns or pages, and the order needed to continue Reading are stable against the final SDT. Prepare the rest of the document in the background. While the continuation is uncertain, preparation continues.

For acceptance, open the textbook with an empty SDT cache and browse to the page where the sentence resumes below Table 1-1. Verify that the first Utterance includes the beginning on the preceding page, that the following Utterance is the one found in the complete SDT, and that finishing preparation introduces no omission, repetition or reordering. Measure time to a browsable page, time to Play and time to the complete SDT separately.

The first integrated build waits for the complete SDT on a cold open. The worker finalizes repeated page matter and paragraph links with document-wide context. Agreement between two partial windows is insufficient evidence for early Play. An eight-page control classifies a recurring heading differently from both its two- and four-page prefixes. Target-prioritized stable Play remains an outstanding acceptance condition.

## Failed preparation

When preparation fails for the entire PDF and there is no usable SDT cache, keep the original pages available for Browsing and offer a retry. Reading and Download wait for valid SDT. The legacy PDFKit speech sequence cannot serve as a fallback for either operation.

Verify with a browsable text-layer PDF and a forced preparation failure on an empty cache. Opening the original and turning pages must succeed. Neither Reading nor Download should submit text for synthesis. After a successful retry, both use the resulting SDT order.

## Original pages, selection and annotations

Keep PDFKit for original-page display, zoom, taps, text selection and annotated Share. Preserve the existing Document Id and original PDF source ranges used by Saved Highlights and Notes, including those on passages outside the PDF Reading Order. Map SDT Utterances and word timings back to verified original-page ranges for Following. A tap on spoken text resolves the original range to its SDT Utterance.

For acceptance, upgrade with a Saved Highlight and Note already attached to a data cell. Reopen the same PDF, select the cell, open its Note and Share with highlights included. Verify that the mark still covers the same printed characters in the shared copy and that the cell stays outside Reading and Download. On ordinary prose, verify that tapping the printed words selects the corresponding SDT Utterance and Following returns to the same occurrence.

## Following when a source position is ambiguous

Once SDT establishes the spoken text and order, continue Reading through an ambiguous source position. Use a word highlight when both its timing and original range are reliable. Use the Utterance highlight when only its range is reliable. When only the page is known, clear the previous speech highlight and continue on that page under the existing Following and Browsing rules. Restore the highlight at the current spoken position as soon as a reliable range becomes available.

For acceptance, use a sentence repeated in two columns. Exercise a known word range, an ambiguous occurrence on a known page, and a later verified word. Check that the old highlight clears, neither ambiguous occurrence is painted, and highlighting resumes in sync without repeating or skipping speech.

## Resuming from a newly silent region

On upgrade, first verify the saved Reading Position against the original PDF. When it resolves unambiguously inside a figure or table region that SDT excludes from speech, reopen on that original page. Opening alone does not advance the saved Reading Position. On Play, start at the first confirmed body sentence following that region in PDF Reading Order and use the ordinary position-saving rules from then on. When the prose below the region continues a sentence begun earlier, read the complete Utterance. An ambiguous old position still follows the existing [Text Anchor verification](0008-positions-are-cfis-verified-by-text.md).

For acceptance, save a position in a data row on physical page 3 of the journal article under the old layout. Reopen under SDT and verify the displayed page and persisted position before Play, then verify the first body Utterance after the table. The existing [Download Recheck](0027-whole-document-offline-narration.md) contract also applies on upgrade: compare the new plan with available Clips, reuse matching Clips, and make zero Provider requests solely for the upgrade or Recheck.

## Distribution and integration status

Use the Zotero PDF processor as a removable, attributed dependency in OpenReader, including builds intended for the App Store. Settings → Acknowledgements lists the components, versions, copyright holders, published terms and sources. This is a project-specific distribution decision alongside [ADR 0076](0076-a-contribution-is-licensed-once-more-to-the-author.md). The published worker source licence is AGPLv3, also used by OpenReader. The model manifest identifies the three ONNX files and supporting data. The inspected manifest and the pinned SDT package give no separate licence declaration. The project records the upstream notices without claiming a separate grant. [Worker licence](https://github.com/zotero/document-worker/blob/a8bab24c82a41435f125a17a4865951b74518117/COPYING) · [Model manifest](https://github.com/zotero/document-worker/blob/a8bab24c82a41435f125a17a4865951b74518117/src/pdf/structure/model/block-seg/manifest.json) · [SDT package](https://github.com/zotero/structured-document-text/tree/7963c11faac4595be3bbe86b7574704a22c67bed)

The offline WebKit processor reads a verified local PDF snapshot and bundled resources from a private origin. It exposes Zotero’s finalized logical structure immediately before binary packing. The derived SDT cache is bound to the PDF source and processor revision. Starting Play before final document processing requires evidence that a partial result preserves eventual order and continuation. The [product design](../design/0104-zotero-structured-document-text-for-pdf-reading.md) describes the listening behavior.
