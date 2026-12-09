export const pdfText = (text) => `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
export const pdfImage = "q 12 0 0 12 72 690 cm BI /W 1 /H 1 /CS /RGB /BPC 8 ID abc EI Q";
export const pdfTable = [
  "(Device) Tj 1 0 0 1 280 720 Tm (Status) Tj",
  "1 0 0 1 72 698 Tm (RouterA) Tj 1 0 0 1 280 698 Tm (Healthy) Tj",
  "1 0 0 1 72 676 Tm (RouterB) Tj 1 0 0 1 280 676 Tm (Offline) Tj",
].join(" ");

export function pdfFixture(...streams) {
  const children = streams.map((_, i) => `${4 + 2 * i} 0 R`);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${children.join(" ")}] /Count ${children.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [i, stream] of streams.entries()) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  }
  let content = "%PDF-1.4\n";
  const offsets = [];
  for (const [i, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(content));
    content += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = Buffer.byteLength(content);
  content += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n` +
    offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("") +
    `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(content);
}
