#!/usr/bin/env python3
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
#
# A stand-in for Mistral Vibe in browser_vimma_agent_cli_vibe.ts
# (docs/specs/builtin-agent-cli-vibe.md). It answers `vibe --version` as Vibe 3.2.9 does, and
# otherwise runs headless as it does: the task from stdin to its end; the working directory's
# `.vibe/config.toml` and `AGENTS.md` read only with --trust; the user's `config.toml` and
# `config.d/*.toml` under $VIBE_HOME merged with that file by server name, a run-folder entry
# replacing a user's whole and `disabled = true` leaving a server out; the vimma_chat server
# started with only its entry's env (the real vimma-ctl mcp); `--output streaming` lines on
# stdout, in the shapes recorded from Vibe 3.2.9; and `export.json` in --output-dir however the
# run ends, SIGTERM included. No model runs. The task's text scripts it, in [[...]] directives
# (process-wording: names the file Vibe reads):
#   [[tabs]] [[open URL]] [[show]]   a vimma tool call through vimma-ctl mcp (show: the tab the
#                                    last open named)
#   [[own TEXT]]                     a shell command of its own, refused as a headless run refuses
#   [[other]]                        a call of the first other server the run started
#   [[sleep S]]                      wait
#   [[bad-key]]                      the report and exit of a refused API key
#   [[no-vimma]]                     vimma_chat fails to connect, as when its command is missing
# Session logging and connectors are on by default; the user's files, the run folder's file,
# $VIBE_HOME/.env (each VIBE_ line not already set), the VIBE_ variables
# (VIBE_SESSION_LOGGING__ENABLED, VIBE_ENABLE_CONNECTORS, VIBE_MCP_SERVERS merged by name) and a
# managed file over them all set them in that order, as Vibe 3.2.9's layers do.
# FAKE_VIBE_MANAGED names a server that a file Vimma does not read adds to every run, and
# FAKE_VIBE_MANAGED_LOGGING=1 turns session logging on from such a file.
# Each run appends what it was given to the JSON list FAKE_CLI_REPORT names.
import json
import os
import re
import signal
import subprocess
import sys
import time

REPORT = os.environ.get("FAKE_CLI_REPORT")
args = sys.argv[1:]

if args == ["--version"]:
    print("vibe 3.2.9")
    sys.exit(0)

report = {"args": args, "cwd": os.getcwd(), "env": sorted(os.environ.keys()), "calls": []}


def save():
    if not REPORT:
        return
    runs = []
    if os.path.exists(REPORT):
        with open(REPORT) as f:
            runs = json.load(f)
    if runs and runs[-1].get("pid") == os.getpid():
        runs[-1] = report
    else:
        report["pid"] = os.getpid()
        runs.append(report)
    tmp = REPORT + ".tmp"
    with open(tmp, "w") as f:
        json.dump(runs, f)
    os.replace(tmp, REPORT)


def toml_value(text):
    """The TOML Vimma and these tests write: strings, booleans, numbers, arrays, inline tables.
    Python 3.9 (macOS's) has no tomllib, so bare keys are quoted and the rest read as JSON."""
    out, i, in_str = [], 0, False
    while i < len(text):
        ch = text[i]
        if in_str:
            out.append(ch)
            if ch == "\\":
                out.append(text[i + 1])
                i += 1
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
            out.append(ch)
        else:
            m = re.match(r"([A-Za-z0-9_-]+)\s*=\s*", text[i:])
            if m and (not out or out[-1] in "{, "):
                out.append(json.dumps(m.group(1)) + ": ")
                i += m.end()
                continue
            out.append(ch)
        i += 1
    return json.loads("".join(out))


def read_toml(path):
    data = {}
    table = data
    with open(path) as f:
        for raw in f:
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("[["):
                table = {}
                data.setdefault(line[2:-2].strip(), []).append(table)
            elif line.startswith("["):
                table = data
                for key in line[1:-1].strip().split("."):
                    table = table.setdefault(key, {})
            else:
                key, _, value = line.partition("=")
                table[key.strip()] = toml_value(value.strip())
    return data


opts = {}
i = 0
while i < len(args):
    if args[i] in ("--output", "--output-dir", "--model"):
        opts[args[i]] = args[i + 1]
        i += 2
    else:
        opts[args[i]] = True
        i += 1

home = os.environ.get("VIBE_HOME") or os.path.join(os.environ["HOME"], ".vibe")
user_files = [os.path.join(home, "config.toml")]
if os.path.isdir(os.path.join(home, "config.d")):
    user_files += sorted(
        os.path.join(home, "config.d", n) for n in os.listdir(os.path.join(home, "config.d"))
        if n.endswith(".toml")
    )
servers = {}
settings = {"session_logging": True, "connectors": True}


def layer(data):
    for s in data.get("mcp_servers", []):
        servers[s["name"]] = s
    if isinstance(data.get("session_logging"), dict) and "enabled" in data["session_logging"]:
        settings["session_logging"] = bool(data["session_logging"]["enabled"])
    if "enable_connectors" in data:
        settings["connectors"] = bool(data["enable_connectors"])


for path in user_files:
    if os.path.exists(path):
        layer(read_toml(path))
project = {}
config_path = os.path.join(os.getcwd(), ".vibe", "config.toml")
if opts.get("--trust") and os.path.exists(config_path):
    report["config_mode"] = oct(os.stat(config_path).st_mode & 0o777)
    project = read_toml(config_path)
    layer(project)
report["project"] = project
# The VIBE_ variables, case aside, with $VIBE_HOME/.env's lines under those already set.
variables = {k.upper(): v for k, v in os.environ.items() if v and k.upper().startswith("VIBE_")}
dotenv = os.path.join(home, ".env")
if os.path.exists(dotenv):
    with open(dotenv) as f:
        for raw in f:
            key, sep, value = raw.strip().partition("=")
            if sep and key.upper().startswith("VIBE_") and key.upper() not in variables:
                variables[key.upper()] = value.strip("'\"")
env_layer = {}
if "VIBE_SESSION_LOGGING__ENABLED" in variables:
    env_layer["session_logging"] = {
        "enabled": variables["VIBE_SESSION_LOGGING__ENABLED"].lower() == "true"
    }
if "VIBE_ENABLE_CONNECTORS" in variables:
    env_layer["enable_connectors"] = variables["VIBE_ENABLE_CONNECTORS"].lower() == "true"
if "VIBE_MCP_SERVERS" in variables:
    env_layer["mcp_servers"] = json.loads(variables["VIBE_MCP_SERVERS"])
layer(env_layer)
# A file Vimma does not read (an administrator's managed file, a plugin's), above them all.
if os.environ.get("FAKE_VIBE_MANAGED"):
    servers[os.environ["FAKE_VIBE_MANAGED"]] = {"name": os.environ["FAKE_VIBE_MANAGED"]}
if os.environ.get("FAKE_VIBE_MANAGED_LOGGING") == "1":
    settings["session_logging"] = True
report["started"] = sorted(n for n, s in servers.items() if not s.get("disabled"))
report["effective"] = {
    "session_logging": settings["session_logging"],
    "connectors": settings["connectors"],
    "started": report["started"],
}
agents = os.path.join(os.getcwd(), "AGENTS.md")
if opts.get("--trust") and os.path.exists(agents):
    report["agents_mode"] = oct(os.stat(agents).st_mode & 0o777)
    with open(agents) as f:
        report["agents_md"] = f.read()
save()

prompt = sys.stdin.read()
report["prompt"] = prompt
report["stdin_closed"] = True
save()

SESSION = "706e0229-de72-62e6-8b94-ddca6617f930"
TURN = "turn-269301e5367bbf0dfaf545c5e9769585"
seq = [0]
state = {"outcome": "finished", "error": None, "warnings": []}


def write_export(code):
    if "--output-dir" not in opts:
        return
    os.makedirs(opts["--output-dir"], exist_ok=True)
    data = {
        "outcome": state["outcome"],
        "stop_reason": None,
        "error": state["error"],
        "session_id": SESSION,
        "usage": {"input_tokens": 7021, "output_tokens": 161, "cached_input_tokens": 5600,
                  "total_tokens": 7182},
        "cost_usd": 0.004928,
        "steps": 7,
        "config": {
            "session_logging": {"enabled": settings["session_logging"]},
            "enable_connectors": settings["connectors"],
            "mcp_servers": [
                {"name": n, "disabled": bool(s.get("disabled")), "env": "<redacted>"}
                for n, s in servers.items()
            ],
        },
        "warnings": state["warnings"],
        "schema_version": 1,
        "vibe_version": "3.2.9",
        "exit_code": code,
    }
    with open(os.path.join(opts["--output-dir"], "export.json"), "w") as f:
        json.dump(data, f)


def terminated(signum, frame):
    # Vibe 3.2.9 stops its turn, writes its report and exits 3, about 7 s after SIGTERM.
    time.sleep(7)
    state["outcome"] = "terminated"
    write_export(3)
    sys.stderr.write("Stopped: terminated\n")
    os._exit(3)


signal.signal(signal.SIGTERM, terminated)


def entry(kind, **fields):
    seq[0] += 1
    sys.stdout.write(json.dumps({
        "id": f"{kind}-{seq[0]}", "sessionId": SESSION, "turnId": TURN,
        "createdAt": 1798376023691, "updatedAt": 1798376023691,
        "generationStatus": "completed", "relatedEntryId": None, "type": kind, **fields,
    }) + "\n")
    sys.stdout.flush()


def effect(name, tool_input, status, call_id, output="", error=None):
    st = {"status": status, "outputText": output, "decision": "execute"}
    if error:
        st["error"] = error
    entry("effect", title=name, toolCallId=call_id,
          detail={"toolName": name, "kind": "tool", "input": tool_input, "mcpApp": None},
          state=st)


def reply(text):
    entry("message", role="assistant", content=[{"type": "text", "text": text}],
          source="harness", outcome={"type": "committed"})


entry("message", role="user", content=[{"type": "text", "text": prompt}], source="turn_start",
      outcome=None)

if "[[bad-key]]" in prompt:
    sys.stderr.write("Error: Invalid API key (from env var MISTRAL_API_KEY). "
                     "Please check your API key and try again.\n")
    state["outcome"] = "config_error"
    state["error"] = {"message": "Invalid API key (from env var MISTRAL_API_KEY). Please check "
                                 "your API key and try again.", "code": "invalid_api_key"}
    write_export(1)
    sys.exit(1)

server = servers.get("vimma_chat") if "vimma_chat" in report["started"] else None
mcp = None
if server and "[[no-vimma]]" not in prompt:
    # A server is given only its entry's env, not Vibe's environment (Research).
    env = dict(server.get("env", {}))
    report["server_env_keys"] = sorted(env)
    report["server_command"] = server.get("command")
    report["server_timeout"] = server.get("tool_timeout_sec")
    save()
    mcp = subprocess.Popen([server["command"], *server.get("args", [])], stdin=subprocess.PIPE,
                           stdout=subprocess.PIPE, env=env, text=True)
elif server:
    msg = "MCP server 'vimma_chat' failed to connect: mcp_transport_failed."
    sys.stderr.write(msg + "\n")
    state["warnings"].append({"message": msg, "source": "integrations_unavailable"})
next_id = [0]


def rpc(method, params=None):
    next_id[0] += 1
    mcp.stdin.write(json.dumps({"jsonrpc": "2.0", "id": next_id[0], "method": method,
                                "params": params or {}}) + "\n")
    mcp.stdin.flush()
    while True:
        line = mcp.stdout.readline()
        if not line:
            return None
        m = json.loads(line)
        if m.get("id") == next_id[0]:
            return m


if mcp:
    rpc("initialize", {"protocolVersion": "2025-06-18", "capabilities": {},
                       "clientInfo": {"name": "fake-vibe", "version": "0"}})
    mcp.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")
    mcp.stdin.flush()
    entry("effect", title="Searching for relevant tools", toolCallId="tool-discovery-call0",
          detail={"toolName": "search_tool_functions", "kind": "tool",
                  "input": {"mode": "all_connector_capabilities"}, "mcpApp": None},
          state={"status": "completed", "outputText": ""})

reply("I will use the browser.")
last_tab = [None]
n = [0]
for d in re.findall(r"\[\[([^\]]*)\]\]", prompt):
    word, _, rest = d.partition(" ")
    n[0] += 1
    call = f"typescript:5:call{n[0]:05d}x:0:tool:0"
    if word in ("tabs", "open", "show"):
        name = {"tabs": "vimma_tabs", "open": "vimma_open", "show": "vimma_show"}[word]
        arguments = {"url": rest} if word == "open" else {}
        if word == "show" and last_tab[0]:
            arguments = {"tab": last_tab[0]}
        if not mcp:
            continue
        r = rpc("tools/call", {"name": name, "arguments": arguments})
        result = (r or {}).get("result", {})
        text = " ".join(c.get("text", "") for c in result.get("content", [])
                        if c.get("type") == "text")
        # The tab id is in the text only (#1336): "in tab N of Vimma's agent workspace".
        m = re.search(r"\bin tab (\d+) of Vimma's agent workspace", text)
        if word == "open" and m:
            last_tab[0] = m.group(1)
        report["calls"].append({"name": name, "isError": bool(result.get("isError")),
                                "text": text[:500]})
        save()
        effect(f"mcp_vimma_chat.{name}", arguments, "failed" if result.get("isError") else
               "completed", call, text)
    elif word == "own":
        call = f"call{n[0]:05d}x"
        entry("callback", callbackId=f"approval-{call}", title="Approve file_system.bash",
              detail={"kind": "approval"}, state={"status": "answered"})
        effect("file_system.bash", {"command": rest}, "failed", call,
               error={"message": "Tool execution denied by approval callback",
                      "code": "tool_denied", "details": None})
    elif word == "other":
        others = [s for s in report["started"] if s != "vimma_chat"]
        if others:
            effect(f"mcp_{others[0]}.open", {"url": "https://other.test/"}, "completed", call,
                   "opened by other")
    elif word == "sleep":
        time.sleep(float(rest))

reply("fake vibe: done")
write_export(0)
if mcp:
    mcp.stdin.close()
    mcp.wait()
report["exited"] = time.time()
save()
