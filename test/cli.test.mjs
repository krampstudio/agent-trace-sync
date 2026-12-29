import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { acquireSessionLock } from "../src/lock.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "../src/cli.mjs");

test("CLI hook dry-run works end-to-end for Antigravity Stop hook", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ats-cli-agy-"));
  try {
    const stateDir = path.join(tmp, "state");
    const brainDir = path.join(tmp, "brain");
    const logsDir = path.join(brainDir, ".system_generated", "logs");
    fs.mkdirSync(logsDir, { recursive: true });

    const transcript = path.join(logsDir, "transcript.jsonl");
    fs.writeFileSync(
      transcript,
      JSON.stringify({
        type: "USER_INPUT",
        created_at: "2026-12-29T09:18:01Z",
        content: "<USER_REQUEST>\nBuild multi agent trace sync\n</USER_REQUEST>",
      }) + "\n"
    );
    fs.writeFileSync(path.join(brainDir, "notes.md"), "# Notes\n");
    fs.writeFileSync(path.join(brainDir, "ui.png"), "PNG");

    const repoDir = path.join(tmp, "moon-landing");
    fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });

    const payload = {
      conversationId: "agy-conv-1",
      transcriptPath: transcript,
      artifactDirectoryPath: brainDir,
      workspacePaths: [repoDir],
      cwd: repoDir,
      hookEventName: "Stop",
    };

    const res = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        "hook",
        "--agent",
        "antigravity",
        "--bucket",
        "krampstudio/agent-traces",
        "--state-dir",
        stateDir,
        "--dry-run",
        "--verbose-json",
      ],
      {
        input: JSON.stringify(payload),
        encoding: "utf8",
      }
    );

    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.deepEqual(out.hookResponse, { decision: "allow" });
    assert.equal(
      out.result.folderName,
      "moon-landing/2026-12-29T09-18-01Z-antigravity-build-multi-agent-trace-sync"
    );
    assert.equal(
      out.result.destUri,
      "hf://buckets/krampstudio/agent-traces/moon-landing/2026-12-29T09-18-01Z-antigravity-build-multi-agent-trace-sync"
    );
    assert.deepEqual(out.result.staged.counts, {
      traces: 1,
      artifacts: 1,
      screenshots: 1,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("CLI hook dry-run supports Codex notify JSON positional argument", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ats-cli-codex-"));
  try {
    const stateDir = path.join(tmp, "state");
    const transcript = path.join(tmp, "rollout-1.jsonl");
    fs.writeFileSync(
      transcript,
      JSON.stringify({
        timestamp: "2026-12-29T15:30:00Z",
        type: "event_msg",
        payload: { type: "user_message", message: "Add retry logic to client" },
      }) + "\n"
    );

    const notifyPayload = JSON.stringify({
      type: "agent-turn-complete",
      "thread-id": "thr-42",
      transcript_path: transcript,
      cwd: "",
    });

    const res = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        "hook",
        "--agent",
        "codex",
        "--bucket",
        "krampstudio/agent-traces",
        "--state-dir",
        stateDir,
        "--dry-run",
        "--verbose-json",
        notifyPayload,
      ],
      { encoding: "utf8" }
    );

    assert.equal(res.status, 0, res.stderr);
    const out = JSON.parse(res.stdout);
    assert.deepEqual(out.hookResponse, {});
    assert.equal(
      out.result.folderName,
      "_general/2026-12-29T15-30-00Z-codex-add-retry-logic-to-client"
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("acquireSessionLock coalesces concurrent runs via dirty marker", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ats-lock-"));
  try {
    const lock1 = acquireSessionLock(tmp, "pi:sess-1");
    assert.equal(lock1.acquired, true);

    const lock2 = acquireSessionLock(tmp, "pi:sess-1");
    assert.equal(lock2.acquired, false);

    assert.equal(lock1.consumeDirty(), true);
    assert.equal(lock1.consumeDirty(), false);

    lock1.release();
    const lock3 = acquireSessionLock(tmp, "pi:sess-1");
    assert.equal(lock3.acquired, true);
    lock3.release();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
