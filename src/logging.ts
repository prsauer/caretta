import * as fs from "fs";
import * as path from "path";
import { LOG_PREFIX, LOG_SUFFIX, SESSION_DIR } from "./config";

export function logFilePathForAlias(alias: string): string {
  return path.resolve(SESSION_DIR, `${LOG_PREFIX}${alias}${LOG_SUFFIX}`);
}

const writeCounters = new Map<string, number>();

function csvEscape(value: string): string {
  // RFC4180-ish: quote if contains comma/quote/newline; double quotes inside quotes.
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function parseLineInfoToken(token: string): { lines: string; reason: string } {
  // token examples:
  // - "lines=977-994"
  // - "lines=unknown,reason=no_growth"
  // - "lines=unknown,reason=first_seen"
  let lines = "";
  let reason = "";

  for (const part of token.split(",")) {
    const [k, ...rest] = part.split("=");
    const v = rest.join("=");
    if (k === "lines") lines = v;
    else if (k === "reason") reason = v;
  }

  return { lines, reason };
}

export type WriteOffsets = {
  byteStart?: number;
  byteEnd?: number;
  bytesWritten?: number;
};

export async function appendLog(
  alias: string,
  timestampIso: string,
  lineInfoToken: string,
  offsets?: WriteOffsets
): Promise<void> {
  const { lines, reason } = parseLineInfoToken(lineInfoToken);
  const filePath = logFilePathForAlias(alias);

  const writeNumber = (writeCounters.get(alias) ?? 0) + 1;
  writeCounters.set(alias, writeNumber);

  const fh = await fs.promises.open(filePath, "a+");
  try {
    const st = await fh.stat();
    if (st.size === 0) {
      await fh.writeFile(
        "write_number,alias,timestamp,byte_start,byte_end,bytes_written,lines,reason\n",
        {
          encoding: "utf8",
        }
      );
    }

    const row =
      [
        String(writeNumber),
        csvEscape(alias),
        csvEscape(timestampIso),
        offsets?.byteStart === undefined ? "" : String(offsets.byteStart),
        offsets?.byteEnd === undefined ? "" : String(offsets.byteEnd),
        offsets?.bytesWritten === undefined ? "" : String(offsets.bytesWritten),
        csvEscape(lines),
        csvEscape(reason),
      ].join(",") + "\n";

    await fh.writeFile(row, { encoding: "utf8" });
  } finally {
    await fh.close();
  }
}
