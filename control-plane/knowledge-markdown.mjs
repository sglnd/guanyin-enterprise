import { cleanContent, splitContent } from "./knowledge-processing.mjs";

const fenceStart = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const headingStart = /^ {0,3}#{1,6}(?:\s|$)/;
const pageLabel = /^\[(第 \d+ 页)\]$/;
const columnCount = (line) => {
  const trimmed = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return trimmed.split(/(?<!\\)\|/).length;
};
function startsTable(line, next) {
  return Boolean(next && line.includes("|") && next.includes("|") &&
    /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(next) &&
    columnCount(line) === columnCount(next));
}

export const markdownRow = (cells) =>
  `| ${cells.map((cell) => String(cell).replace(/\|/g, "\\|")).join(" | ")} |`;

export function packSections(parts, limit) {
  const sections = [];
  for (const part of parts) {
    const last = sections.at(-1);
    if (last && last.text.length + part.text.length + 2 <= limit) {
      last.text += "\n\n" + part.text;
      for (const location of part.locations)
        if (!last.locations.includes(location)) last.locations.push(location);
    } else sections.push({ text: part.text, locations: [...part.locations] });
  }
  return sections;
}

export function markdownSections(content, options, pageLocation) {
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  const parts = [];
  const pageHeading = pageLocation ? `## ${pageLocation}` : "";
  let heading = "";
  const context = () => [pageHeading, heading].filter(Boolean).join("\n\n");
  const lineRange = (first, last) => first + 1 === last ?
    `第 ${last} 行` : `第 ${first + 1}–${last} 行`;
  const add = (body, first, last, prefix = context(), repeatedHeader) => {
    if (!body.trim()) return;
    parts.push({
      text: prefix ? `${prefix}\n\n${body}` : body,
      locations: pageLocation ? [pageLocation] : [
        ...(repeatedHeader ? [repeatedHeader] : []),
        lineRange(first, last),
      ],
    });
  };
  const limits = () => Math.max(200, options.chunkSize - (context() ? context().length + 2 : 0));
  const sectionHeading = (line) => line.slice(0, 180).replace(/[\uD800-\uDBFF]$/, "");
  const startsSetext = (index) =>
    /^ {0,3}[^\s|>]/.test(lines[index]) && /^ {0,3}(?:=+|-+)\s*$/.test(lines[index + 1] || "");
  let start = 0;
  while (start < lines.length) {
    const line = lines[start];
    if (!line.trim()) {
      start++;
      continue;
    }
    const fence = fenceStart.exec(line);
    if (fence) {
      let end = start + 1;
      while (end < lines.length) {
        const closing = fenceStart.exec(lines[end]);
        if (closing?.[2][0] === fence[2][0] && closing[2].length >= fence[2].length && !closing[3].trim()) break;
        end++;
      }
      const closer = lines[end] ?? fence[2];
      const headerSize = line.length + closer.length + 2;
      let first = start + 1;
      do {
        let last = first;
        let size = headerSize;
        while (last < end && (last === first || size + lines[last].length + 1 <= limits()))
          size += lines[last++].length + 1;
        add([line, ...lines.slice(first, last), closer].join("\n"),
          first === start + 1 ? start : first, last === end && end < lines.length ? end + 1 : last);
        first = last;
      } while (first < end);
      start = Math.min(lines.length, end + 1);
      continue;
    }
    if (startsTable(line, lines[start + 1])) {
      const header = [line, lines[start + 1]];
      let first = start + 2;
      do {
        let last = first;
        let size = header[0].length + header[1].length + 1;
        while (lines[last]?.includes("|") && !startsTable(lines[last], lines[last + 1]) &&
          (last === first || size + lines[last].length + 1 <= limits()))
          size += lines[last++].length + 1;
        add([...header, ...lines.slice(first, last)].join("\n"),
          first === start + 2 ? start : first, last, context(),
          first === start + 2 ? undefined : lineRange(start, start + 2));
        first = last;
      } while (lines[first]?.includes("|") && !startsTable(lines[first], lines[first + 1]));
      start = first;
      continue;
    }
    const page = pageLabel.exec(line);
    if (page || headingStart.test(line) || startsSetext(start)) {
      const end = page || headingStart.test(line) ? start + 1 : start + 2;
      const title = end === start + 1
        ? (page ? `## ${page[1]}` : line)
        : `${lines[start + 1].trimStart()[0] === "=" ? "#" : "##"} ${line.trim()}`;
      add(lines.slice(start, end).join("\n"), start, end, pageHeading);
      heading = sectionHeading(title);
      start = end;
      continue;
    }
    let end = start + 1;
    while (end < lines.length && !pageLabel.test(lines[end]) && !headingStart.test(lines[end]) && !fenceStart.test(lines[end]) &&
      !startsTable(lines[end], lines[end + 1]) && !startsSetext(end)) end++;
    const prose = lines.slice(start, end).join("\n");
    const chunkSize = limits();
    const overlap = Math.min(options.overlap, Math.floor(chunkSize / 4));
    let offset = 0;
    for (const part of splitContent(prose, { ...options, chunkSize, overlap, cleanText: false })) {
      const firstLine = start + (prose.slice(0, offset).match(/\n/g)?.length || 0);
      const lastLine = firstLine + (part.trimEnd().match(/\n/g)?.length || 0) + 1;
      add(options.cleanText ? cleanContent(part) : part, firstLine, Math.min(lastLine, end));
      const boundary = offset + part.length;
      offset = Math.max(offset + 1, boundary - overlap);
      if (offset < boundary && /[\uDC00-\uDFFF]/.test(prose[offset])) offset++;
    }
    start = end;
  }
  return parts;
}

export function markdownWikiChunks(content, options) {
  return packSections(markdownSections(content, options), options.chunkSize)
    .map(({ text }) => text);
}
