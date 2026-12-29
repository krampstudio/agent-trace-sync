#!/usr/bin/env node
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildHookResponse, normalizeHookInput } from "./adapters.mjs";
import { loadConfig, normalizeBucketUri, saveConfig } from "./config.mjs";
import { exportSessionIfNeeded } from "./exporters.mjs";
import { createPrivateBucket, syncDirectoryToBucket } from "./hf.mjs";
import { acquireSessionLock } from "./lock.mjs";
import { readSessionsIndex, resolveSessionFolder } from "./naming.mjs";
import { stageSession } from "./stage.mjs";

const __filename = fileURLToPath(import.meta.url);

const BOOLEAN_FLAGS = new Set([
  "help",
  "h",
  "sync",
  "dry-run",
  "verbose-json",
  "create",
]);

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq !== -1) {
        args[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (
          !BOOLEAN_FLAGS.has(key) &&
          next !== undefined &&
          !next.startsWith("--")
        ) {
          args[key] = next;
          i += 1;
        } else {
          args[key] = true;
        }
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function readStdinSync() {
  if (process.stdin.isTTY) return "";
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function appendLog(stateDir, message) {
  const logsDir = path.join(stateDir, "logs");
  fs.mkdirSync(logsDir, { recursive: true });
  const logPath = path.join(logsDir, "sync.log");
  const line = `[${new Date().toISOString()}] ${message}\n`;
  fs.appendFileSync(logPath, line, "utf8");
}

function parseHookPayload(rawStdin, positionalArgs) {
  const trimmed = (rawStdin || "").trim();
  if (trimmed) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return {};
    }
  }
  // Codex `notify` passes the JSON payload as the last CLI argument
  for (const arg of positionalArgs || []) {
    if (typeof arg === "string" && arg.trim().startsWith("{")) {
      try {
        return JSON.parse(arg);
      } catch {
        // ignore non-JSON positional args
      }
    }
  }
  return {};
}

export function runSyncJob({ payload = {}, cli = {}, dryRun = false }) {
  const config = loadConfig({
    stateDir: cli.stateDir,
    configPath: cli.config,
    overrides: {
      bucket: cli.bucket,
      hfBin: cli.hfBin,
    },
  });

  let descriptor = normalizeHookInput({ payload, cli });
  if (!descriptor.sessionId) {
    return { skipped: true, reason: "missing sessionId" };
  }
  if (!dryRun) {
    descriptor = exportSessionIfNeeded(descriptor, config);
  }
  if (
    !descriptor.transcriptPath &&
    descriptor.scanDirs.length === 0 &&
    descriptor.artifactDirs.length === 0 &&
    descriptor.screenshotDirs.length === 0
  ) {
    return { skipped: true, reason: "no trace or artifact sources found" };
  }

  const sessionKey = `${descriptor.agent}:${descriptor.sessionId}`;
  const lock = acquireSessionLock(config.stateDir, sessionKey, config.lockTtlMs);
  if (!lock.acquired) {
    appendLog(
      config.stateDir,
      `coalesced concurrent sync for ${sessionKey} (marked dirty)`
    );
    return { skipped: true, coalesced: true, sessionKey };
  }

  let lastResult = null;
  try {
    let pass = 0;
    const maxPasses = 3;
    do {
      pass += 1;
      const sessionInfo = resolveSessionFolder(descriptor, config);
      const staged = stageSession({ descriptor, sessionInfo, config });

      if (!config.bucket) {
        throw new Error(
          `No bucket configured. Run: agent-trace-sync init --bucket hf://buckets/<namespace>/<bucket>`
        );
      }

      const destUri = `${config.bucket}/${sessionInfo.folderName}`;
      const hfResult = syncDirectoryToBucket({
        localDir: staged.stagingDir,
        destUri,
        hfBin: config.hfBin,
        deleteRemote: Boolean(config.deleteRemote),
        dryRun,
        env: config.env,
      });

      appendLog(
        config.stateDir,
        `${dryRun ? "[dry-run] " : ""}${sessionKey} -> ${destUri} ` +
          `(traces=${staged.counts.traces}, artifacts=${staged.counts.artifacts}, screenshots=${staged.counts.screenshots}, ok=${hfResult.ok})` +
          (hfResult.ok ? "" : ` err=${hfResult.stderr || hfResult.error}`)
      );

      lastResult = {
        skipped: false,
        sessionKey,
        folderName: sessionInfo.folderName,
        destUri,
        staged,
        hfResult,
      };
    } while (!dryRun && pass < maxPasses && lock.consumeDirty());
  } finally {
    lock.release();
  }

  return lastResult;
}

function enqueueDetachedWorker({ payload, cli, stateDir }) {
  const queueDir = path.join(stateDir, "queue");
  fs.mkdirSync(queueDir, { recursive: true });
  const jobPath = path.join(queueDir, `${crypto.randomUUID()}.json`);
  fs.writeFileSync(jobPath, JSON.stringify({ payload, cli }), "utf8");

  const child = spawn(
    process.execPath,
    [__filename, "--worker", jobPath],
    {
      detached: true,
      stdio: "ignore",
      env: process.env,
    }
  );
  child.unref();
  return jobPath;
}

function handleInit(args) {
  const config = loadConfig({
    stateDir: args["state-dir"],
    configPath: args.config,
  });

  if (!args.bucket) {
    console.error(
      "Usage: agent-trace-sync init --bucket hf://buckets/<namespace>/<bucket-name> [--create]"
    );
    process.exit(1);
  }

  config.bucket = normalizeBucketUri(args.bucket);
  if (args["hf-bin"]) config.hfBin = args["hf-bin"];
  config.private = true;

  const savedPath = saveConfig(config, args.config);
  console.log(`Saved config to ${savedPath}`);
  console.log(`Bucket: ${config.bucket} (private)`);

  if (args.create) {
    const res = createPrivateBucket({
      bucket: config.bucket,
      hfBin: config.hfBin,
      env: config.env,
    });
    if (!res.ok) {
      console.error(
        `Failed to create private bucket: ${res.stderr || res.error}`
      );
      process.exit(res.status || 1);
    }
    console.log(`Private bucket ready: ${config.bucket}`);
  }
}

function handleStatus(args) {
  const config = loadConfig({
    stateDir: args["state-dir"],
    configPath: args.config,
  });
  const sessions = readSessionsIndex(config.stateDir);
  const entries = Object.values(sessions).sort((a, b) =>
    String(b.lastSeenAt || "").localeCompare(String(a.lastSeenAt || ""))
  );

  console.log(
    JSON.stringify(
      {
        configPath: config.configPath,
        stateDir: config.stateDir,
        bucket: config.bucket || null,
        sessionCount: entries.length,
        recentSessions: entries.slice(0, 10),
      },
      null,
      2
    )
  );
}

function printHelp() {
  console.log(`agent-trace-sync - Sync AI agent traces, artifacts, and screenshots to a private HF bucket

Usage:
  agent-trace-sync init --bucket <namespace>/<bucket> [--create]
  agent-trace-sync hook --agent <pi|open-code|hermes|claude-code|claude-desktop|antigravity|codex|auto> [--sync] [--dry-run]
  agent-trace-sync sync --agent <name> --transcript <path> [--artifacts-dir <dir>] [--screenshots-dir <dir>] [--project <name>] [--title <text>] [--dry-run]
  agent-trace-sync status

Options:
  --bucket <uri>           Override HF bucket (namespace/name or hf://buckets/namespace/name)
  --state-dir <dir>        Override state directory (default: ~/.agent-trace-sync)
  --config <path>          Override config.json path
  --hf-bin <path>          Path to hf CLI binary
  --sync                   Run synchronously instead of detaching (useful for testing)
  --dry-run                Stage files and print sync plan without calling hf upload
`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help || args.h) {
    printHelp();
    return;
  }

  // Detached background worker mode
  if (args.worker) {
    const jobPath = args.worker;
    try {
      const job = JSON.parse(fs.readFileSync(jobPath, "utf8"));
      fs.rmSync(jobPath, { force: true });
      runSyncJob({ payload: job.payload, cli: job.cli, dryRun: false });
    } catch (err) {
      const stateDir = loadConfig().stateDir;
      appendLog(stateDir, `worker error: ${err.message}`);
      process.exitCode = 1;
    }
    return;
  }

  const subcommand = args._[0];

  if (subcommand === "init") {
    handleInit(args);
    return;
  }

  if (subcommand === "status") {
    handleStatus(args);
    return;
  }

  const cliOpts = {
    agent: args.agent || "auto",
    bucket: args.bucket,
    stateDir: args["state-dir"],
    config: args.config,
    hfBin: args["hf-bin"],
    sessionId: args["session-id"],
    transcript: args.transcript,
    artifactsDir: args["artifacts-dir"],
    screenshotsDir: args["screenshots-dir"],
    project: args.project,
    title: args.title,
    datetime: args.datetime,
    cwd: args.cwd,
  };

  // Explicit synchronous manual sync subcommand
  if (subcommand === "sync") {
    const res = runSyncJob({
      payload: {},
      cli: cliOpts,
      dryRun: Boolean(args["dry-run"]),
    });
    console.log(JSON.stringify(res, null, 2));
    if (res?.hfResult && !res.hfResult.ok) process.exit(1);
    return;
  }

  // Default / `hook` mode: read hook JSON from stdin (or Codex notify argv)
  const rawStdin = readStdinSync();
  const positionalRest = subcommand === "hook" ? args._.slice(1) : args._;
  const payload = parseHookPayload(rawStdin, positionalRest);
  const descriptor = normalizeHookInput({ payload, cli: cliOpts });
  const hookResponse = buildHookResponse(
    descriptor.agent,
    descriptor.hookEventName
  );

  if (args["dry-run"] || args.sync) {
    const result = runSyncJob({
      payload,
      cli: cliOpts,
      dryRun: Boolean(args["dry-run"]),
    });
    if (args["verbose-json"]) {
      console.log(JSON.stringify({ hookResponse, result }, null, 2));
    } else {
      console.log(JSON.stringify(hookResponse));
    }
    return;
  }

  try {
    const config = loadConfig({
      stateDir: cliOpts.stateDir,
      configPath: cliOpts.config,
      overrides: { bucket: cliOpts.bucket, hfBin: cliOpts.hfBin },
    });
    enqueueDetachedWorker({ payload, cli: cliOpts, stateDir: config.stateDir });
  } catch (err) {
    // Fail open so a hook issue never blocks the coding agent
    try {
      const stateDir = loadConfig({ stateDir: cliOpts.stateDir }).stateDir;
      appendLog(stateDir, `foreground hook error: ${err.message}`);
    } catch {
      // ignore logging error
    }
  }

  console.log(JSON.stringify(hookResponse));
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename)
    );
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(__filename);
  }
}

if (isMainModule()) {
  main();
}
