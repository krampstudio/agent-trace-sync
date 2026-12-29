import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { loadConfig } from "../src/config.mjs";
import {
  formatSafeDatetime,
  resolveSessionFolder,
  slugify,
} from "../src/naming.mjs";

test("slugify cleans tags, accents, punctuation, and respects maxLen", () => {
  assert.equal(
    slugify("<USER_REQUEST>\nDéployer l'API & Sync Traces!\n</USER_REQUEST>", 30),
    "deployer-l-api-sync-traces"
  );
  assert.equal(
    slugify("a very long session title that definitely exceeds twenty chars", 20),
    "a-very-long-session"
  );
});

test("formatSafeDatetime formats UTC ISO without colons", () => {
  assert.equal(
    formatSafeDatetime("2026-12-29T09:18:01.456Z"),
    "2026-12-29T09-18-01Z"
  );
});

test("resolveSessionFolder builds ${datetime}-${agent}-${session-title} and pins it across turns", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ats-naming-"));
  try {
    const transcript = path.join(tmp, "transcript.jsonl");
    fs.writeFileSync(
      transcript,
      JSON.stringify({
        type: "USER_INPUT",
        created_at: "2026-12-29T09:18:01Z",
        content: "<USER_REQUEST>\nStore traces in HF bucket\n</USER_REQUEST>",
      }) + "\n",
      "utf8"
    );

    const config = loadConfig({
      stateDir: path.join(tmp, "state"),
      overrides: { bucket: "krampstudio/agent-traces" },
    });

    const first = resolveSessionFolder(
      {
        agent: "antigravity",
        sessionId: "conv-123",
        transcriptPath: transcript,
        scanDirs: [],
        artifactDirs: [],
        explicitTitle: "",
        explicitDatetime: "",
        fallbackPrompt: "",
        cwd: tmp,
      },
      config
    );

    assert.equal(
      first.folderName,
      "2026-12-29T09-18-01Z-antigravity-store-traces-in-hf-bucket"
    );
    assert.equal(first.pinned, false);

    // Second turn with a completely different prompt must reuse the exact same folder
    const second = resolveSessionFolder(
      {
        agent: "antigravity",
        sessionId: "conv-123",
        transcriptPath: transcript,
        scanDirs: [],
        artifactDirs: [],
        explicitTitle: "different-later-title",
        explicitDatetime: "2027-01-01T00:00:00Z",
        fallbackPrompt: "completely different turn",
        cwd: tmp,
      },
      config
    );

    assert.equal(second.folderName, first.folderName);
    assert.equal(second.pinned, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("resolveSessionFolder honors .session_title file override on first run", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ats-title-"));
  try {
    fs.writeFileSync(path.join(tmp, ".session_title"), "Custom Release Audit\n");
    const config = loadConfig({
      stateDir: path.join(tmp, "state"),
      overrides: { bucket: "krampstudio/agent-traces" },
    });

    const info = resolveSessionFolder(
      {
        agent: "codex",
        sessionId: "thr-999",
        transcriptPath: "",
        scanDirs: [tmp],
        artifactDirs: [],
        explicitTitle: "",
        explicitDatetime: "2026-12-29T14:00:00Z",
        fallbackPrompt: "ignored fallback",
        cwd: tmp,
      },
      config
    );

    assert.equal(
      info.folderName,
      "2026-12-29T14-00-00Z-codex-custom-release-audit"
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
