import * as fs from "fs";
import * as path from "path";
import { StringDecoder } from "string_decoder";

export function nowIso(): string {
  return new Date().toISOString();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function normalizeAbs(p: string): string {
  return path.resolve(p);
}

export async function statWithRetry(absPath: string): Promise<fs.Stats | null> {
  const attempts = [0, 25, 75, 150, 300];
  for (const ms of attempts) {
    if (ms) await sleep(ms);
    try {
      return await fs.promises.stat(absPath);
    } catch (e: any) {
      if (e?.code === "ENOENT") return null;
      if (e?.code === "EACCES" || e?.code === "EBUSY") continue;
      return null;
    }
  }
  return null;
}

export type ReadChunkResult = {
  bytesRead: number;
  text: string;
};

/**
 * Read a byte range and decode as UTF-8 without loading the whole file into memory.
 * Caller provides a StringDecoder so multi-byte sequences are handled across chunks.
 */
export async function readFileChunkTextWithRetry(
  absPath: string,
  start: number,
  size: number,
  decoder: StringDecoder,
  maxChunkBytes = 64 * 1024
): Promise<ReadChunkResult | null> {
  if (size <= 0) return { bytesRead: 0, text: "" };

  const attempts = [0, 25, 75, 150, 300];
  for (const ms of attempts) {
    if (ms) await sleep(ms);
    let fh: fs.promises.FileHandle | undefined;
    try {
      fh = await fs.promises.open(absPath, "r");
      let remaining = size;
      let offset = start;
      let bytesReadTotal = 0;
      let text = "";

      while (remaining > 0) {
        const chunkSize = Math.min(remaining, maxChunkBytes);
        const buf = Buffer.allocUnsafe(chunkSize);
        const { bytesRead } = await fh.read(buf, 0, chunkSize, offset);
        if (bytesRead <= 0) break;
        bytesReadTotal += bytesRead;
        offset += bytesRead;
        remaining -= bytesRead;
        text += decoder.write(buf.subarray(0, bytesRead));
      }

      return { bytesRead: bytesReadTotal, text };
    } catch (e: any) {
      if (e?.code === "ENOENT") return null;
      if (e?.code === "EACCES" || e?.code === "EBUSY") continue;
      return null;
    } finally {
      try {
        await fh?.close();
      } catch {
        // ignore
      }
    }
  }

  return null;
}

export async function statKind(absPath: string): Promise<"file" | "dir" | "missing"> {
  try {
    const st = await fs.promises.stat(absPath);
    if (st.isDirectory()) return "dir";
    if (st.isFile()) return "file";
    return "missing";
  } catch (e: any) {
    if (e?.code === "ENOENT") return "missing";
    return "missing";
  }
}

export async function listDirAbs(absDir: string): Promise<string[]> {
  try {
    const entries = await fs.promises.readdir(absDir, { withFileTypes: true });
    return entries.map((e) => path.join(absDir, e.name));
  } catch {
    return [];
  }
}


