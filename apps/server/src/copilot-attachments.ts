import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";

const maxBytes = 10 * 1024 * 1024;
export const copilotSendLimit = Math.ceil(maxBytes / 3) * 4 + 120_000;

function contentType(bytes: Buffer) {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (/^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6))) return "image/gif";
  if (bytes.toString("latin1", 0, 5) === "%PDF-") return "application/pdf";
  if (!bytes.includes(0) && isUtf8(bytes)) return "text/plain";
  throw new Error("暂不支持此格式，请选择 UTF-8 文本、代码、PDF 或常见图片。");
}

// Only inline bytes are accepted. Never forward paths or client-supplied SDK objects.
export function copilotAttachments(input: unknown) {
  if (input === undefined) return;
  if (!Array.isArray(input) || input.length < 1 || input.length > 6) throw new Error("每条消息可添加 1 至 6 个附件。");
  let total = 0;
  const hash = createHash("sha256");
  const blobs = input.map(item => {
    const { name, data } = item ?? {};
    if (typeof name !== "string" || !name.trim() || name.length > 255 || /[\\/\x00-\x1f\x7f]/.test(name) || name === "." || name === "..")
      throw new Error("附件名称无效，请重命名后重试。");
    if (typeof data !== "string" || !data || data.length > copilotSendLimit) throw new Error("附件内容无效或为空。");
    const bytes = Buffer.from(data, "base64");
    total += bytes.length;
    if (total > maxBytes) throw new Error("附件合计不能超过 10 MB。");
    if (!bytes.length || bytes.toString("base64") !== data) throw new Error("附件内容不完整，请重新选择。");
    hash.update(JSON.stringify([name, bytes.length])).update(bytes);
    return { type: "blob" as const, displayName: name, mimeType: contentType(bytes), data };
  });
  return { blobs, digest: hash.digest("hex") };
}
