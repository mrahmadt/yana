#!/usr/bin/env python3
"""yana-file '<json>': the assistant's file tools, run as yana. Takes one JSON object with `op` (read, write, edit,
list, search), `cwd` and the operation's fields; prints one JSON object: `ok: true` with the result, or `ok: false` with
`error` (a code) and `message`.

A file's version is its size and change time. A write or edit of an existing file sends the version the assistant
last saw (`expect`); a file it has not seen, or that changed since, is refused, so that a stale copy never overwrites
newer work."""

import json
import os
import subprocess
import sys
from datetime import datetime, timezone

MAX_TEXT = 200_000
MAX_LINES = 2000
MAX_ENTRIES = 500
MAX_MATCHES = 200


class Refused(Exception):
    def __init__(self, error, message):
        super().__init__(message)
        self.error = error
        self.message = message


def where(request, key="path"):
    path = os.path.expanduser(str(request.get(key) or "."))
    return os.path.normpath(os.path.join(request.get("cwd") or os.path.expanduser("~"), path))


def version(path):
    info = os.stat(path)
    return f"{info.st_size}:{info.st_mtime_ns}"


def when(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat(timespec="seconds")


def missing(path):
    raise Refused("not-found", f"{path} does not exist")


def binary(head):
    return b"\0" in head


def read(request):
    path = where(request)
    if not os.path.exists(path):
        missing(path)
    if os.path.isdir(path):
        raise Refused("is-folder", f"{path} is a folder; use computer_list")
    with open(path, "rb") as handle:
        head = handle.read(8192)
    size = os.path.getsize(path)
    if head.startswith(b"%PDF"):
        return read_pdf(request, path, size)
    if binary(head):
        kind = subprocess.run(["file", "-b", path], capture_output=True, text=True).stdout.strip()
        found = {"path": path, "kind": "binary", "description": kind, "size": size, "version": version(path)}
        if kind.split(" ")[0] in ("PNG", "JPEG", "GIF", "WebP", "TIFF") or "image" in kind:
            size_px = subprocess.run(["identify", "-format", "%wx%h", path + "[0]"], capture_output=True, text=True)
            if size_px.returncode == 0:
                found["dimensions"] = size_px.stdout.strip()
        return found
    with open(path, encoding="utf-8", errors="replace") as handle:
        lines = handle.read().split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    start = max(1, int(request.get("offset") or 1))
    limit = min(MAX_LINES, max(1, int(request.get("limit") or MAX_LINES)))
    shown, chars, last = [], 0, start - 1
    for number in range(start, min(len(lines), start + limit - 1) + 1):
        line = f"{number}\t{lines[number - 1]}"
        if chars + len(line) > MAX_TEXT:
            break
        shown.append(line)
        chars += len(line) + 1
        last = number
    return {
        "path": path,
        "kind": "text",
        "lines": "\n".join(shown),
        "from": start,
        "to": last,
        "totalLines": len(lines),
        "version": version(path),
    }


def pages_of(text, count):
    text = str(text or "").strip()
    if not text:
        return 1, min(count, 20)
    first, _, last = text.partition("-")
    first = max(1, int(first))
    last = int(last) if last else first
    return first, min(max(first, last), count)


def read_pdf(request, path, size):
    info = subprocess.run(["pdfinfo", path], capture_output=True, text=True)
    count = 0
    for line in info.stdout.splitlines():
        if line.startswith("Pages:"):
            count = int(line.split()[1])
    if count == 0:
        raise Refused("unreadable", f"{path} is a PDF whose pages could not be read")
    first, last = pages_of(request.get("pages"), count)
    if first > count:
        raise Refused("no-page", f"{path} has {count} pages")
    parts = []
    for page in range(first, last + 1):
        text = subprocess.run(
            ["pdftotext", "-layout", "-f", str(page), "-l", str(page), path, "-"], capture_output=True, text=True
        ).stdout
        parts.append(f"--- Page {page} ---\n{text.strip()}")
    text = "\n\n".join(parts)
    return {
        "path": path,
        "kind": "pdf",
        "text": text[:MAX_TEXT],
        "pages": f"{first}-{last}",
        "totalPages": count,
        "size": size,
        "version": version(path),
    }


def check_version(request, path):
    seen = request.get("expect")
    if seen != version(path):
        raise Refused(
            "not-read" if not seen else "changed",
            f"{path} exists and {'was not read in this reply' if not seen else 'changed since it was read'}: read it with computer_read first",
        )


def write(request):
    path = where(request)
    content = request.get("content")
    if not isinstance(content, str):
        raise Refused("bad-request", "Send content as text")
    created = not os.path.exists(path)
    if os.path.isdir(path):
        raise Refused("is-folder", f"{path} is a folder")
    if not created:
        check_version(request, path)
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(content)
    return {"path": path, "created": created, "bytes": len(content.encode()), "version": version(path)}


def edit(request):
    path = where(request)
    if not os.path.isfile(path):
        missing(path)
    check_version(request, path)
    old, new = request.get("old"), request.get("new")
    if not isinstance(old, str) or not old or not isinstance(new, str):
        raise Refused("bad-request", "Send old (not empty) and new as text")
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    count = text.count(old)
    if count == 0:
        raise Refused("not-found", f"The text to replace is not in {path}; read the file again and copy it exactly")
    if count > 1 and not request.get("all"):
        raise Refused(
            "many", f"The text to replace is in {path} {count} times; give more of the text around it, or set all"
        )
    text = text.replace(old, new) if request.get("all") else text.replace(old, new, 1)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)
    line = text.find(new)
    return {
        "path": path,
        "replaced": count if request.get("all") else 1,
        "line": text.count("\n", 0, line) + 1 if line >= 0 else None,
        "version": version(path),
    }


def list_folder(request):
    path = where(request)
    if not os.path.exists(path):
        missing(path)
    if not os.path.isdir(path):
        raise Refused("not-folder", f"{path} is not a folder")
    depth = min(2, max(1, int(request.get("depth") or 1)))
    entries, more = [], False

    def walk(folder, level):
        nonlocal more
        try:
            items = sorted(os.scandir(folder), key=lambda item: (not item.is_dir(follow_symlinks=False), item.name))
        except PermissionError:
            return
        for item in items:
            if len(entries) >= MAX_ENTRIES:
                more = True
                return
            info = item.stat(follow_symlinks=False)
            kind = "link" if item.is_symlink() else "folder" if item.is_dir() else "file"
            entry = {"name": os.path.relpath(item.path, path), "kind": kind, "modified": when(info.st_mtime)}
            if kind == "file":
                entry["size"] = info.st_size
            entries.append(entry)
            if kind == "folder" and level < depth:
                walk(item.path, level + 1)

    walk(path, 1)
    return {"path": path, "entries": entries, "more": more}


def search(request):
    path = where(request)
    if not os.path.exists(path):
        missing(path)
    pattern, name = request.get("pattern"), request.get("name")
    if pattern:
        command = ["rg", "--line-number", "--no-heading", "--color", "never", "--max-columns", "300",
                   "--max-columns-preview", "--max-count", "20"]
        if not request.get("caseSensitive"):
            command.append("--ignore-case")
        if name:
            command += ["--glob", name]
        command += ["--", pattern, path]
    elif name:
        command = ["fd", "--glob", "--hidden", "--color", "never", name, path]
    else:
        raise Refused("bad-request", "Send pattern (text in files) or name (a file name pattern such as *.py)")
    found = subprocess.run(command, capture_output=True, text=True, timeout=25)
    if found.returncode == 2 and pattern:
        raise Refused("bad-pattern", found.stderr.strip()[:500] or "The pattern could not be used")
    lines = [line for line in found.stdout.splitlines() if line]
    return {"path": path, "matches": lines[:MAX_MATCHES], "more": len(lines) > MAX_MATCHES}


OPS = {"read": read, "write": write, "edit": edit, "list": list_folder, "search": search}


def main():
    try:
        request = json.loads(sys.argv[1])
        op = OPS.get(request.get("op"))
        if not op:
            raise Refused("bad-request", "Unknown op")
        answer = {"ok": True, **op(request)}
    except Refused as refused:
        answer = {"ok": False, "error": refused.error, "message": refused.message}
    except PermissionError as error:
        answer = {"ok": False, "error": "permission", "message": f"Permission denied: {error.filename}; use sudo with computer_run"}
    except subprocess.TimeoutExpired:
        answer = {"ok": False, "error": "timeout", "message": "It took longer than 25 seconds; search a smaller folder"}
    except UnicodeDecodeError:
        answer = {"ok": False, "error": "not-text", "message": "The file is not text; use computer_run to change it"}
    except (OSError, ValueError) as error:
        answer = {"ok": False, "error": "failed", "message": str(error)}
    print(json.dumps(answer, ensure_ascii=False))


if __name__ == "__main__":
    main()
