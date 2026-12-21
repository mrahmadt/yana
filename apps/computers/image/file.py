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
from datetime import datetime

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
    # In the computer's time zone (TZ), with its offset.
    return datetime.fromtimestamp(seconds).astimezone().isoformat(timespec="seconds")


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
    # Line by line, so that a large file is never held whole: only the lines asked for are kept, the rest counted.
    start = max(1, int(request.get("offset") or 1))
    limit = min(MAX_LINES, max(1, int(request.get("limit") or MAX_LINES)))
    shown, chars, last, total, full, note = [], 0, start - 1, 0, False, None
    with open(path, encoding="utf-8", errors="replace", newline="") as handle:
        for total, line in enumerate(handle, 1):
            if total < start or full:
                continue
            line = line.rstrip("\r\n")
            if total >= start + limit:
                full = True
                continue
            if chars + len(line) > MAX_TEXT:
                if not shown:
                    # One line longer than all the room: its start, and how to see the rest.
                    shown.append(f"{total}\t{line[:MAX_TEXT]}")
                    last = total
                    note = f"Line {total} is {len(line)} characters long; only its start is shown. Use computer_run (head -c, jq, cut) for the rest."
                full = True
                continue
            shown.append(f"{total}\t{line}")
            chars += len(line) + 1
            last = total
    found = {
        "path": path,
        "kind": "text",
        "lines": "\n".join(shown),
        "from": start,
        "to": last,
        "totalLines": total,
        "version": version(path),
    }
    if note:
        found["note"] = note
    return found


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
    if not any(part.split("\n", 1)[1:] and part.split("\n", 1)[1].strip() for part in parts):
        text += "\n\n(No text on these pages: the PDF may be scanned. Convert pages to pictures with computer_run, such as pdftoppm.)"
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
    data = content.encode("utf-8")
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "wb") as handle:
        handle.write(data)
    return {"path": path, "created": created, "bytes": len(content.encode()), "version": version(path)}


def edit(request):
    path = where(request)
    if not os.path.isfile(path):
        missing(path)
    check_version(request, path)
    old, new = request.get("old"), request.get("new")
    if not isinstance(old, str) or not old or not isinstance(new, str):
        raise Refused("bad-request", "Send old (not empty) and new as text")
    # Line endings as they are: a file with CRLF keeps them, and the text to find is matched in them.
    with open(path, encoding="utf-8", newline="") as handle:
        text = handle.read()
    if "\r\n" in text and "\r\n" not in old and old not in text:
        old, new = old.replace("\n", "\r\n"), new.replace("\n", "\r\n")
    count = text.count(old)
    if count == 0:
        raise Refused("not-found", f"The text to replace is not in {path}; read the file again and copy it exactly")
    if count > 1 and not request.get("all"):
        raise Refused(
            "many", f"The text to replace is in {path} {count} times; give more of the text around it, or set all"
        )
    first = text.find(old)
    text = text.replace(old, new) if request.get("all") else text.replace(old, new, 1)
    data = text.encode("utf-8")
    with open(path, "wb") as handle:
        handle.write(data)
    return {
        "path": path,
        "replaced": count if request.get("all") else 1,
        "line": text.count("\n", 0, first) + 1,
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

    def items_of(folder):
        try:
            return sorted(os.scandir(folder), key=lambda item: (not item.is_dir(follow_symlinks=False), item.name))
        except PermissionError:
            return []

    def entry_of(item):
        info = item.stat(follow_symlinks=False)
        kind = "link" if item.is_symlink() else "folder" if item.is_dir() else "file"
        entry = {"name": os.path.relpath(item.path, path), "kind": kind, "modified": when(info.st_mtime)}
        if kind == "file":
            entry["size"] = info.st_size
        return entry

    # The whole first level first; the second fills what is left, folder by folder, under each folder's entry.
    first = [(item, entry_of(item)) for item in items_of(path)]
    if len(first) > MAX_ENTRIES:
        first, more = first[:MAX_ENTRIES], True
    room = MAX_ENTRIES - len(first)
    for item, entry in first:
        entries.append(entry)
        if depth == 2 and entry["kind"] == "folder":
            for child in items_of(item.path):
                if room == 0:
                    more = True
                    break
                entries.append(entry_of(child))
                room -= 1
    return {"path": path, "entries": entries, "more": more}


def search(request):
    path = where(request)
    if not os.path.exists(path):
        missing(path)
    pattern, name = request.get("pattern"), request.get("name")
    if pattern:
        command = ["rg", "--line-number", "--with-filename", "--no-heading", "--no-messages", "--color", "never", "--max-columns", "300",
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
    # 2 is also unreadable files beside matches: a bad pattern only when nothing was found.
    if found.returncode == 2 and pattern and not found.stdout.strip() and found.stderr.strip():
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
    # ASCII, so that a file name that is not UTF-8 is still printed.
    print(json.dumps(answer))


if __name__ == "__main__":
    main()
