import fs from "node:fs";
import path from "node:path";

/**
 * Extract plain text from various agent message content shapes
 * (string, Anthropic/OpenAI content block arrays, etc.).
 */
export function extractTextContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (typeof block === "string") {
        parts.push(block);
      } else if (block && typeof block === "object") {
        if (typeof block.text === "string") parts.push(block.text);
        else if (typeof block.content === "string") parts.push(block.content);
      }
    }
    return parts.join(" ");
  }
  if (content && typeof content === "object") {
    if (typeof content.text === "string") return content.text;
    if (typeof content.message === "string") return content.message;
  }
  return "";
}

/**
 * Read the first N lines of a JSONL file and extract:
 * - startedAt: ISO timestamp of session start
 * - firstUserPrompt: first non-empty user message text
 * - model: first detected model identifier (informational metadata only)
 */
export function inspectTranscriptJsonl(transcriptPath, agent, maxLines = 200) {
  const result = { startedAt: null, firstUserPrompt: null, model: null };
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return result;

  let raw = "";
  try {
    // Read up to 2MB from the start to stay fast even on huge traces
    const fd = fs.openSync(transcriptPath, "r");
    try {
      const buf = Buffer.alloc(2 * 1024 * 1024);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
      raw = buf.toString("utf8", 0, bytesRead);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return result;
  }

  // Handle single-object JSON exports (e.g. `opencode export <id>`)
  const trimmedRaw = raw.trim();
  if (trimmedRaw.startsWith("{") && !trimmedRaw.includes("\n{")) {
    try {
      const obj = JSON.parse(trimmedRaw);
      if (obj && typeof obj === "object" && Array.isArray(obj.messages)) {
        const info = obj.info || {};
        const created =
          info.time?.created || info.createdAt || info.timestamp || obj.created_at;
        if (typeof created === "number" && created > 1_000_000_000) {
          const ms = created < 10_000_000_000 ? created * 1000 : created;
          result.startedAt = new Date(ms).toISOString();
        } else if (typeof created === "string" && created.length >= 10) {
          result.startedAt = created;
        }

        if (typeof info.title === "string" && info.title.trim()) {
          result.firstUserPrompt = cleanPromptCandidate(info.title);
        }
        const topModel = info.model || obj.model;
        if (typeof topModel === "string" && topModel.trim()) {
          result.model = topModel.trim();
        }

        for (const entry of obj.messages) {
          const mInfo = entry?.info || entry || {};
          if (!result.model) {
            const m = mInfo.modelID || mInfo.model;
            if (typeof m === "string" && m.trim()) result.model = m.trim();
          }
          if (!result.firstUserPrompt && mInfo.role === "user") {
            const parts = Array.isArray(entry?.parts) ? entry.parts : [];
            const text =
              parts
                .filter((p) => p && typeof p.text === "string")
                .map((p) => p.text)
                .join(" ") || extractTextContent(mInfo.content);
            const cleaned = cleanPromptCandidate(text);
            if (cleaned) result.firstUserPrompt = cleaned;
          }
          if (result.firstUserPrompt && result.model) break;
        }
        return result;
      }
    } catch {
      // fall through to JSONL parsing
    }
  }

  const lines = raw.split(/\r?\n/);
  const limit = Math.min(lines.length, maxLines);

  for (let i = 0; i < limit; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }

    // 1. Timestamp detection across schemas
    if (!result.startedAt) {
      const ts =
        rec.created_at ||
        rec.timestamp ||
        rec.ts ||
        rec.payload?.timestamp ||
        rec.message?.timestamp;
      if (typeof ts === "string" && ts.length >= 10) {
        result.startedAt = ts;
      } else if (typeof ts === "number" && ts > 1_000_000_000) {
        const ms = ts < 10_000_000_000 ? ts * 1000 : ts;
        result.startedAt = new Date(ms).toISOString();
      }
    }

    // 2. Model detection (stored inside session.json metadata, not folder name)
    if (!result.model) {
      const m =
        rec.model ||
        rec.message?.model ||
        rec.payload?.model ||
        rec.modelId ||
        rec.provider_model;
      if (typeof m === "string" && m.trim()) {
        result.model = m.trim();
      }
    }

    // 3. First user prompt detection per agent schema
    if (!result.firstUserPrompt) {
      let candidate = "";

      // Antigravity: { type: "USER_INPUT", content: "<USER_REQUEST>\n..." }
      if (
        rec.type === "USER_INPUT" ||
        rec.source === "USER_EXPLICIT"
      ) {
        candidate = extractTextContent(rec.content);
      }
      // Claude Code / Claude Desktop: { type: "user", message: { role: "user", content: ... } }
      else if (
        rec.type === "user" &&
        !rec.isMeta &&
        rec.message?.role === "user"
      ) {
        candidate = extractTextContent(rec.message.content);
      }
      // Pi: { type: "message", message: { role: "user", content: ... } }
      else if (rec.type === "message" && rec.message?.role === "user") {
        candidate = extractTextContent(rec.message.content);
      }
      // Codex event_msg: { type: "event_msg", payload: { type: "user_message", message: "..." } }
      else if (
        rec.type === "event_msg" &&
        rec.payload?.type === "user_message"
      ) {
        candidate = extractTextContent(rec.payload.message);
      }
      // Codex response_item: { type: "response_item", payload: { role: "user", content: [...] } }
      else if (
        rec.type === "response_item" &&
        rec.payload?.role === "user"
      ) {
        candidate = extractTextContent(rec.payload.content);
      }
      // Hermes raw backup JSONL: { session_id, messages: [{ role: "user", content: ... }] }
      else if (Array.isArray(rec.messages)) {
        const firstUser = rec.messages.find((m) => m && m.role === "user");
        if (firstUser) {
          candidate = extractTextContent(firstUser.content);
        }
      }
      // Generic OpenAI/Anthropic chat JSONL: { role: "user", content: ... }
      else if (rec.role === "user") {
        candidate = extractTextContent(rec.content);
      }

      candidate = cleanPromptCandidate(candidate);
      if (candidate) {
        result.firstUserPrompt = candidate;
      }
    }

    if (result.startedAt && result.firstUserPrompt && result.model) {
      break;
    }
  }

  return result;
}

export function cleanPromptCandidate(text) {
  if (!text) return "";
  let cleaned = text
    .replace(/<\/?USER_REQUEST>/gi, "")
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
    .replace(/<command-name>[\s\S]*?<\/command-name>/gi, "")
    .trim();

  // Skip purely XML/meta wrappers
  if (!cleaned || /^<[^>]+>$/.test(cleaned)) return "";
  return cleaned;
}

function detectClaudeVariant(transcriptPath, explicitAgent) {
  if (explicitAgent === "claude-desktop" || explicitAgent === "claude-code") {
    return explicitAgent;
  }
  const normalized = (transcriptPath || "").replace(/\\/g, "/");
  const entrypoint = (process.env.CLAUDE_CODE_ENTRYPOINT || "").toLowerCase();
  if (
    entrypoint.includes("desktop") ||
    normalized.includes("/Application Support/Claude/") ||
    normalized.includes("/Roaming/Claude/") ||
    normalized.includes("/Claude/local-agent-mode-sessions/")
  ) {
    return "claude-desktop";
  }
  return "claude-code";
}

function detectAgentAuto(payload, cliAgent) {
  if (cliAgent === "opencode") return "open-code";
  if (cliAgent && cliAgent !== "auto" && cliAgent !== "claude") {
    return cliAgent;
  }

  const tp = (
    payload.transcriptPath ||
    payload.transcript_path ||
    ""
  ).replace(/\\/g, "/");

  if (payload.conversationId || payload.artifactDirectoryPath || tp.includes("/.gemini/antigravity/")) {
    return "antigravity";
  }
  if (tp.includes("/.codex/") || payload["thread-id"]) {
    return "codex";
  }
  if (tp.includes("/.pi/")) {
    return "pi";
  }
  if (tp.includes("/opencode/") || tp.includes("/.opencode/") || payload.sessionID) {
    return "open-code";
  }
  if (tp.includes("/.hermes/") || tp.includes("/hermes/")) {
    return "hermes";
  }
  if (
    cliAgent === "claude" ||
    tp.includes("/.claude/") ||
    tp.includes("/Claude/local-agent-mode-sessions/")
  ) {
    return detectClaudeVariant(tp, cliAgent);
  }
  return cliAgent && cliAgent !== "auto" ? cliAgent : "generic";
}

/**
 * Normalize hook stdin payload + CLI flags into a single agent-agnostic descriptor.
 */
export function normalizeHookInput({ payload = {}, cli = {} } = {}) {
  const agent = detectAgentAuto(payload, cli.agent);

  const transcriptPath =
    cli.transcript ||
    payload.transcriptPath ||
    payload.transcript_path ||
    "";

  const cwd = cli.cwd || payload.cwd || "";
  const workspacePaths = Array.isArray(payload.workspacePaths)
    ? payload.workspacePaths
    : cwd
      ? [cwd]
      : [];

  const sessionId =
    cli.sessionId ||
    payload.conversationId ||
    payload.session_id ||
    payload.sessionId ||
    payload.sessionID ||
    payload["thread-id"] ||
    (transcriptPath
      ? path.basename(transcriptPath, path.extname(transcriptPath))
      : "");

  const hookEventName =
    payload.hookEventName || payload.hook_event_name || payload.type || "";

  const extraTraceFiles = [];
  const scanDirs = [];
  const artifactDirs = [];
  const screenshotDirs = [];

  if (cli.artifactsDir) artifactDirs.push(cli.artifactsDir);
  if (cli.screenshotsDir) screenshotDirs.push(cli.screenshotsDir);
  if (payload.artifactsDir) artifactDirs.push(payload.artifactsDir);
  if (payload.screenshotsDir) screenshotDirs.push(payload.screenshotsDir);

  if (agent === "antigravity") {
    const artifactDir = payload.artifactDirectoryPath || cli.artifactsDir || "";
    if (artifactDir) {
      scanDirs.push(artifactDir);
    }
    if (transcriptPath) {
      const siblingFull = path.join(
        path.dirname(transcriptPath),
        "transcript_full.jsonl"
      );
      if (fs.existsSync(siblingFull)) {
        extraTraceFiles.push(siblingFull);
      }
    }
  } else if (agent === "claude-desktop" || agent === "claude-code") {
    // If Claude Desktop Cowork or Claude Code keeps companion files alongside the JSONL
    if (transcriptPath) {
      const siblingSessionDir = path.join(
        path.dirname(transcriptPath),
        path.basename(transcriptPath, path.extname(transcriptPath))
      );
      if (
        fs.existsSync(siblingSessionDir) &&
        fs.statSync(siblingSessionDir).isDirectory()
      ) {
        scanDirs.push(siblingSessionDir);
      }
    }
  } else if (agent === "pi" || agent === "codex") {
    if (payload.sessionDir) {
      scanDirs.push(payload.sessionDir);
    }
  }

  // Optional title & project override sources
  const explicitTitle = cli.title || payload.title || payload.sessionTitle || "";
  const explicitProject = cli.project || payload.project || "";
  const fallbackPrompt =
    payload.lastUserInput ||
    (Array.isArray(payload["input-messages"])
      ? payload["input-messages"][0]
      : "") ||
    "";

  return {
    agent,
    sessionId,
    hookEventName,
    transcriptPath,
    extraTraceFiles,
    scanDirs: [...new Set(scanDirs.filter(Boolean))],
    artifactDirs: [...new Set(artifactDirs.filter(Boolean))],
    screenshotDirs: [...new Set(screenshotDirs.filter(Boolean))],
    cwd,
    workspacePaths,
    explicitProject,
    explicitTitle,
    explicitDatetime: cli.datetime || payload.startedAt || "",
    fallbackPrompt,
    modelHint: payload.modelName || payload.model || "",
  };
}

/**
 * Return the exact stdout JSON contract required by each agent's hook runner.
 */
export function buildHookResponse(agent, hookEventName) {
  if (agent === "antigravity") {
    if (!hookEventName || hookEventName === "Stop") {
      return { decision: "allow" };
    }
    return {};
  }
  return {};
}
