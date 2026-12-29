import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { loadConfig } from "../src/config.mjs";
import {
  formatSafeDatetime,
  resolveProjectName,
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

test("resolveProjectName resolves git repo root from nested subdirectories", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ats-proj-"));
  try {
    const repoRoot = path.join(tmp, "moon-landing");
    const nestedDir = path.join(repoRoot, "server", "views", "components");
    fs.mkdirSync(path.join(repoRoot, ".git"), { recursive: true });
    fs.mkdirSync(nestedDir, { recursive: true });

    const config = loadConfig({ stateDir: path.join(tmp, "state") });
    assert.equal(
      resolveProjectName({ cwd: nestedDir, workspacePaths: [nestedDir] }, config),
      "moon-landing"
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("resolveProjectName resolves git worktrees back to the main repository name", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ats-wt-"));
  try {
    const mainGitWorktreeDir = path.join(
      tmp,
      "dev",
      "moon-landing",
      ".git",
      "worktrees",
      "suggest_a_better_ui"
    );
    const worktreeDir = path.join(
      tmp,
      "worktrees",
      "moon-landing",
      "suggest_a_better_ui"
    );
    const nestedInWorktree = path.join(worktreeDir, "front", "src");

    fs.mkdirSync(mainGitWorktreeDir, { recursive: true });
    fs.mkdirSync(nestedInWorktree, { recursive: true });
    fs.writeFileSync(path.join(mainGitWorktreeDir, "commondir"), "../..\n");
    fs.writeFileSync(
      path.join(worktreeDir, ".git"),
      `gitdir: ${mainGitWorktreeDir}\n`
    );

    const config = loadConfig({ stateDir: path.join(tmp, "state") });
    assert.equal(
      resolveProjectName(
        { cwd: nestedInWorktree, workspacePaths: [worktreeDir] },
        config
      ),
      "moon-landing"
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("resolveProjectName falls back to _general when no project or generic cwd", () => {
  const config = loadConfig({ stateDir: os.tmpdir() });
  assert.equal(resolveProjectName({ cwd: "", workspacePaths: [] }, config), "_general");
  assert.equal(
    resolveProjectName({ cwd: os.homedir(), workspacePaths: [os.homedir()] }, config),
    "_general"
  );
  assert.equal(
    resolveProjectName({ cwd: "/tmp", workspacePaths: [] }, config),
    "_general"
  );
  assert.equal(
    resolveProjectName({ explicitProject: "Custom Project", cwd: "" }, config),
    "custom-project"
  );
});

test("resolveSessionFolder builds ${project}/${datetime}-${agent}-${session-title} and pins it across turns", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ats-naming-"));
  try {
    const repoRoot = path.join(tmp, "moon-landing");
    const subDir = path.join(repoRoot, "front");
    fs.mkdirSync(path.join(repoRoot, ".git"), { recursive: true });
    fs.mkdirSync(subDir, { recursive: true });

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
        cwd: subDir,
        workspacePaths: [subDir],
      },
      config
    );

    assert.equal(first.project, "moon-landing");
    assert.equal(
      first.folderName,
      "moon-landing/2026-12-29T09-18-01Z-antigravity-store-traces-in-hf-bucket"
    );
    assert.equal(first.pinned, false);

    // Second turn with a completely different prompt/project must reuse the pinned folder
    const second = resolveSessionFolder(
      {
        agent: "antigravity",
        sessionId: "conv-123",
        transcriptPath: transcript,
        scanDirs: [],
        artifactDirs: [],
        explicitProject: "other-project",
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

test("resolveSessionFolder honors .session_title override and falls back to _general without workspace", () => {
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
        cwd: "",
        workspacePaths: [],
      },
      config
    );

    assert.equal(info.project, "_general");
    assert.equal(
      info.folderName,
      "_general/2026-12-29T14-00-00Z-codex-custom-release-audit"
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
