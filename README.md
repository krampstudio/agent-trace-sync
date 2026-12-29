# agent-trace-sync

Zero-dependency Node.js CLI & hook runner that automatically archives AI coding agent **traces**, **artifacts**, and **screenshots** into a **private Hugging Face Storage Bucket** using a uniform per-session folder structure:

```text
hf://buckets/<namespace>/<bucket>/
└── 2026-12-29T09-18-01Z-antigravity-sync-traces-to-hf-bucket/
    ├── session.json              # normalized metadata (agent, sessionId, startedAt, title, model, cwd)
    ├── traces/                   # raw .jsonl session transcripts (viewable in HF Hub's native Trace Viewer)
    ├── artifacts/                # .md plans/reports, PDFs, HTML, JSON, CSV, diffs, etc.
    └── screenshots/              # .png, .jpg, .webp, .gif, .svg, .mp4, .webm captures
```

Supported agents out of the box:
- **Antigravity** (`antigravity`)
- **Claude Code** (`claude-code`)
- **Claude Desktop** (`claude-desktop` — Code & Cowork sessions, auto-detected from `transcript_path`)
- **Codex** (`codex` — lifecycle hooks & `notify` command)
- **Pi** (`pi` — via thin extension in `hooks/pi-hf-trace-sync.js`)
- Any custom agent via `--agent <name>` + CLI flags

---

## How It Works

1. **Non-blocking hook execution**: When an agent finishes a turn (`Stop`, `SessionEnd`, `message_end`, etc.), `agent-trace-sync hook` queues the payload, spawns a detached background worker, prints the agent's required JSON response (`{"decision":"allow"}` for Antigravity `Stop`, `{}` for others), and exits in milliseconds.
2. **Stable folder naming (`${datetime}-${agent}-${session-title}`)**: On the first sync of a session, the script extracts the session start UTC timestamp and first user prompt from the agent's `.jsonl` trace, slugifies the title, and pins `<agent>:<sessionId> -> folderName` in `~/.agent-trace-sync/sessions.json`. Every subsequent turn incrementally updates the **same** remote folder.
3. **Uniform staging + incremental sync**: Files are classified into `traces/`, `artifacts/`, and `screenshots/` (preserving mtimes, skipping `scratch/`, `uploads/`, and temp files) under `~/.agent-trace-sync/staging/<folderName>/`, then uploaded with `hf buckets sync`.
4. **Concurrency safety**: A per-session atomic lock coalesces overlapping turns via a `.dirty` marker so rapid turns never race or drop updates.

---

## Prerequisites

- **Node.js** `>= 20`
- **Hugging Face CLI (`hf`)**:
  ```bash
  curl -LsSf https://hf.co/cli/install.sh | bash -s
  hf auth login
  ```

---

## Quick Start

```bash
# 1. Initialize config and create the private bucket
node src/cli.mjs init --bucket krampstudio/agent-traces --create

# 2. (Optional) Link globally so `agent-trace-sync` is on your PATH
npm link

# 3. Inspect current configuration and tracked sessions
agent-trace-sync status
```

> **macOS GUI apps note**: Antigravity and Claude Desktop often run hooks with a minimal `PATH` that excludes `nvm` and `/opt/homebrew/bin`. Use the absolute path to `node` in your hook config (check `which node`), and `agent-trace-sync` automatically searches `/opt/homebrew/bin`, `/usr/local/bin`, and `~/.local/bin` for `hf` (or set `hfBin` in `~/.agent-trace-sync/config.json`).

---

## Agent Hook Setup

Ready-to-use templates live in [`hooks/`](./hooks/). Replace `/path/to/agent-trace-sync` (and `node` with `$(which node)` if using nvm).

### Antigravity (`~/.gemini/config/hooks.json`)

See [`hooks/antigravity.hooks.json`](./hooks/antigravity.hooks.json):

```json
{
  "hf-trace-sync": {
    "Stop": [
      {
        "type": "command",
        "command": "/abs/path/to/node /abs/path/to/agent-trace-sync/src/cli.mjs hook --agent antigravity",
        "timeout": 10
      }
    ]
  }
}
```

### Claude Code & Claude Desktop (`~/.claude/settings.json`)

See [`hooks/claude.settings.json`](./hooks/claude.settings.json). Using `--agent claude` automatically labels sessions under `.../Claude/local-agent-mode-sessions/` as `claude-desktop` and CLI sessions as `claude-code`.

### Codex (`~/.codex/config.toml` or `.agents/hooks.json`)

See [`hooks/codex.config.toml`](./hooks/codex.config.toml). Works with both Codex lifecycle hooks (`SessionEnd` / `Stop` stdin JSON) and the top-level `notify` command array.

### Pi (`~/.pi/agent/extensions/hf-trace-sync.js`)

Copy [`hooks/pi-hf-trace-sync.js`](./hooks/pi-hf-trace-sync.js) into `~/.pi/agent/extensions/` and point `CLI_PATH` to `src/cli.mjs`.

---

## Manual / One-Off Sync

```bash
node src/cli.mjs sync \
  --agent antigravity \
  --session-id my-session-123 \
  --transcript /path/to/transcript.jsonl \
  --artifacts-dir /path/to/artifacts \
  --screenshots-dir /path/to/screenshots \
  --title "custom-session-title" \
  --dry-run
```

You can also override a session's title by placing a `.session_title` file in the session or artifacts directory before the first sync.

---

## Configuration (`~/.agent-trace-sync/config.json`)

See [`config.example.json`](./config.example.json) for all options, including:
- `bucket`: Target private bucket (`hf://buckets/<namespace>/<name>`)
- `hfBin`: Explicit path to the `hf` CLI binary
- `includeFullTranscript`: Include `transcript_full.jsonl` alongside `transcript.jsonl` (default: `true`)
- `includeTranscriptChunks`: Include `.system_generated/logs/chunks/` (default: `false`)
- `deleteRemote`: Pass `--delete` to `hf buckets sync` (default: `false`)
- `screenshotExtensions`, `artifactExtensions`, `excludeDirNames`, `excludeFilePatterns`

To use a dedicated fine-grained HF token scoped strictly to your private bucket, save `HF_TOKEN=hf_...` in `~/.agent-trace-sync/.env` (`chmod 600 ~/.agent-trace-sync/.env`).

---

## Testing

```bash
npm test
```
