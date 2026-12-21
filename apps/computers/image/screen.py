#!/usr/bin/env python3
"""yana-screen '<json>': the assistant's mouse and keyboard on its screen, run as yana. Takes one JSON object with
`actions` (a list, maybe empty) and does them in order with xdotool, then prints one JSON object: `ok: true` with
`picture` (the whole screen as PNG, base64), `width`, `height` and `title` (the active window's), or `ok: false` with
`error`, `message` and `done` (how many actions were done)."""

import base64
import json
import os
import subprocess
import sys
import tempfile
import time

ENV = {**os.environ, "DISPLAY": ":1"}
BUTTONS = {"click": ("1", 1), "double_click": ("1", 2), "right_click": ("3", 1)}
# Names a model may use for keys, as xdotool knows them.
KEYS = {
    "enter": "Return", "return": "Return", "esc": "Escape", "escape": "Escape", "backspace": "BackSpace",
    "tab": "Tab", "space": "space", "delete": "Delete", "del": "Delete", "home": "Home", "end": "End",
    "pageup": "Prior", "page_up": "Prior", "pagedown": "Next", "page_down": "Next", "up": "Up", "down": "Down",
    "left": "Left", "right": "Right", "insert": "Insert", "control": "ctrl", "ctrl": "ctrl", "alt": "alt",
    "shift": "shift", "super": "super", "win": "super", "cmd": "super", "meta": "super",
}


class Refused(Exception):
    pass


def xdotool(*args):
    result = subprocess.run(["xdotool", *args], env=ENV, capture_output=True, text=True, timeout=30)
    if result.returncode != 0:
        raise Refused((result.stderr or "xdotool failed").strip()[:300])
    return result.stdout.strip()


def key_name(combo):
    parts = [part.strip() for part in str(combo).replace(" ", "").split("+") if part.strip()]
    if not parts:
        raise Refused("No key given")
    # A letter after a modifier is lower case: xdotool presses Shift for an upper-case name, so Ctrl+S would be
    # Ctrl+Shift+S.
    modified = len(parts) > 1 and not any(part.lower() == "shift" for part in parts)
    named = []
    for part in parts:
        lower = part.lower()
        if lower in KEYS:
            named.append(KEYS[lower])
        elif len(part) == 1:
            named.append(part.lower() if modified else part)
        elif lower.startswith("f") and lower[1:].isdigit():
            named.append(part.upper())
        else:
            named.append(part)
    return "+".join(named)


def point(action):
    x, y = action.get("x"), action.get("y")
    if not isinstance(x, int) or not isinstance(y, int):
        raise Refused("x and y are needed")
    return str(x), str(y)


def act(action):
    kind = action.get("action")
    if kind in BUTTONS:
        button, times = BUTTONS[kind]
        xdotool("mousemove", *point(action), "click", "--repeat", str(times), "--delay", "80", button)
    elif kind == "move":
        xdotool("mousemove", *point(action))
    elif kind == "drag":
        to = action.get("to") or {}
        xdotool("mousemove", *point(action), "mousedown", "1")
        time.sleep(0.1)
        xdotool("mousemove", *point(to))
        time.sleep(0.1)
        xdotool("mouseup", "1")
    elif kind == "scroll":
        button = "4" if action.get("direction") == "up" else "5"
        amount = max(1, min(10, int(action.get("amount") or 3)))
        xdotool("mousemove", *point(action), "click", "--repeat", str(amount), "--delay", "40", button)
    elif kind == "type":
        text = str(action.get("text") or "")
        # Long text is pasted too: typing takes about 12 ms a letter.
        if text.isascii() and len(text) <= 300:
            if text:
                xdotool("type", "--clearmodifiers", "--delay", "12", "--", text)
        else:
            paste(text)
    elif kind == "key":
        xdotool("key", "--clearmodifiers", key_name(action.get("key")))
    elif kind == "wait":
        time.sleep(max(0, min(5000, int(action.get("ms") or 1000))) / 1000)
    else:
        raise Refused(f"Unknown action: {kind}")


def paste(text):
    """Text with letters outside ASCII, as Arabic: xdotool types those unreliably (letters are lost), so it is put on
    both selections and pasted with Shift+Insert, which GTK apps, Chrome and xterm all take."""
    for selection in ("clipboard", "primary"):
        result = subprocess.run(["xclip", "-selection", selection], input=text, env=ENV, text=True, timeout=10)
        if result.returncode != 0:
            raise Refused("The text could not be put on the clipboard")
    time.sleep(0.1)
    xdotool("key", "--clearmodifiers", "shift+Insert")


def picture():
    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "screen.png")
        result = subprocess.run(["scrot", "-o", path], env=ENV, capture_output=True, text=True, timeout=30)
        if result.returncode != 0:
            raise Refused((result.stderr or "The screen could not be pictured").strip()[:300])
        with open(path, "rb") as file:
            data = file.read()
    width = int.from_bytes(data[16:20], "big")
    height = int.from_bytes(data[20:24], "big")
    return base64.b64encode(data).decode(), width, height


def main():
    request = json.loads(sys.argv[1])
    done = 0
    try:
        for action in request.get("actions") or []:
            act(action)
            done += 1
        # The screen settles after actions; a computer that has just started needs longer to draw its desktop.
        if done or request.get("settleMs"):
            time.sleep(max(0, min(5000, int(request.get("settleMs") or 600))) / 1000)
        data, width, height = picture()
        try:
            title = xdotool("getactivewindow", "getwindowname")
        except Refused:
            title = ""
        print(json.dumps({"ok": True, "picture": data, "width": width, "height": height, "title": title}))
    except Refused as error:
        print(json.dumps({"ok": False, "error": "refused", "message": str(error), "done": done}))
    except subprocess.TimeoutExpired:
        print(json.dumps({"ok": False, "error": "timeout", "message": "The screen did not answer", "done": done}))


if __name__ == "__main__":
    main()
