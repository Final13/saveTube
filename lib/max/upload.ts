import { open, stat } from "node:fs/promises";
import { createMaxUploadSession, MaxApiError, MaxNetworkError } from "@/lib/max/api";

const CHUNK_SIZE = 8 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = 120_000;

class MaxUploadSessionError extends Error {}

interface UploadSession {
  url: string;
  token: string | null;
  offset: number;
  checkpointValid: boolean;
}

function parseUploadAcknowledgement(
  body: string,
  headers: Headers,
  start: number,
  end: number,
  fileSize: number,
): number | null {
  const candidates = [headers.get("content-range"), headers.get("range"), body];
  for (const candidate of candidates) {
    const match = candidate?.match(/^\s*(?:bytes[ =])?(\d+)-(\d+)\/(\d+)\s*$/i);
    if (!match) continue;
    const firstByte = Number(match[1]);
    if (
      (firstByte !== 0 && firstByte !== start) ||
      Number(match[2]) !== end ||
      Number(match[3]) !== fileSize
    ) {
      return null;
    }
    return end + 1;
  }
  return null;
}

function responseCode(body: string): string | null {
  try {
    const data = JSON.parse(body);
    return typeof data?.code === "string" ? data.code : null;
  } catch {}
  return body.match(/<code>([^<]+)<\/code>/i)?.[1] ?? null;
}

function responseToken(body: string): string | null {
  try {
    const data = JSON.parse(body);
    return typeof data?.token === "string" && data.token ? data.token : null;
  } catch {}
  return null;
}

export function makeMaxUploadFileName(value: string): string {
  const cleaned = value
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.mp4$/i, "")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  const base = Array.from(cleaned || "SaveTube")
    .slice(0, 196)
    .join("")
    .replace(/[.\s]+$/g, "");
  return `${base || "SaveTube"}.mp4`;
}

function asciiMaxFileName(fileName: string): string {
  const ascii = fileName
    .normalize("NFKD")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/[^A-Za-z0-9_.-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[_.-]+|[_.-]+$/g, "");
  return ascii || "SaveTube.mp4";
}

export function makeMaxContentDisposition(fileName: string): string {
  return `attachment; filename=${asciiMaxFileName(fileName)}; filename*=UTF-8''${encodeMaxFileName(fileName)}`;
}

function encodeMaxFileName(fileName: string): string {
  return encodeURIComponent(fileName).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function parseOffsetValue(value: unknown, lastByte: boolean, fileSize: number): number | null {
  const numeric = Number(value);
  if (!Number.isSafeInteger(numeric)) return null;
  const offset = numeric + (lastByte ? 1 : 0);
  return offset >= 0 && offset <= fileSize ? offset : null;
}

function offsetFromObject(value: unknown, fileSize: number): number | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  for (const [key, nested] of Object.entries(value)) {
    const normalized = key.toLowerCase().replace(/[-_]/g, "");
    if (["offset", "uploadedoffset", "uploadedbytes"].includes(normalized)) {
      const parsed = parseOffsetValue(nested, false, fileSize);
      if (parsed !== null) return parsed;
    }
    if (["lastbyte", "lastuploadedbyte", "lastsuccessfullyuploadedbyte"].includes(normalized)) {
      const parsed = parseOffsetValue(nested, true, fileSize);
      if (parsed !== null) return parsed;
    }
    if (nested && typeof nested === "object") {
      const parsed = offsetFromObject(nested, fileSize);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

async function getServerOffset(
  uploadUrl: string,
  fileSize: number,
  signal: AbortSignal,
): Promise<number | null> {
  let response: Response;
  try {
    response = await fetch(uploadUrl, {
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    });
  } catch (error) {
    throw new MaxNetworkError("MAX upload status is unavailable", error);
  }
  if (response.status === 404 || response.status === 410 || response.status === 416) return null;
  const text = await response.text();
  if (!response.ok) {
    const code = responseCode(text);
    if (response.status === 429 || response.status >= 500) {
      throw new MaxApiError("MAX upload status failed", response.status, code);
    }
    return null;
  }

  for (const headerName of ["content-range", "range"]) {
    const header = response.headers.get(headerName);
    const match = header?.match(/bytes[ =](\d+)-(\d+)\//i);
    if (match) return parseOffsetValue(match[2], true, fileSize);
  }
  try {
    const parsed = offsetFromObject(JSON.parse(text), fileSize);
    if (parsed !== null) return parsed;
  } catch {}
  const xmlOffset = text.match(/<(?:offset|uploaded_offset|uploaded_bytes)>(\d+)<\//i);
  if (xmlOffset) return parseOffsetValue(xmlOffset[1], false, fileSize);
  const xmlLastByte = text.match(/<(?:last_byte|last_uploaded_byte)>(\d+)<\//i);
  if (xmlLastByte) return parseOffsetValue(xmlLastByte[1], true, fileSize);
  return null;
}

export async function uploadMaxResumable(input: {
  filePath: string;
  fileSize: number;
  downloadName: string;
  type: "video" | "file";
  existing: { url: string | null; token: string | null; offset: number; checkpointValid: boolean };
  signal: AbortSignal;
  onSession: (session: { url: string; token: string | null; offset: number }) => Promise<void>;
  onToken: (token: string) => Promise<void>;
  onOffset: (offset: number, checkpointValid: boolean) => Promise<void>;
  onProgress: (ratio: number) => void;
}): Promise<string> {
  const { filePath, fileSize, signal, onSession, onToken, onOffset, onProgress } = input;
  const actualSize = (await stat(filePath)).size;
  if (actualSize !== fileSize || fileSize <= 0) {
    throw new Error("Размер собранного видео изменился, требуется новая сборка.");
  }

  let session: UploadSession;
  let resets = 0;
  if (input.existing.url && (input.existing.token || input.type === "file")) {
    session = {
      url: input.existing.url,
      token: input.existing.token,
      offset: input.existing.offset,
      checkpointValid: input.existing.checkpointValid,
    };
    const serverOffset = await getServerOffset(session.url, fileSize, signal);
    if (serverOffset === null && !session.checkpointValid) {
      const fresh = await createMaxUploadSession(signal, input.type);
      session = { ...fresh, offset: 0, checkpointValid: false };
      await onSession(session);
    } else if (serverOffset !== null) {
      if (serverOffset !== session.offset) {
        session.offset = serverOffset;
        await onOffset(serverOffset, true);
      }
      session.checkpointValid = true;
    }
  } else {
    const fresh = await createMaxUploadSession(signal, input.type);
    session = { ...fresh, offset: 0, checkpointValid: false };
    await onSession(session);
  }

  if (input.type === "file" && !session.token && session.offset >= fileSize) {
    session.offset = Math.max(0, fileSize - CHUNK_SIZE);
    session.checkpointValid = false;
    await onOffset(session.offset, false);
  }

  const fileName = makeMaxUploadFileName(input.downloadName);
  const contentDisposition = makeMaxContentDisposition(fileName);
  const utf8HeaderFileName = Buffer.from(fileName, "utf8").toString("latin1");
  const handle = await open(filePath, "r");
  try {
    while (session.offset < fileSize) {
      if (signal.aborted) throw new MaxNetworkError("Upload cancelled", signal.reason);
      const start = session.offset;
      const end = Math.min(fileSize - 1, start + CHUNK_SIZE - 1);
      session.checkpointValid = false;
      await onOffset(start, false);
      const buffer = Buffer.allocUnsafe(end - start + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      if (bytesRead !== buffer.length) throw new Error("Не удалось прочитать фрагмент видео.");
      let response: Response;
      try {
        response = await fetch(session.url, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-binary; charset=x-user-defined",
            "Content-Range": `bytes ${start}-${end}/${fileSize}`,
            "Content-Disposition": contentDisposition,
            "X-File-Name": utf8HeaderFileName,
            "X-Uploading-Mode": "parallel",
          },
          body: buffer,
          signal: AbortSignal.any([signal, AbortSignal.timeout(UPLOAD_TIMEOUT_MS)]),
        });
      } catch (error) {
        throw new MaxNetworkError("MAX upload was interrupted", error);
      }
      const text = await response.text();
      const code = responseCode(text);
      if (
        response.status === 416 ||
        code === "REQUESTED_RANGE_NOT_SATISFIABLE" ||
        code === "INTERNAL_SERVER_ERROR"
      ) {
        if (++resets > 2) throw new MaxUploadSessionError("MAX upload session keeps failing.");
        const fresh = await createMaxUploadSession(signal, input.type);
        session = { ...fresh, offset: 0, checkpointValid: false };
        await onSession(session);
        onProgress(0);
        continue;
      }
      if (!response.ok) {
        throw new MaxApiError(`MAX upload HTTP ${response.status}`, response.status, code);
      }
      if (/<retval>\s*0\s*<\/retval>/i.test(text)) {
        throw new MaxUploadSessionError("MAX rejected the uploaded file.");
      }
      const uploadedToken = input.type === "file" ? responseToken(text) : null;
      if (uploadedToken && end + 1 === fileSize) {
        session.token = uploadedToken;
        await onToken(uploadedToken);
      }
      let acknowledgedOffset = parseUploadAcknowledgement(
        text,
        response.headers,
        start,
        end,
        fileSize,
      );
      if (acknowledgedOffset === null && uploadedToken && end + 1 === fileSize) {
        acknowledgedOffset = fileSize;
      }
      if (acknowledgedOffset === null) {
        throw new MaxUploadSessionError("MAX returned an invalid upload checkpoint.");
      }
      session.offset = acknowledgedOffset;
      await onOffset(session.offset, true);
      session.checkpointValid = true;
      onProgress(session.offset / fileSize);
    }
  } finally {
    await handle.close();
  }
  if (!session.token) throw new Error("MAX не вернул token загруженного файла.");
  return session.token;
}
