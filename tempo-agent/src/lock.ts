import { readFile, writeFile, mkdir, unlink } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * One run at a time. A second invocation exits immediately instead of racing
 * the first, which is the cheapest way to prevent duplicate proposals.
 */

export const LOCK_STALE_MS = 2 * 60 * 60 * 1000;

interface LockFile {
  pid: number;
  startedAt: number;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export interface Lock {
  release: () => Promise<void>;
  path: string;
}

export async function acquireLock(path: string, now = Date.now()): Promise<Lock> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    const text = await readFile(path, "utf8");
    const held = JSON.parse(text) as LockFile;
    const stale = now - held.startedAt > LOCK_STALE_MS || !alive(held.pid);
    if (!stale) {
      throw new Error(
        `Another manager run is already in flight (pid ${held.pid}). If that is wrong, remove ${path}.`,
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      if ((error as Error).message.includes("already in flight")) throw error;
      // A corrupt lock is as good as a stale one.
    }
  }

  await writeFile(path, JSON.stringify({ pid: process.pid, startedAt: now }), { mode: 0o600 });
  return {
    path,
    release: async () => {
      try {
        await unlink(path);
      } catch {
        // Already gone; nothing to release.
      }
    },
  };
}
