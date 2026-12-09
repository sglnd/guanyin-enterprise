import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { parseFile } from "../knowledge-parse.mjs";
import { spreadsheetSections } from "../knowledge-spreadsheet.mjs";
import { Knowledge } from "../knowledge.mjs";

test("merged XLSX groups stay together and draft provenance comes from the parser", async () => {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet("设备检查");
  sheet.addRow(["设备", "检查项"]);
  sheet.addRow(["设备甲", "明细一"]);
  sheet.addRow([null, "明细二"]);
  sheet.addRow([null, "明细三"]);
  sheet.addRow([null, "普通空白不继承"]);
  sheet.mergeCells("A2:A4");
  const parsed = await parseFile("test.xlsx", Buffer.from(await wb.xlsx.writeBuffer()));
  const sections = spreadsheetSections(parsed.sheets);
  const section = sections.find(({ text }) => text.includes("明细一"));
  assert.match(section.text, /合并组：第 2–4 行/);
  assert.match(section.text, /A4（合并自 A2）: 设备甲/);
  assert.doesNotMatch(section.text, /A5.*设备甲/);
  assert.match(section.text, /表首参考行/);

  const shortSections = spreadsheetSections(parsed.sheets, 65);
  const continuation = shortSections.find(({ text }) => text.includes("明细三"));
  assert.match(continuation.text, /合并组：第 2–4 行/);
  assert.match(continuation.text, /表首参考行/);
  assert.match(continuation.text, /A4（合并自 A2）: 设备甲/);

  const kb = new Knowledge({ query: async () => ({ rowCount: 1 }) });
  kb.models = { draft: async () => ({ content: "## 检查结果" }) };
  const result = await kb.draftDocument(
    { filename: "test.xlsx" }, {}, parsed.content, { generateMetadata: false }, { sheets: parsed.sheets },
  );
  assert.match(result.draft, /来源范围：.*设备检查，第 2–4 行/);
  assert.deepEqual(result.quotes, []);
});
