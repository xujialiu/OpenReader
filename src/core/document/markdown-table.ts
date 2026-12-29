/** Keep two ordinary cells in view, including padding. Measure against the
 * scroll container so changing Margins also changes the available width.
 * Older EPUB readers can use the viewport fallback. Keep numeric runs intact. */
export const MARKDOWN_TABLE_CSS = `
.or-table-scroll { container-type: inline-size; max-width: 100%; overflow-x: auto; }
.or-table-scroll table { width: max-content; max-width: none; border-collapse: collapse; }
.or-table-scroll th, .or-table-scroll td {
  box-sizing: border-box;
  max-width: min(14em, 43vw);
  max-width: min(14em, 48cqi);
  padding: .35em;
  border: 1px solid currentColor;
  vertical-align: top;
  white-space: normal;
  word-break: normal;
}`;
