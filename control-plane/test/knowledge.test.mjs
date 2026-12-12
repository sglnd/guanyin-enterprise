import test from "node:test";
import assert from "node:assert/strict";
import { chunks, vector, cosine } from "../knowledge.mjs";
import { parseFileIsolated } from "../knowledge-isolated.mjs";
import { plainTextSections } from "../knowledge-processing.mjs";
import { wordSections } from "../knowledge-word.mjs";
import { markdownSections, markdownWikiChunks } from "../knowledge-markdown.mjs";
import { wordTable } from "./fixtures/word-table.mjs";
import { pdfFixture, pdfImage, pdfTable, pdfText } from "./fixtures/pdf.mjs";
test("knowledge vectors reject corrupt dimensions and chunk without losing text", () => {
  const text = "中文测试。".repeat(1000);
  assert.equal(chunks(text).join(""), text);
  assert.ok(chunks(text).every((x) => x.length <= 1600));
  assert.throws(() => vector([Infinity]));
  assert.throws(() => vector([]));
  assert.equal(cosine([1, 0], [1, 0]), 1);
  assert.throws(() => cosine([1], [1, 2]));
});
test("knowledge file parser isolates UTF8 and rejects unsupported formats", async () => {
  assert.match(
    (
      await parseFileIsolated(
        "操作说明.md",
        Buffer.from("服务异常时查看日志。"),
      )
    ).content,
    /服务异常/,
  );
  await assert.rejects(
    parseFileIsolated("bad.txt", Buffer.from([255])),
    /file_parse_failed/,
  );
  await assert.rejects(
    parseFileIsolated("scan.exe", Buffer.from("123")),
    /unsupported_file/,
  );
});
test("TXT preserves the original text and assigns the same line ranges with CRLF and LF", async () => {
  const first = "甲".repeat(149);
  const second = "乙".repeat(149);
  for (const newline of ["\r\n", "\n"]) {
    const source = [first, "", second].join(newline);
    const parsed = await parseFileIsolated("example.txt", Buffer.from(source));
    assert.equal(parsed.plainText, true);
    assert.equal(parsed.content, source);
    assert.deepEqual(
      plainTextSections(parsed.content, { chunkSize: 200, cleanText: true }),
      [
        { text: first + "\n\n", locations: ["第 1 行"] },
        { text: second, locations: ["第 3 行"] },
      ],
    );
  }
});
test("knowledge parser extracts DOCX paragraphs and XLSX cell locations", async () => {
  const ExcelJS = (await import("exceljs")).default,
    JSZip = (await import("jszip")).default;
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("巡检").addRow(["磁盘", "80%"]);
  const xlsx = Buffer.from(await workbook.xlsx.writeBuffer());
  assert.match(
    (await parseFileIsolated("巡检.xlsx", xlsx)).content,
    /工作表 巡检.*第 1 行/,
  );
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "_rels/.rels",
    '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    "word/document.xml",
    '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>磁盘巡检步骤</w:t></w:r></w:p></w:body></w:document>',
  );
  assert.match(
    (
      await parseFileIsolated(
        "说明.docx",
        await zip.generateAsync({ type: "nodebuffer" }),
      )
    ).content,
    /磁盘巡检步骤/,
  );
});

test("Word table splits preserve row and column context for models and search", async () => {
  const parsed = await parseFileIsolated("table.docx", await wordTable());
  const table = parsed.wordBlocks.find((block) => block.kind === "table");
  assert.deepEqual(table.rows, [
    ["设备字段", "设备字段", "指标"],
    ["设备甲", "带宽", "10|20"],
    ["设备甲", "延迟", "20ms"],
    ["", "丢包", "0%"],
  ]);
  assert.match(parsed.content, /R1C1–R1C2、R2C1–R3C1/);
  assert.match(parsed.content, /Word表格测试[\s\S]*表格 1[\s\S]*表格之后的说明/);
  const sections = wordSections([table], { limit: 100 });
  assert.ok(sections.length > 1);
  assert.ok(sections.every(({ text }) => text.includes("原表行 | 设备字段")));
  const secondRow = sections.find(({ text }) => text.includes("20ms"));
  assert.ok(secondRow.text.includes("| 3 | 设备甲 | 延迟 | 20ms |"));
  assert.ok(secondRow.text.includes("R2C1–R3C1"));
  assert.ok(sections.some(({ locations }) => locations.includes("表格 1，第 4–4 行")));

  const chunks = markdownWikiChunks(parsed.content.replace("20ms", "慢".repeat(240)), {
    strategy: "structured", chunkSize: 200, overlap: 0,
  });
  const indexedRow = chunks.find((part) => part.includes("慢"));
  assert.match(indexedRow, /^### 表格 1\n\n\| 原表行/m);
  assert.ok(indexedRow.includes(`| 3 | 设备甲 | 延迟 | ${"慢".repeat(240)} |`));
});

test("Markdown sections retain source line numbers, complete rows and fenced code", async () => {
  const rows = Array.from({ length: 18 }, (_, i) => `| 设备${i} | ${"端口检查".repeat(8)} |`);
  const code = Array.from({ length: 15 }, (_, i) => `echo index-${i}-${"x".repeat(25)}`);
  const md = ["## 巡检", "", "| 设备 | 检查项 |", "| --- | --- |",
    ...rows, "", "~~~~sh", "# 命令注释", "| 只在代码内 |", ...code, "~~~~"].join("\r\n");
  const parsed = await parseFileIsolated("test.md", Buffer.from(md));
  assert.equal(parsed.content, md);
  const options = { strategy: "structured", chunkSize: 240, overlap: 0 };
  const sections = markdownSections(parsed.markdown, options);
  const tableParts = sections.filter(({ text }) => text.includes("| 设备 | 检查项 |"));
  assert.ok(tableParts.length > 1);
  assert.deepEqual(tableParts.flatMap(({ text }) => text.split("\n").filter((line) => /^\| 设备\d/.test(line))), rows);
  assert.ok(tableParts.every(({ locations }) => /^第 \d+[–\d]* 行$/.test(locations[0])));
  assert.deepEqual(tableParts[0].locations, ["第 3–8 行"]);
  const codeParts = sections.filter(({ text }) => text.includes("~~~~sh"));
  assert.ok(codeParts.length > 1);
  assert.ok(codeParts.every(({ text }) => text.endsWith("~~~~")));
  assert.deepEqual(codeParts.flatMap(({ text }) => text.split("\n").filter((line) => /^echo/.test(line))), code);
});

test("PDF imports aligned tables and readable pages around blank or image-only pages", async () => {
  const parsed = await parseFileIsolated("mixed.pdf", pdfFixture(
    `BT /F1 12 Tf 72 720 Td ${pdfTable} ET`, "", pdfImage, pdfText("Disk usage is high."),
  ));
  assert.match(parsed.content, /\[第 1 页\][\s\S]*\| RouterA \| Healthy \|/);
  assert.match(parsed.content, /\[第 2 页\]\n此页未提取到文字/);
  assert.match(parsed.content, /\[第 3 页\]\n此页含图像/);
  assert.match(parsed.content, /\[第 4 页\]\nDisk usage is high/);
  assert.deepEqual(parsed.pdfPages.map(({ imageOnly }) => imageOnly), [false, false, true, false]);
  const [table] = markdownSections(parsed.pdfPages[0].text, {
    strategy: "structured", chunkSize: 2000, overlap: 0,
  }, "第 1 页");
  assert.deepEqual(table.locations, ["第 1 页"]);
  assert.match(table.text, /^## 第 1 页/);
  await assert.rejects(
    parseFileIsolated("scan.pdf", pdfFixture(pdfImage)),
    /pdf_requires_ocr/,
  );
});
