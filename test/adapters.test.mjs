import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildHookResponse,
  inspectTranscriptJsonl,
  normalizeHookInput,
} from "../src/adapters.mjs";

function makeTempFile(name, lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ats-adapter-"));
  const filePath = path.join(dir, name);
  fs.writeFileSync(
    filePath,
    lines.map((l) => JSON.stringify(l)).join("\n") + "\n",
    "utf8"
  );
  return { dir, filePath };
}

test("inspectTranscriptJsonl parses Antigravity JSONL traces", () => {
  const { dir, filePath } = makeTempFile("transcript.jsonl", [
    {
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      created_at: "2026-12-29T09:18:01Z",
      content: "<USER_REQUEST>\nSync my traces to HF bucket\n</USER_REQUEST>",
    },
    {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      model: "gemini-4-neon-high",
    },
  ]);

  try {
    const meta = inspectTranscriptJsonl(filePath, "antigravity");
    assert.equal(meta.startedAt, "2026-12-29T09:18:01Z");
    assert.equal(meta.firstUserPrompt, "Sync my traces to HF bucket");
    assert.equal(meta.model, "gemini-4-neon-high");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("inspectTranscriptJsonl parses Claude Code / Desktop JSONL traces", () => {
  const { dir, filePath } = makeTempFile("session.jsonl", [
    {
      type: "user",
      timestamp: "2026-12-29T10:00:00.000Z",
      message: {
        role: "user",
        content: [{ type: "text", text: "Refactor the auth middleware" }],
      },
    },
    {
      type: "assistant",
      message: { model: "claude-sonnet-4-5" },
    },
  ]);

  try {
    const meta = inspectTranscriptJsonl(filePath, "claude-code");
    assert.equal(meta.startedAt, "2026-12-29T10:00:00.000Z");
    assert.equal(meta.firstUserPrompt, "Refactor the auth middleware");
    assert.equal(meta.model, "claude-sonnet-4-5");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("inspectTranscriptJsonl parses Codex rollout JSONL traces", () => {
  const { dir, filePath } = makeTempFile("rollout-2026.jsonl", [
    {
      timestamp: "2026-12-29T11:15:22Z",
      type: "session_meta",
      payload: { id: "thr_123", model: "gpt-5-codex" },
    },
    {
      timestamp: "2026-12-29T11:15:23Z",
      type: "event_msg",
      payload: { type: "user_message", message: "Fix failing integration tests" },
    },
  ]);

  try {
    const meta = inspectTranscriptJsonl(filePath, "codex");
    assert.equal(meta.startedAt, "2026-12-29T11:15:22Z");
    assert.equal(meta.firstUserPrompt, "Fix failing integration tests");
    assert.equal(meta.model, "gpt-5-codex");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("inspectTranscriptJsonl parses Pi tree JSONL traces", () => {
  const { dir, filePath } = makeTempFile("pi-session.jsonl", [
    { type: "session", id: "pi-1", timestamp: "2026-12-29T12:00:00Z" },
    {
      type: "message",
      id: "m1",
      parentId: null,
      timestamp: "2026-12-29T12:00:02Z",
      message: { role: "user", content: "Build a lightweight CLI tool" },
    },
    {
      type: "message",
      id: "m2",
      parentId: "m1",
      message: { role: "assistant", model: "claude-opus-4-5" },
    },
  ]);

  try {
    const meta = inspectTranscriptJsonl(filePath, "pi");
    assert.equal(meta.startedAt, "2026-12-29T12:00:00Z");
    assert.equal(meta.firstUserPrompt, "Build a lightweight CLI tool");
    assert.equal(meta.model, "claude-opus-4-5");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("normalizeHookInput distinguishes claude-desktop from claude-code", () => {
  const desktop = normalizeHookInput({
    cli: { agent: "claude" },
    payload: {
      session_id: "sess-desktop",
      transcript_path:
        "/Users/alice/Library/Application Support/Claude/local-agent-mode-sessions/abc/sess-desktop.jsonl",
      cwd: "/Users/alice/proj",
      hook_event_name: "Stop",
    },
  });
  assert.equal(desktop.agent, "claude-desktop");

  const code = normalizeHookInput({
    cli: { agent: "claude" },
    payload: {
      session_id: "sess-cli",
      transcript_path: "/Users/alice/.claude/projects/proj/sess-cli.jsonl",
      cwd: "/Users/alice/proj",
      hook_event_name: "Stop",
    },
  });
  assert.equal(code.agent, "claude-code");
});

test("inspectTranscriptJsonl parses OpenCode JSON exports and normalizes opencode alias", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ats-oc-"));
  const filePath = path.join(dir, "ses_123.json");
  fs.writeFileSync(
    filePath,
    JSON.stringify({
      info: {
        id: "ses_123",
        title: "Add caching layer",
        time: { created: 1798535881000 },
      },
      messages: [
        {
          info: { role: "user", time: { created: 1798535881000 } },
          parts: [{ type: "text", text: "Add Redis caching" }],
        },
        {
          info: { role: "assistant", modelID: "claude-sonnet-4-5" },
          parts: [{ type: "text", text: "Working on it." }],
        },
      ],
    }),
    "utf8"
  );

  try {
    const meta = inspectTranscriptJsonl(filePath, "open-code");
    assert.equal(meta.firstUserPrompt, "Add caching layer");
    assert.equal(meta.model, "claude-sonnet-4-5");
    assert.ok(meta.startedAt);

    const normalized = normalizeHookInput({
      cli: { agent: "opencode" },
      payload: { sessionID: "ses_123", cwd: "/tmp/proj" },
    });
    assert.equal(normalized.agent, "open-code");
    assert.equal(normalized.sessionId, "ses_123");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("inspectTranscriptJsonl parses Hermes raw and trace JSONL exports", () => {
  const { dir, filePath } = makeTempFile("hermes-session.jsonl", [
    {
      session_id: "20261229_100000_abcd",
      created_at: "2026-12-29T10:00:00Z",
      model: "nous/hermes-4",
      messages: [
        { role: "system", content: "You are Hermes." },
        { role: "user", content: "Summarize recent benchmark results" },
      ],
    },
  ]);

  try {
    const meta = inspectTranscriptJsonl(filePath, "hermes");
    assert.equal(meta.startedAt, "2026-12-29T10:00:00Z");
    assert.equal(meta.firstUserPrompt, "Summarize recent benchmark results");
    assert.equal(meta.model, "nous/hermes-4");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("buildHookResponse matches agent stdout contracts", () => {
  assert.deepEqual(buildHookResponse("antigravity", "Stop"), {
    decision: "allow",
  });
  assert.deepEqual(buildHookResponse("claude-code", "Stop"), {});
  assert.deepEqual(buildHookResponse("codex", "SessionEnd"), {});
  assert.deepEqual(buildHookResponse("pi", "message_end"), {});
  assert.deepEqual(buildHookResponse("open-code", "session.idle"), {});
  assert.deepEqual(buildHookResponse("hermes", "on_session_end"), {});
});
