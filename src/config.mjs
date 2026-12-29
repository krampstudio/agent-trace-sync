import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_STATE_DIR = path.join(os.homedir(), ".agent-trace-sync");

export const DEFAULT_CONFIG = {
  bucket: "",
  private: true,
  hfBin: "hf",
  defaultProject: "_general",
  convertToSts: true,
  keepRawTranscript: false,
  includeFullTranscript: true,
  includeTranscriptChunks: false,
  deleteRemote: false,
  maxTitleLength: 50,
  lockTtlMs: 5 * 60 * 1000,
  screenshotExtensions: [
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".gif",
    ".svg",
    ".mp4",
    ".webm",
  ],
  artifactExtensions: [
    ".md",
    ".markdown",
    ".txt",
    ".pdf",
    ".html",
    ".htm",
    ".json",
    ".csv",
    ".tsv",
    ".yaml",
    ".yml",
    ".xml",
    ".mmd",
    ".mermaid",
    ".diff",
    ".patch",
  ],
  excludeDirNames: [
    "scratch",
    ".system_generated",
    "uploads",
    "node_modules",
    ".git",
    "__pycache__",
  ],
  excludeFilePatterns: [
    ".DS_Store",
    "*.tmp",
    "*.lock",
    "*.metadata.json",
    ".hf_*",
  ],
};

/**
 * Parse a simple KEY=VALUE .env file without external dependencies.
 */
export function parseDotEnv(content) {
  const vars = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    vars[key] = val;
  }
  return vars;
}

export function getStateDir(overrideDir) {
  return path.resolve(
    overrideDir || process.env.AGENT_TRACE_SYNC_HOME || DEFAULT_STATE_DIR
  );
}

export function normalizeBucketUri(raw) {
  if (!raw) return "";
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (trimmed.startsWith("hf://buckets/")) return trimmed;
  return `hf://buckets/${trimmed}`;
}

export function loadConfig({ stateDir, configPath, overrides = {} } = {}) {
  const resolvedStateDir = getStateDir(stateDir);
  const resolvedConfigPath =
    configPath || path.join(resolvedStateDir, "config.json");

  let fileConfig = {};
  if (fs.existsSync(resolvedConfigPath)) {
    try {
      fileConfig = JSON.parse(fs.readFileSync(resolvedConfigPath, "utf8"));
    } catch (err) {
      throw new Error(
        `Failed to parse config at ${resolvedConfigPath}: ${err.message}`
      );
    }
  }

  let envVars = {};
  const envPath = path.join(resolvedStateDir, ".env");
  if (fs.existsSync(envPath)) {
    envVars = parseDotEnv(fs.readFileSync(envPath, "utf8"));
  }

  const merged = {
    ...DEFAULT_CONFIG,
    ...fileConfig,
    ...Object.fromEntries(
      Object.entries(overrides).filter(([, v]) => v !== undefined)
    ),
  };

  if (process.env.AGENT_TRACE_SYNC_BUCKET && !overrides.bucket) {
    merged.bucket = process.env.AGENT_TRACE_SYNC_BUCKET;
  }
  if (process.env.AGENT_TRACE_SYNC_HF_BIN && !overrides.hfBin) {
    merged.hfBin = process.env.AGENT_TRACE_SYNC_HF_BIN;
  }

  merged.bucket = normalizeBucketUri(merged.bucket);
  merged.stateDir = resolvedStateDir;
  merged.configPath = resolvedConfigPath;
  merged.env = envVars;

  return merged;
}

export function saveConfig(config, configPath) {
  const target = configPath || path.join(getStateDir(), "config.json");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const serializable = { ...config };
  delete serializable.stateDir;
  delete serializable.configPath;
  delete serializable.env;
  fs.writeFileSync(target, `${JSON.stringify(serializable, null, 2)}\n`, "utf8");
  return target;
}
