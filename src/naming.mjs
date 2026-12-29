import fs from "node:fs";
import path from "node:path";
import { inspectTranscriptJsonl } from "./adapters.mjs";

export function slugify(text, maxLen = 50) {
  if (!text) return "";
  const firstLine = String(text)
    .replace(/<\/?USER_REQUEST>/gi, "")
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean) || "";

  const slug = firstLine
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (slug.length <= maxLen) return slug;
  return slug.slice(0, maxLen).replace(/-+$/g, "");
}

/**
 * Format an ISO timestamp (or Date) into a filesystem-safe UTC datetime string:
 * YYYY-MM-DDTHH-mm-ssZ (no colons so it works cleanly on macOS, Linux, Windows, and HF URLs).
 */
export function formatSafeDatetime(input) {
  const date = input ? new Date(input) : new Date();
  const valid = Number.isNaN(date.getTime()) ? new Date() : date;
  const iso = valid.toISOString().replace(/\.\d{3}Z$/, "Z");
  return iso.replace(/:/g, "-");
}

function getSessionsIndexPath(stateDir) {
  return path.join(stateDir, "sessions.json");
}

export function readSessionsIndex(stateDir) {
  const indexPath = getSessionsIndexPath(stateDir);
  if (!fs.existsSync(indexPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(indexPath, "utf8"));
  } catch {
    return {};
  }
}

export function writeSessionsIndex(stateDir, index) {
  const indexPath = getSessionsIndexPath(stateDir);
  fs.mkdirSync(path.dirname(indexPath), { recursive: true });
  const tmpPath = `${indexPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(index, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, indexPath);
}

function findSessionTitleOverride(descriptor) {
  if (descriptor.explicitTitle) return descriptor.explicitTitle;
  const candidateDirs = [
    ...descriptor.scanDirs,
    ...descriptor.artifactDirs,
    descriptor.transcriptPath ? path.dirname(descriptor.transcriptPath) : "",
  ].filter(Boolean);

  for (const dir of candidateDirs) {
    const titleFile = path.join(dir, ".session_title");
    if (fs.existsSync(titleFile)) {
      const content = fs.readFileSync(titleFile, "utf8").trim();
      if (content) return content;
    }
  }
  return "";
}

/**
 * Resolve (and pin on first sight) the session folder name:
 * `${datetime}-${agent}-${session-title}`
 */
export function resolveSessionFolder(descriptor, config) {
  const sessionKey = `${descriptor.agent}:${descriptor.sessionId}`;
  const index = readSessionsIndex(config.stateDir);
  const traceMeta = inspectTranscriptJsonl(
    descriptor.transcriptPath,
    descriptor.agent
  );

  if (index[sessionKey]?.folderName) {
    const existing = index[sessionKey];
    const updated = {
      ...existing,
      model: existing.model || traceMeta.model || descriptor.modelHint || null,
      lastSeenAt: new Date().toISOString(),
    };
    index[sessionKey] = updated;
    writeSessionsIndex(config.stateDir, index);
    return {
      sessionKey,
      folderName: existing.folderName,
      startedAt: existing.startedAt,
      title: existing.title,
      model: updated.model,
      pinned: true,
    };
  }

  // Determine session start datetime
  let startedAt = descriptor.explicitDatetime || traceMeta.startedAt;
  if (!startedAt && descriptor.transcriptPath && fs.existsSync(descriptor.transcriptPath)) {
    const st = fs.statSync(descriptor.transcriptPath);
    startedAt = (st.birthtimeMs > 0 ? st.birthtime : st.mtime).toISOString();
  }
  if (!startedAt) {
    startedAt = new Date().toISOString();
  }

  const dtPart = formatSafeDatetime(startedAt);
  const agentPart = slugify(descriptor.agent, 24) || "agent";

  const rawTitle =
    findSessionTitleOverride(descriptor) ||
    traceMeta.firstUserPrompt ||
    descriptor.fallbackPrompt ||
    "";

  const titlePart =
    slugify(rawTitle, config.maxTitleLength || 50) ||
    slugify(descriptor.sessionId, 16) ||
    "session";

  const folderName = `${dtPart}-${agentPart}-${titlePart}`;
  const model = traceMeta.model || descriptor.modelHint || null;

  index[sessionKey] = {
    folderName,
    agent: descriptor.agent,
    sessionId: descriptor.sessionId,
    startedAt,
    title: titlePart,
    model,
    cwd: descriptor.cwd || null,
    createdAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
  };
  writeSessionsIndex(config.stateDir, index);

  return {
    sessionKey,
    folderName,
    startedAt,
    title: titlePart,
    model,
    pinned: false,
  };
}
