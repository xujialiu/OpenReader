const worker = 'Zotero document-worker';
const upstream = 'https://github.com/zotero/document-worker';
const revision = 'a8bab24c82a41435f125a17a4865951b74518117';
const archive = 'Zotero 10.0.11';
const resource = (file) => ({ repository: 'modules/open-reader-pdf/ios/ZoteroSDT/' + file });
const notice = (file, url) => ({ cache: file, url });
const workerNotice = notice('zotero-document-worker.txt', upstream + '/raw/' + revision + '/COPYING');
const pdfLicense = 'https://github.com/zotero/pdf.js/blob/f4d05caed86bd38f6ccd2171dbbd5cb832d72912/';
const ort = 'https://raw.githubusercontent.com/microsoft/onnxruntime/v1.27.0/';

function dependency(name, version, license, text, note) {
  return { name, version, license, text, note, in: worker, pod: 'OpenReaderPdf' };
}

function npm(name, version, license) {
  return dependency(name, version, license, [{ npm: name + '@' + version }]);
}

export const PDF_SDT = [
  { name: worker, version: archive + ', PDF processor 14', license: 'AGPL-3.0-only', pod: 'OpenReaderPdf', in: 'OpenReaderPdf',
    text: [workerNotice], note: 'Local PDF structure extraction by the Corporation for Digital Scholarship and contributors. OpenReader exposes the finalized structure before packing. ' + upstream },
  dependency('Zotero Structured Document Text', '1.2.0', 'Upstream notice', [workerNotice],
    'SDT schema and document code carried in the worker. The standalone package has no separate licence declaration. https://github.com/zotero/structured-document-text/tree/7963c11faac4595be3bbe86b7574704a22c67bed'),
  dependency('Zotero block-seg models', archive, 'Upstream notice', [workerNotice],
    'The clusterer, repair and classifier ONNX models and supporting data are distributed with the worker. The model manifest names no separate licence. ' + upstream + '/tree/' + revision + '/src/pdf/structure/model/block-seg'),
  dependency('PDF.js (Zotero fork)', 'f4d05ca', 'Apache-2.0', [notice('zotero-pdfjs.txt', pdfLicense + 'LICENSE')],
    'PDF processing by Mozilla and contributors, with Zotero modifications. ' + pdfLicense),
  dependency('Adobe CMaps', archive, 'BSD-3-Clause', [resource('cmaps/LICENSE')]),
  dependency('Foxit standard fonts', archive, 'BSD-3-Clause', [resource('standard_fonts/LICENSE_FOXIT')]),
  dependency('Liberation Sans', archive, 'OFL-1.1', [resource('standard_fonts/LICENSE_LIBERATION')]),
  dependency('OpenJPEG', archive, 'BSD', [notice('zotero-LICENSE_OPENJPEG.txt', pdfLicense + 'external/openjpeg/LICENSE_OPENJPEG'),
    notice('zotero-LICENSE_PDFJS_OPENJPEG.txt', pdfLicense + 'external/openjpeg/LICENSE_PDFJS_OPENJPEG')]),
  dependency('PDF.js JBIG2 decoder', archive, 'BSD-3-Clause / Apache-2.0', [
    notice('zotero-LICENSE_JBIG2.txt', pdfLicense + 'external/jbig2/LICENSE_JBIG2'),
    notice('zotero-LICENSE_PDFJS_JBIG2.txt', pdfLicense + 'external/jbig2/LICENSE_PDFJS_JBIG2')]),
  dependency('ONNX Runtime Web', '1.27.0', 'MIT', [
    notice('onnxruntime-1.27.txt', ort + 'LICENSE'), notice('onnxruntime-1.27-notices.txt', ort + 'ThirdPartyNotices.txt')],
    'Microsoft ONNX Runtime executes the local block segmentation models. https://github.com/microsoft/onnxruntime/tree/v1.27.0'),
  npm('pako', '2.1.0', 'MIT AND Zlib'), npm('fflate', '0.8.2', 'MIT'),
  npm('fastest-levenshtein', '1.0.16', 'MIT'), npm('htmlparser2', '9.1.0', 'MIT'),
  npm('entities', '4.5.0', 'BSD-2-Clause'), npm('dom-serializer', '2.0.0', 'MIT'),
  npm('domelementtype', '2.3.0', 'BSD-2-Clause'), npm('domhandler', '5.0.3', 'BSD-2-Clause'),
  npm('domutils', '3.2.2', 'BSD-2-Clause'),
];
