import { spawn } from "node:child_process";

/**
 * Drop-in OpenCode plugin (~/.config/opencode/plugins/hf-trace-sync.js
 * or .opencode/plugins/hf-trace-sync.js).
 * Triggers agent-trace-sync when a session goes idle or closes.
 */
const CLI_PATH =
  process.env.AGENT_TRACE_SYNC_CLI || "/path/to/agent-trace-sync/src/cli.mjs";
const NODE_BIN = process.env.AGENT_TRACE_SYNC_NODE || "node";

function triggerSync(payload) {
  if (!payload.sessionId) return;
  const child = spawn(NODE_BIN, [CLI_PATH, "hook", "--agent", "open-code"], {
    stdio: ["pipe", "ignore", "ignore"],
    detached: true,
  });
  child.stdin.end(JSON.stringify(payload));
  child.unref();
}

export const HfTraceSyncPlugin = async ({ directory, worktree }) => {
  const cwd = worktree || directory || process.cwd();

  return {
    event: async ({ event }) => {
      if (event?.type === "session.idle") {
        triggerSync({
          sessionId: event.properties?.sessionID,
          cwd,
          hookEventName: "session.idle",
        });
      } else if (event?.type === "session.deleted") {
        triggerSync({
          sessionId: event.properties?.info?.id || event.properties?.sessionID,
          title: event.properties?.info?.title || "",
          cwd,
          hookEventName: "session.deleted",
        });
      }
    },
  };
};

export default HfTraceSyncPlugin;
