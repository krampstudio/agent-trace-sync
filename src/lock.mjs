import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== "ESRCH";
  }
}

function hashKey(key) {
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 24);
}

/**
 * Atomic directory-based per-session lock with a `.dirty` coalescing marker.
 * If another worker holds the lock, we mark `.dirty` and return `{ acquired: false }`
 * so the active worker runs one more pass when it finishes.
 */
export function acquireSessionLock(stateDir, sessionKey, ttlMs = 5 * 60 * 1000) {
  const locksDir = path.join(stateDir, "locks");
  fs.mkdirSync(locksDir, { recursive: true });

  const id = hashKey(sessionKey);
  const lockDir = path.join(locksDir, `${id}.lock`);
  const ownerFile = path.join(lockDir, "owner.json");
  const dirtyFile = path.join(locksDir, `${id}.dirty`);

  const tryCreate = () => {
    fs.mkdirSync(lockDir);
    fs.writeFileSync(
      ownerFile,
      JSON.stringify({ pid: process.pid, createdAt: Date.now(), sessionKey }),
      "utf8"
    );
  };

  try {
    tryCreate();
  } catch (err) {
    if (err.code !== "EEXIST") throw err;

    let stale = false;
    try {
      const owner = JSON.parse(fs.readFileSync(ownerFile, "utf8"));
      const expired = Date.now() - (owner.createdAt || 0) > ttlMs;
      if (expired || !isPidAlive(owner.pid)) {
        stale = true;
      }
    } catch {
      const stat = fs.statSync(lockDir, { throwIfNoEntry: false });
      if (!stat || Date.now() - stat.mtimeMs > ttlMs) {
        stale = true;
      }
    }

    if (stale) {
      fs.rmSync(lockDir, { recursive: true, force: true });
      try {
        tryCreate();
      } catch (retryErr) {
        if (retryErr.code === "EEXIST") {
          fs.writeFileSync(dirtyFile, String(Date.now()), "utf8");
          return { acquired: false };
        }
        throw retryErr;
      }
    } else {
      fs.writeFileSync(dirtyFile, String(Date.now()), "utf8");
      return { acquired: false };
    }
  }

  return {
    acquired: true,
    consumeDirty() {
      if (fs.existsSync(dirtyFile)) {
        fs.rmSync(dirtyFile, { force: true });
        return true;
      }
      return false;
    },
    release() {
      fs.rmSync(lockDir, { recursive: true, force: true });
    },
  };
}
