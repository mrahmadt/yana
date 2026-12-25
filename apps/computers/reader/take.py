# Gives one file of a computer: a line of JSON with its size, or with why not, then its bytes. Runs as yana in the
# computer, with the path and the most bytes as its arguments.
import json
import os
import stat
import sys

ROOTS = ("/home/yana/", "/shared/")


def refuse(message):
    print(json.dumps({"error": message}))
    sys.exit(0)


path, most = sys.argv[1], int(sys.argv[2])
try:
    # Does not wait on a pipe that nothing writes to.
    handle = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
except FileNotFoundError:
    refuse(f"{path} does not exist.")
except OSError as error:
    refuse(f"{path} cannot be read: {error.strerror}.")
# What was opened, with every link followed.
real = os.readlink(f"/proc/self/fd/{handle}")
info = os.fstat(handle)
if stat.S_ISDIR(info.st_mode):
    refuse(f"{path} is a folder. Give a file; to give a whole folder, pack it into one file first.")
if not stat.S_ISREG(info.st_mode):
    refuse(f"{path} is not an ordinary file.")
if not real.startswith(ROOTS):
    refuse(f"{path} is outside your home and /shared. Copy the file into your home first.")
if info.st_size > most:
    refuse(f"{path} is {info.st_size / 1048576:.1f} MB; Files takes at most {most // 1048576} MB. Tell the person where it is on your computer.")
sys.stdout.buffer.write(json.dumps({"size": info.st_size}).encode() + b"\n")
with os.fdopen(handle, "rb") as source:
    left = info.st_size
    # No more than was said, when the file grows meanwhile.
    while left > 0 and (part := source.read(min(left, 1 << 20))):
        sys.stdout.buffer.write(part)
        left -= len(part)
