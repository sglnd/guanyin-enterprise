import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { markdownRow } from "./knowledge-markdown.mjs";

const imageOperators = new Set([
  OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject,
  OPS.paintImageXObjectRepeat, OPS.paintInlineImageXObjectGroup,
  OPS.paintImageMaskXObjectRepeat, OPS.paintImageMaskXObjectGroup,
]);

function cellRows(items) {
  const words = items.filter((item) => item.str?.trim());
  if (words.some(({ transform }) =>
    !transform || Math.abs(transform[1]) > 0.01 || Math.abs(transform[2]) > 0.01))
    return [];
  const rows = [];
  for (const item of words.sort((a, b) => b.transform[5] - a.transform[5])) {
    const y = item.transform[5];
    const row = rows.at(-1);
    if (row && row.y - y <= 2) row.items.push(item);
    else rows.push({ y, items: [item] });
  }
  for (const row of rows) {
    row.cells = [];
    for (const item of row.items.sort((a, b) => a.transform[4] - b.transform[4])) {
      const x = item.transform[4];
      const end = x + item.width;
      const cell = row.cells.at(-1);
      if (cell && x - cell.end < Math.max(10, item.height * 1.5)) {
        cell.text += item.str.startsWith(" ") || x - cell.end < 0.8 ? item.str : " " + item.str;
        cell.end = Math.max(cell.end, end);
      } else row.cells.push({ x, end, text: item.str });
    }
  }
  return rows;
}

// Promote adjacent short, consistently aligned rows. Ambiguous layouts use the
// PDF text order so loose column alignment does not invent a table.
function withTables(items, rotation) {
  const plain = items.map((item) => item.str + (item.hasEOL ? "\n" : " ")).join("");
  if (rotation) return plain;
  const rows = cellRows(items);
  const groups = [];
  const candidate = (row) => row.cells.length >= 2 && row.cells.length <= 16 &&
    row.cells.every((cell) => cell.text.trim().length <= 60);
  for (let start = 0; start < rows.length; ) {
    const base = rows[start];
    let end = start + 1;
    if (candidate(base)) {
      while (end < rows.length && candidate(rows[end]) &&
        rows[end - 1].y - rows[end].y <= 40 &&
        rows[end].cells.length === base.cells.length &&
        rows[end].cells.every((cell, c) => Math.abs(cell.x - base.cells[c].x) <= 4))
        end++;
    }
    const clearlySpaced = rows.slice(start, end).filter(({ cells }) =>
      cells.every((cell, c) => !c ||
        cell.x - cells[c - 1].end >= (cell.x - cells[c - 1].x) * 0.25));
    if (end - start > 1 && clearlySpaced.length > (end - start) / 2)
      groups.push({ start, end });
    start = end;
  }
  if (!groups.length) return plain;
  const parts = [];
  let cursor = 0;
  const text = (row) => row.cells.map((cell) => cell.text.trim()).join("  ");
  const render = (row) => markdownRow(row.cells.map((cell) => cell.text.trim()));
  for (const { start, end } of groups) {
    const before = rows.slice(cursor, start).map(text).join("\n");
    if (before) parts.push(before);
    const header = render(rows[start]);
    const separator = markdownRow(rows[start].cells.map(() => "---"));
    parts.push([header, separator, ...rows.slice(start + 1, end).map(render)].join("\n"));
    cursor = end;
  }
  const after = rows.slice(cursor).map(text).join("\n");
  if (after) parts.push(after);
  return parts.join("\n\n");
}

export async function readPdfPages(bytes, sizeLimit, addPage) {
  const task = getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    useSystemFonts: true,
    disableFontFace: true,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > sizeLimit) throw new RangeError("pdf_too_many_pages");
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const { items } = await page.getTextContent();
      const text = withTables(items, page.rotate);
      const imageOnly = !text.trim() &&
        (await page.getOperatorList()).fnArray.some((op) => imageOperators.has(op));
      addPage(number, text, imageOnly);
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
}
