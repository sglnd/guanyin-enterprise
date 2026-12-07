import { knowledgeFileLimitMb } from "./public/app-knowledge-limits.js";
import { KnowledgeError as HttpError } from "./knowledge.mjs";
export async function receiveFile(req) {
  let filename;
  try {
    filename = decodeURIComponent(req.headers["x-file-name"] ?? "");
  } catch {
    throw new HttpError(400, "文件名无效，请重新选择");
  }
  if (!filename || filename.length > 120 || /[\/\\\x00-\x1f]/.test(filename))
    throw new HttpError(400, "文件名无效，请重新选择");
  const limitMb = knowledgeFileLimitMb(filename);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitMb * 1024 * 1024)
      throw new HttpError(413, `文件超过 ${limitMb}MB，请压缩或拆分后重试`);
    chunks.push(chunk);
  }
  if (!size) throw new HttpError(400, "文件为空，请重新选择");
  return { filename, bytes: Buffer.concat(chunks) };
}
