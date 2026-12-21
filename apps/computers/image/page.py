#!/usr/bin/env python3
"""yana-page: the assistant's browser tools reach the computer's Chrome through agent-browser, run as yana.

yana-page front     Starts Chrome when it is not running (and waits for it, 10 seconds at most), then prints one JSON
                    object: `started` (whether it was started) and `front`, the tab in front (`id`, `url`, `title`), or
                    null when no tab is open.
yana-page batch     Runs the agent-browser commands given as a JSON list on standard input, attached to that Chrome,
                    and prints agent-browser's JSON answer. With --bail, stops at the first that fails.

agent-browser gets its own settings and folder, never the assistant's, and attaches to the Chrome on the screen; it
never starts a browser of its own."""

import json
import os
import subprocess
import sys
import time
import urllib.request

PORT = 9222
STATE = f"/tmp/yana-page-{os.getuid()}"


def tabs():
    with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json/list", timeout=3) as answer:
        return json.load(answer)


def answering():
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json/version", timeout=2):
            return True
    except OSError:
        return False


def front():
    started = False
    if not answering():
        # A Chrome that is still starting (the computer just woke) is waited for, not started twice.
        running = subprocess.run(["pgrep", "-u", str(os.getuid()), "-x", "chrome|chromium"],
                                 capture_output=True).returncode == 0
        if not running:
            subprocess.Popen(["yana-browser-start"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True)
            started = True
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and not answering():
            time.sleep(0.2)
    shown = None
    try:
        # Chrome lists its tabs by when they were last in front.
        page = next((tab for tab in tabs() if tab.get("type") == "page"), None)
        if page:
            shown = {"id": page.get("id", ""), "url": page.get("url", ""), "title": page.get("title", "")}
    except OSError:
        pass
    print(json.dumps({"started": started, "answering": answering(), "front": shown}))


def batch(bail):
    os.makedirs(STATE, mode=0o700, exist_ok=True)
    config = os.path.join(STATE, "config.json")
    with open(config + ".new", "w") as out:
        out.write("{}")
    os.replace(config + ".new", config)
    env = {
        "PATH": os.environ.get("PATH", "/usr/local/bin:/usr/bin:/bin"),
        "HOME": STATE,
        "AGENT_BROWSER_CONFIG": config,
        "AGENT_BROWSER_SOCKET_DIR": STATE,
        "AGENT_BROWSER_SESSION": "yana",
        "AGENT_BROWSER_CDP": str(PORT),
        "AGENT_BROWSER_DEFAULT_TIMEOUT": "15000",
        "AGENT_BROWSER_IDLE_TIMEOUT_MS": "900000",
        "AGENT_BROWSER_NO_AUTO_DIALOG": "1",
        "AGENT_BROWSER_NO_WEBMCP": "1",
    }
    command = ["agent-browser", "batch", "--json", "--omit-command", *(["--bail"] if bail else [])]
    result = subprocess.run(command, stdin=sys.stdin, capture_output=True, text=True, env=env, timeout=80)
    output = result.stdout.strip()
    if not output.startswith("["):
        print(json.dumps({"error": (result.stderr or output or "agent-browser gave no answer").strip()[:500]}))
        return
    print(output)


if __name__ == "__main__":
    if sys.argv[1:2] == ["front"]:
        front()
    elif sys.argv[1:2] == ["batch"]:
        batch("--bail" in sys.argv[2:])
    else:
        sys.exit("usage: yana-page front | yana-page batch [--bail]")
