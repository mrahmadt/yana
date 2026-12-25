# Yana's copies of the person's files on a computer, in ~/Files. Runs as yana in the computer.
#   put NAME OLD SIZE: reads SIZE bytes from its input into a read-only file, in the place of the copy named OLD when
#   there is one, and prints a line of JSON with the name it has, or with why not.
#   drop NAME...: removes these copies.
# A file that can be written is not Yana's copy but the assistant's own work: it is never written over or removed.
import json
import os
import stat
import sys
import time

FOLDER = "/home/yana/Files"


def refuse(message):
    print(json.dumps({"error": message}))
    sys.exit(0)


def remove(name):
    path = os.path.join(FOLDER, os.path.basename(name))
    try:
        info = os.lstat(path)
        if stat.S_ISREG(info.st_mode) and not info.st_mode & 0o222:
            os.unlink(path)
    except OSError:
        pass


def names(name):
    # A name takes at most 255 bytes, and letters outside English take more than one.
    stem, ending = os.path.splitext(os.path.basename(name))
    while len((stem + ending).encode()) > 240 and stem:
        stem = stem[:-1]
    yield stem + ending
    for count in range(2, 1000):
        yield f"{stem} ({count}){ending}"


def put(name, old, size):
    part = os.path.join(FOLDER, f".yana-{os.getpid()}")
    try:
        os.makedirs(FOLDER, exist_ok=True)
        # What a computer that stopped in the middle left behind; a copy takes 5 minutes at most.
        for left in os.scandir(FOLDER):
            if left.name.startswith(".yana-") and time.time() - left.stat(follow_symlinks=False).st_mtime > 600:
                os.unlink(left.path)
        left = size
        with open(part, "wb") as target:
            while left > 0 and (piece := sys.stdin.buffer.read(min(left, 1 << 20))):
                target.write(piece)
                left -= len(piece)
        if left > 0:
            refuse("The file did not all come. Try once more.")
        os.chmod(part, 0o444)
        if old:
            remove(old)
        for free in names(name):
            try:
                os.link(part, os.path.join(FOLDER, free))
                return print(json.dumps({"name": free}))
            except FileExistsError:
                continue
        refuse("There are too many files with this name in ~/Files.")
    except OSError as error:
        refuse(f"The file could not be put on the computer: {error.strerror}.")
    finally:
        try:
            os.unlink(part)
        except OSError:
            pass


if sys.argv[1] == "put":
    put(sys.argv[2], sys.argv[3], int(sys.argv[4]))
else:
    for each in sys.argv[2:]:
        remove(each)
