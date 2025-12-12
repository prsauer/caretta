import * as fs from "fs";
import * as path from "path";

type AliasDb = {
  version: number;
  nextId?: number;
  aliasToPath: Record<string, string>;
  pathToAlias?: Record<string, string>;
};

function normalizeNewlines(s: string): string {
  return s.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

// Minimal RFC4180-ish CSV parser (supports quoted fields with commas/newlines and "" escaping).
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  const pushField = () => {
    row.push(field);
    field = "";
  };
  const pushRow = () => {
    // Skip trailing empty row at EOF if the file ends with a newline.
    if (row.length === 1 && row[0] === "" && rows.length === 0) return;
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;

    if (inQuotes) {
      if (ch === '"') {
        const next = text[i + 1];
        if (next === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      continue;
    }

    if (ch === ",") {
      pushField();
      continue;
    }

    if (ch === "\n") {
      pushField();
      pushRow();
      continue;
    }

    field += ch;
  }

  // Final field/row (if file doesn't end with newline).
  pushField();
  if (row.length > 1 || row[0] !== "") pushRow();

  return rows;
}

function asInt(s: string, name: string): number {
  const n = Number.parseInt(String(s), 10);
  if (!Number.isFinite(n) || n <= 0)
    throw new Error(`Invalid ${name}: ${JSON.stringify(s)}`);
  return n;
}

function parseLineRange(spec: string): { start: number; end: number } | null {
  const s = spec.trim();
  if (!s || s === "unknown") return null;
  const m = /^(\d+)(?:-(\d+))?$/.exec(s);
  if (!m) return null;
  const start = asInt(m[1]!, "line start");
  const end = m[2] ? asInt(m[2], "line end") : start;
  if (end < start)
    throw new Error(`Invalid line range: ${JSON.stringify(spec)}`);
  return { start, end };
}

function inferAliasFromLogFilename(logPath: string): string | null {
  const base = path.basename(logPath);
  // caretta_f000001.csv
  const m = /^caretta_(f\d{6})\.[^.]+$/.exec(base);
  return m ? m[1]! : null;
}

async function loadAliases(sessionDir: string): Promise<AliasDb> {
  const aliasesPath = path.resolve(sessionDir, "caretta-aliases.json");
  const raw = await fs.promises.readFile(aliasesPath, "utf8");
  const parsed = JSON.parse(raw) as AliasDb;
  if (!parsed || typeof parsed !== "object" || !parsed.aliasToPath) {
    throw new Error(`Invalid aliases file: ${aliasesPath}`);
  }
  return parsed;
}

async function main(argv: string[]): Promise<void> {
  const modeFlags = new Set([
    "--bytes",
    "--by-byte",
    "--byte",
    "--lines",
    "--by-line",
    "--line",
  ]);
  const positionals: string[] = [];
  let mode: "lines" | "bytes" = "lines";

  for (const a of argv) {
    if (a === "--help" || a === "-h") {
      // handled below
    } else if (modeFlags.has(a)) {
      if (a === "--bytes" || a === "--by-byte" || a === "--byte")
        mode = "bytes";
      if (a === "--lines" || a === "--by-line" || a === "--line")
        mode = "lines";
    } else if (a.startsWith("--mode=")) {
      const v = a.slice("--mode=".length);
      if (v === "lines" || v === "line") mode = "lines";
      else if (v === "bytes" || v === "byte") mode = "bytes";
      else
        throw new Error(
          `Invalid --mode value: ${JSON.stringify(v)} (expected lines|bytes)`
        );
    } else if (a === "--mode") {
      throw new Error(`Use --mode=lines or --mode=bytes`);
    } else {
      positionals.push(a);
    }
  }

  if (
    positionals.length < 2 ||
    argv.includes("--help") ||
    argv.includes("-h") ||
    positionals.length > 2
  ) {
    console.log(
      [
        "Usage:",
        "  npm run inspect -- <caretta_log.csv> <write_number> [--lines|--bytes|--mode=lines|--mode=bytes]",
        "",
        "Modes:",
        "  --lines (default): prints the original file lines recorded for that write",
        "  --bytes           : prints the exact byte range [byte_start, byte_end) recorded for that write",
      ].join("\n")
    );
    process.exit(positionals.length < 2 || positionals.length > 2 ? 1 : 0);
  }

  const logPath = path.resolve(positionals[0]!);
  const writeNumber = asInt(positionals[1]!, "write number");
  const sessionDir = path.dirname(logPath);

  const csvRaw = normalizeNewlines(await fs.promises.readFile(logPath, "utf8"));
  const rows = parseCsv(csvRaw);
  if (rows.length < 2) throw new Error(`No data rows in log: ${logPath}`);

  const header = rows[0]!.map((h) => h.trim());
  const idx: Record<string, number> = {};
  for (let i = 0; i < header.length; i++) idx[header[i]!] = i;

  const hasWriteNumber = Object.prototype.hasOwnProperty.call(
    idx,
    "write_number"
  );
  const dataRows = rows.slice(1);

  const get = (r: string[], col: string): string => {
    const i = idx[col];
    if (i === undefined) return "";
    return r[i] ?? "";
  };

  let selected: string[] | undefined;
  if (hasWriteNumber) {
    selected = dataRows.find(
      (r) => Number.parseInt(get(r, "write_number"), 10) === writeNumber
    );
  } else {
    // Legacy logs without an explicit write_number column: treat write_number as 1-based row index.
    selected = dataRows[writeNumber - 1];
  }

  if (!selected) {
    throw new Error(
      hasWriteNumber
        ? `No row with write_number=${writeNumber} in ${logPath}`
        : `No row #${writeNumber} (1-based) in ${logPath}`
    );
  }

  const alias = get(selected, "alias") || inferAliasFromLogFilename(logPath);
  if (!alias)
    throw new Error(
      `Could not determine alias (missing 'alias' column and not inferable from filename)`
    );

  const aliases = await loadAliases(sessionDir);
  const targetPath = aliases.aliasToPath[alias];
  if (!targetPath)
    throw new Error(
      `Alias ${alias} not found in aliases file in ${sessionDir}`
    );

  if (mode === "bytes") {
    const byteStartRaw = get(selected, "byte_start");
    const byteEndRaw = get(selected, "byte_end");
    const bytesWrittenRaw = get(selected, "bytes_written");

    if (!byteStartRaw || !byteEndRaw) {
      const reason = get(selected, "reason");
      console.log(
        `write_number=${writeNumber} alias=${alias} bytes=unknown${
          reason ? ` reason=${reason}` : ""
        }`
      );
      return;
    }

    const byteStart = Number.parseInt(byteStartRaw, 10);
    const byteEnd = Number.parseInt(byteEndRaw, 10);
    const bytesWritten = bytesWrittenRaw
      ? Number.parseInt(bytesWrittenRaw, 10)
      : NaN;

    if (!Number.isFinite(byteStart) || byteStart < 0)
      throw new Error(`Invalid byte_start: ${JSON.stringify(byteStartRaw)}`);
    if (!Number.isFinite(byteEnd) || byteEnd < byteStart)
      throw new Error(`Invalid byte_end: ${JSON.stringify(byteEndRaw)}`);

    const buf = await fs.promises.readFile(targetPath);
    if (byteStart > buf.length) {
      throw new Error(
        `Requested byte_start ${byteStart} beyond EOF (file has ${buf.length} bytes): ${targetPath}`
      );
    }
    const safeEnd = Math.min(byteEnd, buf.length);
    const slice = buf.subarray(byteStart, safeEnd);

    console.log(
      [
        `alias=${alias}`,
        `write_number=${writeNumber}`,
        `byte_start=${byteStart}`,
        `byte_end=${byteEnd}`,
        Number.isFinite(bytesWritten) ? `bytes_written=${bytesWritten}` : "",
      ]
        .filter(Boolean)
        .join(" ")
    );
    process.stdout.write(slice.toString("utf8"));
    if (safeEnd < byteEnd) {
      console.error(
        `\nWarning: requested byte_end ${byteEnd} beyond EOF (printed through ${safeEnd}; file has ${buf.length} bytes)`
      );
    }
    return;
  }

  // mode === "lines"
  const linesSpec = get(selected, "lines");
  const range = parseLineRange(linesSpec);
  if (!range) {
    const reason = get(selected, "reason");
    console.log(
      `write_number=${writeNumber} alias=${alias} lines=${
        linesSpec || "unknown"
      }${reason ? ` reason=${reason}` : ""}`
    );
    return;
  }

  const fileRaw = normalizeNewlines(
    await fs.promises.readFile(targetPath, "utf8")
  );
  const trimmed = fileRaw.endsWith("\n") ? fileRaw.slice(0, -1) : fileRaw;
  const fileLines = trimmed.length ? trimmed.split("\n") : [];

  if (range.start > fileLines.length) {
    throw new Error(
      `Requested start line ${range.start} beyond EOF (file has ${fileLines.length} lines): ${targetPath}`
    );
  }
  const end = Math.min(range.end, fileLines.length);

  for (let ln = range.start; ln <= end; ln++) {
    const line = fileLines[ln - 1] ?? "";
    console.log(`${ln}|${line}`);
  }
  if (end < range.end) {
    console.error(
      `Warning: requested end line ${range.end} beyond EOF (printed through ${end}; file has ${fileLines.length} lines)`
    );
  }
}

main(process.argv.slice(2)).catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
