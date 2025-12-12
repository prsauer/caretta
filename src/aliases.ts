import * as fs from "fs";
import * as path from "path";
import { ALIASES_FILE, LOG_PREFIX, LOG_SUFFIX, SESSION_DIR } from "./config";

export type AliasDb = {
  version: 1;
  nextId: number;
  aliasToPath: Record<string, string>;
  pathToAlias: Record<string, string>;
};

function normalizeAbs(p: string): string {
  return path.resolve(p);
}

export class Aliases {
  private db: AliasDb;

  private constructor(db: AliasDb) {
    this.db = db;
  }

  static async load(): Promise<Aliases> {
    // If the file exists but is invalid/corrupt, do NOT silently reset, or aliases will mismatch log filenames.
    try {
      const raw = await fs.promises.readFile(ALIASES_FILE, "utf8");
      const parsed = JSON.parse(raw) as AliasDb;
      if (parsed?.version !== 1) throw new Error("Bad aliases version");
      const inst = new Aliases(parsed);
      await inst.bumpNextIdPastExistingLogFiles();
      return inst;
    } catch (e: any) {
      if (e?.code === "ENOENT") {
        const fresh: AliasDb = { version: 1, nextId: 1, aliasToPath: {}, pathToAlias: {} };
        const inst = new Aliases(fresh);
        await inst.bumpNextIdPastExistingLogFiles();
        return inst;
      }
      throw new Error(
        `Failed to load aliases file ${ALIASES_FILE}. Refusing to reset aliases automatically because it would desync log filenames. ` +
          `Fix or delete the file explicitly if you want a fresh run.`
      );
    }
  }

  async save(): Promise<void> {
    // Atomic-ish write: write temp then rename to avoid partial/corrupt JSON on crash.
    const tmp = `${ALIASES_FILE}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(this.db, null, 2), "utf8");
    await fs.promises.rename(tmp, ALIASES_FILE);
  }

  getOrCreateAlias(absPath: string): string {
    const p = normalizeAbs(absPath);
    const existing = this.db.pathToAlias[p];
    if (existing) return existing;

    const alias = `f${String(this.db.nextId++).padStart(6, "0")}`;
    this.db.pathToAlias[p] = alias;
    this.db.aliasToPath[alias] = p;
    return alias;
  }

  getAlias(absPath: string): string | undefined {
    const p = normalizeAbs(absPath);
    return this.db.pathToAlias[p];
  }

  private async bumpNextIdPastExistingLogFiles(): Promise<void> {
    // If aliases are missing/reset, avoid reusing alias numbers that already have log files in cwd.
    // This prevents collisions like writing a new file into an old `caretta_f000595.log`.
    let maxSeen = 0;
    try {
      const entries = await fs.promises.readdir(SESSION_DIR, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isFile()) continue;
        const name = ent.name;
        if (!name.startsWith(LOG_PREFIX) || !name.endsWith(LOG_SUFFIX)) continue;
        const core = name.slice(LOG_PREFIX.length, name.length - LOG_SUFFIX.length);
        const m = /^f(\d{6})$/.exec(core);
        if (!m) continue;
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > maxSeen) maxSeen = n;
      }
    } catch {
      // ignore
    }

    const currentNext = this.db.nextId ?? 1;
    const minNext = maxSeen + 1;
    if (minNext > currentNext) this.db.nextId = minNext;
  }
}


