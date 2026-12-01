"""Pi RPC integration checks. Only --live sends requests to Codex."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
from unittest.mock import patch


HERE = Path(__file__).resolve().parent
MODEL = "gpt-6.2-sol"
FAST = "⚡ Fast"
ULTRAFAST = "⚡⚡ Ultrafast"


class Pi:
    def __init__(self, cwd, *args):
        self.options = [
            os.environ.get("PI_BIN", "pi"), "--mode", "rpc", "--model", f"openai-codex/{MODEL}",
            "--thinking", "low", "--no-extensions", "--no-mcp", "--no-tools", "--no-skills",
            "--no-context-files", "--no-prompt-templates", "--system-prompt", "Answer briefly.",
            "-e", str(HERE.parent / "index.ts"), *args,
        ]
        self.cwd = cwd
        self.counter = 0

    def __enter__(self):
        self.process = subprocess.Popen(self.options, cwd=self.cwd, stdin=subprocess.PIPE,
                                        stdout=subprocess.PIPE)
        return self

    def __exit__(self, *_):
        self.process.stdin.close()
        try:
            self.process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        self.process.stdout.close()

    def read(self):
        raw = self.process.stdout.readline()
        if not raw:
            raise RuntimeError("Pi closed its RPC output")
        return json.loads(raw)

    def call(self, kind, **kwargs):
        self.counter += 1
        cid = str(self.counter)
        command = {"id": cid, "type": kind, **kwargs}
        self.process.stdin.write(json.dumps(command).encode() + b"\n")
        self.process.stdin.flush()
        records = []
        while True:
            record = self.read()
            if record.get("type") == "response" and record.get("id") == cid:
                assert record.get("success"), f"Pi rejected {kind}"
                return record.get("data"), records
            records.append(record)

    def slash(self, command):
        data, records = self.call("prompt", message=command)
        assert data["disposition"] == "handled", f"Not a Pi command: {command}"
        return records


def statuses(records):
    return [r.get("statusText") for r in records if r.get("method") == "setStatus"
            and r.get("statusKey") == "llm-speed"]


def notices(records):
    return [r["message"] for r in records if r.get("method") == "notify"]


def offline(cwd):
    agent = cwd / "agent"
    agent.mkdir()
    # Makes the bundled Codex catalog selectable; these credentials are never sent.
    (agent / "auth.json").write_text(json.dumps({"openai-codex": {
        "type": "oauth", "access": "unused", "refresh": "unused", "expires": int(time.time() * 1000) + 3600000,
    }}))
    (cwd / "models_cache.json").write_text(json.dumps({"models": [
        {"slug": MODEL, "service_tiers": [{"id": "priority"}, {"id": "ultrafast"}]},
        {"slug": "gpt-6.1-terra", "service_tiers": [{"id": "priority"}]},
    ]}))
    project = cwd / "project"
    project.mkdir()
    other = cwd / "other-project"
    other.mkdir()
    base = ["--agent-dir", str(agent), "--no-session"]
    project_settings = project / ".pi" / "llm-speed.json"
    global_settings = agent / "llm-speed.json"
    with Pi(project, *base, "--approve") as pi:
        assert statuses(pi.slash("/fast global"))[-1] == FAST
        assert json.loads(global_settings.read_text())["mode"] == "fast"
        assert statuses(pi.slash("/ultrafast project"))[-1] == ULTRAFAST
        assert json.loads(project_settings.read_text())["mode"] == "ultrafast"
        assert statuses(pi.slash("/speed standard"))[-1] is None
        assert "standard (session)" in notices(pi.slash("/speed"))[-1]
        assert statuses(pi.slash("/speed inherit"))[-1] == ULTRAFAST
        assert any("Usage:" in n for n in notices(pi.slash("/fast bogus")))
        _, records = pi.call("set_model", provider="openai-codex", modelId="gpt-6.1-terra")
        assert statuses(records)[-1] is None
        assert "inactive" in notices(pi.slash("/speed"))[-1]
        _, records = pi.call("set_model", provider="openai-codex", modelId=MODEL)
        assert statuses(records)[-1] == ULTRAFAST
        assert statuses(pi.slash("/fast session"))[-1] == FAST
        pi.call("new_session")
        assert statuses(pi.slash("/speed"))[-1] == ULTRAFAST
    with Pi(other, *base, "--approve") as pi:
        assert statuses(pi.slash("/speed"))[-1] == FAST
    with Pi(project, *base, "--no-approve") as pi:
        assert statuses(pi.slash("/speed"))[-1] == FAST
        assert "Trust this project" in notices(pi.slash("/speed inherit project"))[-1]
        assert project_settings.exists()
    with Pi(project, *base, "--approve") as pi:
        assert statuses(pi.slash("/speed"))[-1] == ULTRAFAST
        assert statuses(pi.slash("/speed inherit project"))[-1] == FAST
        assert statuses(pi.slash("/speed inherit global"))[-1] is None
        assert not project_settings.exists() and not global_settings.exists()
    print("Offline OK: scope precedence, project isolation and trust, new session, unsupported model, badges, reset", flush=True)


def live(cwd):
    session_dir = cwd / "sessions"
    session_dir.mkdir()
    args = ["--session-dir", str(session_dir), "--approve", "-e", str(HERE / "observe-tier.ts")]
    with Pi(cwd, *args) as pi:
        pi.call("set_auto_retry", enabled=False)
        for slash, badge, requested in [
            ("/fast", FAST, "priority"), ("/ultrafast", ULTRAFAST, "ultrafast"),
            ("/speed standard", None, "default"),
        ]:
            assert statuses(pi.slash(slash))[-1] == badge
            state, _ = pi.call("get_state")
            assert state["model"]["id"] == MODEL and state["thinkingLevel"] == "low"
            data, records = pi.call("prompt", message="Reply with exactly OK.")
            assert data["disposition"] == "started"
            while not any(r.get("type") == "agent_settled" for r in records):
                records.append(pi.read())
            outgoing = [n.split(":")[-1] for n in notices(records) if n.startswith("test:outgoing-tier:")]
            returned = [n.split(":")[-1] for n in notices(records) if n.startswith("test:response-tier:")]
            replies = [r["message"] for r in records if r.get("type") == "message_end"
                       and r.get("message", {}).get("role") == "assistant"]
            assert outgoing == [requested], outgoing
            assert replies and replies[-1]["stopReason"] == "stop", (
                f"Codex request failed: {replies[-1].get('errorMessage', 'unknown error') if replies else 'no response'}"
            )
            answer = "".join(b["text"] for b in replies[-1]["content"] if b["type"] == "text")
            assert answer.strip() == "OK"
            print(f"{MODEL}: {slash} → request={requested}; response={','.join(returned) or 'missing event'}; OK", flush=True)
            assert returned, "No Codex completion event observed"
            if requested != "default" and returned[-1] != requested:
                print(f"  Served tier not independently confirmed (Codex reported {returned[-1]}).", flush=True)
        assert statuses(pi.slash("/ultrafast"))[-1] == ULTRAFAST
        state, _ = pi.call("get_state")
        session = state["sessionFile"]
    with Pi(cwd, *args, "--session", session) as pi:
        assert statuses(pi.slash("/speed"))[-1] == ULTRAFAST
        assert statuses(pi.slash("/speed standard"))[-1] is None
    print("Live OK: existing Pi Codex OAuth, outgoing service tiers, successful replies, and resume", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="also run three small real Codex requests")
    options = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="pi-speed-") as tmp, patch.dict(os.environ, {"CODEX_HOME": tmp}):
        offline(Path(tmp))
    if options.live:
        with tempfile.TemporaryDirectory(prefix="pi-speed-live-") as tmp:
            live(Path(tmp))
