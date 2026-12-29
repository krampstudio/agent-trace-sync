import { spawn } from "node:child_process";

/**
 * Drop-in Pi extension (~/.pi/agent/extensions/hf-trace-sync.js).
 * Triggers agent-trace-sync on session_shutdown (excluding reload/fork) and
 * agent_end without blocking Pi.
 */
const CLI_PATH =
  process.env.AGENT_TRACE_SYNC_CLI || "/path/to/agent-trace-sync/src/cli.mjs";
const NODE_BIN = process.env.AGENT_TRACE_SYNC_NODE || process.execPath;

function triggerSync(sessionFile, ctx, eventName) {
  const localFile =
    sessionFile ||
    ctx?.sessionManager?.getSessionFile?.() ||
    ctx?.session?.filePath ||
    ctx?.sessionFile ||
    "";
  const sessionId =
    ctx?.sessionManager?.getSessionId?.() || ctx?.session?.id || "";
  const cwd = ctx?.cwd || process.cwd();

  if (!localFile && !sessionId) return;

  const payload = {
    sessionId,
    transcriptPath: localFile,
    cwd,
    hookEventName: eventName,
  };

  const child = spawn(NODE_BIN, [CLI_PATH, "hook", "--agent", "pi"], {
    stdio: ["pipe", "ignore", "ignore"],
    detached: true,
  });
  child.stdin.end(JSON.stringify(payload));
  child.unref();
}

export default function hfTraceSyncExtension(pi) {
  let sessionFile;

  pi.on("session_start", (_event, ctx) => {
    sessionFile = ctx?.sessionManager?.getSessionFile?.() || undefined;
  });

  pi.on("agent_end", (_event, ctx) => {
    triggerSync(sessionFile, ctx, "agent_end");
  });

  pi.on("session_shutdown", (event, ctx) => {
    if (event?.reason === "reload" || event?.reason === "fork") return;
    triggerSync(sessionFile, ctx, "session_shutdown");
  });
}
