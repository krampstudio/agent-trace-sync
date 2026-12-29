import fs from "node:fs";

function parseTimestampMs(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 10_000_000_000 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value);
    if (!Number.isNaN(ms)) return ms;
  }
  return undefined;
}

function cleanUserContent(text) {
  if (typeof text !== "string") return "";
  return text
    .replace(/^\s*<USER_REQUEST>\r?\n?/i, "")
    .replace(/\r?\n?<\/USER_REQUEST>\s*$/i, "")
    .trim();
}

function normalizeToolArgs(args) {
  if (args === undefined || args === null) return "{}";
  if (typeof args === "string") return args;
  if (typeof args === "object") {
    // Compact transcript.jsonl sometimes double-encodes primitive values as JSON strings
    const cleaned = {};
    for (const [k, v] of Object.entries(args)) {
      if (
        typeof v === "string" &&
        v.length >= 2 &&
        ((v.startsWith('"') && v.endsWith('"')) ||
          (v.startsWith("{") && v.endsWith("}")) ||
          (v.startsWith("[") && v.endsWith("]")))
      ) {
        try {
          cleaned[k] = JSON.parse(v);
          continue;
        } catch {
          // keep original string
        }
      }
      cleaned[k] = v;
    }
    return JSON.stringify(cleaned);
  }
  return JSON.stringify(args);
}

/**
 * Convert an Antigravity transcript JSONL string into Hugging Face's
 * Session Trace Simple Format (STS-Format) so it renders natively in the
 * Hugging Face Hub Agent Trace Viewer.
 */
export function convertAntigravityJsonlToSts(
  rawJsonl,
  { sessionId, title, startedAt, cwd } = {}
) {
  const lines = [];
  const startMs = parseTimestampMs(startedAt);

  const header = {
    type: "session",
    harness: "antigravity",
    id: sessionId || "unknown-session",
  };
  if (title) header.name = title;
  if (startMs !== undefined) header.timestamp = startMs;
  if (cwd) header.cwd = cwd;
  lines.push(JSON.stringify(header));

  const pendingToolCalls = [];
  let syntheticCallCounter = 0;

  for (const rawLine of rawJsonl.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    let rec;
    try {
      rec = JSON.parse(trimmed);
    } catch {
      continue;
    }

    const ts = parseTimestampMs(rec.created_at || rec.timestamp);
    const stepIdx = rec.step_index ?? syntheticCallCounter;

    // 1. User prompt
    if (rec.type === "USER_INPUT" || rec.source === "USER_EXPLICIT") {
      pendingToolCalls.length = 0;
      const msg = {
        role: "user",
        content: cleanUserContent(rec.content || ""),
      };
      if (ts !== undefined) msg.timestamp = ts;
      lines.push(JSON.stringify({ type: "message", message: msg }));
      continue;
    }

    // 2. Assistant turn (thinking, tool calls, and/or visible response)
    if (rec.type === "PLANNER_RESPONSE") {
      pendingToolCalls.length = 0;
      const msg = {
        role: "assistant",
        content: typeof rec.content === "string" ? rec.content : "",
      };

      if (typeof rec.thinking === "string" && rec.thinking.trim()) {
        msg.reasoningContent = rec.thinking;
      }

      if (Array.isArray(rec.tool_calls) && rec.tool_calls.length > 0) {
        msg.toolCalls = rec.tool_calls.map((tc, idx) => {
          syntheticCallCounter += 1;
          const id = tc.id || `call_${stepIdx}_${idx}`;
          pendingToolCalls.push(id);
          return {
            id,
            function: {
              name: tc.name || "tool",
              arguments: normalizeToolArgs(tc.args ?? tc.arguments),
            },
          };
        });
      }

      if (rec.model) msg.model = rec.model;
      if (ts !== undefined) msg.timestamp = ts;

      // Skip completely empty assistant records
      if (msg.content || msg.reasoningContent || msg.toolCalls?.length) {
        lines.push(JSON.stringify({ type: "message", message: msg }));
      }
      continue;
    }

    // 3. Tool execution result (paired sequentially with preceding PLANNER_RESPONSE toolCalls)
    if (rec.type === "GENERIC" && rec.source === "MODEL") {
      let content = typeof rec.content === "string" ? rec.content : "";
      if (rec.error) {
        content = content
          ? `${content}\n[error: ${rec.error}]`
          : `[error: ${rec.error}]`;
      }
      const toolCallId =
        pendingToolCalls.shift() || `call_orphan_${stepIdx}`;

      const msg = {
        role: "tool",
        toolCallId,
        content,
      };
      if (ts !== undefined) msg.timestamp = ts;
      lines.push(JSON.stringify({ type: "message", message: msg }));
      continue;
    }

    // 4. System messages
    if (rec.type === "SYSTEM_MESSAGE" || rec.source === "SYSTEM") {
      const content = typeof rec.content === "string" ? rec.content : "";
      if (!content) continue;
      const msg = { role: "system", content };
      if (ts !== undefined) msg.timestamp = ts;
      lines.push(JSON.stringify({ type: "message", message: msg }));
    }
  }

  return `${lines.join("\n")}\n`;
}

export function writeAntigravityStsFile({
  sourcePath,
  destPath,
  sessionInfo,
  descriptor,
}) {
  const raw = fs.readFileSync(sourcePath, "utf8");
  const stsContent = convertAntigravityJsonlToSts(raw, {
    sessionId: descriptor.sessionId,
    title: sessionInfo.title,
    startedAt: sessionInfo.startedAt,
    cwd: descriptor.cwd,
  });

  const existing = fs.existsSync(destPath)
    ? fs.readFileSync(destPath, "utf8")
    : null;
  if (existing === stsContent) {
    return false;
  }

  fs.writeFileSync(destPath, stsContent, "utf8");
  return true;
}
