export const KNOWLEDGE_FILE_LIMIT_MB = 5;
export const KNOWLEDGE_XLSX_LIMIT_MB = 2;

export function supportsStructuredImport(filename) {
  return /\.(docx|md|pdf)$/i.test(filename);
}

export function knowledgeFileLimitMb(filename) {
  return /\.xlsx$/i.test(filename) ? KNOWLEDGE_XLSX_LIMIT_MB : KNOWLEDGE_FILE_LIMIT_MB;
}
