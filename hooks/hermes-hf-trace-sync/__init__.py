"""
Drop-in Hermes Agent plugin (~/.hermes/plugins/hf_trace_sync/__init__.py).
Syncs Hermes sessions to a private Hugging Face bucket via agent-trace-sync
on `on_session_end` and `on_session_finalize` without blocking Hermes.
"""

import json
import os
import subprocess

CLI_PATH = os.environ.get(
    "AGENT_TRACE_SYNC_CLI",
    "/path/to/agent-trace-sync/src/cli.mjs",
)
NODE_BIN = os.environ.get("AGENT_TRACE_SYNC_NODE", "node")


def _trigger_sync(event_name: str, session_id: str, **kwargs) -> None:
    if not session_id:
        return
    payload = {
        "session_id": session_id,
        "cwd": kwargs.get("cwd") or os.getcwd(),
        "model": kwargs.get("model") or "",
        "platform": kwargs.get("platform") or "",
        "hook_event_name": event_name,
    }
    try:
        proc = subprocess.Popen(
            [NODE_BIN, CLI_PATH, "hook", "--agent", "hermes"],
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            start_new_session=True,
        )
        if proc.stdin:
            proc.stdin.write(json.dumps(payload).encode("utf-8"))
            proc.stdin.close()
    except OSError:
        # Fail open so a hook issue never interrupts Hermes
        pass


def register(ctx) -> None:
    ctx.register_hook(
        "on_session_end",
        lambda session_id="", **kw: _trigger_sync("on_session_end", session_id, **kw),
    )
    ctx.register_hook(
        "on_session_finalize",
        lambda session_id="", **kw: _trigger_sync(
            "on_session_finalize", session_id, **kw
        ),
    )
