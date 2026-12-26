/** Include the native PDF view in the bundle, but evaluate it only when a PDF opens. */
export function loadPdfViewComponent(): typeof import('./pdf-view').default {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('./pdf-view') as typeof import('./pdf-view')).default;
}
