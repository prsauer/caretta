import * as path from "path";

export const SESSION_DIR = path.resolve(process.cwd(), ".session");
export const ALIASES_FILE = path.resolve(SESSION_DIR, "caretta-aliases.json");
export const LOG_PREFIX = "caretta_";
export const LOG_SUFFIX = ".csv";

// Keep the program from logging its own outputs / common noisy dirs
export const DEFAULT_IGNORED_DIRS = new Set(["node_modules", ".git"]);
export const DEFAULT_IGNORED_BASENAMES = new Set<string>([path.basename(ALIASES_FILE)]);

const CARETTA_DIST_DIR = path.resolve(process.cwd(), "dist");

function isSubPath(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function shouldIgnorePath(absPath: string): boolean {
  const base = path.basename(absPath);
  if (DEFAULT_IGNORED_BASENAMES.has(base)) return true;
  if (base.startsWith(LOG_PREFIX) && base.endsWith(LOG_SUFFIX)) return true;

  // Never watch our own session outputs.
  if (isSubPath(absPath, SESSION_DIR)) return true;

  // Only ignore *this project's* compiled output folder, not any arbitrary "dist" folder elsewhere.
  if (isSubPath(absPath, CARETTA_DIST_DIR)) return true;

  const parts = absPath.split(path.sep);
  for (const part of parts) {
    if (DEFAULT_IGNORED_DIRS.has(part)) return true;
  }
  return false;
}


