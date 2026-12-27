import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Cross-process file lock using an atomic mkdir. Stale locks (older than
 * staleMs) are broken automatically so a crashed agent never blocks forever.
 */
export async function withFileLock<T>(target: string, fn: () => Promise<T>, opts: { timeoutMs?: number; staleMs?: number } = {}): Promise<T> {
  const lockDir = target + ".lock";
  const timeout = opts.timeoutMs ?? 5000;
  const stale = opts.staleMs ?? 10000;
  const start = Date.now();
  await mkdir(path.dirname(target), { recursive: true });
  for (;;) {
    try {
      await mkdir(lockDir);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      try {
        const s = await stat(lockDir);
        if (Date.now() - s.mtimeMs > stale) {
          await rm(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() - start > timeout) throw new Error("Timeout acquiring lock for " + target);
      await sleep(15 + Math.random() * 25);
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lockDir, { recursive: true, force: true });
  }
}
