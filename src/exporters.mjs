import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildChildEnv, resolveHfBin } from "./hf.mjs";

/**
 * Some agents (OpenCode, Hermes) store sessions in SQLite and expose a CLI
 * export command instead of a flat JSONL file on disk. When a hook fires
 * without an explicit `transcriptPath`, export the session into
 * `<stateDir>/exports/<agent>/<sessionId>.{json,jsonl}` inside the detached worker.
 */
export function exportSessionIfNeeded(descriptor, config) {
  if (descriptor.transcriptPath && fs.existsSync(descriptor.transcriptPath)) {
    return descriptor;
  }

  if (!descriptor.sessionId) return descriptor;

  const exportsDir = path.join(config.stateDir, "exports", descriptor.agent);
  const safeId = descriptor.sessionId.replace(/[^a-zA-Z0-9._-]+/g, "_");

  if (descriptor.agent === "open-code") {
    fs.mkdirSync(exportsDir, { recursive: true });
    const outPath = path.join(exportsDir, `${safeId}.json`);
    const bin = resolveHfBin(config.opencodeBin || "opencode");
    const env = buildChildEnv(config.env);

    // OpenCode CLI supports `opencode export <id>` (and `opencode session export <id>`)
    let res = spawnSync(bin, ["export", descriptor.sessionId], {
      env,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (res.status !== 0 || !(res.stdout || "").trim().startsWith("{")) {
      res = spawnSync(bin, ["session", "export", descriptor.sessionId], {
        env,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
    }

    if (res.status === 0 && (res.stdout || "").trim()) {
      fs.writeFileSync(outPath, res.stdout, "utf8");
      return { ...descriptor, transcriptPath: outPath };
    }
    return descriptor;
  }

  if (descriptor.agent === "hermes") {
    fs.mkdirSync(exportsDir, { recursive: true });
    const outPath = path.join(exportsDir, `${safeId}.jsonl`);
    const bin = resolveHfBin(config.hermesBin || "hermes");
    const env = buildChildEnv(config.env);

    // Prefer HF Trace Viewer-compatible `--format trace`
    let res = spawnSync(
      bin,
      [
        "sessions",
        "export",
        "--format",
        "trace",
        "--session-id",
        descriptor.sessionId,
        outPath,
      ],
      { env, encoding: "utf8" }
    );

    if (res.status !== 0 || !fs.existsSync(outPath)) {
      res = spawnSync(
        bin,
        ["sessions", "export", outPath, "--session-id", descriptor.sessionId],
        { env, encoding: "utf8" }
      );
    }

    if (res.status === 0 && fs.existsSync(outPath)) {
      return { ...descriptor, transcriptPath: outPath };
    }
    return descriptor;
  }

  return descriptor;
}
