import { StringDecoder } from "string_decoder";
import type * as fs from "fs";
import { readFileChunkTextWithRetry } from "./fsio";

type FileState = {
  lastBirthtimeMs: number;
  lastMtimeMs: number;
  lastSize: number;
  lineCountComplete: number; // number of '\n' terminated lines seen so far
  partialLine: string; // trailing partial (no '\n' yet)
  decoder: StringDecoder; // utf8 decoder for multi-byte boundaries
  baselined: boolean; // whether we've done an initial full scan to establish absolute line numbers
};

export type LineWriteInfo = {
  lineInfoToken: string; // e.g. "lines=12-15" or "lines=unknown"
  byteStart?: number;
  byteEnd?: number;
  bytesWritten?: number;
};

function normalizeNewlines(s: string): string {
  // Convert CRLF and CR to LF
  return s.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function applyText(state: FileState, chunkText: string): { completedLines: number; touchedAnyBytes: boolean } {
  if (chunkText.length === 0) return { completedLines: 0, touchedAnyBytes: false };

  const combined = normalizeNewlines(state.partialLine + chunkText);
  const parts = combined.split("\n");

  // last part is partial (no terminating '\n' in combined)
  state.partialLine = parts[parts.length - 1] ?? "";

  const completedLines = Math.max(0, parts.length - 1);
  state.lineCountComplete += completedLines;

  return { completedLines, touchedAnyBytes: true };
}

/**
 * Tracks "absolute line numbers written" WITHOUT diffing or storing full file text:
 * - Maintains lastSize + birthtimeMs to decide whether we're still reading the same file
 * - Reads only appended bytes [lastSize, size)
 * - Converts appended bytes into line numbers using newline counting + partial-line buffering
 *
 * For in-place edits where size doesn't grow (or shrinks), we do not attempt to compute lines
 * (because that would require diffing or scanning the entire file content for edits).
 */
export class AppendLineTracker {
  private stateByPath = new Map<string, FileState>();

  private getOrInit(absPath: string, stats: fs.Stats): FileState {
    const existing = this.stateByPath.get(absPath);
    if (existing) return existing;

    const st: FileState = {
      lastBirthtimeMs: stats.birthtimeMs ?? 0,
      lastMtimeMs: stats.mtimeMs ?? 0,
      lastSize: 0,
      lineCountComplete: 0,
      partialLine: "",
      decoder: new StringDecoder("utf8"),
      baselined: false,
    };
    this.stateByPath.set(absPath, st);
    return st;
  }

  /**
   * Updates internal state and returns a single token describing written line numbers.
   *
   * - Append growth => returns `lines=A-B` (or `lines=N-N` if bytes written but no newline yet)
   * - Non-append edit/truncate/replace => returns `lines=unknown,reason=...` and re-baselines state
   */
  async onFileStat(absPath: string, stats: fs.Stats): Promise<LineWriteInfo> {
    const state = this.getOrInit(absPath, stats);

    // First time we ever care about this file:
    // - establish absolute line count baseline so future appends have correct absolute numbering
    // - but we cannot know what changed before we first saw it, so we log as unknown.
    if (!state.baselined) {
      await this.rebaseline(absPath, stats);
      return { lineInfoToken: "lines=unknown,reason=first_seen" };
    }

    const birthDelta = Math.abs((stats.birthtimeMs ?? 0) - state.lastBirthtimeMs);
    const sizeDelta = (stats.size ?? 0) - state.lastSize;

    const stillSameFile = birthDelta < 1;
    const grew = sizeDelta > 0;
    const unchangedSizeButChanged = sizeDelta === 0 && (stats.mtimeMs ?? 0) !== state.lastMtimeMs;

    // Append case: same file + size grew
    if (stillSameFile && grew) {
      const prevComplete = state.lineCountComplete;
      const startOffset = state.lastSize;
      const readRes = await readFileChunkTextWithRetry(absPath, startOffset, sizeDelta, state.decoder);

      // If file disappeared between stat and read, treat as unknown.
      if (readRes === null) {
        state.lastBirthtimeMs = stats.birthtimeMs ?? 0;
        state.lastMtimeMs = stats.mtimeMs ?? 0;
        state.lastSize = stats.size ?? state.lastSize;
        return { lineInfoToken: "lines=unknown,reason=missing" };
      }

      const { bytesRead, text } = readRes;
      const { completedLines, touchedAnyBytes } = applyText(state, text);

      state.lastBirthtimeMs = stats.birthtimeMs ?? 0;
      state.lastMtimeMs = stats.mtimeMs ?? 0;
      state.lastSize = stats.size ?? state.lastSize;

      if (!touchedAnyBytes || bytesRead <= 0) return { lineInfoToken: "lines=0-0" };

      if (completedLines > 0) {
        const startLine = prevComplete + 1;
        const endLine = prevComplete + completedLines;
        return {
          lineInfoToken: `lines=${startLine}-${endLine}`,
          byteStart: startOffset,
          byteEnd: startOffset + bytesRead,
          bytesWritten: bytesRead,
        };
      }

      // Bytes were written but no newline yet: treat the current (partial) line as "written".
      const currentLine = prevComplete + 1;
      return {
        lineInfoToken: `lines=${currentLine}-${currentLine}`,
        byteStart: startOffset,
        byteEnd: startOffset + bytesRead,
        bytesWritten: bytesRead,
      };
    }

    // Non-append scenarios: we do NOT diff. Return explicit reasons.
    // We *re-baseline* by scanning the whole current file in chunks so future appends have
    // correct absolute line numbering, without storing full content.
    if (!stillSameFile || sizeDelta < 0 || unchangedSizeButChanged) {
      await this.rebaseline(absPath, stats);
      if (!stillSameFile) return { lineInfoToken: "lines=unknown,reason=replaced" };
      if (sizeDelta < 0) return { lineInfoToken: "lines=unknown,reason=shrank" };
      return { lineInfoToken: "lines=unknown,reason=no_growth" };
    }

    // Nothing meaningful changed (or we couldn't observe it)
    state.lastBirthtimeMs = stats.birthtimeMs ?? 0;
    state.lastMtimeMs = stats.mtimeMs ?? 0;
    state.lastSize = stats.size ?? state.lastSize;
    return { lineInfoToken: "lines=0-0" };
  }

  private async rebaseline(absPath: string, stats: fs.Stats): Promise<void> {
    // Reset state
    const state: FileState = {
      lastBirthtimeMs: stats.birthtimeMs ?? 0,
      lastMtimeMs: stats.mtimeMs ?? 0,
      lastSize: stats.size ?? 0,
      lineCountComplete: 0,
      partialLine: "",
      decoder: new StringDecoder("utf8"),
      baselined: true,
    };
    this.stateByPath.set(absPath, state);

    // Scan entire file in chunks to rebuild line counters without holding full text.
    if ((stats.size ?? 0) <= 0) return;
    const res = await readFileChunkTextWithRetry(absPath, 0, stats.size ?? 0, state.decoder);
    if (res === null) return;
    applyText(state, res.text);
  }
}


