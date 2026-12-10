// Adapted from the Guanzhi file importer; worker-isolated parsing only.
import { KnowledgeError as HttpError } from "./knowledge.mjs";
import { readWordBlocks, wordText } from "./knowledge-word.mjs";
import { readPdfPages } from "./knowledge-pdf.mjs";
import { MAX_WIKI_CHARACTERS } from "./knowledge-processing.mjs";
import { supportsStructuredImport } from "./public/app-knowledge-limits.js";
import { spreadsheetReview } from "./knowledge-spreadsheet.mjs";
import ExcelJS from "exceljs";
const LEGACY_EXTRACTED_LIMIT = 18000;
const MAX_SPREADSHEET_ROWS = 25000;
const MAX_SPREADSHEET_CELLS = 400000;
const MAX_SPREADSHEET_CHARACTERS = 12000000;

export async function parseFile(filename, bytes) {
  const ext = filename.split(".").pop().toLowerCase(),
    parts = [],
    locations = [],
    sheets = [];
  let wordBlocks, pdfPages, markdown;
  const structured = supportsStructuredImport(filename);
  let extractedLength = 0;
  const add = (location, text, includeLocation = true) => {
    if (!text.trim()) return;
    const part = includeLocation ? `[${location}]\n${text}` : text;
    extractedLength += part.length + (parts.length ? 2 : 0);
    parts.push(part);
    locations.push({ location });
    if (extractedLength > (structured ? MAX_WIKI_CHARACTERS : LEGACY_EXTRACTED_LIMIT))
      throw new HttpError(413, "extracted_text_too_long");
  };
  try {
    if (ext === "docx") {
      wordBlocks = await readWordBlocks(bytes);
      for (const block of wordBlocks) add(block.label, wordText(block), block.kind !== "table");
    } else if (ext === "xlsx") {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(bytes);
      let numRows = 0, numCells = 0, spreadsheetCharacters = 0;
      for (const sheet of workbook.worksheets) {
        const rows = [];
        sheet.eachRow((row) => {
          const cells = [];
          row.eachCell((cell) => {
            const master = cell.master;
            const value = master.type === ExcelJS.ValueType.Formula
              ? master.result ?? "[公式无缓存结果]"
              : master.text;
            if (!String(value).trim()) return;
            if (++numCells > MAX_SPREADSHEET_CELLS || Number(cell.col) > 1000)
              throw new HttpError(413, "spreadsheet_too_large");
            const address = master.address === cell.address
              ? cell.address
              : `${cell.address}（合并自 ${master.address}）`;
            cells.push(`${address}: ${String(value).replaceAll("\0", "�")}`);
          });
          if (!cells.length) return;
          const text = cells.join(" | ");
          const location = `工作表 ${sheet.name} · 第 ${row.number} 行`;
          spreadsheetCharacters += text.length + location.length + (numRows ? 5 : 3);
          if (++numRows > MAX_SPREADSHEET_ROWS || spreadsheetCharacters > MAX_SPREADSHEET_CHARACTERS)
            throw new HttpError(413, "spreadsheet_too_large");
          if (spreadsheetCharacters <= LEGACY_EXTRACTED_LIMIT) add(location, text);
          rows.push({ number: row.number, text });
        });
        if (rows.length) sheets.push({ name: sheet.name, rows });
      }
      if (spreadsheetCharacters > LEGACY_EXTRACTED_LIMIT)
        return { content: spreadsheetReview(sheets, numRows), spreadsheetRows: sheets };
      for (const sheet of sheets) {
        sheet.verticalMerges = workbook.getWorksheet(sheet.name).model.merges.flatMap((range) => {
          const match = /^[A-Z]+(\d+):[A-Z]+(\d+)$/i.exec(range);
          return match && Number(match[1]) < Number(match[2])
            ? [{ start: Number(match[1]), end: Number(match[2]) }]
            : [];
        });
      }
    } else if (ext === "pdf") {
      if (bytes.subarray(0, 5).toString() !== "%PDF-")
        throw new HttpError(400, "invalid_file");
      pdfPages = [];
      await readPdfPages(bytes, 200, (number, text, imageOnly) => {
        pdfPages.push({ number, text, imageOnly });
        const note = imageOnly ? "此页含图像，未提取到文字，可能需要 OCR。" : "此页未提取到文字。";
        add(`第 ${number} 页`, text.trim() ? text : note);
      });
      if (!pdfPages.some((p) => p.text.trim())) throw new HttpError(422, "pdf_requires_ocr");
    } else if (ext === "md") {
      markdown = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      add("全文", markdown, false);
    } else if (ext === "txt") {
      add("全文", new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } else throw new HttpError(415, "unsupported_file");
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (e instanceof RangeError && ["word_table_too_large", "extracted_text_too_long", "pdf_too_many_pages"].includes(e.message))
      throw new HttpError(413, e.message);
    throw new HttpError(422, "file_parse_failed");
  }
  if (!parts.length) throw new HttpError(422, "empty_document");
  return {
    content: parts.join("\n\n"),
    locations,
    ...(ext === "xlsx" && { sheets }),
    ...(wordBlocks && { wordBlocks }),
    ...(pdfPages && { pdfPages }),
    ...(markdown && { markdown }),
  };
}
