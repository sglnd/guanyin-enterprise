import { MAX_WIKI_CHARACTERS } from "./knowledge-processing.mjs";

export function spreadsheetReview(sheets, numRows) {
  const intro = `## Excel 明细\n\n共 ${sheets.length} 张工作表，${numRows} 行有效数据。审核发布后可按单元格内容检索明细。完整表格请下载原文。`;
  const headings = sheets.map(({ name, rows }) => `- ${name}（${rows.length} 行）`);
  let draft = intro + "\n\n";
  for (const heading of headings) {
    if (draft.length + heading.length + 2 > MAX_WIKI_CHARACTERS) break;
    draft += heading + "\n";
  }
  return draft.trimEnd();
}

export async function spreadsheetSearch(c, libraries, query) {
  const exact = query.trim().toLowerCase();
  const identifiers = exact.match(/[a-z0-9]+(?:[._:/@-][a-z0-9]+)*/g) || [];
  const terms = [...new Set([exact, ...identifiers.filter((term) => term.length >= 4 && /\d/.test(term)).slice(0, 8)])];
  await c.query("SET LOCAL statement_timeout='15s'");
  return (await c.query(`
    WITH hits AS MATERIALIZED (
      SELECT r.*,d.title,d.library_id,k.name AS library_name,m.match_at,
             strpos(lower(r.content),$2) > 0 AS exact
      FROM knowledge_spreadsheet_rows r
      JOIN knowledge_documents d ON d.id=r.document_id AND d.published_version=r.version
      JOIN knowledge_libraries k ON k.id=d.library_id
      CROSS JOIN LATERAL (
        SELECT COALESCE(NULLIF(strpos(lower(r.content),$2),0),min(NULLIF(strpos(lower(r.content),t.term),0))) AS match_at
        FROM unnest($3::text[]) AS t(term)
      ) m
      WHERE d.library_id=ANY($1::uuid[]) AND NOT d.deleted AND NOT k.deleted
        AND m.match_at IS NOT NULL
      ORDER BY exact DESC,r.document_id,r.sheet,r.row_number LIMIT 8
    )
    SELECT h.document_id,h.version,h.row_number AS position,h.sheet,h.row_number,h.title,h.library_id,h.library_name,
           'spreadsheet' AS match_type,1::float8 AS score,
           '工作表 '||h.sheet||' · 第 '||h.row_number||' 行' || E'\\n' ||
             CASE WHEN header.row_number < h.row_number THEN '表首参考行：'||left(header.content,600)||E'\\n' ELSE '' END ||
             CASE WHEN length(h.content)<=6000 THEN h.content ELSE
               (CASE WHEN h.match_at>301 THEN '…' ELSE '' END) ||
               substring(h.content FROM greatest(1,h.match_at-300) FOR 6000) ||
               (CASE WHEN greatest(1,h.match_at-300)+5999<length(h.content) THEN '…' ELSE '' END)
             END AS content
    FROM hits h
    CROSS JOIN LATERAL (SELECT r.row_number,r.content FROM knowledge_spreadsheet_rows r
      WHERE r.document_id=h.document_id AND r.version=h.version AND r.sheet=h.sheet
      ORDER BY r.row_number LIMIT 1) header
    ORDER BY h.exact DESC,h.document_id,h.sheet,h.row_number`, [libraries, exact, terms])).rows;
}

// Join overlapping vertical merges across columns before assigning rows to groups.
export function spreadsheetSections(sheets, limit = 2000) {
  const sections = [];
  for (const { name, rows, verticalMerges } of sheets) {
    const groups = [];
    for (const range of [...verticalMerges].sort((a, b) => a.start - b.start)) {
      const previous = groups.at(-1);
      if (previous && range.start <= previous.end)
        previous.end = Math.max(previous.end, range.end);
      else groups.push({ ...range });
    }

    const tableContext = (groups.length
      ? rows.filter((row) => row.number < groups[0].start).slice(0, 3)
      : rows.slice(0, 1)
    ).map((row) => row.text).join("\n");
    const context = tableContext.length > 600
      ? tableContext.slice(0, 600).replace(/[\uD800-\uDBFF]$/, "") + "…"
      : tableContext;
    const heading = `工作表：${name}${context ? "\n表首参考行：\n" + context : ""}`;
    const rowGroups = [];
    let groupIndex = 0;
    for (const row of rows) {
      while (groups[groupIndex]?.end < row.number) groupIndex++;
      const range = groups[groupIndex];
      const group = range?.start <= row.number ? range : null;
      const previous = rowGroups.at(-1);
      if (group && previous?.range === group) previous.rows.push(row);
      else rowGroups.push({ range: group, rows: [row] });
    }

    let pending = [];
    let size = heading.length;
    const totalSize = (block) => block.text.length + 2;
    const flush = () => {
      if (!pending.length) return;
      sections.push({
        text: [heading, ...pending.map((block) => block.text)].join("\n\n"),
        locations: pending.map((block) => block.location),
      });
      pending = [];
      size = heading.length;
    };
    for (const { range, rows: groupRows } of rowGroups) {
      const title = range ? `合并组：第 ${range.start}–${range.end} 行\n` : "";
      const lines = groupRows.map((row) => `第 ${row.number} 行：${row.text}`);
      let start = 0;
      while (start < lines.length) {
        let end = start + 1;
        let length = heading.length + title.length + lines[start].length + 2;
        while (end < lines.length && length + lines[end].length + 1 <= limit) {
          length += lines[end].length + 1;
          end++;
        }
        const first = groupRows[start];
        const last = groupRows[end - 1];
        const block = {
          text: title + lines.slice(start, end).join("\n"),
          location: `${name}，第 ${first.number}–${last.number} 行`,
        };
        if (size + totalSize(block) > limit) flush();
        pending.push(block);
        size += totalSize(block);
        start = end;
      }
    }
    flush();
  }
  return sections;
}
