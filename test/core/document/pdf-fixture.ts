export function stream(content: string, attributes = '') {
  return `<< ${attributes} /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`;
}

// Object 1 is the catalog. Tests save the resulting file as UTF-8.
export function pdfFile(objects: readonly string[]) {
  let data = '%PDF-1.4\n';
  let table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const [i, obj] of objects.entries()) {
    table += String(Buffer.byteLength(data)).padStart(10, '0') + ' 00000 n \n';
    data += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  }
  return data + table + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${Buffer.byteLength(data)}\n%%EOF\n`;
}
