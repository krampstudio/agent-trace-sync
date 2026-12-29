import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { loadConfig } from "../src/config.mjs";
import { stageSession } from "../src/stage.mjs";

test("stageSession separates traces/, artifacts/, screenshots/, and excludes scratch/uploads", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ats-stage-"));
  try {
    const brainDir = path.join(tmp, "brain", "conv-1");
    const logsDir = path.join(brainDir, ".system_generated", "logs");
    const scratchDir = path.join(brainDir, "scratch");
    const browserRefs = path.join(brainDir, "browser_sandbox", "references");
    const browserUploads = path.join(brainDir, "browser_sandbox", "uploads");

    fs.mkdirSync(logsDir, { recursive: true });
    fs.mkdirSync(scratchDir, { recursive: true });
    fs.mkdirSync(browserRefs, { recursive: true });
    fs.mkdirSync(browserUploads, { recursive: true });

    const transcript = path.join(logsDir, "transcript.jsonl");
    const transcriptFull = path.join(logsDir, "transcript_full.jsonl");
    fs.writeFileSync(
      transcript,
      '{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","content":"Hi"}\n'
    );
    fs.writeFileSync(
      transcriptFull,
      '{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","content":"Hi full"}\n'
    );
    fs.writeFileSync(path.join(brainDir, "implementation_plan.md"), "# Plan\n");
    fs.writeFileSync(
      path.join(brainDir, "implementation_plan.md.metadata.json"),
      "{}"
    );
    fs.writeFileSync(path.join(brainDir, "diagram.png"), "PNGDATA");
    fs.writeFileSync(path.join(browserRefs, "checkout.png"), "PNGDATA2");
    fs.writeFileSync(path.join(browserUploads, "secret_upload.png"), "SKIP");
    fs.writeFileSync(path.join(scratchDir, "temp.md"), "SKIP");
    fs.writeFileSync(path.join(brainDir, ".DS_Store"), "SKIP");

    const config = loadConfig({
      stateDir: path.join(tmp, "state"),
      overrides: { bucket: "krampstudio/agent-traces" },
    });

    const staged = stageSession({
      descriptor: {
        agent: "antigravity",
        sessionId: "conv-1",
        transcriptPath: transcript,
        extraTraceFiles: [transcriptFull],
        scanDirs: [brainDir],
        artifactDirs: [],
        screenshotDirs: [],
        cwd: tmp,
        workspacePaths: [tmp],
      },
      sessionInfo: {
        project: "moon-landing",
        folderName: "moon-landing/2026-12-29T09-18-01Z-antigravity-demo",
        startedAt: "2026-12-29T09:18:01Z",
        title: "demo",
        model: "gemini-4-neon-high",
      },
      config,
    });

    assert.deepEqual(staged.counts, {
      traces: 1,
      artifacts: 1,
      screenshots: 2,
    });

    assert.ok(fs.existsSync(path.join(staged.stagingDir, "session.json")));
    const stsPath = path.join(staged.stagingDir, "traces", "trace.jsonl");
    assert.ok(fs.existsSync(stsPath));
    const stsLines = fs
      .readFileSync(stsPath, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.equal(stsLines[0].type, "session");
    assert.equal(stsLines[0].harness, "antigravity");
    assert.equal(stsLines[1].message.content, "Hi full");
    assert.ok(
      !fs.existsSync(path.join(staged.stagingDir, "traces", "transcript.jsonl"))
    );
    assert.ok(
      !fs.existsSync(
        path.join(
          staged.stagingDir,
          "artifacts",
          "implementation_plan.md.metadata.json"
        )
      )
    );
    assert.ok(
      fs.existsSync(
        path.join(staged.stagingDir, "artifacts", "implementation_plan.md")
      )
    );
    assert.ok(
      fs.existsSync(path.join(staged.stagingDir, "screenshots", "diagram.png"))
    );
    assert.ok(
      fs.existsSync(
        path.join(
          staged.stagingDir,
          "screenshots",
          "browser_sandbox",
          "references",
          "checkout.png"
        )
      )
    );
    assert.ok(
      !fs.existsSync(path.join(staged.stagingDir, "artifacts", "scratch"))
    );
    assert.ok(
      !fs.existsSync(
        path.join(
          staged.stagingDir,
          "screenshots",
          "browser_sandbox",
          "uploads"
        )
      )
    );

    const meta = JSON.parse(
      fs.readFileSync(path.join(staged.stagingDir, "session.json"), "utf8")
    );
    assert.equal(meta.agent, "antigravity");
    assert.equal(meta.model, "gemini-4-neon-high");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
