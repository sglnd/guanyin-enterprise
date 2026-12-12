export const KNOWLEDGE_FILE_LIMIT_MB = 5;
export const KNOWLEDGE_XLSX_LIMIT_MB = 2;

export function supportsStructuredImport(filename) {
  return /\.(docx|md|pdf|txt)$/i.test(filename);
}

export function isKnowledgeSpreadsheet(filename) {
  return /\.xlsx$/i.test(filename);
}

export function knowledgeFileLimitMb(filename) {
  return isKnowledgeSpreadsheet(filename) ? KNOWLEDGE_XLSX_LIMIT_MB : KNOWLEDGE_FILE_LIMIT_MB;
}
