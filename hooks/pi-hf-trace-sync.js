import { spawn } from "node:child_process";

/**
 * Drop-in Pi extension (~/.pi/agent/extensions/hf-trace-sync.js).
 * Triggers agent-trace-sync on message_end and session_shutdown without blocking Pi.
 */
const CLI_PATH =
  process.env.AGENT_TRACE_SYNC_CLI || "/path/to/agent-trace-sync/src/cli.mjs";
const NODE_BIN = process.env.AGENT_TRACE_SYNC_NODE || process.execPath;

function triggerSync(ctx, eventName) {
  const sessionFile =
    ctx?.sessionManager?.getSessionFile?.() ||
    ctx?.session?.filePath ||
    ctx?.sessionFile ||
    "";
  const sessionId =
    ctx?.sessionManager?.getSessionId?.() || ctx?.session?.id || "";
  const cwd = ctx?.cwd || process.cwd();

  if (!sessionFile && !sessionId) return;

  const payload = {
    sessionId,
    transcriptPath: sessionFile,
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
  pi.on("message_end", (_event, ctx) => triggerSync(ctx, "message_end"));
  pi.on("session_shutdown", (_event, ctx) =>
    triggerSync(ctx, "session_shutdown")
  );
}
