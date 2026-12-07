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
