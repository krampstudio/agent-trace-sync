# agent-trace-sync

Sync coding-agent **traces**, **artifacts**, and **screenshots** to a private **Hugging Face Bucket** via lifecycle hooks—ready for the Hub's **Agent Trace Viewer**.

Works with **Pi**, **OpenCode**, **Hermes**, **Claude Code**, **Claude Desktop**, **Antigravity**, and **Codex**. Zero npm dependencies (Node.js ≥ 20).

## Bucket Layout

Every session is grouped by project (resolved to the git repo root, or `_general` when there is no project) and named `${project}/${datetime}-${agent}-${session-title}`:

```text
hf://buckets/<user>/<bucket>/
├── moon-landing/
│   └── 2026-12-29T09-18-01Z-pi-fix-svelte-mount/
│       ├── session.json       # project, agent, model, title, timestamps, cwd
│       ├── traces/            # HF Trace Viewer–ready .jsonl
│       ├── artifacts/         # .md plans/reports, PDFs, HTML, JSON, diffs
│       └── screenshots/       # .png, .jpg, .webp, .gif, .mp4 captures
└── _general/
    └── 2026-12-29T10-18-01Z-pi-explore-hf-buckets/
```

> **HF Trace Viewer compatibility:** **Pi**, **Hermes** (`--format trace`), **Claude Code**, **Claude Desktop**, and **Codex** emit `.jsonl` traces natively recognized by the Hub. **OpenCode** and **Antigravity** traces are automatically converted to Hugging Face's **STS-Format** (`traces/trace.jsonl`) so they open in the Trace Viewer too.

## Quick Start

Requires **Node.js ≥ 20** and the **`hf` CLI** (`hf auth login`).

```bash
git clone https://github.com/krampstudio/agent-trace-sync.git
cd agent-trace-sync

# Save config (~/.agent-trace-sync/config.json) and create a private bucket
node src/cli.mjs init --bucket <user>/<bucket> --create
```

## Connect Your Agents

Replace `/path/to/agent-trace-sync` below. On macOS with `nvm`, use the full `node` path from `which node` so GUI apps find it.

### Pi — `~/.pi/agent/extensions/hf-trace-sync.js` *(default)*

Copy [`hooks/pi-hf-trace-sync.js`](./hooks/pi-hf-trace-sync.js) into `~/.pi/agent/extensions/`, set `CLI_PATH` to `/path/to/agent-trace-sync/src/cli.mjs`, and run `/reload` in Pi.

### OpenCode — `~/.config/opencode/plugins/hf-trace-sync.js`

Copy [`hooks/opencode-hf-trace-sync.js`](./hooks/opencode-hf-trace-sync.js) into `~/.config/opencode/plugins/` (or `.opencode/plugins/`) and update `CLI_PATH`. On `session.idle` / `session.deleted`, the worker exports via `opencode export <sessionId>` and converts to HF STS-Format automatically.

### Hermes — `~/.hermes/plugins/hf_trace_sync/__init__.py`

Copy [`hooks/hermes-hf-trace-sync/__init__.py`](./hooks/hermes-hf-trace-sync/__init__.py) into `~/.hermes/plugins/hf_trace_sync/__init__.py` and update `CLI_PATH`. On `on_session_end` / `on_session_finalize`, the worker exports via `hermes sessions export --format trace`.

### Claude Code & Claude Desktop — `~/.claude/settings.json`

Add to `hooks.Stop` (and optionally `hooks.SessionEnd`). `--agent claude` auto-labels CLI runs as `claude-code` and Desktop/Cowork runs as `claude-desktop`:

```json
{
  "type": "command",
  "command": "node /path/to/agent-trace-sync/src/cli.mjs hook --agent claude",
  "timeout": 10
}
```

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

### Codex — `~/.codex/config.toml`

```toml
notify = ["node", "/path/to/agent-trace-sync/src/cli.mjs", "hook", "--agent", "codex"]
```

## Useful Commands

```bash
# Check config and recently synced sessions
node src/cli.mjs status

# Manually sync a Pi session (add --dry-run to preview)
node src/cli.mjs sync --agent pi --transcript ~/.pi/agent/sessions/<project>/<session>.jsonl

# Run tests
npm test
```

## Configuration (`~/.agent-trace-sync/config.json`)

| Key | Default | Description |
| :--- | :--- | :--- |
| `bucket` | — | Private HF bucket (`hf://buckets/<user>/<bucket>`) |
| `hfBin` | `"hf"` | Path to `hf` CLI (auto-searches Homebrew & `~/.local/bin`) |
| `defaultProject` | `"_general"` | Top-level folder when a session has no workspace/project |
| `convertToSts` | `true` | Convert OpenCode & Antigravity traces to HF STS-Format (`traces/trace.jsonl`) |
| `keepRawTranscript` | `false` | Also keep raw source transcript alongside `trace.jsonl` |
| `deleteRemote` | `false` | Pass `--delete` to `hf buckets sync` |

- **Custom session title:** Drop a `.session_title` file in the session folder before its first sync.
- **Scoped token (optional):** Put `HF_TOKEN=hf_...` in `~/.agent-trace-sync/.env` (`chmod 600`) to override your default `hf auth login` token.
- **Logs:** `~/.agent-trace-sync/logs/sync.log`
