import * as fs from "fs";
import { SESSION_DIR } from "./config";

export async function resetSessionDir(): Promise<void> {
  // Clear and recreate the session directory on every run.
  await fs.promises.rm(SESSION_DIR, { recursive: true, force: true });
  await fs.promises.mkdir(SESSION_DIR, { recursive: true });
}


