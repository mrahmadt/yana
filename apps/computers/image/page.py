#!/usr/bin/env python3
"""yana-page: the assistant's browser tools reach the computer's Chrome through agent-browser, run as yana.

yana-page front     Starts Chrome when it is not running (and waits for it, 20 seconds at most), and restarts a Chrome
                    that runs but does not answer; then prints one JSON object: `started` (whether it was started),
                    `first` (that start was the first since the computer woke: Chrome is not started with the
                    computer), `restarted` (whether a Chrome that did not answer was restarted) and `front`, the tab
                    in front (`id`, `url`, `title`), or null when no tab is open.
yana-page restart   Ends Chrome and agent-browser and starts Chrome again on the same profile; prints as front does.
yana-page close     Closes a Chrome that nothing has used for a while, as its own Quit does (it saves its profile, and
                    opens its tabs again at its next start), and ends agent-browser. Not while a download is under
                    way. Prints {"closed": bool, "downloading": bool}.
yana-page certificate HOST PORT
                    Prints the key of the certificate that a device shows, as Chrome's list of allowed keys has it, and
                    whether the person allowed it, or another one, for this device before:
                    {"key": "…", "known": "same" | "other" | null}.
yana-page trust HOST PORT KEY
                    Keeps that key as allowed for the device, in place of an earlier one, and starts Chrome again, which
                    reads the keys only then; its tabs open again. Not while a download is under way. Prints
                    {"trusted": bool, "downloading": bool}.
yana-page files     Prints the files in ~/Downloads, and the files named on standard input (a JSON list of paths), as
                    {"downloads": [{name, size, mtime}], "paths": [{path, size} or {path, missing: true}]}.
yana-page batch     Runs the agent-browser commands given as a JSON list on standard input, attached to that Chrome,
                    and prints agent-browser's JSON answer. With --bail, stops at the first that fails.

agent-browser gets its own settings and folder, never the assistant's, and attaches to the Chrome on the screen; it
never starts a browser of its own."""

import base64
import fcntl
import glob
import hashlib
import json
import os
import re
import signal
import ssl
import subprocess
import sys
import time
import urllib.request

PORT = 9222
STATE = f"/tmp/yana-page-{os.getuid()}"
# Written at Chrome's first start since the computer woke (the start script removes it), and held while Chrome is
# started, so that two calls at the same moment start one Chrome.
STARTED = "/tmp/.yana-browser-started"
# One line for each device: its host and port, and the key allowed for it. The browser's start script reads the keys.
CERTIFICATES = "/home/yana/.config/yana-certificates"


def tabs():
    with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json/list", timeout=3) as answer:
        return json.load(answer)


def answering():
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json/version", timeout=2):
            return True
    except OSError:
        return False


def running():
    # A Chrome that ended stays as a zombie until its parent reaps it: it is not running.
    return subprocess.run(["pgrep", "-u", str(os.getuid()), "-r", "R,S,D,T,I", "-x", "chrome|chromium"],
                          capture_output=True).returncode == 0


def start(wait):
    subprocess.Popen(["yana-browser-start"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL, start_new_session=True)
    deadline = time.monotonic() + wait
    while time.monotonic() < deadline and not answering():
        time.sleep(0.2)


def end():
    """Ends Chrome and agent-browser's daemon (which held the old Chrome); five seconds at most."""
    uid = str(os.getuid())
    subprocess.run(["pkill", "-KILL", "-u", uid, "-x", "chrome|chromium"], capture_output=True)
    # agent-browser's own program only, not a command of the assistant that names it.
    subprocess.run(["pkill", "-KILL", "-u", uid, "-f", "^/usr/local/lib/node_modules/agent-browser/bin/"],
                   capture_output=True)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and running():
        time.sleep(0.2)


def recent(path):
    try:
        return time.time() - os.path.getmtime(path) < 120
    except OSError:
        return False


def close():
    with open(f"{STARTED}.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        closed, downloading = quit_browser()
    print(json.dumps({"closed": closed, "downloading": downloading}))


def quit_browser():
    closed = downloading = False
    uid = str(os.getuid())
    # The computer's own Chrome, by its profile: not one that a program of the assistant's started.
    own = ["-u", uid, "-f", "--", "--user-data-dir=/home/yana/.config/yana-browser"]
    there = lambda: subprocess.run(["pgrep", "-r", "R,S,D,T,I", *own], capture_output=True).returncode == 0
    if there():
        # A download under way is written to all the time; a part left by one that was cut off is not.
        parts = glob.glob(os.path.join(os.path.expanduser("~"), "Downloads", "*.crdownload"))
        downloading = any(recent(part) for part in parts)
        if not downloading:
            # Only the browser's main process gets the signal: it then closes its own children after saving.
            main = subprocess.run(["pgrep", "-o", *own], capture_output=True, text=True).stdout.split()
            if main:
                os.kill(int(main[0]), signal.SIGTERM)
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline and there():
                time.sleep(0.2)
            closed = not there()
            if closed:
                subprocess.run(["pkill", "-KILL", "-u", uid, "-f",
                                "^/usr/local/lib/node_modules/agent-browser/bin/"], capture_output=True)
    return closed, downloading


def allowed():
    try:
        with open(CERTIFICATES) as lines:
            return dict(line.split() for line in lines if len(line.split()) == 2)
    except OSError:
        return {}


def certificate(host, port):
    # Nothing is checked here: Chrome has refused the certificate, and this names the one to ask about.
    shown = ssl.get_server_certificate((host, int(port)), timeout=5)
    public = subprocess.run(["openssl", "x509", "-pubkey", "-noout"], input=shown.encode(), capture_output=True,
                            check=True).stdout
    der = subprocess.run(["openssl", "pkey", "-pubin", "-outform", "der"], input=public, capture_output=True,
                         check=True).stdout
    key = base64.b64encode(hashlib.sha256(der).digest()).decode()
    before = allowed().get(f"{host}:{port}")
    print(json.dumps({"key": key, "known": None if before is None else "same" if before == key else "other"}))


def trust(host, port, key):
    if not re.fullmatch(r"[A-Za-z0-9+/]{43}=", key):
        sys.exit("not a key")
    with open(f"{STARTED}.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        _, downloading = quit_browser()
        if not downloading:
            keys = {**allowed(), f"{host}:{port}": key}
            os.makedirs(os.path.dirname(CERTIFICATES), exist_ok=True)
            with open(CERTIFICATES + ".new", "w") as out:
                out.writelines(f"{device} {one}\n" for device, one in keys.items())
            os.replace(CERTIFICATES + ".new", CERTIFICATES)
            if running():
                end()
            start(20)
            open(STARTED, "w").close()
    print(json.dumps({"trusted": not downloading, "downloading": downloading}))


def front(restart=False):
    started = first = restarted = False
    with open(f"{STARTED}.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        started, first, restarted = ensure(restart)
    shown = None
    try:
        # Chrome lists its tabs by when they were last in front.
        page = next((tab for tab in tabs() if tab.get("type") == "page"), None)
        if page:
            shown = {"id": page.get("id", ""), "url": page.get("url", ""), "title": page.get("title", "")}
    except OSError:
        pass
    print(json.dumps({"started": started, "first": first, "restarted": restarted, "answering": answering(),
                      "front": shown}))


def ensure(restart):
    """Chrome runs and answers after it: whether it was started, whether for the first time, whether restarted."""
    started = first = restarted = False
    if restart:
        end()
        start(15)
        restarted = True
    elif not answering():
        # A Chrome that is still starting is waited for, not started twice; one that runs and still does not answer
        # is restarted.
        if not running():
            first = not os.path.exists(STARTED)
            start(20)
            started = True
        else:
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline and not answering():
                time.sleep(0.2)
            if not answering():
                end()
                start(15)
                restarted = True
    if started or restarted:
        open(STARTED, "w").close()
    return started, first, restarted


def files():
    home = os.path.expanduser("~")
    folder = os.path.join(home, "Downloads")
    downloads = []
    try:
        for entry in os.scandir(folder):
            if entry.is_file(follow_symlinks=False):
                info = entry.stat(follow_symlinks=False)
                downloads.append({"name": entry.name, "size": info.st_size, "mtime": info.st_mtime})
    except OSError:
        pass
    try:
        asked = json.load(sys.stdin)
    except ValueError:
        asked = []
    paths = []
    for path in asked if isinstance(asked, list) else []:
        text = str(path)
        full = os.path.normpath(os.path.join(home, text[2:] if text.startswith("~/") else "" if text == "~" else text))
        try:
            info = os.stat(full)
            paths.append({"path": full, "size": info.st_size} if os.path.isfile(full) else {"path": full, "missing": True})
        except OSError:
            paths.append({"path": full, "missing": True})
    print(json.dumps({"downloads": downloads, "paths": paths}))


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
    elif sys.argv[1:2] == ["restart"]:
        front(restart=True)
    elif sys.argv[1:2] == ["close"]:
        close()
    elif sys.argv[1:2] == ["certificate"]:
        certificate(*sys.argv[2:4])
    elif sys.argv[1:2] == ["trust"]:
        trust(*sys.argv[2:5])
    elif sys.argv[1:2] == ["files"]:
        files()
    elif sys.argv[1:2] == ["batch"]:
        batch("--bail" in sys.argv[2:])
    else:
        sys.exit("usage: yana-page front | restart | close | certificate | trust | files | batch [--bail]")
