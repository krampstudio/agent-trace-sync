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

/**
 * Convert an OpenCode `opencode export <id>` JSON object into Hugging Face's
 * Session Trace Simple Format (STS-Format) so it opens directly in the Hub Trace Viewer.
 */
export function convertOpenCodeJsonToSts(
  rawJson,
  { sessionId, title, startedAt, cwd } = {}
) {
  const data = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
  const info = data?.info || {};
  const lines = [];

  const startMs = parseTimestampMs(
    startedAt || info.time?.created || info.createdAt || info.timestamp
  );
  const header = {
    type: "session",
    harness: "open-code",
    id: sessionId || info.id || info.sessionID || "unknown-session",
  };
  const resolvedTitle = title || info.title;
  if (resolvedTitle) header.name = resolvedTitle;
  if (startMs !== undefined) header.timestamp = startMs;
  const resolvedCwd = cwd || info.directory || info.cwd;
  if (resolvedCwd) header.cwd = resolvedCwd;
  lines.push(JSON.stringify(header));

  const messages = Array.isArray(data?.messages) ? data.messages : [];
  let callCounter = 0;

  for (const entry of messages) {
    const msgInfo = entry?.info || entry || {};
    const role = msgInfo.role;
    if (!role) continue;

    const ts = parseTimestampMs(
      msgInfo.time?.created || msgInfo.timestamp || msgInfo.createdAt
    );
    const parts = Array.isArray(entry?.parts) ? entry.parts : [];

    if (role === "user" || role === "system") {
      const textParts = parts
        .filter((p) => p && (p.type === "text" || typeof p.text === "string"))
        .map((p) => p.text)
        .filter(Boolean);
      const content =
        textParts.length > 0
          ? textParts.join("\n")
          : typeof msgInfo.content === "string"
            ? msgInfo.content
            : "";

      const msg = { role, content };
      if (ts !== undefined) msg.timestamp = ts;
      lines.push(JSON.stringify({ type: "message", message: msg }));
      continue;
    }

    if (role === "assistant") {
      const textParts = [];
      const reasoningParts = [];
      const toolCalls = [];
      const toolResults = [];

      for (const part of parts) {
        if (!part || typeof part !== "object") continue;
        if (part.type === "text" && typeof part.text === "string") {
          textParts.push(part.text);
        } else if (
          (part.type === "reasoning" || part.type === "thinking") &&
          typeof part.text === "string"
        ) {
          reasoningParts.push(part.text);
        } else if (part.type === "tool" || part.type === "tool-invocation") {
          callCounter += 1;
          const id = part.callID || part.id || `oc_call_${callCounter}`;
          const name = part.tool || part.toolName || part.name || "tool";
          const input = part.state?.input ?? part.input ?? part.args ?? {};
          toolCalls.push({
            id,
            function: {
              name,
              arguments: normalizeToolArgs(input),
            },
          });

          const state = part.state || {};
          if (
            state.output !== undefined ||
            state.error !== undefined ||
            part.output !== undefined
          ) {
            let outText =
              typeof state.output === "string"
                ? state.output
                : state.output !== undefined
                  ? JSON.stringify(state.output)
                  : typeof part.output === "string"
                    ? part.output
                    : "";
            if (state.error) {
              outText = outText
                ? `${outText}\n[error: ${state.error}]`
                : `[error: ${state.error}]`;
            }
            const toolTs = parseTimestampMs(state.time?.end || ts);
            const toolMsg = { role: "tool", toolCallId: id, content: outText };
            if (toolTs !== undefined) toolMsg.timestamp = toolTs;
            toolResults.push({ type: "message", message: toolMsg });
          }
        }
      }

      const content =
        textParts.length > 0
          ? textParts.join("\n")
          : typeof msgInfo.content === "string"
            ? msgInfo.content
            : "";

      const assistantMsg = { role: "assistant", content };
      if (reasoningParts.length > 0) {
        assistantMsg.reasoningContent = reasoningParts.join("\n");
      }
      if (toolCalls.length > 0) {
        assistantMsg.toolCalls = toolCalls;
      }
      const model = msgInfo.modelID || msgInfo.model;
      if (model) assistantMsg.model = model;
      if (ts !== undefined) assistantMsg.timestamp = ts;

      if (
        assistantMsg.content ||
        assistantMsg.reasoningContent ||
        assistantMsg.toolCalls?.length
      ) {
        lines.push(JSON.stringify({ type: "message", message: assistantMsg }));
      }
      for (const tr of toolResults) {
        lines.push(JSON.stringify(tr));
      }
    }
  }

  return `${lines.join("\n")}\n`;
}

export function writeOpenCodeStsFile({
  sourcePath,
  destPath,
  sessionInfo,
  descriptor,
}) {
  const raw = fs.readFileSync(sourcePath, "utf8");
  const stsContent = convertOpenCodeJsonToSts(raw, {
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
