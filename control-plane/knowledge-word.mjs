import { MAX_WIKI_CHARACTERS, splitContent } from "./knowledge-processing.mjs";
import { markdownRow } from "./knowledge-markdown.mjs";

function textOf(node) {
  switch (node.type) {
    case "text": return node.value;
    case "break": return "\n";
    case "tab": return "\t";
    case "checkbox": return node.checked ? "☑" : "☐";
    case "tableRow": return (node.children || []).map(textOf).join(" / ");
    case "paragraph":
    case "table":
      return (node.children || []).map(textOf).join(node.type === "table" ? "\n" : "") + "\n";
    default:
      return (node.children || []).map(textOf).join("");
  }
}

function headingLevel(node) {
  const match = /^(?:heading\s*|标题\s*)([1-6])$/i.exec(node.styleName || "")
    || /^heading([1-6])$/i.exec(node.styleId || "");
  return match ? Number(match[1]) : node.styleName === "小标题" ? 3 : 0;
}

function tableGrid(table) {
  if (table.children.length > 4000) throw new RangeError("word_table_too_large");
  const rows = table.children.map(() => []);
  const merges = [];
  let width = 0;
  let expandedCharacters = 0;
  for (const [r, row] of table.children.entries()) {
    let c = 0;
    for (const cell of row.children) {
      while (rows[r][c] !== undefined) c++;
      const colSpan = cell.colSpan || 1;
      const rowSpan = Math.min(cell.rowSpan || 1, rows.length - r);
      if (!Number.isSafeInteger(colSpan) || colSpan < 1 || colSpan + c > 128 ||
          !Number.isSafeInteger(rowSpan) || rowSpan < 1 ||
          (c + colSpan) * rows.length > 24000)
        throw new RangeError("word_table_too_large");
      const value = textOf(cell).trim().replace(/\s+/g, " ");
      expandedCharacters += value.length * colSpan * rowSpan;
      if (expandedCharacters > MAX_WIKI_CHARACTERS)
        throw new RangeError("extracted_text_too_long");
      for (let y = r; y < r + rowSpan; y++)
        for (let x = c; x < c + colSpan; x++)
          rows[y][x] = value;
      if (rowSpan > 1 || colSpan > 1) {
        merges.push({ start: r + 1, end: r + rowSpan, left: c + 1, right: c + colSpan });
      }
      c += colSpan;
      width = Math.max(width, c);
    }
  }
  if (!width || !rows.some((row) => row.some(Boolean))) return { rows: [], merges: [] };
  const grid = rows.map((row) => Array.from({ length: width }, (_, c) => row[c] ?? ""));
  const headerCount = table.children.findIndex((row) => !row.isHeader);
  return { rows: grid, merges, headerCount: headerCount < 0 ? rows.length : Math.max(1, headerCount) };
}

function parseBlocks(document) {
  const blocks = [];
  let paragraph = 0;
  let table = 0;
  for (const node of document.children) {
    if (node.type === "table") {
      const number = ++table;
      const grid = tableGrid(node);
      if (grid.rows.length) blocks.push({ kind: "table", label: `表格 ${number}`, ...grid });
    } else {
      const number = ++paragraph;
      const value = textOf(node).trim();
      if (!value) continue;
      const level = headingLevel(node);
      blocks.push({
        kind: "text",
        label: `段落 ${number}`,
        text: level ? `${"#".repeat(level)} ${value.replace(/\s+/g, " ")}` : value,
      });
    }
  }
  return blocks;
}

function markdownTable(block, first, last) {
  const header = markdownRow(["原表行", ...block.rows[0]]);
  const divider = markdownRow(Array(block.rows[0].length + 1).fill("---"));
  const repeat = block.rows.slice(1, Math.min(block.headerCount, first));
  const rows = [
    ...repeat.map((cells, i) => markdownRow([i + 2, ...cells])),
    ...block.rows.slice(first, last).map((cells, i) => markdownRow([first + i + 1, ...cells])),
  ];
  const merged = block.merges
    .filter(({ start, end }) => start <= block.headerCount || (end >= first + 1 && start <= last))
    .map(({ start, end, left, right }) => `R${start}C${left}–R${end}C${right}`);
  const note = merged.length ? `\n\n合并范围：${merged.join("、")}` : "";
  return `### ${block.label}\n\n${[header, divider, ...rows].join("\n")}${note}`;
}

export async function readWordBlocks(bytes) {
  const { default: mammoth } = await import("mammoth");
  let blocks;
  // Use Mammoth's document transform before rendering; never emit embedded HTML or images.
  await mammoth.convertToHtml({ buffer: bytes }, {
    externalFileAccess: false,
    includeEmbeddedStyleMap: false,
    transformDocument(document) {
      blocks = parseBlocks(document);
      return { ...document, children: [] };
    },
  });
  return blocks;
}

export function wordText(block) {
  return block.kind === "table"
    ? markdownTable(block, 1, block.rows.length)
    : block.text;
}

export function wordSections(blocks, { cleanText = false, limit = 2000 } = {}) {
  const sections = [];
  let texts = [];
  let locations = [];
  let heading = "";
  let size = 0;
  const flush = () => {
    if (texts.length) sections.push({ text: texts.join("\n\n"), locations });
    texts = [];
    locations = [];
    size = 0;
  };
  const add = (text, location) => {
    if (size + text.length + 2 > limit) flush();
    texts.push(text);
    locations.push(location);
    size += text.length + 2;
  };
  for (const block of blocks) {
    if (block.kind === "text") {
      const parts = splitContent(block.text, {
        strategy: "structured", chunkSize: limit, overlap: 0, cleanText,
      });
      for (const part of parts) if (part.trim()) add(part, block.label);
      if (/^#{1,6}\s/.test(block.text)) heading = block.text.slice(0, 180).replace(/[\uD800-\uDBFF]$/, "");
      continue;
    }

    let first = 1;
    do {
      const minimumEnd = Math.min(block.rows.length, Math.max(first + 1, block.headerCount));
      let end = minimumEnd;
      let text = markdownTable(block, first, end);
      let safeBreak;
      while (end < block.rows.length) {
        if (!block.merges.some(({ start, end: last }) => start <= end && last > end))
          safeBreak = { end, text };
        const next = markdownTable(block, first, end + 1);
        if (next.length + heading.length + 2 > limit) break;
        text = next;
        end++;
      }
      if (end < block.rows.length && safeBreak) ({ end, text } = safeBreak);
      const from = first === 1 ? 1 : first + 1;
      const location = `${block.label}，第 ${from}–${end} 行`;
      add(heading ? `${heading}\n\n${text}` : text, location);
      first = end;
    } while (first < block.rows.length);
  }
  flush();
  return sections;
}
