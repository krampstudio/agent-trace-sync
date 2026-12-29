# agent-trace-sync

Sync coding-agent **traces**, **artifacts**, and **screenshots** to a private **Hugging Face Bucket** via lifecycle hooks—ready for the Hub's **Agent Trace Viewer**.

Works with **Antigravity**, **Claude Code**, **Claude Desktop**, **Codex**, and **Pi**. Zero npm dependencies (Node.js ≥ 20).

## Bucket Layout

Every session is grouped by project (resolved to the git repo root, or `_general` when there is no project) and named `${project}/${datetime}-${agent}-${session-title}`:

```text
hf://buckets/<user>/<bucket>/
├── moon-landing/
│   └── 2026-12-29T09-18-01Z-claude-code-fix-svelte-mount/
│       ├── session.json       # project, agent, model, title, timestamps, cwd
│       ├── traces/            # HF Trace Viewer–ready .jsonl
│       ├── artifacts/         # .md plans/reports, PDFs, HTML, JSON, diffs
│       └── screenshots/       # .png, .jpg, .webp, .gif, .mp4 captures
└── _general/
    └── 2026-12-29T10-18-01Z-antigravity-sync-traces-to-hf-bucket/
```

> **HF Trace Viewer compatibility:** Claude Code, Claude Desktop, Codex, and Pi `.jsonl` traces are natively recognized by the Hub. Antigravity traces are automatically converted to Hugging Face's **STS-Format** (`traces/trace.jsonl`) so they open in the Trace Viewer too.

## Quick Start

Requires **Node.js ≥ 20** and the **`hf` CLI** (`hf auth login`).

```bash
git clone https://github.com/krampstudio/agent-trace-sync.git
cd agent-trace-sync

# Save config (~/.agent-trace-sync/config.json) and create a private bucket
node src/cli.mjs init --bucket <user>/<bucket> --create
```

## Connect Your Agents

Replace `/path/to/agent-trace-sync` below. On macOS with `nvm`, use the full `node` path from `which node` so GUI apps (Antigravity, Claude Desktop) find it.

### Antigravity — `~/.gemini/config/hooks.json`

```json
{
  "hf-trace-sync": {
    "Stop": [
      {
        "type": "command",
        "command": "node /path/to/agent-trace-sync/src/cli.mjs hook --agent antigravity",
        "timeout": 10
      }
    ]
  }
}
```

### Claude Code & Claude Desktop — `~/.claude/settings.json`

Add to `hooks.Stop` (and optionally `hooks.SessionEnd`). `--agent claude` auto-labels CLI runs as `claude-code` and Desktop/Cowork runs as `claude-desktop`:

```json
{
  "type": "command",
  "command": "node /path/to/agent-trace-sync/src/cli.mjs hook --agent claude",
  "timeout": 10
}
```

### Pi — `~/.pi/agent/extensions/hf-trace-sync.js`

Copy [`hooks/pi-hf-trace-sync.js`](./hooks/pi-hf-trace-sync.js) into `~/.pi/agent/extensions/`, update `CLI_PATH`, and run `/reload` in Pi.

### Codex — `~/.codex/config.toml`

```toml
notify = ["node", "/path/to/agent-trace-sync/src/cli.mjs", "hook", "--agent", "codex"]
```

## Useful Commands

```bash
# Check config and recently synced sessions
node src/cli.mjs status

# Manually sync a session (add --dry-run to preview)
node src/cli.mjs sync --agent antigravity --transcript /path/to/transcript.jsonl --artifacts-dir /path/to/dir

# Run tests
npm test
```

## Configuration (`~/.agent-trace-sync/config.json`)

| Key | Default | Description |
| :--- | :--- | :--- |
| `bucket` | — | Private HF bucket (`hf://buckets/<user>/<bucket>`) |
| `hfBin` | `"hf"` | Path to `hf` CLI (auto-searches Homebrew & `~/.local/bin`) |
| `defaultProject` | `"_general"` | Top-level folder when a session has no workspace/project |
| `convertToSts` | `true` | Convert Antigravity traces to HF STS-Format (`traces/trace.jsonl`) |
| `keepRawTranscript` | `false` | Also keep raw `transcript*.jsonl` alongside `trace.jsonl` |
| `deleteRemote` | `false` | Pass `--delete` to `hf buckets sync` |

- **Custom session title:** Drop a `.session_title` file in the session folder before its first sync.
- **Scoped token (optional):** Put `HF_TOKEN=hf_...` in `~/.agent-trace-sync/.env` (`chmod 600`) to override your default `hf auth login` token.
- **Logs:** `~/.agent-trace-sync/logs/sync.log`
