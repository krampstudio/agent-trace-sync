import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspectTranscriptJsonl } from "./adapters.mjs";

export function slugify(text, maxLen = 50) {
  if (!text) return "";
  const firstLine =
    String(text)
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
 * Slugify a project name while preserving a single leading underscore
 * (e.g. `_general` stays `_general`, `Moon Landing` -> `moon-landing`).
 */
export function slugifyProject(text, maxLen = 50) {
  if (!text) return "";
  const trimmed = String(text).trim();
  const hasLeadingUnderscore = trimmed.startsWith("_");
  const core = slugify(hasLeadingUnderscore ? trimmed.slice(1) : trimmed, maxLen);
  if (!core) return "";
  return hasLeadingUnderscore ? `_${core}` : core;
}

/**
 * Walk upward from `startDir` looking for a `.git` directory or worktree file.
 * Returns the git repo root path, or null if not inside a git repo.
 */
export function findGitRoot(startDir) {
  if (!startDir) return null;
  let current = path.resolve(startDir);
  if (fs.existsSync(current)) {
    try {
      if (fs.statSync(current).isFile()) {
        current = path.dirname(current);
      }
    } catch {
      return null;
    }
  }

  const home = path.resolve(os.homedir());
  while (true) {
    if (current === home) return null;
    if (fs.existsSync(path.join(current, ".git"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function isGenericNonProjectDir(dirPath) {
  const resolved = path.resolve(dirPath);
  const home = path.resolve(os.homedir());
  const tmpDir = path.resolve(os.tmpdir());

  const genericExact = new Set([
    path.parse(resolved).root,
    home,
    tmpDir,
    "/tmp",
    "/private/tmp",
    "/var/tmp",
    path.join(home, "Desktop"),
    path.join(home, "Downloads"),
    path.join(home, "Documents"),
    path.join(home, ".gemini", "antigravity", "scratch"),
  ]);
  if (genericExact.has(resolved)) return true;

  const normalized = resolved.replace(/\\/g, "/");
  if (
    normalized.includes("/Library/Application Support/") ||
    normalized.includes("/AppData/Roaming/") ||
    normalized.includes("/.gemini/antigravity/brain/") ||
    normalized.includes("/.claude/projects/")
  ) {
    return true;
  }

  return false;
}

/**
 * Resolve the canonical repository name from a directory containing `.git`.
 * Handles standard repos (`.git/` directory) and git worktrees (`.git` file
 * pointing to `<main-repo>/.git/worktrees/<name>`).
 */
export function resolveRepoNameFromGitRoot(gitRoot) {
  const dotGitPath = path.join(gitRoot, ".git");
  try {
    const stat = fs.statSync(dotGitPath);
    if (stat.isFile()) {
      const content = fs.readFileSync(dotGitPath, "utf8");
      const match = content.match(/^gitdir:\s*(.+)$/m);
      if (match) {
        const gitDir = path.resolve(gitRoot, match[1].trim());

        // 1. Standard git worktree `commondir` file points back to main `.git`
        const commonDirFile = path.join(gitDir, "commondir");
        if (fs.existsSync(commonDirFile)) {
          const commonRel = fs.readFileSync(commonDirFile, "utf8").trim();
          if (commonRel) {
            const commonGitDir = path.resolve(gitDir, commonRel);
            const commonBase = path.basename(commonGitDir);
            if (commonBase === ".git") {
              return path.basename(path.dirname(commonGitDir));
            }
            return commonBase.replace(/\.git$/i, "");
          }
        }

        // 2. Fallback: parse `<main-repo>/.git/worktrees/<worktree>` path
        const normalized = gitDir.replace(/\\/g, "/");
        const wtMatch = normalized.match(/^(.*)\/\.git\/worktrees\/[^/]+$/);
        if (wtMatch && wtMatch[1]) {
          return path.basename(wtMatch[1]);
        }
      }
    }
  } catch {
    // Fall back to basename of gitRoot
  }

  return path.basename(gitRoot);
}

/**
 * Resolve top-level `${project}` folder name:
 * 1. Explicit `--project` / payload override
 * 2. Git repository root name (following git worktree `.git` pointers back to main repo)
 * 3. Direct workspace/cwd basename (unless it's a generic non-project directory)
 * 4. Configured `defaultProject` fallback (default: `_general`)
 */
export function resolveProjectName(descriptor, config) {
  const fallback = slugifyProject(config.defaultProject || "_general") || "_general";

  if (descriptor.explicitProject) {
    return slugifyProject(descriptor.explicitProject) || fallback;
  }

  const candidates = [
    ...(Array.isArray(descriptor.workspacePaths) ? descriptor.workspacePaths : []),
    descriptor.cwd,
  ].filter(Boolean);

  for (const rawDir of candidates) {
    const resolved = path.resolve(rawDir);
    const gitRoot = findGitRoot(resolved);
    if (gitRoot) {
      const name = slugifyProject(resolveRepoNameFromGitRoot(gitRoot));
      if (name) return name;
    }
  }

  for (const rawDir of candidates) {
    const resolved = path.resolve(rawDir);
    if (isGenericNonProjectDir(resolved)) continue;
    const name = slugifyProject(path.basename(resolved));
    if (name) return name;
  }

  return fallback;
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
 * Resolve (and pin on first sight) the bucket relative folder path:
 * `${project}/${datetime}-${agent}-${session-title}`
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
      project: existing.project || existing.folderName.split("/")[0],
      folderName: existing.folderName,
      startedAt: existing.startedAt,
      title: existing.title,
      model: updated.model,
      pinned: true,
    };
  }

  // Determine session start datetime
  let startedAt = descriptor.explicitDatetime || traceMeta.startedAt;
  if (
    !startedAt &&
    descriptor.transcriptPath &&
    fs.existsSync(descriptor.transcriptPath)
  ) {
    const st = fs.statSync(descriptor.transcriptPath);
    startedAt = (st.birthtimeMs > 0 ? st.birthtime : st.mtime).toISOString();
  }
  if (!startedAt) {
    startedAt = new Date().toISOString();
  }

  const projectPart = resolveProjectName(descriptor, config);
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

  const sessionFolder = `${dtPart}-${agentPart}-${titlePart}`;
  const folderName = `${projectPart}/${sessionFolder}`;
  const model = traceMeta.model || descriptor.modelHint || null;

  index[sessionKey] = {
    project: projectPart,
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
    project: projectPart,
    folderName,
    startedAt,
    title: titlePart,
    model,
    pinned: false,
  };
}
