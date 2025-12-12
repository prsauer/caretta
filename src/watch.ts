import * as fs from "fs";
import * as path from "path";
import { Aliases } from "./aliases";
import { ALIASES_FILE, shouldIgnorePath } from "./config";
import { AppendLineTracker } from "./appendLineTracker";
import {
  listDirAbs,
  normalizeAbs,
  nowIso,
  statKind,
  statWithRetry,
} from "./fsio";
import { appendLog } from "./logging";
import { resetSessionDir } from "./session";

type WatchTarget = {
  kind: "file" | "dir";
  absPath: string;
};

async function collectInitialTargets(
  inputPaths: string[]
): Promise<WatchTarget[]> {
  const targets: WatchTarget[] = [];
  const toProcess = (inputPaths.length ? inputPaths : ["."]).map(normalizeAbs);

  for (const p of toProcess) {
    const kind = await statKind(p);
    if (kind === "dir") targets.push({ kind: "dir", absPath: p });
    else if (kind === "file") targets.push({ kind: "file", absPath: p });
  }

  return targets;
}

type WatcherEntry = { watcher: fs.FSWatcher; absDir: string };

export async function run(argv: string[]): Promise<void> {
  await resetSessionDir();
  const watchPaths: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--watch" || a === "-w") {
      const v = argv[i + 1];
      if (!v) throw new Error("Missing value after --watch");
      watchPaths.push(v);
      i++;
    } else if (a === "--help" || a === "-h") {
      console.log(
        [
          "caretta - watch files/folders and log line ranges written",
          "",
          "Usage:",
          "  caretta --watch <path> [--watch <path> ...]",
          "  caretta                (defaults to current directory)",
          "",
          "Outputs (in current directory):",
          `  ${path.basename(ALIASES_FILE)}  (alias directory)`,
          "  caretta_f000001.log ... (per-file logs)",
        ].join("\n")
      );
      process.exit(0);
    }
  }

  const aliases = await Aliases.load();
  // Always write the aliases file once per run so the session folder has the directory present,
  // without forcing any per-file alias creation at startup.
  await aliases.save();
  const lineTracker = new AppendLineTracker();
  const targets = await collectInitialTargets(watchPaths);

  // NOTE: We intentionally do NOT pre-enumerate / baseline files at startup.
  // Baselines and aliases are created only when a file actually changes.

  const dirWatchers = new Map<string, WatcherEntry>();
  const pendingByFile = new Map<string, NodeJS.Timeout>();

  const scheduleHandleFile = (absFile: string) => {
    if (shouldIgnorePath(absFile)) return;

    const existing = pendingByFile.get(absFile);
    if (existing) clearTimeout(existing);

    const to = setTimeout(async () => {
      pendingByFile.delete(absFile);

      const st = await statWithRetry(absFile);
      if (!st) {
        // File missing: treat as deletion *only if we had already assigned an alias*.
        const existingAlias = aliases.getAlias(absFile);
        if (!existingAlias) return;
        await appendLog(
          existingAlias,
          nowIso(),
          "lines=unknown,reason=deleted"
        );
        return;
      }
      if (!st.isFile()) return;

      const alias = aliases.getOrCreateAlias(absFile);
      const { lineInfoToken, byteStart, byteEnd, bytesWritten } =
        await lineTracker.onFileStat(absFile, st);
      await aliases.save();
      await appendLog(alias, nowIso(), lineInfoToken, {
        byteStart,
        byteEnd,
        bytesWritten,
      });
    }, 75);

    pendingByFile.set(absFile, to);
  };

  const ensureWatchDir = async (absDir: string) => {
    absDir = normalizeAbs(absDir);
    if (dirWatchers.has(absDir)) return;
    if (shouldIgnorePath(absDir)) return;

    let watcher: fs.FSWatcher;
    try {
      watcher = fs.watch(
        absDir,
        { persistent: true },
        async (_eventType, filename) => {
          // On some platforms / situations, filename can be null.
          // Treat this as "unknown" and do NOT enumerate the whole directory, or we'll create noise.
          if (!filename) return;

          const child = path.join(absDir, filename.toString());
          if (shouldIgnorePath(child)) return;

          const kind = await statKind(child);
          if (kind === "file") {
            scheduleHandleFile(child);
          } else if (kind === "dir") {
            await ensureWatchDir(child);
          } else {
            // missing: might be deletion; schedule to log if we had state
            scheduleHandleFile(child);
          }
        }
      );
    } catch {
      return;
    }

    dirWatchers.set(absDir, { watcher, absDir });

    // Best-effort recursion: watch existing subdirs only (don't touch files until they change).
    const children = await listDirAbs(absDir);
    for (const c of children) {
      if (shouldIgnorePath(c)) continue;
      const kind = await statKind(c);
      if (kind === "dir") {
        await ensureWatchDir(c);
      }
    }
  };

  // Start watching
  for (const t of targets) {
    if (t.kind === "dir") {
      await ensureWatchDir(t.absPath);
    } else {
      await ensureWatchDir(path.dirname(t.absPath));
    }
  }

  const shutdown = () => {
    for (const { watcher } of dirWatchers.values()) watcher.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  const watchedRoots = targets.map((t) => `${t.kind}:${t.absPath}`).join(", ");
  console.log(`caretta watching (${watchedRoots || "dir:."})`);
  console.log(`aliases: ${ALIASES_FILE}`);
}
