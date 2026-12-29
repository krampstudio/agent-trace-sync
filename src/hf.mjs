import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const EXTRA_BIN_DIRS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  path.join(os.homedir(), ".local", "bin"),
  path.join(os.homedir(), ".cargo", "bin"),
];

/**
 * GUI apps (Antigravity, Claude Desktop) often run hooks with a minimal PATH.
 * Resolve `hf` cleanly even when /opt/homebrew/bin or ~/.local/bin is missing.
 */
export function resolveHfBin(configuredBin = "hf") {
  if (configuredBin && path.isAbsolute(configuredBin)) {
    return configuredBin;
  }

  const binName = configuredBin || "hf";
  const pathDirs = [
    ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
    ...EXTRA_BIN_DIRS,
  ];

  for (const dir of pathDirs) {
    if (!dir) continue;
    const candidate = path.join(dir, binName);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // continue searching
    }
  }

  return binName;
}

export function buildChildEnv(extraEnv = {}) {
  const existingPath = process.env.PATH || "";
  const parts = existingPath.split(path.delimiter).filter(Boolean);
  for (const dir of EXTRA_BIN_DIRS) {
    if (!parts.includes(dir)) parts.push(dir);
  }
  return {
    ...process.env,
    ...extraEnv,
    PATH: parts.join(path.delimiter),
  };
}

export function createPrivateBucket({ bucket, hfBin, env = {} }) {
  const resolvedBin = resolveHfBin(hfBin);
  const args = ["buckets", "create", bucket, "--private", "--exist-ok"];
  const res = spawnSync(resolvedBin, args, {
    env: buildChildEnv(env),
    encoding: "utf8",
  });
  return {
    ok: res.status === 0,
    status: res.status,
    command: [resolvedBin, ...args],
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    error: res.error ? res.error.message : null,
  };
}

export function syncDirectoryToBucket({
  localDir,
  destUri,
  hfBin,
  deleteRemote = false,
  dryRun = false,
  env = {},
}) {
  const resolvedBin = resolveHfBin(hfBin);
  const args = ["buckets", "sync", localDir, destUri];
  if (deleteRemote) args.push("--delete");
  if (dryRun) args.push("--dry-run");

  if (dryRun) {
    return {
      ok: true,
      status: 0,
      dryRun: true,
      command: [resolvedBin, ...args],
      stdout: "",
      stderr: "",
      error: null,
    };
  }

  const res = spawnSync(resolvedBin, args, {
    env: buildChildEnv(env),
    encoding: "utf8",
  });

  return {
    ok: res.status === 0,
    status: res.status,
    dryRun: false,
    command: [resolvedBin, ...args],
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    error: res.error ? res.error.message : null,
  };
}
