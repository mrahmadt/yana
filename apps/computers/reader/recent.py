# The newest files of a computer, as a line of JSON: each with its whole path, its size and when it last changed or came
# (in milliseconds), newest first; `partial` when there was no time to look everywhere. Runs as yana in the computer, with
# how many files and how many seconds as its arguments.
import heapq
import json
import os
import sys
import time

ROOTS = ("/home/yana", "/shared")
# What programs keep for themselves. Hidden files and folders are left out too, and Python environments by their mark.
SKIPPED = {"node_modules", "__pycache__", "site-packages"}
# A download that Chrome has not finished.
UNFINISHED = (".crdownload",)
# Yana's read-only copies of the person's own files (give.py): the person has them in Files.
COPIES = "/home/yana/Files"

most, seconds = int(sys.argv[1]), float(sys.argv[2])
end = time.monotonic() + seconds
newest = []
partial = False
# The folders near the top first: they hold what a person looks for.
folders = list(ROOTS)
for folder in folders:
    if time.monotonic() > end:
        partial = True
        break
    try:
        with os.scandir(folder) as found:
            entries = list(found)
    except OSError:
        continue
    if any(entry.name == "pyvenv.cfg" for entry in entries):
        continue
    for entry in entries:
        name = entry.name
        if name.startswith(".") or name.endswith(UNFINISHED):
            continue
        try:
            # Links are not followed: what they lead to is listed where it is.
            if entry.is_dir(follow_symlinks=False):
                if name not in SKIPPED:
                    folders.append(entry.path)
            elif entry.is_file(follow_symlinks=False):
                info = entry.stat(follow_symlinks=False)
                if folder == COPIES and not info.st_mode & 0o222:
                    continue
                entry.path.encode()
                # When it came here, also for a file that kept an older date of its own, as from a ZIP.
                item = (info.st_ctime_ns // 1_000_000, entry.path, info.st_size)
                (heapq.heappush if len(newest) < most else heapq.heappushpop)(newest, item)
        except (OSError, UnicodeEncodeError):
            continue
newest.sort(reverse=True)
print(json.dumps({"files": [{"path": p, "size": s, "changed": c} for c, p, s in newest], "partial": partial}))
