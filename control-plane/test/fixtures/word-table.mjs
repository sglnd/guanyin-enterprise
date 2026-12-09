import JSZip from "jszip";

export async function wordTable() {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  const paragraph = (text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const cell = (text, properties = "") =>
    `<w:tc><w:tcPr>${properties}</w:tcPr>${paragraph(text)}</w:tc>`;
  const rows = [
    '<w:trPr><w:tblHeader/></w:trPr>' +
      cell("设备字段", '<w:gridSpan w:val="2"/>') + cell("指标"),
    cell("设备甲", '<w:vMerge w:val="restart"/>') + cell("带宽") + cell("10|20"),
    cell("", "<w:vMerge/>") + cell("延迟") + cell("20ms"),
    cell("") + cell("丢包") + cell("0%"),
  ];
  zip.file(
    "word/document.xml",
    `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      ${paragraph("Word表格测试")}
      <w:tbl><w:tblPr/><w:tblGrid><w:gridCol/><w:gridCol/><w:gridCol/></w:tblGrid>
      ${rows.map((row) => `<w:tr>${row}</w:tr>`).join("")}
      </w:tbl>
      ${paragraph("表格之后的说明")}
    </w:body></w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}
